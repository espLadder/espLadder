// Background firmware builds: the editor asks for one a few seconds after the project's libraries change, so the firmware
// is usually built before Download needs it. PlatformIO builds incrementally, so the Download that follows only links and
// uploads when nothing changed in between.
// - One build at a time. A new request stops the running one and starts again (the libraries changed again).
// - Low priority: started under `nice` (macOS, Linux) or with a below-normal priority (Windows), so it stays out of the way.
// - A foreground build or upload stops it first (stop() resolves once the process is gone).
// - Each build remembers the signature the editor gave it (which libraries and which board), so the editor can tell
//   whether the last finished build is the one it needs.
import os from 'node:os';

const LOG_MAX = 200_000;   // characters of log kept, the tail

export function createBgBuilder({ spawnFn, pioCmd, cwd, platform = process.platform, setPriority = os.setPriority }) {
  let cur = null;          // { env, sig, child, state, log, code, started, finished }
  const last = new Map();  // env -> the last finished build { sig, state, log, code, finished }

  const lowArgs = (args) => (platform === 'win32' ? { cmd: pioCmd(), args } : { cmd: 'nice', args: ['-n', '15', pioCmd(), ...args] });

  function start(env, sig) {
    const run = { env, sig, child: null, state: 'running', log: '', code: null, started: Date.now(), finished: 0, stopped: false };
    const go = () => {
      const { cmd, args } = lowArgs(['run', '-e', env]);
      run.log = `$ pio run -e ${env}   (background, low priority)\n`;
      let child;
      try { child = spawnFn(cmd, args, { cwd: cwd() }); } catch (e) { finish(run, -1, String(e.message || e)); return; }
      run.child = child;
      if (platform === 'win32' && child.pid) { try { setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* best effort */ } }
      const add = (d) => { run.log += String(d); if (run.log.length > LOG_MAX) run.log = run.log.slice(-LOG_MAX); };
      child.stdout?.on('data', add);
      child.stderr?.on('data', add);
      child.on('error', (e) => add(`\n${e.message}\n`));
      child.on('close', (code) => finish(run, code));
    };
    const prev = cur;
    cur = run;
    if (prev && prev.state === 'running') { prev.onGone = go; kill(prev); } else go();
    return status(env);
  }
  function finish(run, code, why) {
    if (why) run.log += `\n${why}\n`;
    run.code = code; run.finished = Date.now();
    run.state = run.stopped ? 'stopped' : code === 0 ? 'ok' : 'failed';
    run.log += `\n[exit code ${code}]`;
    if (!run.stopped) last.set(run.env, { sig: run.sig, state: run.state, log: run.log, code, finished: run.finished });
    if (run.stopped) last.delete(run.env);   // a stopped build left the build folder half done: nothing finished matches
    const next = run.onGone; run.onGone = null;
    for (const w of run.waiters || []) w();
    if (next) next();
  }
  function kill(run) {
    run.stopped = true;
    try { run.child?.kill(); } catch { /* already gone */ }
  }
  // Stops a running background build. Resolves when its process has exited.
  function stop() {
    const run = cur;
    if (!run || run.state !== 'running') return Promise.resolve(false);
    return new Promise((resolve) => {
      run.waiters = run.waiters || [];
      run.waiters.push(() => resolve(true));
      run.onGone = null;
      kill(run);
      if (!run.child) finish(run, -1);
    });
  }
  // What the editor polls: the running build for this env, else the last finished one.
  function status(env, withLog = false) {
    const pick = cur && cur.env === env && cur.state === 'running' ? cur : last.get(env);
    if (!pick) return { state: 'idle' };
    const out = { state: pick.state, sig: pick.sig, code: pick.code };
    if (withLog) out.log = pick.log;
    return out;
  }
  const running = () => !!(cur && cur.state === 'running');
  return { start, stop, status, running };
}
