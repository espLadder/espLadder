// A fake USB port for tests: the same shape as HelperPort (editor/js/helperserial.js), and a board on the other end that
// speaks "The USB format" of docs/usb-everywhere-tickets.md. A request it is given goes to test/mock_device.js over HTTP,
// the answer comes back as RES, PART and DONE lines. Nothing here opens a real port.
//   const port = createMockUsb({ base: 'http://127.0.0.1:9199' });
// Faults to try (all can be changed while it runs):
//   port.noise = true            a stray log line comes between the board's lines
//   port.dropAcks = n            the next n ACK lines are not sent
//   port.badCrcOnce = true       the next DONE carries a wrong crc
//   port.dropPartOnce = true     the next PART is not sent
//   port.oldFirmware = true      the board knows only the older lines (ESPLADDER-INFO), HTTP lines get no answer
//   port.unplug() / port.plug()  the cable is pulled out (open fails, reads end, writes throw) and put back
//   port.split = n               the board's lines reach the app in pieces of n bytes
import { crc32 } from '../editor/js/package.js';

const b64 = (u8) => Buffer.from(u8).toString('base64');
const TAG = 'ESPLADDER-HTTP';

export function createMockUsb({ base }) {
  const q = []; let wake = null, ended = false;
  const port = {
    opens: 0, closes: 0, plugged: true, isOpen: false,
    noise: false, dropAcks: 0, badCrcOnce: false, dropPartOnce: false, oldFirmware: false, split: 0,
    requests: [],     // what the board ran: { method, path, type, body: Buffer, status }
    lines: [],        // every line the app wrote
  };
  let cur = null;     // the request being received: { id, method, path, type, want, got: Buffer[], n }
  let gen = 0;        // a new BEGIN or a closed port drops whatever the board was doing

  const push = (u8) => { q.push(u8); if (wake) { const w = wake; wake = null; w(); } };
  const emit = (text) => {
    if (!port.isOpen || !port.plugged) return;
    if (port.noise) push(new TextEncoder().encode('I (1234) wifi: some log line 0x3ffb\n'));
    const u = new TextEncoder().encode(text);
    if (port.split > 0) for (let i = 0; i < u.length; i += port.split) push(u.subarray(i, i + port.split));
    else push(u);
  };
  const end = () => { ended = true; if (wake) { const w = wake; wake = null; w(); } };

  async function run(r, myGen) {
    let res;
    try {
      res = await fetch(base + r.path, { method: r.method, headers: r.type ? { 'Content-Type': r.type } : {}, body: r.method === 'POST' ? Buffer.concat(r.got) : undefined });
    } catch { if (myGen === gen) emit(`${TAG} ERR ${r.id} server\n`); return; }
    const body = new Uint8Array(await res.arrayBuffer());
    port.requests.push({ method: r.method, path: r.path, type: r.type, body: Buffer.concat(r.got), status: res.status });
    if (myGen !== gen) return;
    emit(`${TAG} RES ${r.id} ${res.status} ${(res.headers.get('content-type') || '-').replace(/\s+/g, '')}\n`);
    for (let off = 0; off < body.length; off += 384) {
      if (port.dropPartOnce) { port.dropPartOnce = false; continue; }
      emit(`${TAG} PART ${r.id} ${off} ${b64(body.subarray(off, off + 384))}\n`);
    }
    let c = crc32(body);
    if (port.badCrcOnce) { port.badCrcOnce = false; c = (c ^ 0xdeadbeef) >>> 0; }
    emit(`${TAG} DONE ${r.id} ${body.length} ${c.toString(16).padStart(8, '0')}\n`);
  }

  function line(text) {
    port.lines.push(text);
    const p = text.trim().split(' ');
    if (p[0] === 'ESPLADDER-INFO') {   // the older line, still answered by every firmware that has it
      fetch(base + '/api/info').then((r) => r.json()).then((j) => { if (port.oldFirmware) delete j.usbhttp; emit('ESPLADDER-INFO ' + JSON.stringify(j) + '\n'); }).catch(() => {});
      return;
    }
    if (p[0] !== TAG || port.oldFirmware) return;
    const id = +p[2];
    if (p[1] === 'BEGIN') {
      gen++;
      const [, , , method, path, n, type] = p;
      if (!(id >= 1 && id <= 65535) || !['GET', 'POST'].includes(method) || !/^\d+$/.test(n || '')) return emit(`${TAG} ERR ${id || 0} format\n`);
      cur = { id, method, path, type: type === '-' ? '' : type, want: +n, got: [], n: 0 };
      if (cur.want > 0) return emit(`${TAG} READY ${id}\n`);
      const r = cur; cur = null; run(r, gen);
    } else if (p[1] === 'DATA') {
      if (!cur || cur.id !== id) return emit(`${TAG} ERR ${id} order\n`);
      const off = +p[3];
      if (off < cur.n) {                          // a chunk the board already has: say so again, do not add it twice
        return void (port.dropAcks > 0 ? port.dropAcks-- : emit(`${TAG} ACK ${id} ${cur.n}\n`));
      }
      if (off !== cur.n) return emit(`${TAG} ERR ${id} order\n`);
      let u; try { u = Buffer.from(p[4] || '', 'base64'); } catch { return emit(`${TAG} ERR ${id} format\n`); }
      if (!u.length || u.length > 192 || u.toString('base64') !== p[4]) return emit(`${TAG} ERR ${id} format\n`);
      cur.got.push(u); cur.n += u.length;
      if (port.dropAcks > 0) port.dropAcks--; else emit(`${TAG} ACK ${id} ${cur.n}\n`);
      if (cur.n >= cur.want) { const r = cur; cur = null; run(r, gen); }
    }
  }

  let inbuf = '';
  port.open = async () => {
    if (!port.plugged) throw new Error('No such file or directory (the cable is out)');
    port.opens++; port.isOpen = true; ended = false; q.length = 0; inbuf = '';
    port.readable = { getReader: () => ({
      read: () => new Promise((res) => {
        const go = () => { if (q.length) res({ value: q.shift(), done: false }); else if (ended || !port.isOpen) res({ done: true }); else wake = go; };
        go();
      }),
      cancel: async () => { end(); },
      releaseLock() {},
    }) };
    port.writable = { getWriter: () => ({
      write: async (u8) => {
        if (!port.plugged || !port.isOpen) throw new Error('the port closed');
        inbuf += Buffer.from(u8).toString('latin1');
        let i; while ((i = inbuf.indexOf('\n')) >= 0) { const l = inbuf.slice(0, i); inbuf = inbuf.slice(i + 1); line(l); }
      },
      releaseLock() {},
    }) };
  };
  port.setSignals = async () => {};
  port.close = async () => { if (port.isOpen) port.closes++; port.isOpen = false; gen++; cur = null; end(); };
  port.unplug = () => { port.plugged = false; gen++; cur = null; end(); };
  port.plug = () => { port.plugged = true; port.isOpen = false; };
  return port;
}
