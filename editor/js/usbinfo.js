// What a board plugged in by USB says about itself, and run or stop, for boards with no network (or before WiFi is set).
// The firmware (main.cpp, serialLine) answers:
//   ESPLADDER-INFO      -> ESPLADDER-INFO {the same JSON as GET /api/info}
//   ESPLADDER-RUN 0|1   -> ESPLADDER-RUN OK 0|1
// A board with no espLadder firmware (blank, or something else) never answers, which is how Download knows to install it.
// The port comes from helperserial.js (the helper's serial bridge, or Web Serial).

export const USB_INFO_FW = '0.3.0';   // firmware that answers these lines

export const usbInfoLine = () => 'ESPLADDER-INFO\n';
export const usbRunLine = (on) => `ESPLADDER-RUN ${on ? 1 : 0}\n`;

// One board line to { kind: 'INFO', info } | { kind: 'RUN', run }, or null for anything else (boot messages, other lines).
export function parseInfoLine(line) {
  const t = String(line).trim();
  if (t.startsWith('ESPLADDER-INFO {')) {
    try { const info = JSON.parse(t.slice(15)); return info && typeof info === 'object' ? { kind: 'INFO', info } : null; } catch { return null; }
  }
  const m = /^ESPLADDER-RUN OK ([01])$/.exec(t);
  return m ? { kind: 'RUN', run: m[1] === '1' } : null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Sends `line` (repeated while the board boots: opening a port can restart it) until an answer of `kind` comes,
// then closes the port. Resolves the parsed answer, or null when the board said nothing in timeoutMs.
async function ask(port, line, kind, timeoutMs) {
  let reader = null, writer = null;
  try {
    await port.open({ baudRate: 115200 });
    try { await port.setSignals({ dataTerminalReady: false, requestToSend: false }); } catch { /* not every cable lets go of them */ }
    reader = port.readable.getReader();
    writer = port.writable.getWriter();
    let got = null, gone = false, buf = '';
    const dec = new TextDecoder();
    (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n')) >= 0) {
            const r = parseInfoLine(buf.slice(0, i));
            buf = buf.slice(i + 1);
            if (r && r.kind === kind && !got) got = r;
          }
        }
      } catch { /* the port went away */ }
      gone = true;
    })();
    const t0 = Date.now();
    while (!got && !gone && Date.now() - t0 < timeoutMs) {
      try { await writer.write(new TextEncoder().encode(line)); } catch { break; }
      for (let w = 0; w < 7 && !got && !gone; w++) await sleep(100);
    }
    return got;
  } finally {
    try { if (reader) { await reader.cancel(); reader.releaseLock(); } } catch { /* already gone */ }
    try { if (writer) writer.releaseLock(); } catch { /* already gone */ }
    try { await port.close(); } catch { /* the board restarted */ }
  }
}

// { ok: true, info } with the board's /api/info fields; { ok: false, silent: true } when nothing espLadder answered
// (a blank board, other firmware, or espLadder older than USB_INFO_FW); { ok: false, text } when the port could not be used.
// The wait is longer than a board needs to start (about 7 s with Ethernet).
export async function usbInfo(port, timeoutMs = 10000) {
  if (!port) return { ok: false, text: 'No port was picked.' };
  try {
    const r = await ask(port, usbInfoLine(), 'INFO', timeoutMs);
    return r ? { ok: true, info: r.info } : { ok: false, silent: true };
  } catch (e) {
    return { ok: false, text: `Could not use the port: ${e && e.message ? e.message : e}. Close anything else using it (a serial monitor, another build).` };
  }
}

// { ok: true, run } or { ok: false, text }.
export async function usbSetRun(port, on, timeoutMs = 6000) {
  if (!port) return { ok: false, text: 'No port was picked.' };
  try {
    const r = await ask(port, usbRunLine(on), 'RUN', timeoutMs);
    return r ? { ok: true, run: r.run } : { ok: false, text: `The board did not answer over USB. Run and Stop over USB need firmware ${USB_INFO_FW} or newer.` };
  } catch (e) {
    return { ok: false, text: `Could not use the port: ${e && e.message ? e.message : e}.` };
  }
}
