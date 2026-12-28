// Gives a board its WiFi login over the USB cable, for a board that cannot be reached any other way.
// The firmware (main.cpp, serialWifiLine) reads one line from its serial port:
//   ESPLADDER-WIFI <ssid as hex> <password as hex, or - for an open network>
// and answers ESPLADDER-WIFI OK or ESPLADDER-WIFI ERR <why>. Hex keeps names with spaces or odd characters intact.
// The port is reached through the local helper (helperserial.js), so any browser or app window works; with no helper the
// page falls back to Web Serial, which Chrome and Edge offer on localhost and https pages only.
import { serialSupported, pickSerialPort } from './helperserial.js';

export const WIFI_USB_FW = '0.2.26';   // firmware that reads the line

const hex = (s) => Array.from(new TextEncoder().encode(s), (b) => b.toString(16).padStart(2, '0')).join('');
const bytes = (s) => new TextEncoder().encode(String(s ?? '')).length;

// Why this login cannot be sent, or null when it can. Same limits as the firmware.
export function checkWifiUsb(ssid, pass) {
  const s = String(ssid ?? ''), p = String(pass ?? '');
  if (!s) return 'Type the WiFi name (SSID) first.';
  if (bytes(s) > 32) return 'The WiFi name can be at most 32 bytes.';
  if (p && (bytes(p) < 8 || bytes(p) > 63)) return 'The WiFi password must be 8 to 63 characters, or empty for an open network.';
  return null;
}

// The line the board reads, newline included.
export const wifiUsbLine = (ssid, pass) => `ESPLADDER-WIFI ${hex(String(ssid))} ${pass ? hex(String(pass)) : '-'}\n`;

// What the board has said so far: { ok: true }, { err: 'ssid' }, or null while it has said nothing about this.
export function parseWifiReply(text) {
  for (const raw of String(text).split(/\r?\n/)) {
    const ln = raw.trim();
    if (ln === 'ESPLADDER-WIFI OK') return { ok: true };
    const m = /^ESPLADDER-WIFI ERR (\S+)/.exec(ln);
    if (m) return { err: m[1] };
  }
  return null;
}

export const ERR_TEXT = {
  format: 'The board could not read the line. Try again.',
  ssid: 'The board refused the WiFi name (1 to 32 bytes).',
  password: 'The board refused the password (8 to 63 characters, or empty).',
  store: 'The board could not save the login. Try again.',
};

export const usbWifiSupported = serialSupported;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Asks the person to pick the board's port, then sends the line until the board answers. Opening a port can restart
// a board (the cable's DTR and RTS lines), so the line is repeated while it boots. Resolves { ok: true } or { err }.
// say(text) reports progress; the password is never put in any text.
export async function sendWifiOverUsb(ssid, pass, say = () => {}, timeoutMs = 20000, env = null, wanted = '') {
  const bad = checkWifiUsb(ssid, pass);
  if (bad) return { err: 'input', text: bad };
  if (!usbWifiSupported(env)) return { err: 'unsupported', text: 'This page cannot use the USB port. Start espLadder\'s helper with PlatformIO installed, or use Chrome or Edge on localhost.' };
  let port;
  try { port = await pickSerialPort(env, wanted); } catch (e) { return { err: 'noport', text: e.message }; }
  if (!port) return { err: 'cancelled', text: 'No port was picked.' };
  let reader = null, writer = null;
  try {
    await port.open({ baudRate: 115200 });
    // both lines low keeps the cable from putting the board into its flashing mode
    try { await port.setSignals({ dataTerminalReady: false, requestToSend: false }); } catch { /* not every cable lets go of them */ }
    say('Sending the WiFi login over USB...');
    reader = port.readable.getReader();
    writer = port.writable.getWriter();
    let text = '', result = null;
    const dec = new TextDecoder();
    const pump = (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          text += dec.decode(value, { stream: true });
          result = parseWifiReply(text);
          if (result) break;
        }
      } catch { /* the board restarted and the port went away: the answer, if any, is already read */ }
    })();
    const line = new TextEncoder().encode(wifiUsbLine(ssid, pass));
    const t0 = Date.now();
    while (!result && Date.now() - t0 < timeoutMs) {
      try { await writer.write(line); } catch { break; }
      await sleep(700);
    }
    if (!result) await Promise.race([pump, sleep(300)]);
    if (result && result.ok) return { ok: true };
    if (result) return { err: result.err, text: ERR_TEXT[result.err] || `The board answered: ${result.err}.` };
    return { err: 'silent', text: `The board did not answer. It needs firmware ${WIFI_USB_FW} or newer (Controller Properties, Firmware, Build and upload), and the port must be the board's.` };
  } catch (e) {
    return { err: 'open', text: `Could not use the port: ${e && e.message ? e.message : e}. Close anything else using it (a serial monitor, another build).` };
  } finally {
    try { if (reader) { await reader.cancel(); reader.releaseLock(); } } catch { /* already gone */ }
    try { if (writer) writer.releaseLock(); } catch { /* already gone */ }
    try { await port.close(); } catch { /* the board restarted */ }
  }
}
