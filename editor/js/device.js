// HTTP client for the ESP32 runtime. Bodies are text/plain so browsers send simple requests (no preflight).
import { toHex } from './package.js';
import * as usblink from './usblink.js';

// A host written "usb:<port>" is the board on the USB cable (usblink.js); anything else is a WiFi address. Every function
// below goes through call(), so all of them work over both.
export const isUsb = (h) => typeof h === 'string' && h.startsWith('usb:');
// One request: { ok, status, type, bytes }. opts is what fetch takes (method, headers, body) and timeout in ms.
async function call(host, path, opts = {}) {
  if (isUsb(host)) {
    const { bytes, type } = await usblink.bodyBytes(opts.body, opts.headers);
    const r = await usblink.request(host.slice(4), opts.method || 'GET', path, { type, body: bytes, timeout: Math.max(opts.timeout || 3000, 3000) });
    return { ok: r.status >= 200 && r.status < 300, status: r.status, type: r.type, bytes: r.bytes };
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.timeout || 3000);
  try {
    const { timeout, ...o } = opts;
    const r = await fetch(`http://${host}${path}`, { ...o, signal: ctl.signal });
    return { ok: r.ok, status: r.status, type: r.headers.get('content-type') || '', bytes: new Uint8Array(await r.arrayBuffer()) };
  } finally {
    clearTimeout(timer);
  }
}
const text = (r) => new TextDecoder().decode(r.bytes);
async function req(host, path, opts = {}) { return JSON.parse(text(await call(host, path, opts))); }

export const getInfo = (h) => req(h, '/api/info');
export const getState = (h) => req(h, '/api/state', { timeout: 1500 });
// keep = bumpless change for online editing (values, timers and outputs survive; only valid when existing tags did not move)
const binOk = new Map();  // host -> firmware accepts the binary upload (needs far less RAM than the hex body)
export async function sendProgram(h, bytes, keep, name) {
  const q = [keep ? 'keep=1' : '', name ? 'name=' + encodeURIComponent(String(name).slice(0, 32)) : ''].filter(Boolean).join('&');
  const hex = () => req(h, '/api/program' + (q ? '?' + q : ''), { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: toHex(bytes), timeout: 10000 });
  if (!binOk.has(h)) { try { binOk.set(h, !!(await getInfo(h)).bin); } catch { /* fall back to hex */ } }
  if (binOk.get(h)) {
    const fd = new FormData();
    fd.append('program', new Blob([bytes], { type: 'application/octet-stream' }), 'program.ldr');
    const r = await req(h, '/api/programbin' + (q ? '?' + q : ''), { method: 'POST', body: fd, timeout: 20000 });
    // Firmware before 0.2.16 grabs one 66 KB block for this upload whatever the program's size, which a
    // board with a fragmented heap cannot always give. The hex path asks only for what this program needs,
    // so a small program still goes through; it is slower and heavier, hence only as a fallback.
    if (r && r.ok === false && /out of memory|too large/i.test(String(r.err ?? ''))) {
      binOk.set(h, false);   // for the rest of this page, go straight to hex instead of failing first
      return hex();
    }
    return r;
  }
  return hex();
}
export const setRun = (h, on) =>
  req(h, '/api/run', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: on ? '1' : '0' });
export const getMqtt = (h) => req(h, '/api/mqtt');
// text is "key=value" lines: enabled host port user pass base retain interval (pass is left alone when omitted)
export const setMqtt = (h, text) => req(h, '/api/mqtt', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: text });
export const getMqttTpl = async (h) => { const r = await call(h, '/api/mqtttpl'); if (!r.ok) throw new Error('no template support'); return text(r); };
export const setMqttTpl = (h, text) => req(h, '/api/mqtttpl', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: text });
export const setMqttMap = (h, text) => req(h, '/api/mqttmap', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: text });
// Forces (see editor/js/force.js). The board keeps them in LittleFS, so they survive a power cycle.
// GET gives the same text back; it throws on firmware older than 0.2.15, which has no /api/force.
export const getForces = async (h) => { const r = await call(h, '/api/force'); if (!r.ok) throw new Error('no force support'); return text(r); };
export const setForces = (h, text) => req(h, '/api/force', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: text });
// One write into the data table, not kept: the program may change it again on the next scan. Body is "<slot> <value>".
// The board refuses input and device slots. Needs firmware 0.2.25 (force.js SET_FW).
export const setValue = (h, slot, value) => req(h, '/api/set', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: `${slot} ${value | 0}` });
export const getAp =(h) => req(h, '/api/ap');
// text is "key=value" lines from netText() in netcfg.js; the board restarts when it accepts them
export const setAp = (h, text) => req(h, '/api/ap', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: text });
export const restart = (h) => req(h, '/api/restart', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '', timeout: 5000 });
export const setWifi = (h, ssid, pass) =>
  req(h, `/api/wifi?ssid=${encodeURIComponent(ssid)}&pass=${encodeURIComponent(pass)}`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '' });

// The device sends the data table as hex, 8 characters (one little endian int32) per slot.
export function decodeTable(hex, dt) {
  const n = Math.min(hex.length >> 3, dt.length);
  for (let i = 0; i < n; i++) {
    const o = i * 8;
    const v = parseInt(hex.substr(o + 6, 2) + hex.substr(o + 4, 2) + hex.substr(o + 2, 2) + hex.substr(o, 2), 16);
    dt[i] = v | 0;
  }
}

// OTA: sends an app .bin (Blob) to the device as multipart. Resolves with the device reply, rejects with an Error.
export function sendFirmware(host, blob, pw) {
  if (isUsb(host)) return Promise.reject(new Error('Over the USB cable the firmware goes in with the USB upload, not this way'));
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', `http://${host}/api/ota` + (pw ? `?pw=${encodeURIComponent(pw)}` : ''));
    x.timeout = 120000;
    // no upload progress listener on purpose: it would make the browser send a CORS preflight the board does not answer
    x.onload = () => {
      let j = null; try { j = JSON.parse(x.responseText); } catch { /* not json */ }
      if (x.status === 200 && j && j.ok) resolve(j); else reject(new Error((j && j.err) || `device answered ${x.status}`));
    };
    x.onerror = () => reject(new Error('could not reach the device'));
    x.ontimeout = () => reject(new Error('upload timed out'));
    const fd = new FormData();
    fd.append('firmware', blob, 'firmware.bin');
    x.send(fd);
  });
}
// New OTA password (empty clears it). cur is the current password when one is set.
export const setOtaPass = (h, cur, next) =>
  req(h, '/api/otapass' + (cur ? `?pw=${encodeURIComponent(cur)}` : ''), { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: next });

// Trend capture (scan-exact, recorded on the board). cfg: {every, pre, post, trig:{slot, mode}|null, slots:[...]}
// With cfg.run the board free runs instead: it keeps the newest cfg.cap samples and the editor reads what is
// new each time, so the long history is built up here rather than on the board.
export const trendStart = (h, cfg) =>
  req(h, '/api/trend', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, timeout: 5000,
    body: (cfg.run
      ? [`every ${cfg.every}`, 'run 1', `cap ${cfg.cap || 300}`]
      : [`every ${cfg.every}`, `pre ${cfg.pre}`, `post ${cfg.post}`, cfg.trig ? `trig ${cfg.trig.slot} ${cfg.trig.mode}` : 'trig 0 none']
    ).concat(cfg.slots.map((s) => `ch ${s}`)).join('\n') });
export const trendStop = (h) => req(h, '/api/trend', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'stop' });
// from = the next sample number wanted (running trend only). The reply carries first, from and written.
export const trendGet = (h, from) => req(h, '/api/trend' + (from === undefined ? '' : `?from=${from >>> 0}`), { timeout: 8000 });

// The project copy the board keeps (firmware 0.2.20+, see projstore.js). getProject resolves with the stored bytes, or
// null when the board has none. sendProject replies { ok, bytes, fsFree } or { ok:false, err } (too big, no room).
export async function getProject(h) {
  const r = await call(h, '/api/project', { timeout: 20000 });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`device answered ${r.status}`);
  return r.bytes;
}
// The editor page the board serves at / (firmware 0.2.24+). bytes is a gzip file; the board refuses anything else.
export function sendEditor(h, bytes) {
  const fd = new FormData();
  fd.append('editor', new Blob([bytes], { type: 'application/octet-stream' }), 'editor.bin');
  return req(h, '/api/editor', { method: 'POST', body: fd, timeout: 30000 });
}
export const removeEditor = (h) => req(h, '/api/editor?delete=1', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '' });
export function sendProject(h, bytes) {
  const fd = new FormData();
  fd.append('project', new Blob([bytes], { type: 'application/octet-stream' }), 'project.bin');
  return req(h, '/api/project', { method: 'POST', body: fd, timeout: 20000 });
}
