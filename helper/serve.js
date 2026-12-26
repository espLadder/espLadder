// Local helper: serves the editor and wraps the PlatformIO CLI. No dependencies.
// Usage: node helper/serve.js   then open http://localhost:9092 (a source copy; the installed app uses 9091)
// Binds to 127.0.0.1 only. POST requests must come from the same origin.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { espotaSend } from './espota.js';
import { checkBoard, boardHeader, boardIni } from '../editor/js/boardcheck.js';
import { checkLibFiles, planLibFiles, folderList, topFolder, MARKER } from '../editor/js/libfiles.js';
import { listRegistry, fetchEntry, RegistryError } from './registry.mjs';
import { saveLibrary, readLibrary, listLibraries } from './libstore.mjs';
import { createBgBuilder } from './bgbuild.mjs';
import { checkForUpdate, downloadFile, cleanOldDownloads, installKind, appVersion, readSettings, writeSettings, canApply, checkSource, RUN_LINE, DEFAULT_URL } from './update.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EDITOR = path.join(ROOT, 'editor');
// The installer keeps the firmware project in the user's data folder (it is edited and built in place) and points here with ESPLADDER_FIRMWARE.
const FIRMWARE = process.env.ESPLADDER_FIRMWARE ? path.resolve(process.env.ESPLADDER_FIRMWARE) : path.join(ROOT, 'firmware');
const LIBDIR = path.join(FIRMWARE, 'lib');
// The user's data folder, set by the launcher in an installed copy. A dev copy has none and nothing to update.
const DATA = process.env.ESPLADDER_DATA ? path.resolve(process.env.ESPLADDER_DATA) : null;
// Libraries kept on this computer (helper/libstore.mjs). Not inside the firmware folder, which PlatformIO scans. A dev copy keeps them in the project folder, ignored by git.
const LIBSTORE = process.env.ESPLADDER_LIBSTORE ? path.resolve(process.env.ESPLADDER_LIBSTORE) : DATA ? path.join(DATA, 'libraries') : path.join(ROOT, '.saved-libraries');
const KIND = installKind({ app: ROOT });
const VERSION = appVersion(ROOT);
// A dev copy (run from the source folder) uses its own port, so it runs beside the installed one (9091). A different port is a
// different browser origin too, so the two keep separate saved boards and settings.
const PORT = +process.env.PORT || (KIND === 'dev' ? 9092 : 9091);
const HOST = '127.0.0.1';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

// The highest registry index number seen, kept in the data folder so an old signed index cannot be served again after a restart.
const registryState = () => {
  const f = DATA ? path.join(DATA, 'registry-state.json') : null;
  return {
    get: () => { let n = 0; try { n = JSON.parse(fs.readFileSync(f, 'utf8')).seq || 0; } catch { /* no file yet */ } return Math.max(n, registryMem); },
    set: (n) => { registryMem = Math.max(registryMem, n); if (f) try { fs.writeFileSync(f, JSON.stringify({ seq: registryMem })); } catch { /* read only data folder: memory still holds it */ } },
  };
};
let registryMem = 0;

// There are no built in boards: the only env is the one written from the picked board's definition (between BOARD-BEGIN and BOARD-END)
const allowedEnvs = () => {
  const s = new Set();
  try { for (const m of fs.readFileSync(path.join(FIRMWARE, 'platformio.ini'), 'utf8').matchAll(/^\[env:([A-Za-z0-9_]+)\]/gm)) s.add(m[1]); } catch { /* no ini */ }
  return s;
};
function applyBoard(def) {
  const r = checkBoard(def);
  if (r.errors.length) throw new Error(r.errors.join('; '));
  fs.writeFileSync(path.join(FIRMWARE, 'include', 'board_custom.h'), boardHeader(r.board));
  const ini = path.join(FIRMWARE, 'platformio.ini');
  let t = fs.readFileSync(ini, 'utf8');
  const re = /(; BOARD-BEGIN[^\n]*\n)[\s\S]*?(; BOARD-END)/;
  if (!re.test(t)) throw new Error('platformio.ini has no BOARD-BEGIN / BOARD-END markers (copy platformio.ini from the newest editor folder)');
  t = t.replace(re, (_, a, b) => a + boardIni(r.board) + b);
  fs.writeFileSync(ini, t);
}

function findPio() {
  const home = os.homedir();
  const cands = process.platform === 'win32'
    ? [path.join(home, '.platformio', 'penv', 'Scripts', 'pio.exe'), 'pio.exe', 'pio']
    : [path.join(home, '.platformio', 'penv', 'bin', 'pio'), 'pio'];
  for (const c of cands) {
    const r = spawnSync(c, ['--version'], { encoding: 'utf8' });
    if (r.status === 0) return { cmd: c, version: r.stdout.trim() };
  }
  return null;
}
let pio = findPio();
let busy = false;
// Background builds (helper/bgbuild.mjs). A foreground build or upload stops one first.
const bg = createBgBuilder({ spawnFn: spawn, pioCmd: () => pio.cmd, cwd: () => FIRMWARE });
let updating = false;

const hostOk = (req) => {
  const h = (req.headers.host || '').toLowerCase();
  return h === `localhost:${PORT}` || h === `127.0.0.1:${PORT}`;
};
const originOk = (req) => {
  const o = (req.headers.origin || '').toLowerCase();
  return o === `http://localhost:${PORT}` || o === `http://127.0.0.1:${PORT}`;
};
// The editor as the board serves it: one gzipped page. Built on demand while editor files are newer (a checkout has
// esbuild); an installed copy has no build tools and ships the page ready made.
const BOARD_EDITOR = process.env.ESPLADDER_BOARD_EDITOR || path.join(ROOT, 'build', 'board-editor.html.gz');
function newestMtime(dir) {
  let m = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    m = Math.max(m, e.isDirectory() ? newestMtime(f) : fs.statSync(f).mtimeMs);
  }
  return m;
}
async function boardEditorBundle() {
  const have = fs.existsSync(BOARD_EDITOR);
  if (!have || fs.statSync(BOARD_EDITOR).mtimeMs < newestMtime(EDITOR)) {
    try { await (await import('../tools/build_board_editor.mjs')).buildBoardEditor(BOARD_EDITOR); }
    catch (e) { if (!have) throw new Error('no ready made page and no build tools here (' + (e && e.message || e) + ')'); }
  }
  return fs.readFileSync(BOARD_EDITOR);
}
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };

async function runPio(res, args) {
  if (!pio) return json(res, 503, { error: 'PlatformIO not found. Install the PlatformIO extension in VS Code, or run pip install platformio.' });
  if (!busy) await bg.stop();
  if (busy) return json(res, 409, { error: 'A build is already running' });
  busy = true;
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.write(`$ pio ${args.join(' ')}\n`);
  const child = spawn(pio.cmd, args, { cwd: FIRMWARE });
  child.stdout.on('data', (d) => res.write(d));
  child.stderr.on('data', (d) => res.write(d));
  child.on('error', (e) => { res.write(`\n${e.message}\n`); });
  child.on('close', (code) => { busy = false; res.end(`\n[exit code ${code}]`); });
  res.on('close', () => { if (!child.killed && child.exitCode === null) child.kill(); });
}

// ---------- libraries ----------
const SAFE_NAME = /^[A-Za-z0-9_.\-\/@^~ ]{1,120}$/;
// A library is a PlatformIO name (adafruit/Adafruit NeoPixel@^1.12) or a git URL (https://github.com/user/repo.git#tag). Never starts with a dash.
const SAFE_URL = /^(https:\/\/|git@)[A-Za-z0-9_.\-\/@:#~=%+]{1,200}$/;
const safeLib = (n) => typeof n === 'string' && !n.startsWith('-') && (SAFE_NAME.test(n) || SAFE_URL.test(n));
const readBody = (req, limit = 2_000_000) => new Promise((resolve, reject) => {
  let n = 0; const chunks = [];
  req.on('data', (d) => { n += d.length; if (n > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(d); });
  req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  req.on('error', reject);
});
// ---------- serial bridge (helper/serialbridge.py) ----------
// One open port at a time, only ports PlatformIO lists, closed by the editor, after 60 s of silence, or when the helper stops.
const serialSessions = new Map();
// Serial ports PlatformIO sees, as { port, desc }. On a Mac, debug-console and Bluetooth-Incoming-Port are always there and
// are never a board (no USB hardware id behind them), so they are left out. On Windows, Bluetooth serial ports have hwid
// starting with BTHENUM\ and are also not boards.
const serialPorts = () => {
  if (!pio) return [];
  const r = spawnSync(pio.cmd, ['device', 'list', '--serial', '--json-output'], { encoding: 'utf8' });
  try {
    return JSON.parse(r.stdout)
      .filter((d) => !(process.platform === 'darwin' && /^\/dev\/cu\.(debug-console|Bluetooth-Incoming-Port)$/i.test(d.port)))
      .filter((d) => !(process.platform === 'win32' && /^BTHENUM\\/i.test(d.hwid || '')))
      .map((d) => ({ port: d.port, desc: d.description }));
  } catch { return []; }
};
const listPorts = () => serialPorts().map((p) => p.port);
// The Python that comes with PlatformIO sits beside pio itself (it has pyserial); otherwise whatever python there is.
// On Windows, pio.exe lives in PythonXX\Scripts\ and python.exe is one level up at PythonXX\python.exe.
const bridgePython = () => {
  const win = process.platform === 'win32';
  const pioDir = path.dirname(pio.cmd);
  const beside = path.join(pioDir, win ? 'python.exe' : 'python');
  if (path.isAbsolute(pio.cmd) && fs.existsSync(beside)) return beside;
  if (win) {
    const up = path.resolve(pioDir, '..', 'python.exe');
    if (path.isAbsolute(pio.cmd) && fs.existsSync(up)) return up;
  }
  return win ? 'python' : 'python3';
};
function serialClose(s) {
  if (s.closed && !serialSessions.has(s.id)) return;
  s.closed = true; serialSessions.delete(s.id);
  try { s.child.stdin.end(); } catch { /* gone */ }
  setTimeout(() => { try { s.child.kill(); } catch { /* gone */ } }, 500);
  for (const w of s.waiters.splice(0)) w();
}
async function serialOpen(port, baud) {
  if (!pio) return { error: 'PlatformIO is not installed, so the helper cannot open a USB port.' };
  if (busy) return { error: 'A build or upload is using the USB port right now.' };
  if (!listPorts().includes(port)) return { error: `${port || 'That port'} is not one of the computer's serial ports. Plug the board in and refresh the list.` };
  for (const s of [...serialSessions.values()]) serialClose(s);
  const child = spawn(bridgePython(), [path.join(path.dirname(fileURLToPath(import.meta.url)), 'serialbridge.py'), port, String(baud)], { stdio: ['pipe', 'pipe', 'pipe'] });
  const s = { id: Math.random().toString(36).slice(2) + Date.now().toString(36), child, buf: [], waiters: [], closed: false, touched: Date.now() };
  child.stdout.on('data', (d) => { s.buf.push(d); for (const w of s.waiters.splice(0)) w(); });
  child.stdin.on('error', () => {});
  child.on('close', () => { s.closed = true; for (const w of s.waiters.splice(0)) w(); });
  const opened = await new Promise((resolve) => {
    let err = '';
    const done = (v) => { clearTimeout(t); resolve(v); };
    const t = setTimeout(() => done({ error: 'The USB port did not open.' }), 10000);
    child.on('error', (e) => done({ error: `Could not run Python (${e.message}).` }));
    child.on('close', () => done({ error: (/ERROR (.*)/.exec(err) || [])[1] || 'The USB port did not open.' }));
    child.stderr.on('data', (d) => { err += d; if (/OPENED/.test(err)) done({ ok: true }); });
  });
  if (opened.error) { try { child.kill(); } catch { /* gone */ } return { error: `Could not open ${port}: ${opened.error} Close anything else using it (a serial monitor, another build).` }; }
  serialSessions.set(s.id, s);
  return { id: s.id };
}
setInterval(() => { for (const s of serialSessions.values()) if (Date.now() - s.touched > 60000) serialClose(s); }, 10000).unref();
process.on('exit', () => { for (const s of serialSessions.values()) try { s.child.kill(); } catch { /* gone */ } });

// ---------- library source files ----------
// A manifest can carry the library's own C++ (editor/js/libfiles.js). It is written into the firmware project's
// lib folder, which is where PlatformIO looks with no other setting, and which is in a different place on every
// machine (an installed espLadder keeps the firmware project in the user's data folder). Everything in a manifest
// arrived by copy and paste, so the same rules the editor applies are applied again here: the browser is never
// trusted about what may be written or where.
function walkFolder(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) walkFolder(abs, base, out);
    else out.push(path.relative(base, abs).split(path.sep).join('/'));
  }
  return out;
}
// What is on disk now for each library folder the manifest wants to write.
function folderState(folders) {
  const state = {};
  for (const f of folders) {
    const dir = path.join(LIBDIR, f);
    const st = { exists: fs.existsSync(dir), ours: fs.existsSync(path.join(dir, MARKER)), have: {} };
    if (st.exists) for (const rel of walkFolder(dir)) {
      if (rel === MARKER) continue;
      try { st.have[`${f}/${rel}`] = fs.readFileSync(path.join(dir, rel), 'utf8'); } catch { st.have[`${f}/${rel}`] = null; }
    }
    state[f] = st;
  }
  return state;
}
// Removes a file and then any folder it leaves empty, up to the library folder itself.
function pruneUp(abs, stop) {
  fs.unlinkSync(abs);
  for (let d = path.dirname(abs); d.startsWith(stop + path.sep); d = path.dirname(d)) {
    try { if (fs.readdirSync(d).length) break; fs.rmdirSync(d); } catch { break; }
  }
}
function writeLibFiles(files, force) {
  if (!Object.keys(files).length) return { wrote: 0, removed: 0, unchanged: 0 };
  const bad = checkLibFiles(files);
  if (bad.length) throw new Error(bad.slice(0, 4).join('; '));
  fs.mkdirSync(LIBDIR, { recursive: true });
  const plan = planLibFiles(files, folderState(folderList(files)), force);
  if (plan.conflicts.length && !force) {
    const e = new Error(`${plan.conflicts.join(', ')} already exists in the firmware lib folder and espLadder did not put it there`);
    e.conflicts = plan.conflicts;
    throw e;
  }
  const safe = (rel) => {
    const abs = path.join(LIBDIR, rel);
    if (abs !== path.normalize(abs) || !abs.startsWith(LIBDIR + path.sep)) throw new Error(`refusing to write outside the lib folder: ${rel}`);
    return abs;
  };
  for (const [rel, text] of Object.entries(plan.write)) {
    const abs = safe(rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
  for (const rel of plan.remove) { const abs = safe(rel); if (fs.existsSync(abs)) pruneUp(abs, path.join(LIBDIR, topFolder(rel))); }
  for (const f of plan.mark) fs.writeFileSync(path.join(LIBDIR, f, MARKER), JSON.stringify({ installedBy: 'espLadder', folder: f, when: new Date().toISOString() }, null, 1) + '\n');
  return { wrote: Object.keys(plan.write).length, removed: plan.remove.length, unchanged: plan.unchanged, folders: plan.mark, forced: force ? plan.conflicts : [] };
}

// What writing these files would do, without doing it. The editor asks first, so it can skip its
// "write the files?" question when everything is already on disk.
function previewLibFiles(files) {
  if (typeof files !== 'object' || files === null || Array.isArray(files)) throw new Error('bad request');
  const bad = checkLibFiles(files);
  if (bad.length) throw new Error(bad.slice(0, 4).join('; '));
  const plan = planLibFiles(files, folderState(folderList(files)), false);
  return { write: Object.keys(plan.write).length, remove: plan.remove.length, mark: plan.mark.length /* every folder of ours, each run: not a sign of work */, conflicts: plan.conflicts, unchanged: plan.unchanged };
}

// Writes the generated glue, the dependency list and any library source files into the firmware project.
function applyLibs({ cpp, header, deps, files, force }) {
  if (typeof cpp !== 'string' || typeof header !== 'string' || !Array.isArray(deps)) throw new Error('bad request');
  if (files !== undefined && (typeof files !== 'object' || files === null || Array.isArray(files))) throw new Error('bad request');
  for (const d of deps) if (!safeLib(d)) throw new Error(`bad library name: ${d}`);
  const wrote = writeLibFiles(files || {}, force === true);   // first, so a refused file leaves platformio.ini alone
  fs.writeFileSync(path.join(FIRMWARE, 'src', 'lib_glue.cpp'), cpp);
  fs.writeFileSync(path.join(FIRMWARE, 'src', 'lib_glue.h'), header);
  const ini = path.join(FIRMWARE, 'platformio.ini');
  let t = fs.readFileSync(ini, 'utf8');
  const re = /(; LIBS-BEGIN[^\n]*\n)[\s\S]*?(\s*; LIBS-END)/;
  if (!re.test(t)) throw new Error('platformio.ini has no LIBS-BEGIN / LIBS-END markers');
  t = t.replace(re, (_, a, b) => a + deps.map((d) => `    ${d}\n`).join('') + '    ' + b.trim());
  fs.writeFileSync(ini, t);
  return wrote;
}
// Shows the firmware lib folder in Explorer, Finder or the Linux file manager. Takes no parameters: the folder
// is always this helper's own, so nothing a page sends can point it somewhere else.
function revealLibDir() {
  fs.mkdirSync(LIBDIR, { recursive: true });
  const cmd = process.platform === 'win32' ? 'explorer' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const c = spawn(cmd, [LIBDIR], { detached: true, stdio: 'ignore' });
  c.on('error', () => { /* no file manager, the path is on screen anyway */ });
  c.unref();
}
// ---------- exports ----------
const SAFE_PATH = /^[A-Za-z0-9_.\-]+(\/[A-Za-z0-9_.\-]+)*$/;

// Builds firmware with a program embedded, streams the build log, keeps firmware.bin for download.
const EXPORT_DIR = path.join(os.tmpdir(), 'espLadder-export');
async function exportBin(res, env, files) {
  if (!pio) return json(res, 503, { error: 'PlatformIO not found. Install the PlatformIO extension in VS Code, or run pip install platformio.' });
  if (!busy) await bg.stop();
  if (busy) return json(res, 409, { error: 'A build is already running' });
  const keep = new Map();
  try {
    for (const [p, t] of Object.entries(files)) {
      if (!SAFE_PATH.test(p) || !p.startsWith('src/') || typeof t !== 'string') throw new Error(`bad file: ${p}`);
      const abs = path.join(FIRMWARE, p);
      keep.set(abs, fs.existsSync(abs) ? fs.readFileSync(abs) : null);
      fs.writeFileSync(abs, t);
    }
  } catch (e) { for (const [abs, old] of keep) if (old) fs.writeFileSync(abs, old); return json(res, 400, { error: String(e.message || e) }); }
  busy = true;
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.write(`$ pio run -e ${env}\n`);
  const child = spawn(pio.cmd, ['run', '-e', env], { cwd: FIRMWARE });
  child.stdout.on('data', (d) => res.write(d));
  child.stderr.on('data', (d) => res.write(d));
  child.on('error', (e) => res.write(`\n${e.message}\n`));
  child.on('close', (code) => {
    busy = false;
    for (const [abs, old] of keep) { try { if (old) fs.writeFileSync(abs, old); else fs.unlinkSync(abs); } catch { /* ignore */ } }
    if (code === 0) {
      try {
        const bin = path.join(FIRMWARE, '.pio', 'build', env, 'firmware.bin');
        fs.mkdirSync(EXPORT_DIR, { recursive: true });
        fs.copyFileSync(bin, path.join(EXPORT_DIR, `${env}-firmware.bin`));
        res.write(`\n[firmware.bin ready, ${fs.statSync(bin).size} bytes]`);
      } catch (e) { res.write(`\nCould not find firmware.bin: ${e.message}`); code = 1; }
    }
    res.end(`\n[exit code ${code}]`);
  });
  res.on('close', () => { if (!child.killed && child.exitCode === null) child.kill(); });
}

const server = http.createServer(async (req, res) => {
  if (!hostOk(req)) { res.writeHead(403); return res.end('bad host'); }
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname.startsWith('/api/')) {
    if (req.method === 'POST' && !originOk(req)) return json(res, 403, { error: 'bad origin' });
    if (url.pathname === '/api/env') {
      if (!pio) pio = findPio();
      return json(res, 200, { helper: true, ver: 14, bgbuild: true, serial: true, libstore: true, pio: pio ? pio.version : null, firmware: FIRMWARE, libdir: LIBDIR, kind: KIND, version: VERSION });
    }
    // ---------- shared registry (helper/registry.mjs): read only, everything returned has been signature and hash checked ----------
    if (url.pathname === '/api/registry/list' || url.pathname === '/api/registry/entry') {
      try {
        const o = { state: registryState() };
        if (url.pathname === '/api/registry/list') return json(res, 200, await listRegistry(o));
        const r = await fetchEntry(url.searchParams.get('kind'), url.searchParams.get('id'), o);
        return json(res, 200, { entry: r.entry, tier: r.tier, review: r.lint.review, data: r.data });
      } catch (e) { return json(res, e instanceof RegistryError ? 502 : 500, { error: String(e.message || e) }); }
    }
    // ---------- libraries saved on this computer (helper/libstore.mjs) ----------
    if (url.pathname.startsWith('/api/libstore/')) {
      try {
        if (url.pathname === '/api/libstore/list') return json(res, 200, { libraries: listLibraries(LIBSTORE) });
        if (url.pathname === '/api/libstore/entry') {
          const r = readLibrary(LIBSTORE, url.searchParams.get('id'));
          return r ? json(res, 200, r) : json(res, 404, { error: 'no such saved library' });
        }
        if (url.pathname === '/api/libstore/save' && req.method === 'POST') return json(res, 200, { ok: true, ...saveLibrary(LIBSTORE, JSON.parse(await readBody(req))) });
      } catch (e) { return json(res, 400, { error: String(e.message || e) }); }
    }
    // ---------- updates (helper/update.mjs) ----------
    if (url.pathname === '/api/update/info') {
      const st = DATA ? readSettings(DATA) : { url: DEFAULT_URL, auto: true, last: null };
      return json(res, 200, { kind: KIND, version: VERSION, canApply: canApply(KIND), auto: st.auto, url: st.url, last: st.last });
    }
    if (url.pathname === '/api/update/auto' && req.method === 'POST') {
      if (!DATA) return json(res, 400, { error: 'this copy keeps no settings folder' });
      const on = url.searchParams.get('on') === '1';
      writeSettings(DATA, { auto: on });
      return json(res, 200, { ok: true, auto: on });
    }
    // Where to look: an https address, or a folder on this computer (the build's own dist/installer, a share,
    // a synced folder). Checked before it is saved, so a typo says so now instead of at the next check.
    if (url.pathname === '/api/update/source' && req.method === 'POST') {
      if (!DATA) return json(res, 400, { error: 'this copy keeps no settings folder' });
      const want = (await readBody(req, 4000)).trim();
      const bad = checkSource(want);
      if (bad) return json(res, 400, { error: bad });
      writeSettings(DATA, { url: want, lastCheck: 0, last: null });
      return json(res, 200, { ok: true, url: want });
    }
    if (url.pathname === '/api/update/check' && req.method === 'POST') {
      try { return json(res, 200, await checkForUpdate({ app: ROOT, data: DATA })); }
      catch (e) { return json(res, 502, { error: String(e.message || e) }); }
    }
    // Fetches the new setup, checks it against the manifest's SHA-256, then prints one line for the tray program,
    // which is the only process here that can start the installer and let it outlive the helper it replaces.
    // On a Mac the same line goes to the native shell, which unpacks the zip and swaps the .app (EspLadderApp.swift).
    if (url.pathname === '/api/update/apply' && req.method === 'POST') {
      if (!canApply(KIND)) return json(res, 400, { error: `a ${KIND} copy cannot install an update over itself, see the update window for what to do instead` });
      if (updating) return json(res, 409, { error: 'an update is already running' });
      updating = true;
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      try {
        const info = await checkForUpdate({ app: ROOT, data: DATA });
        if (!info.newer) { res.end(`espLadder ${info.current} is already the newest version.\n[exit code 0]`); return; }
        if (!info.file) throw new Error('that release has no download for this kind of copy');
        const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
        res.write(`espLadder ${info.latest} is available (you have ${info.current || 'an unknown version'}).\n`);
        res.write(`Downloading ${path.basename(new URL(info.file.url).pathname)}${info.file.size ? `, ${mb(info.file.size)}` : ''}\n`);
        let step = 0;
        const got = await downloadFile(info.file, path.join(DATA, 'updates'), (n, total) => {
          const pct = total ? Math.floor((n / total) * 10) : 0;
          if (pct > step) { step = pct; res.write(`  ${pct * 10}%\n`); }
        });
        res.write(`Checksum verified (${mb(got.bytes)}).\n`);
        cleanOldDownloads(path.join(DATA, 'updates'), got.path);
        console.log(`${RUN_LINE} ${got.path}`);
        res.write(KIND === 'mac' ? 'Installing. espLadder closes now and opens again on the new version.\n' : 'Starting the installer. espLadder closes now and opens again on the new version.\n');
        res.write(`If it does not, run this yourself: ${got.path}\n`);
        res.end('\n[exit code 0]');
      } catch (e) {
        res.end(`\n${String(e.message || e)}\n[exit code 1]`);
      } finally { updating = false; }
      return;
    }
    if (url.pathname === '/api/discover') {
      // find espLadder boards: ask every address in this computer's /24 networks for /api/info (plus any ?extra=ip list)
      const found = [];
      const ips = new Set((url.searchParams.get('extra') || '').split(',').map((x) => x.trim()).filter(Boolean));
      for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) {
        if (a.family !== 'IPv4' || a.internal) continue;
        const [p1, p2, p3] = a.address.split('.');
        for (let i = 1; i < 255; i++) ips.add(`${p1}.${p2}.${p3}.${i}`);
      }
      const list = [...ips];
      const ask = (ip) => new Promise((resolve) => {
        const [hh, pp] = ip.split(':');
        const r = http.get({ host: hh, port: pp ? Number(pp) : 80, path: '/api/info', timeout: 700 }, (resp) => {
          let b = ''; resp.on('data', (d) => { b += d; if (b.length > 8000) resp.destroy(); });
          resp.on('end', () => { try { const j = JSON.parse(b); if (j && j.board && j.fw !== undefined) found.push({ ip: hh, ...j }); } catch { /* not ours */ } resolve(); });
          resp.on('error', resolve);
        });
        r.on('timeout', () => { r.destroy(); resolve(); }); r.on('error', resolve);
      });
      let next = 0;
      await Promise.all(Array.from({ length: 64 }, async () => { while (next < list.length) await ask(list[next++]); }));
      found.sort((a, b) => String(a.name || a.ip).localeCompare(String(b.name || b.ip)));
      return json(res, 200, found.map((j) => ({ ip: j.ip, name: j.name || '', fw: j.fw, app: j.app || '', board: j.board, mac: j.mac, run: j.run, hasProgram: j.hasProgram, crc: j.crc, prog: j.prog || '' })));
    }
    if (url.pathname === '/api/ports') {
      return json(res, 200, serialPorts());
    }
    // ---------- serial bridge: the editor's USB download and WiFi-over-USB talk to the board through these ----------
    // open { port, baud } -> { id }; write ?id= (body: base64 bytes); read ?id=&wait=ms -> { data (base64), closed }; close ?id=
    if (url.pathname.startsWith('/api/serial/') && req.method === 'POST') {
      const op = url.pathname.slice('/api/serial/'.length);
      if (op === 'open') {
        let body; try { body = JSON.parse(await readBody(req, 10_000)); } catch { return json(res, 400, { error: 'bad request' }); }
        const r = await serialOpen(String(body.port || ''), Number(body.baud) || 115200);
        return json(res, r.error ? 409 : 200, r);
      }
      const s = serialSessions.get(url.searchParams.get('id') || '');
      if (!s) return json(res, 404, { error: 'no such port session', closed: true });
      s.touched = Date.now();
      if (op === 'write') {
        try { const b = Buffer.from(await readBody(req, 100_000), 'base64'); if (!s.closed) s.child.stdin.write(b); } catch { /* the port went away: the next read says so */ }
        return json(res, 200, { ok: !s.closed });
      }
      if (op === 'read') {
        const wait = Math.min(Math.max(Number(url.searchParams.get('wait')) || 0, 0), 5000);
        if (!s.buf.length && !s.closed && wait) await new Promise((resolve) => { s.waiters.push(resolve); setTimeout(resolve, wait); });
        const data = Buffer.concat(s.buf); s.buf = [];
        return json(res, 200, { data: data.toString('base64'), closed: s.closed && !data.length });
      }
      if (op === 'close') { serialClose(s); return json(res, 200, { ok: true }); }
      return json(res, 404, { error: 'not found' });
    }
    if (url.pathname === '/api/bgbuild') {
      const env = url.searchParams.get('env') || '';
      if (!allowedEnvs().has(env)) return json(res, 400, { error: 'unknown env' });
      if (req.method === 'POST') {
        if (!pio) return json(res, 503, { error: 'PlatformIO not found' });
        if (busy) return json(res, 409, { error: 'A build is already running' });
        const sig = String(url.searchParams.get('sig') || '').slice(0, 80);
        return json(res, 200, bg.start(env, sig));
      }
      if (req.method === 'DELETE') return json(res, 200, { stopped: await bg.stop() });
      return json(res, 200, bg.status(env, url.searchParams.get('log') === '1'));
    }
    if ((url.pathname === '/api/build' || url.pathname === '/api/upload') && req.method === 'POST') {
      const env = url.searchParams.get('env') || '';
      if (!allowedEnvs().has(env)) return json(res, 400, { error: 'unknown env' });
      const args = ['run', '-e', env];
      if (url.pathname === '/api/upload') {
        args.push('-t', 'upload');
        const port = url.searchParams.get('port');
        if (port) {
          if (!/^[A-Za-z0-9_\/.\-:]+$/.test(port)) return json(res, 400, { error: 'bad port' });
          args.push('--upload-port', port);
        }
      }
      return runPio(res, args);
    }
    if (url.pathname === '/api/export/bin' && req.method === 'POST') {
      const env = url.searchParams.get('env') || '';
      if (!allowedEnvs().has(env)) return json(res, 400, { error: 'unknown env' });
      let body; try { body = JSON.parse(await readBody(req, 20_000_000)); } catch { return json(res, 400, { error: 'bad request' }); }
      return exportBin(res, env, body.files || {});
    }
    if (url.pathname === '/api/export/bin/file') {
      const env = url.searchParams.get('env') || '';
      const f = path.join(EXPORT_DIR, `${env}-firmware.bin`);
      if (!allowedEnvs().has(env) || !fs.existsSync(f)) return json(res, 404, { error: 'no binary built yet' });
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="ladder-${env}-firmware.bin"`, 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(f));
    }
    if (url.pathname === '/api/editor/bundle') {   // the editor as one gzipped page, for the board to serve (firmware 0.2.24+)
      try {
        const buf = await boardEditorBundle();
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'Content-Length': buf.length });
        return res.end(buf);
      } catch (e) { return json(res, 500, { error: 'could not build the editor page: ' + (e && e.message || e) }); }
    }
    if (url.pathname === '/api/arduinoota' && req.method === 'POST') {
      const env = url.searchParams.get('env') || '', host = url.searchParams.get('host') || '', pw = url.searchParams.get('pw') || '';
      const port = +(url.searchParams.get('port') || 3232);
      if (!allowedEnvs().has(env)) return json(res, 400, { error: 'unknown env' });
      if (!/^[A-Za-z0-9.\-]{1,100}$/.test(host) || !(port > 0 && port < 65536)) return json(res, 400, { error: 'bad address' });
      const f = path.join(EXPORT_DIR, `${env}-firmware.bin`);
      if (!fs.existsSync(f)) return json(res, 400, { error: 'no binary built yet' });
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      try { await espotaSend({ host, port, password: pw, file: f, onLog: (s) => res.write(s) }); return res.end('\n[exit code 0]'); }
      catch (e) { return res.end(`\n${e.message}\n[exit code 1]`); }
    }
    if (url.pathname.startsWith('/api/libs/') || url.pathname === '/api/board/apply') {
      try {
        if (url.pathname === '/api/board/apply' && req.method === 'POST') {
          applyBoard(JSON.parse(await readBody(req)));
          return json(res, 200, { ok: true });
        }
        if (url.pathname === '/api/libs/apply' && req.method === 'POST') {
          return json(res, 200, { ok: true, ...applyLibs(JSON.parse(await readBody(req))) });
        }
        if (url.pathname === '/api/libs/preview' && req.method === 'POST') {
          return json(res, 200, { ok: true, ...previewLibFiles((JSON.parse(await readBody(req))).files || {}) });
        }
        if (url.pathname === '/api/libs/reveal' && req.method === 'POST') {
          revealLibDir();
          return json(res, 200, { ok: true, libdir: LIBDIR });
        }
      } catch (e) { return json(res, e.conflicts ? 409 : 400, { error: String(e.message || e), ...(e.conflicts ? { conflicts: e.conflicts } : {}) }); }
    }
    return json(res, 404, { error: 'not found' });
  }

  // static files
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.resolve(EDITOR, '.' + rel);
  if (!file.startsWith(EDITOR + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  });
});

server.listen(PORT, HOST, () => {
  console.log(`espLadder editor: http://localhost:${PORT}`);
  console.log(pio ? `PlatformIO: ${pio.version}` : 'PlatformIO not found (editor works, firmware build/flash disabled)');
});
