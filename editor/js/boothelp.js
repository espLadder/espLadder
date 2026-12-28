// Boards that only take new firmware while their BOOT button is held, and the wait for a board that stays silent.
// The upload tool (esptool, run by PlatformIO) says so when the board never entered upload mode; this file reads that
// text, shows the steps, remembers which boards needed them, and keeps the wait after an upload endless but cancellable.
// No page code here except the two small functions that draw (bootDialog, busyCancel); the rest is plain and tested.

export const BOOT_TITLE = 'Hold the BOOT button';
export const BOOT_STEPS = '1. Unplug the board.\n2. Hold BOOT while you plug it back in.\n3. Let go of BOOT.\n4. Press Try again.\n\nIf it has a RESET button, you can hold BOOT and tap RESET instead.';
export const SILENT_TEXT = 'Unplug the board and plug it back in, or press RESET if it has one.';
export const SILENT_AFTER_MS = 10000;
export const BOOT_CANCELLED = -2;   // the exit code uploadWithBoot gives when the person cancels the steps

// esptool 4.8.6 and 5 (loader.py) print one of these when the chip never answered the upload request:
//   "A fatal error occurred: Failed to connect to ESP32: No serial data received."
//   "Failed to connect to ESP32-S3: Wrong boot mode detected (0x8)! The chip needs to be in download mode."
//   "Failed to connect to ESP32: Invalid head of packet (0x36): Possible serial noise or corruption."
// "Failed to connect to <chip>" starts every one of them. A port that cannot be opened has other words ("Could not open
// <port>, the port is busy or doesn't exist."), and a build that failed never reaches the upload tool.
const CONNECT = [
  /Failed to connect to ESP\S*/i,
  /No serial data received/i,
  /Wrong boot mode detected/i,
  /Invalid head of packet/i,
];
const COMPILE_ERROR = /\berror: |compilation terminated|undefined reference to|\*\*\* \[\.pio[^\]]*\.o\] Error/;
const PORT_ERROR = /Could not open |port is busy or doesn't exist|could not open port|Permission denied|No such file or directory: '?\/dev|PermissionError|Please specify `?upload_port|Error: Could not find the board/i;

// Did the upload fail because the board was not in upload mode? text is what the tool printed (colours and all).
export function needsBoot(text) {
  const t = String(text ?? '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  if (!CONNECT.some((r) => r.test(t))) return false;
  if (COMPILE_ERROR.test(t) && !/A fatal error occurred/i.test(t)) return false;   // a build error, whatever else was printed
  if (PORT_ERROR.test(t) && !/Failed to connect to ESP/i.test(t)) return false;
  return true;
}

// The port to use after a replug may have a new name. Keeps the one that is still there, else the only board there is,
// else '' (let the caller decide). ports is the helper's list: [{ port, desc }].
export function portAfterReplug(ports, wanted) {
  const list = Array.isArray(ports) ? ports : [];
  if (wanted && list.some((p) => p.port === wanted)) return wanted;
  const real = list.filter((p) => p.desc && p.desc !== 'n/a');
  return real.length === 1 ? real[0].port : '';
}

// ---------- the boards that needed BOOT, on this computer ----------
const KEY = 'esp32-ladder-boot-boards';
function store(storage) { try { return storage || globalThis.localStorage || null; } catch { return null; } }
export function bootBoards(storage) {
  const s = store(storage);
  try { const a = JSON.parse(s ? s.getItem(KEY) || '[]' : '[]'); return Array.isArray(a) ? a.filter((x) => typeof x === 'string') : []; } catch { return []; }
}
export const needsBootBoard = (id, storage) => !!id && bootBoards(storage).includes(id);
function save(list, storage) { const s = store(storage); try { if (s) s.setItem(KEY, JSON.stringify(list)); } catch { /* storage may be blocked */ } }
export function rememberBoot(id, storage) { if (id && !needsBootBoard(id, storage)) save([...bootBoards(storage), id], storage); }
export function forgetBoot(id, storage) { if (needsBootBoard(id, storage)) save(bootBoards(storage).filter((x) => x !== id), storage); }

// ---------- upload with the BOOT steps ----------
// opts: boardId; route (the port picked beside Download, '' for the first one); upload(port, onText) -> exit code;
// ask({ ok, skip }) -> 'go' | 'skip' | 'cancel' (shows the steps); ports() -> the helper's port list; storage (tests).
// A board that needed BOOT before shows the steps first (button Upload, and the small "This board does not need it").
// A failed upload that reads as "not in upload mode" shows them with Try again and goes again with no other question.
// Resolves { code, cancelled?, text } where code 0 is a good upload.
export async function uploadWithBoot(opts) {
  const { boardId, route = '', upload, ask, ports = async () => [], storage } = opts;
  const usbRoute = !route.startsWith('wifi:') && !route.startsWith('aota:');
  let first = needsBootBoard(boardId, storage), stepsSkipped = false;
  for (;;) {
    if (first) {
      const a = await ask({ ok: 'Upload', skip: true });
      if (a === 'cancel') return { code: BOOT_CANCELLED, cancelled: true, text: '' };
      if (a === 'skip') stepsSkipped = true;
      first = false;
    }
    let port = route;
    if (usbRoute && route) { try { port = portAfterReplug(await ports(), route) || route; } catch { port = route; } }
    let text = '';
    const code = await upload(port, (s) => { text += s; });
    if (code === 0) {
      if (stepsSkipped) forgetBoot(boardId, storage);   // it worked without BOOT: this board does not need it
      return { code, port, text };
    }
    if (!needsBoot(text)) return { code, port, text };
    rememberBoot(boardId, storage);
    stepsSkipped = false;
    const a = await ask({ ok: 'Try again', skip: false });
    if (a === 'cancel') return { code: BOOT_CANCELLED, cancelled: true, port, text };
  }
}

// ---------- waiting for a silent board ----------
// What the waiting box says: the caller's text for the first 10 s, then the RESET advice.
export const waitText = (say, elapsedMs) => (elapsedMs >= SILENT_AFTER_MS ? SILENT_TEXT : say);
// A sleep that ends early when the wait is cancelled. state is { cancelled }.
export async function nap(ms, state, step = 100) {
  for (let t = 0; t < ms && !state.cancelled; t += step) await new Promise((r) => setTimeout(r, Math.min(step, ms - t)));
}

// ---------- the two small pieces of page ----------
// The popup with the steps. Resolves 'go', 'cancel' or (skip true) 'skip'. Enter does the first button, Escape cancels.
export function bootDialog(doc, { ok = 'Try again', skip = false } = {}) {
  return new Promise((resolve) => {
    const m = doc.getElementById('askModal');
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
    m.setAttribute('aria-label', BOOT_TITLE);
    m.innerHTML = `<div class="dlbox"><h3>${esc(BOOT_TITLE)}</h3><p class="small askText">${esc(BOOT_STEPS)}</p>
      <div class="row"><button id="bootGo" class="primary">${esc(ok)}</button><button id="bootNo">Cancel</button>${skip ? '<button id="bootSkip" class="small" style="margin-left:auto">This board does not need it</button>' : ''}</div></div>`;
    m.classList.remove('hidden');
    let done = false;
    const finish = (v) => {
      if (done) return; done = true;
      doc.defaultView.removeEventListener('keydown', key, true);
      m.classList.add('hidden'); m.innerHTML = ''; m.onmousedown = null;
      resolve(v);
    };
    const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); finish('cancel'); } };
    doc.defaultView.addEventListener('keydown', key, true);
    m.onmousedown = (e) => { if (e.target === m) finish('cancel'); };
    doc.getElementById('bootGo').onclick = () => finish('go');
    doc.getElementById('bootNo').onclick = () => finish('cancel');
    if (skip) doc.getElementById('bootSkip').onclick = () => finish('skip');
    doc.getElementById('bootGo').focus();
  });
}

// Adds a Cancel button to the waiting box (the panel app.js draws as `.busy`), once. onCancel runs when it is pressed.
export function busyCancel(busyEl, onCancel) {
  if (!busyEl || busyEl.querySelector('.busycancel')) return;
  const b = busyEl.ownerDocument.createElement('button');
  b.className = 'busycancel small';
  b.textContent = 'Cancel';
  b.onclick = () => { b.disabled = true; b.textContent = 'Cancelling...'; onCancel(); };
  busyEl.appendChild(b);
}
