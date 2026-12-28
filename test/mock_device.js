// Mock ESP32 runtime for testing the editor without hardware.
// Usage: node test/mock_device.js [port]   then set Device address to localhost:<port> (default 9092)
// Implements the same HTTP API as firmware/src/main.cpp, running the JS VM.
import http from 'node:http';
import { parsePackage, fromHex, toHex, crc32 } from '../editor/js/package.js';
import { scan, createRuntime, initTable, applyForces } from '../editor/js/vm.js';
import { TrendCore, TM, TR } from '../editor/js/trend.js';
import { checkNet } from '../editor/js/netcfg.js';
import { spCheck, SP_DEF_GROUP, SP_DEF_NTP } from '../editor/js/sparkplug.js';

const PORT = +(process.argv[2] || 9092);
const dt = new Int32Array(1024);
let prog = null, rt = null, crc = 0, running = false, scans = 0, progName = "";
let otaPass = '', otaLast = null;
let wifiSent = {};
let apCfg = { mode: 0, ssid: '', pass: '', ip: '', host: '', fixed: false, fip: '', fgw: '', fmask: '', fdns: '' }, apLast = '';
let noBin = false;   // test hook: refuse /api/programbin the way a board with a fragmented heap does
let edBlob = null;  // the gzipped editor page a 0.2.24+ board serves at / (opaque bytes)
let projBlob = null, projCap = 300000;  // the project copy a 0.2.20+ board keeps (opaque bytes); projCap is a test hook for 'does not fit'
const verGE = (a, b) => { const p = (v) => String(v).split('.').map(Number); const x = p(a), y = p(b); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return true; };
let mockFw = '0.2.0';  // test hook: what /api/info reports, so a version gated feature can be tried both ways
let forces = [], forcesOn = true;  // forces: see editor/js/force.js, applied the same way the firmware does
let mqttCfg = { enabled: false, host: '', port: 1883, user: '', pass: '', base: '', retain: false, interval: 60, announce: false, atopic: '', aretain: true, sp: false, spgroup: '', spnode: '', spdevice: '', plain: true, spntp: SP_DEF_NTP }, mqttMap = '', mqttTpl = '';
let mockWifi = true, mockMqttErr = null;  // test hooks: simulate the board having no WiFi yet, or a failed broker connect (PubSubClient state() code)
export const log = [];
const inputs = () => prog?.inputs.map((i) => i.bit) ?? [];

const trend = new TrendCore();
const liveForces = () => (forcesOn ? forces : []);
// Device tags arrive as inputs with source 2 and the source id as the number. The real board fills every source; this fills only
// source 13 (library core busy) so the editor has a moving number to show, and leaves the rest at 0 as before.
function devTags() {
  for (const i of prog?.inputs ?? []) {
    if (i.source === 2 && i.number === 13) dt[i.bit] = 20 + (Math.floor(Date.now() / 1000) % 40);
  }
}
setInterval(() => {
  if (running && prog) {
    applyForces(dt, liveForces());   // forced inputs reach the program
    devTags();
    scan(prog, dt, rt, 10);
    applyForces(dt, liveForces());   // forced outputs reach the pins
    scans++;
    trend.sample(dt, Number(process.hrtime.bigint() / 1000n) >>> 0);
  }
}, 10);
const forceTextOut = () => `on ${forcesOn ? 1 : 0}\n` + forces.map((f) => `f ${f.slot} ${f.value}\n`).join('');
function parseForceText(body) {
  const nf = [];
  let on = true;
  for (const raw of String(body).split('\n')) {
    const ln = raw.trim();
    if (!ln || ln[0] === '#') continue;
    let m;
    if ((m = ln.match(/^on (\d+)$/))) { on = +m[1] !== 0; continue; }
    if (!(m = ln.match(/^f (\d+) (-?\d+)$/))) return false;
    const slot = +m[1];
    if (slot < 0 || slot >= dt.length || nf.length >= 64) return false;
    nf.push({ slot, value: +m[2] | 0 });
  }
  forces = nf; forcesOn = on;
  applyForces(dt, liveForces());
  return true;
}

const send = (res, code, obj) => {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Private-Network': 'true' });
  res.end(JSON.stringify(obj));
};
http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  let body = '';
  const chunks = [];
  req.on('data', (d) => { chunks.push(d); body += d.toString('latin1'); });
  req.on('end', () => {
    if (url.pathname === '/api/trend') {
      if (req.method === 'POST') {
        const lines = body.split('\n').map((x) => x.trim()), slots = [];
        let every = 1, pre = 0, post = 100, ts = -1, tm = TM.NONE, runReq = false, runCap = 300;
        for (const l of lines) {
          if (l === 'stop') { trend.stop(); return send(res, 200, { ok: true }); }
          let m;
          if ((m = l.match(/^every (\d+)/))) every = +m[1];
          else if ((m = l.match(/^pre (\d+)/))) pre = +m[1];
          else if ((m = l.match(/^post (\d+)/))) post = +m[1];
          else if ((m = l.match(/^run (\d+)/))) runReq = +m[1] !== 0;
          else if ((m = l.match(/^cap (\d+)/))) runCap = +m[1];
          else if ((m = l.match(/^ch (\d+)/))) slots.push(+m[1]);
          else if ((m = l.match(/^trig (\d+) (\w+)/))) { ts = +m[1]; tm = { rise: TM.RISE, fall: TM.FALL, change: TM.CHANGE, true: TM.TRUE, false: TM.FALSE }[m[2]] ?? TM.NONE; }
        }
        if (!slots.length) return send(res, 400, { ok: false, err: 'no channels' });
        if (runReq && (runCap < 10 || runCap > 20000)) return send(res, 400, { ok: false, err: 'bad cap' });
        const words = runReq ? runCap * (1 + slots.length) : (pre + 1 + post) * (1 + slots.length);
        if (words > 24000) return send(res, 400, { ok: false, err: 'too many samples (max 24000 words)' });
        if (runReq) trend.armRun(slots, every, runCap); else trend.arm(slots, every, pre, post, ts, tm);
        return send(res, 200, { ok: true, cap: trend.cap });
      }
      // A running trend is read with a cursor: ?from=<next sample wanted>, answer carries first/from/written.
      const running = !!trend.freeRun, done = trend.state === TR.DONE;
      const fromArg = url.searchParams.get('from');
      let rows = [], first = 0, from = 0;
      if (running && fromArg !== null) {
        const got = trend.rowsFrom(+fromArg || 0);
        first = got.first; from = Math.max(+fromArg || 0, got.first);
        rows = got.rows.slice(0, 600);
      } else if (done) rows = trend.samples();
      const w = new Int32Array(rows.length * (1 + trend.nch)); rows.forEach((r, i) => w.set(r, i * (1 + trend.nch)));
      return send(res, 200, { state: trend.state, nch: trend.nch, every: trend.every || 1, got: trend.written ? trend.count() : 0, cap: trend.cap || 0, n: rows.length, trig: done && !running ? trend.trigPos() : -1, first, from, written: trend.written, scanMs: prog?.scanMs ?? 0, data: toHex(new Uint8Array(w.buffer)) });
    }
    if (url.pathname === '/api/info') return send(res, 200, { app: 'espLadder', bin: true, ...(verGE(mockFw, '0.6.0') ? { usbhttp: true } : {}), name: 'espLadder-mock', fw: mockFw, ...(verGE(mockFw, '0.2.20') ? { proj: projBlob ? projBlob.length : 0, fsFree: 900000 } : {}), ...(verGE(mockFw, '0.2.24') ? { ed: edBlob ? edBlob.length : 0 } : {}), board: 'mock', chip: 'MOCK', ip: '127.0.0.1', ap: false, apmode: apCfg.mode, apssid: apCfg.ssid || 'espLadder-mock', apip: apCfg.ip || '192.168.4.1', host: apCfg.host || 'espladder-mock', libs: {}, otaPass: !!otaPass, mqtt: { on: mqttCfg.enabled, connected: false }, run: running, hasProgram: !!prog, prog: progName, scanMs: prog?.scanMs ?? 0, forces: forces.length, forcesOn, crc, mac: '00:00:00:00:00:00', freeHeap: 123456 });
    if (url.pathname === '/api/state') {
      const n = prog ? prog.nSlots : 0;
      return send(res, 200, { run: running, scanUs: 7, scanMaxUs: 12, avgUs: 8, over: 0, pus: (prog?.progs || []).map((_, i) => 10 + i), pmax: (prog?.progs || []).map((_, i) => 20 + i), scans, n, data: toHex(new Uint8Array(dt.buffer, 0, n * 4)) });
    }
    // test hook: /mock/nobin makes the binary upload fail the way a fragmented board does
    if (url.pathname === '/mock/fw') { mockFw = url.searchParams.get('v') || '0.2.0'; return send(res, 200, { ok: true, fw: mockFw }); }
    if (url.pathname === '/mock/nobin') { noBin = url.searchParams.get('on') === '1'; return send(res, 200, { ok: true, noBin }); }
    if (url.pathname === '/api/programbin' && req.method === 'POST' && noBin) {
      log.push('binrefused');
      return send(res, 400, { ok: false, err: 'upload failed (out of memory or too large)' });
    }
    if ((url.pathname === '/api/program' || url.pathname === '/api/programbin') && req.method === 'POST') {
      try {
        let b;
        if (url.pathname === '/api/programbin') {
          const buf = Buffer.concat(chunks), a = buf.indexOf('\r\n\r\n'), z = buf.lastIndexOf('\r\n--');
          if (a < 0 || z < a) return send(res, 400, { ok: false, err: 'no file' });
          b = new Uint8Array(buf.subarray(a + 4, z));
          log.push('bin');
        } else b = fromHex(body);
        const np = parsePackage(b), keep = url.searchParams.get('keep') === '1' && !!prog;
        if (keep) { // bumpless: keep values below the old slot count, initialise only new slots, keep the runtime
          const old = prog.nSlots; dt.fill(0, old); for (const i of np.inits) if (i.slot >= old) dt[i.slot] = i.value | 0;
          rt.acc = np.progs.map((_, i) => rt.acc[i] || 0);
        } else { initTable(np, dt); rt = createRuntime(np); }
        prog = np; if (url.searchParams.has('name')) progName = url.searchParams.get('name').slice(0, 32); crc = crc32(b.subarray(0, b.length - 4)); log.push(keep ? 'keep' : 'reset'); projBlob = null;  // a new program deletes the stored project copy, like the firmware
        return send(res, 200, { ok: true, crc, keep });
      }
      catch (e) { return send(res, 400, { ok: false, err: e.message }); }
    }
    if (url.pathname === '/api/ota' && req.method === 'POST') {
      if (otaPass && url.searchParams.get('pw') !== otaPass) return send(res, 400, { ok: false, err: 'bad password' });
      const buf = Buffer.concat(chunks), a = buf.indexOf('\r\n\r\n'), z = buf.lastIndexOf('\r\n--');
      if (a < 0 || z < a) return send(res, 400, { ok: false, err: 'no file' });
      const f = buf.subarray(a + 4, z);
      if (f[0] !== 0xe9) return send(res, 400, { ok: false, err: 'not an ESP32 app image' });
      otaLast = { bytes: f.length, crc: crc32(f) }; log.push('ota');
      return send(res, 200, { ok: true, rebooting: true });
    }
    // the board served editor (firmware 0.2.24): GET / hands out the stored gzip page, POST /api/editor (multipart) replaces it
    if (url.pathname === '/' && req.method === 'GET' && edBlob) {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Encoding': 'gzip', 'Cache-Control': 'no-cache', 'Content-Length': edBlob.length });
      return res.end(edBlob);
    }
    if (url.pathname === '/api/editor' && verGE(mockFw, '0.2.24') && req.method === 'POST') {
      if (url.searchParams.has('delete')) { edBlob = null; log.push('editor-delete'); return send(res, 200, { ok: true }); }
      const buf = Buffer.concat(chunks), a = buf.indexOf('\r\n\r\n'), z = buf.lastIndexOf('\r\n--');
      if (a < 0 || z < a) return send(res, 400, { ok: false, err: 'no data' });
      const f = buf.subarray(a + 4, z);
      if (f.length > 450000) return send(res, 400, { ok: false, err: 'editor too big' });
      if (f[0] !== 0x1f || f[1] !== 0x8b) return send(res, 400, { ok: false, err: 'not a gzip file' });
      edBlob = Buffer.from(f); log.push('editor');
      return send(res, 200, { ok: true, bytes: edBlob.length, fsFree: 900000 - edBlob.length });
    }
    // the project copy (firmware 0.2.20): GET returns the stored bytes, POST (multipart) replaces them
    if (url.pathname === '/api/project' && verGE(mockFw, '0.2.20')) {
      if (req.method === 'POST') {
        const buf = Buffer.concat(chunks), a = buf.indexOf('\r\n\r\n'), z = buf.lastIndexOf('\r\n--');
        if (a < 0 || z < a) return send(res, 400, { ok: false, err: 'no data' });
        const f = buf.subarray(a + 4, z);
        if (f.length > projCap) return send(res, 400, { ok: false, err: 'not enough free space on the board' });
        projBlob = Buffer.from(f); log.push('project');
        return send(res, 200, { ok: true, bytes: projBlob.length, fsFree: 900000 - projBlob.length });
      }
      if (!projBlob) return send(res, 404, { ok: false, err: 'none' });
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Access-Control-Allow-Origin': '*', 'Content-Length': projBlob.length });
      return res.end(projBlob);
    }
    if (url.pathname === '/mock/projcap') { projCap = +url.searchParams.get('n') || 300000; return send(res, 200, { ok: true, projCap }); }
    if (url.pathname === '/mock/project') return send(res, 200, { bytes: projBlob ? projBlob.length : 0, hex: projBlob ? projBlob.toString('hex') : '' });
    if (url.pathname === '/api/otapass' && req.method === 'POST') {
      if (otaPass && url.searchParams.get('pw') !== otaPass) return send(res, 403, { ok: false, err: 'bad password' });
      otaPass = body.trim(); return send(res, 200, { ok: true, otaPass: !!otaPass });
    }
    if (url.pathname === '/api/restart' && req.method === 'POST') {
      console.log('mock: restart requested');
      return send(res, 200, { ok: true, rebooting: true });
    }
    if (url.pathname === '/api/ap') {
      if (req.method === 'POST') {
        const n = { ...apCfg }; let pass = apCfg.pass;
        for (const l of body.split('\n')) { const i = l.indexOf('='); if (i <= 0) continue; const k = l.slice(0, i).trim(), v = l.slice(i + 1).trim(); if (k === 'mode') n.mode = +v; else if (k === 'pass') { if (v) pass = v; } else if (['ssid', 'ip', 'host', 'fip', 'fgw', 'fmask', 'fdns'].includes(k)) n[k] = v; else if (k === 'fixed') n.fixed = v === '1'; else if (k === 'wssid') wifiSent.ssid = v; else if (k === 'wpass') wifiSent.pass = v; }
        const bad = checkNet({ ...n, pass });
        if (bad.length) return send(res, 400, { ok: false, err: bad[0] });
        apCfg = { ...n, pass }; apLast = body; return send(res, 200, { ok: true, note: 'restarting' });
      }
      const { pass, ...c } = apCfg;
      return send(res, 200, { ...c, hasPass: !!pass, joined: true, defaultSsid: 'espLadder-mock', activeIp: '127.0.0.1' });
    }
    if (url.pathname === '/mock/ap') return send(res, 200, { cfg: apCfg, last: apLast, wifi: wifiSent });
    if (url.pathname === '/mock/ota') return send(res, 200, { last: otaLast });
    if (url.pathname === '/mock/mqttstate') {
      if (url.searchParams.has('wifi')) mockWifi = url.searchParams.get('wifi') === '1';
      if (url.searchParams.has('err')) { const v = url.searchParams.get('err'); mockMqttErr = v === '' ? null : +v; }
      return send(res, 200, { ok: true, wifi: mockWifi, err: mockMqttErr });
    }
    if (url.pathname === '/api/mqtt') {
      if (req.method === 'POST') {
        const next = { ...mqttCfg };
        for (const l of body.split('\n')) { const i = l.indexOf('='); if (i > 0) { const k = l.slice(0, i), v = l.slice(i + 1); next[k] = ['enabled', 'retain', 'announce', 'aretain', 'sp', 'plain'].includes(k) ? v === '1' : ['port', 'interval'].includes(k) ? +v : v; } }
        // same rules as the firmware (sp_valid_id, sp_valid_host): a bad value rejects the whole request
        if (spCheck({ group: next.spgroup, node: next.spnode, device: next.spdevice, ntp: next.spntp }).length) return send(res, 400, { ok: false, err: 'bad settings' });
        mqttCfg = next;
      }
      const { pass, ...c } = mqttCfg;
      const connected = mockWifi && mockMqttErr === null && mqttCfg.enabled && !!mqttCfg.host;
      return send(res, 200, { ...c, hasPass: !!pass, spdefgroup: SP_DEF_GROUP, spdefnode: 'espLadder-mock', sponline: connected && mqttCfg.sp, spbdseq: 0, connected, wifi: mockWifi, err: mockMqttErr === null ? -99 : mockMqttErr, base: mqttCfg.base || '', baseeff: (mqttCfg.base || 'espLadder/mock').replace(/\{name\}/g, 'Main').replace(/\{client\}/g, 'espLadder-mock'), clientId: 'espLadder-mock', tags: mqttMap.split('\n').filter(Boolean).length });
    }
    if (url.pathname === '/api/mqtttpl') { if (req.method === 'POST') { if (body.length > 1500) return send(res, 400, { ok: false, err: 'too long' }); mqttTpl = body; return send(res, 200, { ok: true }); } res.writeHead(200, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' }); return res.end(mqttTpl); }
    if (url.pathname === '/api/force') {
      if (req.method === 'POST') {
        if (!parseForceText(body)) return send(res, 400, { ok: false, err: 'bad force list' });
        return send(res, 200, { ok: true, forces: forces.length, forcesOn });
      }
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*' });
      return res.end(forceTextOut());
    }
    // one write into the data table that is not kept (firmware 0.2.25); input and device slots are refused like the board does
    if (url.pathname === '/api/set' && req.method === 'POST' && verGE(mockFw, '0.2.25')) {
      const m = body.trim().match(/^(\d+) (-?\d+)$/);
      if (!m || !prog || +m[1] >= dt.length) return send(res, 400, { ok: false, err: 'no such slot' });
      if (inputs().includes(+m[1])) return send(res, 400, { ok: false, err: 'input or device slot' });
      dt[+m[1]] = +m[2] | 0;
      return send(res, 200, { ok: true });
    }
    if (url.pathname === '/api/mqttmap' && req.method === 'POST') { mqttMap = body; return send(res, 200, { ok: true, tags: body.split('\n').filter(Boolean).length }); }
    if (url.pathname === '/mock/mqttmap') return send(res, 200, { map: mqttMap, log });
    if (url.pathname === '/mock/get') return send(res, 200, { v: dt[+url.searchParams.get('slot')] });
    if (url.pathname === '/api/run' && req.method === 'POST') { running = body.startsWith('1') && !!prog; return send(res, 200, { ok: true, run: running }); }
    // test hook: toggle a physical input by slot, like a button press
    if (url.pathname === '/mock/set') { dt[+url.searchParams.get('slot')] = +url.searchParams.get('v'); return send(res, 200, { ok: true }); }
    send(res, 404, { ok: false });
  });
}).listen(PORT, '127.0.0.1', () => console.log(`Mock ESP32 on http://127.0.0.1:${PORT}`));
