// Trends tab: scan-exact capture of chosen tags with a trigger, plotted as lanes (BOOL on/off, INT/REAL lines).
// Capture runs on the board (firmware trend_core.h, Online mode) or in the JS VM (Simulate mode, trend.js).
import { TrendCore, TM, TR } from './trend.js';
import { MEMBERS, BOOL_MEMBERS, REAL_MEMBERS, tagLayout, tagSlot, tagByName } from './model.js';
import { fromHex } from './package.js';
import * as dev from './device.js';

const MODES = [['rise', 'Goes true (rising edge)', TM.RISE], ['fall', 'Goes false (falling edge)', TM.FALL], ['change', 'Changes', TM.CHANGE], ['true', 'Is true', TM.TRUE], ['false', 'Is false', TM.FALSE], ['none', 'Start now (no trigger)', TM.NONE]];
const COLORS = ['#4c8dff', '#ffb020', '#3ccf8e', '#ff6b6b', '#b48cff', '#2ec4d6', '#e8c547', '#ff8fb1', '#8bd450', '#c0a080', '#5ee0c0', '#ff9f5a', '#79a6ff', '#d0d0d0', '#f06292', '#9ccc65'];
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function createTrendUI(ctx) {
  const { $, project, mode, dt, toast, fail } = ctx;
  const host = ctx.host || (() => project().deviceHost), hostName = ctx.hostName || (() => project().deviceHost);   // the board picked beside Download: usb:<port> or the WiFi address
  const sim = new TrendCore();
  let data = null;               // last capture: { names, kinds, t (ms vs trigger), v: [Float64Array per channel], trig, every }
  let view = { t0: 0, t1: 1 };   // visible time range (ms)
  let curA = null, curB = null;  // cursor times (ms)
  let polling = null, status = '', armed = false;
  let running = false, follow = true;   // running trend: recording, and whether the view sticks to the newest samples

  // a poll starts only when the one before has its answer, so a slow USB adapter gets fewer reads, not a growing queue
  const once = (f) => { let busy = false; return async () => { if (busy) return; busy = true; try { await f(); } finally { busy = false; } }; };

  const cfg = () => {
    const p = project();
    if (!p.trend) p.trend = { chs: [], every: 1, pre: 100, post: 400, trig: '', mode: 'rise' };
    if (!p.trend.kind) p.trend.kind = 'run';      // 'run' = running trend, 'trig' = one-shot triggered capture
    if (!p.trend.cap) p.trend.cap = 300;          // samples the board holds between reads
    if (!p.trend.keep) p.trend.keep = 50000;      // samples kept here
    return p.trend;
  };

  // every trendable reference: tags, plus members of timers and counters
  function refs() {
    const out = [];
    for (const t of project().tags) {
      const ty = t.type || 'BOOL', lay = tagLayout(t);
      out.push({ ref: t.name, kind: ty === 'BOOL' ? 'bool' : ty === 'REAL' ? 'real' : ty === 'INT' ? 'int' : 'struct' });
      if (MEMBERS[lay]) for (const m of Object.keys(MEMBERS[lay])) out.push({ ref: `${t.name}.${m}`, kind: (BOOL_MEMBERS[lay] || []).includes(m) ? 'bool' : (REAL_MEMBERS[lay] || []).includes(m) ? 'real' : 'int', sub: true });
    }
    return out.filter((r) => r.kind !== 'struct');
  }
  const kindOf = (ref) => (refs().find((r) => r.ref === ref) || {}).kind || 'int';

  function render() {
    const el = $('#tab-trend');
    if (!el) return;
    const c = cfg(), all = refs(), m = mode();
    const can = m === 'sim' || m === 'live';
    const run = c.kind === 'run';
    const chips = c.chs.map((ref, i) => `<div class="trchip"><span class="sw" style="background:${COLORS[i % COLORS.length]}"></span><b>${esc(ref)}</b><small>${esc(kindOf(ref))}</small><button class="rm" data-rm="${esc(ref)}" title="Stop recording ${esc(ref)}">×</button></div>`).join('');
    el.innerHTML = `<div class="trendwrap">
      <div class="trendside">
        <div class="card"><h3>Capture</h3>
          <div class="fg"><label for="trKind">Kind</label><select id="trKind">
            <option value="run" ${run ? 'selected' : ''}>Running trend</option>
            <option value="trig" ${run ? '' : 'selected'}>Triggered capture</option></select>
            <label for="trEvery">Sample every</label><span class="inl"><input id="trEvery" type="number" min="1" value="${c.every}"> scans</span>
            ${run ? `<label for="trKeep">Keep the last</label><span class="inl"><input id="trKeep" type="number" min="100" max="500000" step="1000" value="${c.keep}"> samples</span>`
              : `<label for="trPre">Samples before</label><input id="trPre" type="number" min="0" value="${c.pre}">
            <label for="trPost">Samples after</label><input id="trPost" type="number" min="1" value="${c.post}">`}</div>
          ${run ? '' : `<details class="trtrig" ${c.trig ? 'open' : ''}><summary class="muted small">Trigger${c.trig ? `: ${esc(c.trig)}` : ' (start now)'}</summary>
            <div class="fg"><label for="trTag">Trigger tag</label><select id="trTag"><option value="">(none)</option>${all.map((r) => `<option ${r.ref === c.trig ? 'selected' : ''}>${esc(r.ref)}</option>`).join('')}</select>
            <label for="trMode">Trigger when</label><select id="trMode">${MODES.map(([k, n]) => `<option value="${k}" ${k === c.mode ? 'selected' : ''}>${n}</option>`).join('')}</select></div></details>`}
          <div class="btngrid"><button class="primary" id="trArm" ${can ? '' : 'disabled'}>${run ? (running ? 'Running...' : 'Start') : 'Arm'}</button><button id="trStop" ${can ? '' : 'disabled'}>Stop</button><button id="trCsv" ${data ? '' : 'disabled'}>Export CSV</button></div>
          <p class="muted small" id="trStatus">${esc(can ? status : 'Switch to Simulate or Online mode to capture.')}</p>
          <p class="muted small">${run
            ? `The board records into a buffer (${bufferFor(c, c.chs.length)} samples, about ${bufferSecs(c, c.chs.length)} seconds at this rate) and this page reads what is new every few hundred milliseconds and keeps it, so the trend scrolls on for as long as you leave it running. The buffer is sized from the sample rate, so sampling every scan gets the same slack in seconds as sampling every tenth. Nothing is missed between reads unless the page is away longer than that, and it says so if that happens.`
            : 'The board records the tags every scan (or every Nth) into memory, so nothing is missed between WiFi polls. When the trigger fires it keeps the samples after it, then sends the capture here. Samples before + after + 1 times (channels + 1) must stay under 24000.'}</p></div>
        <div class="card"><h3>Tags to record <small class="muted">(${c.chs.length}/16)</small></h3>
          ${c.chs.length ? `<div class="trchips">${chips}</div>` : '<p class="muted small">Nothing chosen yet. Add the tags you want on the chart.</p>'}
          <button class="addrow" data-act="trAdd" ${c.chs.length >= 16 ? 'disabled' : ''}>+ Add tag...</button></div>
      </div>
      <div class="trendmain"><div class="trbar"><span class="muted small" id="trInfo"></span><span class="spacer"></span>${running ? '<label class="autowrap"><input type="checkbox" id="trFollow" ' + (follow ? 'checked' : '') + '> follow</label>' : ''}<button class="mini" id="trFit">Fit</button></div>
        <canvas id="trCanvas"></canvas><p class="muted small">Wheel zooms, drag pans. Click sets cursor A, Shift+click sets cursor B (the difference is shown). Double-click fits.${running ? ' Panning or zooming turns off follow.' : ''}</p></div></div>`;
    draw();
  }

  // Searchable picker, the same shape as Add a library: a flat checkbox list of every tag does not
  // scale past a handful, and timer and counter members made it longer still.
  function openTagPicker() {
    const m = $('#fwModal');
    const all = refs();
    const draw = (q) => {
      const c = cfg(), k = (q || '').trim().toLowerCase();
      const list = all.filter((r) => !k || `${r.ref} ${r.kind}`.toLowerCase().includes(k));
      const full = c.chs.length >= 16;
      $('#tpRows').innerHTML = list.length ? list.map((r) => {
        const on = c.chs.includes(r.ref);
        return `<tr><td><b>${esc(r.ref)}</b>${r.sub ? ' <small class="muted">member</small>' : ''}</td><td class="small muted">${esc(r.kind)}</td><td>${
          on ? '<button data-tp="-' + esc(r.ref) + '">Remove</button>'
             : `<button class="primary" data-tp="+${esc(r.ref)}" ${full ? 'disabled' : ''}>Add</button>`}</td></tr>`;
      }).join('') : '<tr><td colspan="3" class="muted small">Nothing matches that.</td></tr>';
      $('#tpCount').textContent = `${c.chs.length} of 16 chosen${full ? ', that is the limit' : ''}`;
    };
    m.innerHTML = `<div class="dlbox" style="max-width:620px;width:92vw"><h3>Add tags to record</h3>
      <div class="row"><input id="tpSearch" placeholder="Search tags" spellcheck="false" autocomplete="off" style="width:100%"></div>
      <p class="muted small" id="tpCount"></p>
      <div style="max-height:52vh;overflow:auto"><table class="libtab" style="width:100%"><tr><th>Tag</th><th>Type</th><th></th></tr><tbody id="tpRows"></tbody></table></div>
      <div class="row"><button id="tpClose" class="primary">Done</button></div></div>`;
    m.classList.remove('hidden');
    draw('');
    const close = () => { m.classList.add('hidden'); m.innerHTML = ''; m.onmousedown = null; m.onclick = null; document.removeEventListener('keydown', key, true); render(); };
    const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); } };
    document.addEventListener('keydown', key, true);
    m.onmousedown = (e) => { if (e.target === m) close(); };
    $('#tpClose').onclick = close;
    $('#tpSearch').addEventListener('input', (e) => draw(e.target.value));
    $('#tpSearch').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#tpRows button.primary[data-tp]:not([disabled])')?.click(); } });  // Enter adds the first match
    m.onclick = (e) => {
      const b = e.target.closest('[data-tp]');
      if (!b) return;
      const c = cfg(), ref = b.dataset.tp.slice(1);
      if (b.dataset.tp[0] === '+') { if (c.chs.length >= 16) return toast('Up to 16 tags'); c.chs.push(ref); }
      else c.chs = c.chs.filter((x) => x !== ref);
      ctx.persist();
      draw($('#tpSearch').value);
    };
    $('#tpSearch').focus();
  }

  function setStatus(s) { status = s; const e = $('#trStatus'); if (e) e.textContent = s; }

  // ---- running trend: the board holds a small ring, this keeps the long history ----
  // cursor = the next sample number wanted from the board. tLast/tAcc turn the board's microsecond
  // clock (which wraps about every 71 minutes) into milliseconds that only ever go up.
  let cursor = 0, tLast = null, tAcc = 0, lost = 0, fails = 0, stopped = '';
  const RUN_SPAN = 10000;   // milliseconds shown by default while a running trend follows the newest samples
  // How many samples the board should hold between reads. A flat 300 was a minute of slack at every tenth
  // scan and only six seconds at every scan, which is why the fast setting fell over first. Size it by time
  // instead, about 30 seconds, kept inside what the firmware will allocate (24000 words, cap at most 20000).
  function bufferFor(c, nch) {
    const ms = Math.max(1, (project().scanMs || 10) * Math.max(1, c.every | 0));
    const room = Math.floor(24000 / (1 + Math.max(1, nch)));
    return Math.max(300, Math.min(Math.ceil(30000 / ms), room, 20000));
  }
  const bufferSecs = (c, nch) => Math.round(bufferFor(c, nch) * Math.max(1, (project().scanMs || 10) * Math.max(1, c.every | 0)) / 1000);

  function runReset(names) {
    const kinds = names.map(kindOf);
    data = { names, kinds, every: cfg().every, scanMs: 0, trig: -1, t: [], v: names.map(() => []) };
    cursor = 0; tLast = null; tAcc = 0; lost = 0; fails = 0; stopped = '';
    view = { t0: 0, t1: RUN_SPAN };   // follow keeps this width, so it starts at a readable 10 seconds
    curA = null; curB = null;
  }
  // Adds rows [[timeUs, v0, v1...]] to the series and drops the oldest when it is over the limit.
  function runAppend(rows) {
    if (!data || !rows.length) return;
    const f32 = new Float32Array(1), i32 = new Int32Array(f32.buffer);
    for (const r of rows) {
      const us = r[0] | 0;
      if (tLast === null) tAcc = 0; else tAcc += (us - tLast) | 0;   // int32 difference, so a wrap is still right
      tLast = us;
      data.t.push(tAcc / 1000);
      for (let ci = 0; ci < data.names.length; ci++) {
        const w = r[1 + ci] | 0;
        data.v[ci].push(data.kinds[ci] === 'real' ? (i32[0] = w, f32[0]) : data.kinds[ci] === 'bool' ? (w ? 1 : 0) : w);
      }
    }
    // trim in chunks, so a 50k array is not shifted on every read
    const keep = cfg().keep, over = data.t.length - keep;
    if (over > Math.max(500, keep * 0.02)) { data.t.splice(0, over); for (const v of data.v) v.splice(0, over); }
    if (follow) {
      const span = Math.max(view.t1 - view.t0, 1), end = data.t[data.t.length - 1];
      view = { t0: end - span, t1: end };
    }
  }
  function runStatus() {
    const n = data ? data.t.length : 0;
    const secs = n > 1 ? (data.t[n - 1] - data.t[0]) / 1000 : 0;
    // A stopped run used to read exactly like a healthy one, so it looked as if it had simply finished.
    const span = secs < 90 ? secs.toFixed(1) + ' s' : (secs / 60).toFixed(1) + ' min';
    const lead = stopped ? `Stopped, ${stopped}`
      : fails ? `Running, ${fails} failed read${fails === 1 ? '' : 's'} in a row, still trying`
      : 'Running';
    setStatus(`${lead}: ${n} samples over ${span}`
      + (lost ? `. Lost ${lost} sample${lost === 1 ? '' : 's'} while this page was busy, raise Sample every or record fewer tags.` : '.'));
  }

  async function arm() {
    const c = cfg();
    if (!c.chs.length) return setStatus('Pick at least one tag to record.');
    const p = project();
    const slots = c.chs.map((r) => tagSlot(p, r));
    if (slots.some((s) => s < 0)) return setStatus('A chosen tag no longer exists.');
    const live = mode() !== 'sim';
    clearInterval(polling);
    if (c.kind === 'run') {
      c.cap = bufferFor(c, slots.length);   // sized by sample rate, so fast and slow get the same slack in seconds
      runReset(c.chs.slice());
      running = true; armed = false; follow = true;
      if (!live) { sim.armRun(slots, c.every, c.cap); polling = setInterval(runPollSim, 200); }
      else {
        try {
          const r = await dev.trendStart(host(), { every: c.every, cap: c.cap, run: true, slots });
          if (!r.ok) { running = false; return setStatus('Board refused: ' + (r.err || '')); }
        } catch { running = false; return fail(`Could not reach ${hostName()}, or the firmware is older and has no running trend. Update the firmware.`); }
        polling = setInterval(once(runPollLive), 350);
      }
      runStatus(); render();
      return;
    }
    if ((c.pre + 1 + c.post) * (1 + slots.length) > 24000) return setStatus('Too many samples for the board memory (limit 24000 words).');
    const trigSlot = c.trig ? tagSlot(p, c.trig) : -1, tm = MODES.find((x) => x[0] === c.mode)[2];
    data = null; armed = true; running = false; draw();
    if (!live) {
      sim.arm(slots, c.every, c.pre, c.post, trigSlot, c.trig ? tm : TM.NONE);
      setStatus(c.trig ? 'Armed, waiting for the trigger...' : 'Recording...');
      polling = setInterval(simPoll, 150);
    } else {
      try {
        const r = await dev.trendStart(host(), { every: c.every, pre: c.pre, post: c.post, slots, trig: c.trig ? { slot: trigSlot, mode: c.mode } : null });
        if (!r.ok) return setStatus('Board refused: ' + (r.err || ''));
      } catch { return fail(`Could not reach ${hostName()}, or the firmware is older and has no trend support. Update the firmware.`); }
      setStatus(c.trig ? 'Armed on the board, waiting for the trigger...' : 'Recording on the board...');
      polling = setInterval(once(livePoll), 350);
    }
  }
  function runPollSim() {
    const got = sim.rowsFrom(cursor);
    if (got.first > cursor && cursor) lost += got.first - cursor;
    cursor = Math.max(cursor, got.first) + got.rows.length;
    runAppend(got.rows);
    runStatus(); draw();
  }
  async function runPollLive() {
    try {
      const r = await dev.trendGet(host(), cursor);
      if (r.first > cursor && cursor) lost += r.first - cursor;
      const rows = [];
      if (r.n) {
        const w = new Int32Array(fromHex(r.data).buffer.slice(0), 0, r.n * (1 + r.nch));
        for (let i = 0; i < r.n; i++) rows.push(Array.from(w.subarray(i * (1 + r.nch), (i + 1) * (1 + r.nch))));
      }
      cursor = (r.from || 0) + r.n;
      fails = 0;
      runAppend(rows);
      // The board answering normally is not the same as the board still recording. If it restarts, or
      // something else stops the capture, every read from here on is simply empty and the page used to sit
      // at "Running" for ever with nothing arriving, which reads exactly like a finished capture.
      if (r.state !== undefined && r.state !== TR.RUN) {
        clearInterval(polling); running = false;
        stopped = 'the board is no longer recording (it restarted, or the capture was stopped there)';
      }
      runStatus(); draw();
    } catch {
      // One dropped read over WiFi is normal on a board that is also doing its real job, so keep trying.
      // Before this, a single failure ended the recording and the status still read like a finished run.
      if (++fails < 8) { runStatus(); return; }
      clearInterval(polling); running = false;
      stopped = 'the board stopped answering (8 failed reads in a row)';
      runStatus(); render();
    }
  }

  function finish(names, rows, trig, every, scanMs) {
    // rows: [[timeUs, v0, v1...]]; time zero is the trigger sample (or the first sample if none)
    const base = rows.length ? rows[Math.max(trig, 0)][0] : 0;
    const f32 = new Float32Array(1), i32 = new Int32Array(f32.buffer);
    const kinds = names.map(kindOf);
    data = { names, kinds, every, scanMs, trig, t: rows.map((r) => ((r[0] - base) | 0) / 1000), v: names.map((_, ci) => Float64Array.from(rows, (r) => { const w = r[1 + ci] | 0; if (kinds[ci] === 'real') { i32[0] = w; return f32[0]; } return kinds[ci] === 'bool' ? (w ? 1 : 0) : w; })) };
    armed = false;
    const span = data.t.length > 1 ? data.t[data.t.length - 1] - data.t[0] : 1;
    view = { t0: data.t[0], t1: data.t[0] + span };
    curA = trig >= 0 ? 0 : null; curB = null;
    setStatus(`Captured ${rows.length} samples over ${span.toFixed(1)} ms${trig >= 0 ? ', trigger at 0' : ''}.`);
    render();
  }
  function simPoll() {
    if (sim.state === TR.DONE) { clearInterval(polling); finish(cfg().chs.slice(), sim.samples(), sim.trigPos(), sim.every, 0); }
    else setStatus((sim.state === TR.TRIG ? 'Triggered, recording... ' : 'Armed, waiting for the trigger... ') + `(${sim.count()} samples)`);
  }
  async function livePoll() {
    try {
      const r = await dev.trendGet(host());
      if (r.state === TR.DONE) {
        clearInterval(polling);
        const w = new Int32Array(fromHex(r.data).buffer.slice(0), 0, r.n * (1 + r.nch)), rows = [];
        for (let i = 0; i < r.n; i++) rows.push(Array.from(w.subarray(i * (1 + r.nch), (i + 1) * (1 + r.nch))));
        finish(cfg().chs.slice(), rows, r.trig, r.every, r.scanMs);
      } else setStatus((r.state === TR.TRIG ? 'Triggered, recording... ' : 'Armed on the board, waiting for the trigger... ') + `(${r.got} samples)`);
    } catch { clearInterval(polling); setStatus('Lost the connection to the board.'); }
  }
  async function stop() {
    clearInterval(polling);
    if (running) {
      running = false;
      stopped = 'you pressed Stop';
      if (mode() === 'sim') sim.stop();
      else { try { await dev.trendStop(host()); } catch { /* it stops recording here either way */ } }
      runStatus(); render();
      return;
    }
    if (mode() === 'sim') { sim.stop(); simPoll(); if (sim.state === TR.DONE) return; }
    else { try { await dev.trendStop(host()); await livePoll(); } catch { setStatus('Could not stop (no connection).'); } }
  }

  // ---- drawing ----
  const LANE_B = 34, LANE_A = 84, LEFT = 190, TOP = 8, AXIS = 22;
  const AXIS_X = LEFT - 8;   // right edge of the Y axis numbers, just left of the plot
  // A bit reads 0 and 1; a number reads its lowest and highest in view, plus the middle when the lane is tall enough.
  function axisTicks(ci, lo, hi) {
    if (data.kinds[ci] === 'bool') return [1, 0];
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi === lo) return [hi];
    return LANE_A >= 60 ? [hi, (hi + lo) / 2, lo] : [hi, lo];
  }
  // Short enough to read at 12px: whole numbers plain, otherwise a couple of decimals.
  function fmtAxis(x) {
    if (!Number.isFinite(x)) return '';
    const a = Math.abs(x);
    if (Number.isInteger(x)) return String(x);
    if (a >= 1000) return x.toFixed(0);
    if (a >= 10) return x.toFixed(1);
    if (a >= 0.01) return x.toFixed(2);
    return x.toExponential(1);
  }
  // Trim a label with an ellipsis so it cannot run into the axis numbers.
  function fitText(g, t, max) {
    let s2 = String(t);
    if (g.measureText(s2).width <= max) return s2;
    while (s2.length > 1 && g.measureText(s2 + '…').width > max) s2 = s2.slice(0, -1);
    return s2 + '…';
  }
  function laneLayout() { let y = TOP; return data.names.map((_, i) => { const h = data.kinds[i] === 'bool' ? LANE_B : LANE_A, r = { y, h }; y += h; return r; }); }
  function css(n, d) { return getComputedStyle(document.documentElement).getPropertyValue(n).trim() || d; }
  function draw() {
    const cv = $('#trCanvas');
    if (!cv) return;
    const info = $('#trInfo');
    const H = data ? laneLayout().reduce((a, l) => a + l.h, 0) + TOP + AXIS : 140;
    const W = Math.max(cv.parentElement.clientWidth - 4, 260), dpr = window.devicePixelRatio || 1;
    cv.style.width = W + 'px'; cv.style.height = H + 'px'; cv.width = W * dpr; cv.height = H * dpr;
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const ink = css('--ink', '#ddd'), line = css('--line', '#444'), muted = css('--muted', '#999');
    g.clearRect(0, 0, W, H); g.font = '12px system-ui, sans-serif';
    if (!data) { g.fillStyle = muted; g.fillText(armed ? 'Waiting for a capture...' : cfg().kind === 'run' ? 'Nothing recorded yet. Pick tags and press Start.' : 'No capture yet. Pick tags, set a trigger and press Arm.', 12, 28); if (info) info.textContent = ''; return; }
    const lanes = laneLayout(), pw = W - LEFT - 8;
    const X = (t) => LEFT + ((t - view.t0) / (view.t1 - view.t0 || 1)) * pw;
    g.save(); g.beginPath(); g.rect(LEFT, 0, pw, H); g.clip();
    // grid and axis
    const span = view.t1 - view.t0, raw = span / 8, mag = Math.pow(10, Math.floor(Math.log10(raw || 1))), stepT = [1, 2, 5, 10].map((k) => k * mag).find((s) => s >= raw) || mag * 10;
    g.strokeStyle = line; g.fillStyle = muted; g.lineWidth = 1;
    const secs = span > 4000;  // a long running trend reads better in seconds
    for (let t = Math.ceil(view.t0 / stepT) * stepT; t <= view.t1; t += stepT) { const x = Math.round(X(t)) + .5; g.beginPath(); g.moveTo(x, TOP); g.lineTo(x, H - AXIS); g.stroke(); g.fillText(secs ? `${+(t / 1000).toFixed(2)} s` : `${+t.toFixed(3)} ms`, x + 3, H - 7); }
    // lanes
    const scale = [];   // per channel { lo, hi, Y }, used again by the axis labels below
    data.names.forEach((n, ci) => {
      const L = lanes[ci], col = COLORS[ci % COLORS.length], v = data.v[ci], tt = data.t;
      g.strokeStyle = line; g.beginPath(); g.moveTo(LEFT, L.y + L.h + .5); g.lineTo(W, L.y + L.h + .5); g.stroke();
      let lo = 0, hi = 1, dlo = 0, dhi = 1;
      if (data.kinds[ci] !== 'bool') {
        lo = Infinity; hi = -Infinity;
        for (const x of v) { if (x < lo) lo = x; if (x > hi) hi = x; }
        if (lo === hi) { lo -= 1; hi += 1; }
        dlo = lo; dhi = hi;                       // what the signal really reached, for the axis labels
        const pad = (hi - lo) * .1; lo -= pad; hi += pad;   // padding keeps the trace off the lane edges
      }
      const Y = (x) => data.kinds[ci] === 'bool' ? L.y + L.h - 6 - x * (L.h - 12) : L.y + L.h - 4 - ((x - lo) / (hi - lo)) * (L.h - 8);
      scale[ci] = { lo: dlo, hi: dhi, Y };
      // a dashed line at each value the axis labels, so you can read a level across the whole lane
      g.save(); g.strokeStyle = line; g.setLineDash([2, 3]);
      for (const val of axisTicks(ci, lo, hi)) { const y = Math.round(Y(val)) + .5; g.beginPath(); g.moveTo(LEFT, y); g.lineTo(W, y); g.stroke(); }
      g.restore();
      g.strokeStyle = col; g.lineWidth = 1.6; g.beginPath();
      for (let i = 0; i < tt.length; i++) {
        const x = X(tt[i]), y = Y(v[i]);
        if (i === 0) g.moveTo(x, y); else { g.lineTo(x, Y(v[i - 1])); g.lineTo(x, y); }   // stepped: values hold until the next scan
      }
      if (tt.length) g.lineTo(X(tt[tt.length - 1] + (tt.length > 1 ? tt[tt.length - 1] - tt[tt.length - 2] : 1)), Y(v[v.length - 1]));
      g.stroke(); g.lineWidth = 1;
    });
    // cursors
    const cur = (t, col, lbl) => { if (t == null) return; const x = Math.round(X(t)) + .5; g.strokeStyle = col; g.beginPath(); g.moveTo(x, TOP); g.lineTo(x, H - AXIS); g.stroke(); g.fillStyle = col; g.fillText(lbl, x + 3, TOP + 10); };
    cur(curA, '#ff6b6b', 'A'); cur(curB, '#3ccf8e', 'B');
    g.restore();
    // labels with values at cursor A
    data.names.forEach((n, ci) => {
      const L = lanes[ci];
      g.fillStyle = COLORS[ci % COLORS.length]; g.fillRect(6, L.y + 6, 4, 12);
      g.fillStyle = ink; g.fillText(fitText(g, n, AXIS_X - 10 - 16), 16, L.y + 16);
      // Y axis: the value at each gridline, right aligned against the plot
      g.fillStyle = muted; g.textAlign = 'right';
      for (const val of axisTicks(ci, scale[ci].lo, scale[ci].hi)) g.fillText(fmtAxis(val), AXIS_X, scale[ci].Y(val) + 3);
      g.textAlign = 'left';
      const at = (t) => { if (t == null) return ''; let k = 0; for (let i = 0; i < data.t.length; i++) { if (data.t[i] <= t) k = i; else break; } const x = data.v[ci][k]; return data.kinds[ci] === 'real' ? x.toFixed(3) : String(x); };
      g.fillStyle = muted; g.fillText([curA != null ? 'A ' + at(curA) : '', curB != null ? 'B ' + at(curB) : ''].filter(Boolean).join('   '), 16, L.y + 31);
    });
    if (info) info.textContent = (running ? 'recording, ' : '') + `${data.t.length} samples, every ${data.every} scan${data.every > 1 ? 's' : ''}` + (curA != null && curB != null ? `   |   B - A = ${(curB - curA).toFixed(3)} ms` : '');
    cv._geom = { X, LEFT, pw };
  }

  function csv() {
    if (!data) return;
    const lines = ['time_ms,' + data.names.join(',')];
    data.t.forEach((t, i) => lines.push(t + ',' + data.v.map((v) => v[i]).join(',')));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' })); a.download = `trend-${project().name || 'capture'}.csv`; a.click();
    toast('Saved CSV');
  }

  function init() {
    const el = $('#tab-trend');
    el.addEventListener('change', (e) => {
      const c = cfg(), t = e.target;
      if (t.id === 'trKind') { c.kind = t.value; ctx.persist(); return render(); }
      else if (t.id === 'trKeep') c.keep = Math.min(500000, Math.max(100, +t.value | 0));
      else if (t.id === 'trFollow') { follow = t.checked; return; }
      else if (t.id === 'trEvery') c.every = Math.max(1, +t.value | 0);
      else if (t.id === 'trPre') c.pre = Math.max(0, +t.value | 0);
      else if (t.id === 'trPost') c.post = Math.max(1, +t.value | 0);
      else if (t.id === 'trTag') c.trig = t.value;
      else if (t.id === 'trMode') c.mode = t.value;
      ctx.persist();
    });
    el.addEventListener('click', (e) => {
      const id = e.target.id;
      const rm = e.target.closest('[data-rm]');
      if (rm) { const c2 = cfg(); c2.chs = c2.chs.filter((x) => x !== rm.dataset.rm); ctx.persist(); return render(); }
      if (e.target.closest('[data-act="trAdd"]')) return openTagPicker();
      if (id === 'trArm') arm(); else if (id === 'trStop') stop(); else if (id === 'trCsv') csv();
      else if (id === 'trFit' && data) { view = { t0: data.t[0], t1: data.t[data.t.length - 1] || 1 }; if (running) { follow = true; render(); } else draw(); }
    });
    const cvAt = (e) => { const cv = $('#trCanvas'), r = cv.getBoundingClientRect(), g = cv._geom; if (!g) return null; const px = e.clientX - r.left; return { px, t: view.t0 + ((px - g.LEFT) / g.pw) * (view.t1 - view.t0), g }; };
    el.addEventListener('wheel', (e) => {
      if (!data || e.target.id !== 'trCanvas') return;
      e.preventDefault();
      const p = cvAt(e); if (!p) return;
      const k = e.deltaY < 0 ? 0.8 : 1.25;
      if (running && follow) { follow = false; render(); }
      view = { t0: p.t - (p.t - view.t0) * k, t1: p.t + (view.t1 - p.t) * k }; draw();
    }, { passive: false });
    let drag = null;
    el.addEventListener('pointerdown', (e) => { if (e.target.id !== 'trCanvas' || !data) return; const p = cvAt(e); if (p) { drag = { x: e.clientX, v: { ...view }, moved: false, p }; e.target.setPointerCapture(e.pointerId); } });
    el.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x; if (Math.abs(dx) > 3) drag.moved = true;
      if (drag.moved) { if (running && follow) { follow = false; render(); } const dtm = -(dx / drag.p.g.pw) * (drag.v.t1 - drag.v.t0); view = { t0: drag.v.t0 + dtm, t1: drag.v.t1 + dtm }; draw(); }
    });
    el.addEventListener('pointerup', (e) => {
      if (!drag) return;
      if (!drag.moved) { const p = cvAt(e); if (p && p.px > p.g.LEFT) { if (e.shiftKey) curB = p.t; else curA = p.t; draw(); } }
      drag = null;
    });
    el.addEventListener('dblclick', (e) => { if (e.target.id === 'trCanvas' && data) { view = { t0: data.t[0], t1: data.t[data.t.length - 1] || 1 }; draw(); } });
    window.addEventListener('resize', () => { if ($('#tab-trend') && !$('#tab-trend').classList.contains('hidden')) draw(); });
  }

  // called by the simulate loop after each scan (nowUs per scan)
  function simSample(nowUs) { if (sim.state === TR.ARMED || sim.state === TR.TRIG || sim.state === TR.RUN) sim.sample(dt, nowUs); }
  function reset() { clearInterval(polling); armed = false; running = false; if (sim.state === TR.ARMED || sim.state === TR.TRIG || sim.state === TR.RUN) sim.state = TR.IDLE; }
  return { render, init, simSample, reset };
}
