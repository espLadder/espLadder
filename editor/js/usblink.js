// A web request carried over the USB cable to the board's own web server (firmware 0.6.0 and newer).
// The lines are written down in docs/usb-everywhere-tickets.md ("The USB format"):
//   app to board:  ESPLADDER-HTTP BEGIN <id> <GET|POST> <path> <body bytes> <content type or ->
//                  ESPLADDER-HTTP DATA <id> <offset> <base64, 1 to 192 bytes>
//   board to app:  READY <id> | ACK <id> <bytes so far> | RES <id> <status> <type or -> | PART <id> <offset> <base64>
//                  | DONE <id> <total> <crc32 hex> | ERR <id> <word>
// One port is open at a time and one request runs at a time. The port is held while Online and let go a few seconds
// after the last request otherwise, so a firmware upload, the older USB lines and a serial monitor can have it.
import { crc32 } from './package.js';

export const USB_HTTP_FW = '0.6.0';   // firmware that has these lines (its /api/info says "usbhttp":true)
const TAG = 'ESPLADDER-HTTP';
const CHUNK = 192;                    // body bytes in one DATA line
let IDLE_MS = 4000;                 // the port is let go this long after the last request when nothing holds it
let BOOT_MS = 22000;                 // a board that has not answered since the port opened may be starting: up to 15 s joining WiFi, and more
const GONE_MS = 1000;                 // after the port failed, further requests fail at once for this long

const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (t) => { const s = atob(t); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hex8 = (n) => (n >>> 0).toString(16).padStart(8, '0');
const err = (m, extra) => Object.assign(new Error(m), extra);

// ---- the lines, as pure functions (the tests and the fake port use them too) ----
export const beginLine = (id, method, path, n, type) => `${TAG} BEGIN ${id} ${method} ${path} ${n} ${type || '-'}\n`;
export const dataLine = (id, off, chunk) => `${TAG} DATA ${id} ${off} ${b64(chunk)}\n`;
// One board line to { kind, id, ... }, or null for anything else the board prints.
export function parseLine(line) {
  const p = String(line).trim().split(' ');
  if (p[0] !== TAG || p.length < 3) return null;
  const kind = p[1], id = +p[2];
  if (!(id >= 1 && id <= 65535)) return null;
  if (kind === 'READY' && p.length === 3) return { kind, id };
  if (kind === 'ACK' && p.length === 4 && /^\d+$/.test(p[3])) return { kind, id, n: +p[3] };
  if (kind === 'RES' && p.length === 5 && /^\d+$/.test(p[3])) return { kind, id, status: +p[3], type: p[4] === '-' ? '' : p[4] };
  if (kind === 'PART' && p.length === 5 && /^\d+$/.test(p[3]) && /^[A-Za-z0-9+/]*={0,2}$/.test(p[4])) return { kind, id, off: +p[3], b64: p[4] };
  if (kind === 'DONE' && p.length === 5 && /^\d+$/.test(p[3]) && /^[0-9a-f]{8}$/.test(p[4])) return { kind, id, total: +p[3], crc: parseInt(p[4], 16) >>> 0 };
  if (kind === 'ERR' && p.length === 4) return { kind, id, word: p[3] };
  return null;
}

// What `new Request(url, { method, body })` makes of a body: bytes and a content type (FormData becomes multipart).
export async function bodyBytes(body, headers) {
  if (body === undefined || body === null || body === '') return { bytes: new Uint8Array(0), type: (headers && (headers['Content-Type'] || headers['content-type'])) || '' };
  const r = new Request('http://x/', { method: 'POST', body, headers });
  const ct = r.headers.get('content-type') || '';
  return { bytes: new Uint8Array(await r.arrayBuffer()), type: ct };
}
// A content type as one word with no spaces: "multipart/form-data;boundary=xyz".
const oneWord = (t) => String(t || '').replace(/\s+/g, '');
// A path with its query, percent-encoded so it has no space and no line break in it.
const safePath = (p) => String(p).replace(/[^A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]/g, (c) => [...new TextEncoder().encode(c)].map((b) => '%' + b.toString(16).toUpperCase().padStart(2, '0')).join(''));

// ---- the one link ----
let resolver = null;        // async (name) => a port with the shape of HelperPort, not yet open
let link = null;            // { key, port, reader, writer, dead, buf, handler }
let holds = 0;              // Online and anything else that wants the port kept open
let idleTimer = null;
let goneUntil = 0, goneWhy = '';
let tail = Promise.resolve();   // the queue: every job runs after the one before it
let nextId = 1 + Math.floor(Math.random() * 60000);
const newId = () => { nextId = nextId >= 65535 ? 1 : nextId + 1; return nextId; };

export const setIdleMs = (ms) => { IDLE_MS = ms; };   // for tests
export const setBootMs = (ms) => { BOOT_MS = ms; };   // for tests
// How a name like "/dev/cu.usbserial-0001" (or "" for the only board) becomes a port object. app.js sets this.
export const setResolver = (fn) => { resolver = fn; };
// Keep the port open (Online mode) or stop doing so. Counted, so two users do not undo each other.
export function hold(on) { holds = Math.max(0, holds + (on ? 1 : -1)); if (!holds) arm(); else clearTimeout(idleTimer); }
export const holding = () => holds > 0;
const arm = () => { clearTimeout(idleTimer); if (!holds) idleTimer = setTimeout(() => queue(() => closeLink()).catch(() => {}), IDLE_MS); };

function queue(job) {
  const run = tail.then(job, job);
  tail = run.then(() => {}, () => {});
  return run;
}

async function closeLink() {
  const l = link; link = null;
  if (!l) return;
  l.dead = true;
  try { await l.reader.cancel(); } catch { /* already gone */ }
  try { l.reader.releaseLock(); } catch { /* already gone */ }
  try { l.writer.releaseLock(); } catch { /* already gone */ }
  try { await l.port.close(); } catch { /* the board went away */ }
}
// Lets the port go: after the request that is running, now. Everything else that opens the port calls this first.
// A held port is opened again by the next request.
export const release = () => queue(() => closeLink());
// Like release, and no request uses the port until the returned function is called. For a firmware upload or the
// older USB lines, which open the port themselves. Requests made meanwhile wait (they do not fail).
export function pause() {
  let open;
  const gate = new Promise((r) => { open = r; });
  return new Promise((ready) => { queue(async () => { await closeLink(); ready(() => open()); await gate; }); });
}

async function openLink(key) {
  if (link && !link.dead && link.key === key) return link;
  await closeLink();
  if (Date.now() < goneUntil) throw err(goneWhy || 'the USB port is not there', { code: 'port' });
  let port = key;
  if (typeof key === 'string') {
    if (!resolver) throw err('no USB port set up', { code: 'port' });
    try { port = await resolver(key); } catch (e) { goneUntil = Date.now() + GONE_MS; goneWhy = e && e.message ? e.message : 'the USB port is not there'; throw err(goneWhy, { code: 'port' }); }
    if (!port) { goneUntil = Date.now() + GONE_MS; goneWhy = 'No USB port was picked.'; throw err(goneWhy, { code: 'port' }); }
  }
  const l = { key, port, dead: false, answered: false, buf: '', handler: null, reader: null, writer: null };
  try {
    await port.open({ baudRate: 115200 });
    try { await port.setSignals({ dataTerminalReady: false, requestToSend: false }); } catch { /* not every cable lets go of them */ }
    l.reader = port.readable.getReader(); l.writer = port.writable.getWriter();
  } catch (e) { goneUntil = Date.now() + GONE_MS; goneWhy = `Could not use the USB port: ${e && e.message ? e.message : e}.`; try { await port.close(); } catch { /* not open */ } throw err(goneWhy, { code: 'port' }); }
  const dec = new TextDecoder();
  (async () => {
    try {
      for (;;) {
        const { value, done } = await l.reader.read();
        if (done) break;
        l.buf += dec.decode(value, { stream: true });
        let i;
        while ((i = l.buf.indexOf('\n')) >= 0) {
          const line = l.buf.slice(0, i); l.buf = l.buf.slice(i + 1);
          const m = parseLine(line);
          if (m) l.answered = true;   // the board is up and talking; from now on a quiet board is not a booting one
          if (m && l.handler) l.handler(m);
        }
        if (l.buf.length > 4096) l.buf = l.buf.slice(-1024);   // a line that never ends is not ours
      }
    } catch { /* the port went away */ }
    l.dead = true;
    if (l.handler) l.handler({ kind: 'GONE' });
  })();
  link = l;
  return l;
}

// One try. Resolves { status, type, bytes }. Throws an Error with .retry true when the same request may be sent again
// (nothing ran on the board yet, or it only reads) and .ran true when a POST may already have run.
async function attempt(key, method, path, bytes, type, timeout) {
  let l = await openLink(key);
  // A POST with no body runs as soon as its BEGIN arrives, so it cannot be sent again and again to a board that may still be
  // starting. A harmless GET goes first and waits for the board.
  if (method === 'POST' && !bytes.length && !l.answered) { await attempt(key, 'GET', '/api/info', bytes, '', timeout); l = await openLink(key); }
  const limit = l.answered ? timeout : Math.max(timeout, BOOT_MS);   // how long the board may stay quiet before the first answer
  const id = newId();
  const q = [];                       // lines from the board for this id
  let wake = null;
  l.handler = (m) => { if (m.kind === 'GONE' || m.id === id) { q.push(m); if (wake) { const w = wake; wake = null; w(); } } };
  const next = async (ms) => {        // the next line for this request, or null when nothing came in ms
    if (!q.length) await Promise.race([new Promise((r) => { wake = r; }), sleep(ms)]);
    wake = null;
    const m = q.shift() || null;
    if (m && m.kind === 'GONE') throw err('the USB port went away', { retry: !ran(), code: 'port' });
    return m;
  };
  let sentAll = false;               // the board has the whole request, so a POST may have run
  const ran = () => method === 'POST' && sentAll;
  const write = async (text) => { try { await l.writer.write(new TextEncoder().encode(text)); } catch (e) { l.dead = true; throw err('the USB port went away', { retry: !ran(), ran: ran(), code: 'port' }); } };
  const fail = (m, extra = {}) => { throw err(m, { ...extra, ran: ran(), retry: !ran() && extra.retry !== false }); };
  try {
    const begin = beginLine(id, method, safePath(path), bytes.length, oneWord(type));
    // The BEGIN is sent again while the board stays quiet on a port that has not answered yet (opening the port can restart
    // the board).
    const t0 = Date.now();
    let m = null;
    await write(begin);
    if (bytes.length) {
      for (;;) {
        m = await next(!l.answered ? Math.min(900, timeout) : timeout);
        if (m && m.kind === 'READY') break;
        if (m && m.kind === 'ERR') return fail(`the board said ${m.word}`, { retry: m.word !== 'memory' && m.word !== 'server', word: m.word });
        if (m) continue;
        if (Date.now() - t0 >= limit) return fail('the board did not answer', { retry: l.answered, code: 'silent' });
        if (l.answered) return fail('the board did not answer', { retry: true, code: 'silent' });
        await write(begin);
      }
      for (let off = 0; off < bytes.length;) {
        const chunk = bytes.subarray(off, Math.min(bytes.length, off + CHUNK));
        const want = off + chunk.length;
        let acked = false, tries = 0;
        if (want >= bytes.length) sentAll = true;
        while (!acked) {
          await write(dataLine(id, off, chunk));
          const t1 = Date.now();
          for (;;) {
            m = await next(Math.max(50, Math.min(timeout, 1500) - (Date.now() - t1)));
            if (!m) break;
            if (m.kind === 'ACK' && m.n >= want) { acked = true; break; }
            if (m.kind === 'ERR') return fail(`the board said ${m.word}`, { retry: m.word !== 'memory' && m.word !== 'server', word: m.word });
            if (m.kind === 'RES' && sentAll) { q.unshift(m); acked = true; break; }   // the answer overtook the last ACK
          }
          if (!acked && ++tries >= 4) return fail('the board did not take the data', { retry: true, code: 'silent' });
        }
        off = want;
      }
    } else sentAll = true;
    // the answer
    let res = null, got = 0, parts = [], lastAt = Date.now();
    for (;;) {
      const fresh = method === 'GET' && !res && !l.answered;   // a POST that runs at once is never sent twice
      m = await next(fresh ? Math.min(900, timeout) : Math.max(50, timeout - (Date.now() - lastAt)));
      if (!m) {
        if (fresh && Date.now() - t0 < limit) { await write(begin); continue; }
        return fail('the board did not answer', { retry: l.answered, code: 'silent' });
      }
      lastAt = Date.now();
      if (m.kind === 'ERR') return fail(`the board said ${m.word}`, { retry: m.word !== 'memory' && m.word !== 'server', word: m.word });
      if (m.kind === 'RES') { res = { status: m.status, type: m.type }; continue; }
      if (m.kind === 'PART') {
        if (!res || m.off !== got) return fail('a piece of the answer was lost', { retry: true, code: 'lost' });
        let u; try { u = unb64(m.b64); } catch { return fail('a piece of the answer was damaged', { retry: true, code: 'crc' }); }
        parts.push(u); got += u.length; continue;
      }
      if (m.kind === 'DONE') {
        if (!res) return fail('the answer had no header', { retry: true, code: 'lost' });
        const out = new Uint8Array(got); let o = 0; for (const u of parts) { out.set(u, o); o += u.length; }
        if (got !== m.total || crc32(out) !== m.crc) return fail('the answer came through damaged', { retry: true, code: 'crc' });
        return { status: res.status, type: res.type, bytes: out };
      }
    }
  } finally { if (l.handler) l.handler = null; }
}

// request(port, method, path, { type, body, timeout }) -> { status, type, bytes }.
// port is a port object (HelperPort shape) or the name the resolver understands. body is bytes or a string.
// Retries once after a bad crc, a lost line or a busy board; a POST that may already have run is never sent twice.
export function request(port, method, path, opts = {}) {
  const timeout = opts.timeout || 3000;
  return queue(async () => {
    clearTimeout(idleTimer);
    try {
      const body = opts.body instanceof Uint8Array ? opts.body : new TextEncoder().encode(opts.body == null ? '' : String(opts.body));
      let last;
      for (let n = 0; n < 2; n++) {
        try { return await attempt(port, method, path, body, opts.type || '', timeout); }
        catch (e) {
          last = e;
          if (e.code === 'port') { await closeLink(); if (n === 0 && e.retry && Date.now() >= goneUntil) { await sleep(300); continue; } }
          if (!e.retry) break;
          if (e.word === 'busy') await sleep(400);
        }
      }
      if (last && last.code === 'silent') { await closeLink(); }   // a board that went quiet may have been unplugged: look for it again next time
      throw last;
    } finally { arm(); }
  });
}
