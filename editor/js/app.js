import { tagMembers, PIN_KINDS, isPinKind, isInKind, kindLabel, PULSE_EDGES, REAL_MEMBERS, tagLayout, flattenBranches, emptyProject, newProject, newTag, validName, tagByName, tagSlot, getSeq, getEl, splitElPath, DT_SIZE, CONTACTS, COILS, KINDS, kindsFor, deviceSources, deviceSource, INSTR_NAMES, INSTR, isBox, isOutputLike, adopt, slotBase, compactSlots, slotUsage, slotLayout, presetValues, presetChanges, ownOnsTags, bumplessOver, TYPES, MEMBERS, BOOL_MEMBERS, TIMERS, COUNTERS, PROG_MODE_NAMES, PARAM_LABEL, parseRef, EDITOR_FW, CORE_LOAD_FW, MQTT_DEV_FW, RETAIN_FW, PKG_FW, TP_FW, INSTR_HINT, tpTagNames } from './model.js';
import { compileProject } from './compiler.js';
import { parsePackage, crc32, OLD_PACKAGE } from './package.js';
import { scan, createRuntime, initTable, applyForces } from './vm.js';
import { flowRung } from './flow.js';
import { renderRung, rungNeed } from './render.js';
import * as dev from './device.js';
import { BOARD, BOARD_EDITOR_FW } from './model.js';
import { boardCopy, packProject, unpackProject, storedState, PROJECT_FW } from './projstore.js';
import { createLibView } from './libview.js';
import { checkBoard, boardSource, pinLabel, hasWifi } from './boardcheck.js';
import { mountBoardForm } from './boardform.js';
import { openBrowse } from './browse.js';
import { registryList, registryEntry } from './regclient.js';
import { unmetRequires, planRequires, requiredSettings } from './requires.js';
import { helperEditorBundle, helperStream, helperEnv, helperDiscover, helperPorts, helperRun as helperRunRaw, libApply, libPreview, libReveal, boardApply, setBeforeBuild, exportBin, exportBinFile, libStoreList, libStoreEntry, libStoreSave, bgBuildStart, bgBuildStatus } from './helper.js';
import { embedHeader } from './exportcpp.js';
import { NET_MODES, checkNet, netText, addrText, wifiText } from './netcfg.js';
import { SKILLS } from './skilltext.js';
import { subUnit, rangeLabel, hasPins, channelCount, libraryPins, pinByNumber, libPinLabel, suggestFirst, fillPins, pickablePins, pinNumberProblem, pinNameProblem, renumberPin } from './libpins.js';
import { getManifest, resolveLib, newLibInstance, newLibElement, manifestHash, manName, checkManifest, aboutLib, requiresSnippet, libPins, cmpVersion, notesSince, manifestDiff } from './libs.js';
import { generateGlue } from './libgen.js';
import { libFilesSummary } from './libfiles.js';
import { updateInfo, updateCheck, updateApply, setAutoCheck, setUpdateSource, updateMenuLabel, MANUAL as UPD_MANUAL } from './update.js';
import { createTrendUI } from './trendui.js';
import { HELP, GO_LABEL, helpFor, helpById } from './help.js';
import { START } from './start.js';
import { buildMqttMap, MQTT_MODES, mqttTopicOf, strayBraces, mqttConnStatus } from './mqtt.js';
import { initTouch, initDrawer, touchLifted } from './touch.js';
import * as conlog from './conlog.js';
import { uploadWithBoot, bootDialog, busyCancel, waitText, nap, portAfterReplug, BOOT_CANCELLED } from './boothelp.js';
import { sendWifiOverUsb as sendWifiOverUsbRaw, WIFI_USB_FW } from './usbwifi.js';
import { sendProgramOverUsb as sendProgramOverUsbRaw, pickUsbPort, usbProgSupported } from './usbprog.js';
import { usbInfo as usbInfoRaw, usbSetRun as usbSetRunRaw, USB_INFO_FW } from './usbinfo.js';
import { readProjectOverUsb as readProjectOverUsbRaw, PROJ_USB_FW } from './usbproj.js';
import * as usblink from './usblink.js';
import { spCheck, spText, spSummary, spStatus, SP_DEF_NTP } from './sparkplug.js';
import { isBitEl, parseForceInput, forcesOnTag, clearTagForces, forceList, forceSlots, forceText, forceOf, setForce, clearForce, clearAllForces, forcedRefs, forces as forceArr, forcesOn, checkForce, canForce, normForce, forceText1, forceSummary, toggleTarget, MAX_FORCES, FORCE_FW, SET_FW } from './force.js';
// While Online the USB port is held by usblink.js. What opens the port itself (the older USB lines, a firmware upload) waits
// for it to let go, and the port is given back afterwards.
const usbExcl = (f) => async (...a) => { const back = await usblink.pause(); try { return await f(...a); } finally { back(); } };
const sendWifiOverUsb = usbExcl(sendWifiOverUsbRaw), sendProgramOverUsb = usbExcl(sendProgramOverUsbRaw), usbInfo = usbExcl(usbInfoRaw), usbSetRun = usbExcl(usbSetRunRaw), readProjectOverUsb = usbExcl(readProjectOverUsbRaw);
const helperRun = (action, ...a) => (action === 'upload' ? usbExcl(helperRunRaw)(action, ...a).finally(() => usbNew.clear()) : helperRunRaw(action, ...a));

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const STORE = 'esp32-ladder-project';

let boards = [];
let project;
let mode = 'edit'; // edit | sim | live
let tab = 'program';
let sel = null;
let compileResult = null;
let trendUI = null;
let libView = null, libViewIx = 0; // library viewer tab (libview.js) and which library instance it shows
let simPkg = null, simRt = null, simLast = 0, simTimer = null, liveTimer = null, polling = false, lastBits = '';
let live = { ok: false, run: false, scan: '' };   // asking: Online just started and the board has not answered or failed yet
let liveProg = null; // online: own run time of each program in microseconds, from the board (last and longest)
let helper = null;
const dt = new Int32Array(DT_SIZE);
const fdt = new Float32Array(dt.buffer);
const undoStack = [], redoStack = [];
let pendingNewTags = [];   // tags created in the current inline-edit session, shown in table on Enter
let isTabCommit = false;   // true while Tab is moving between fields (suppress popup until the last field)
let newTagSessionDepth = 0; // undo depth at the start of the edit session, for Cancel

// Editing is allowed in Edit mode and in Online mode (online edit pushes changes to the running device).
const ed = () => mode === 'edit' || mode === 'live';
// espLadder has no boards of its own. A board is a definition: added (pasted or from Browse), kept on this computer
// ("my boards") and inside the project file. A project's own copy wins, so a board edited for "this project only"
// changes nothing for other projects. `boards` is only what a page built for a board carries with it (none, today).
const BOARDS_KEY = 'esp32-ladder-boards';
function savedBoards() { try { const v = JSON.parse(localStorage.getItem(BOARDS_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } }
function saveMyBoards(list) { try { localStorage.setItem(BOARDS_KEY, JSON.stringify(list)); } catch { /* storage may be blocked, the project keeps its own copy */ } }
function allBoards() {
  const out = [];
  for (const d of [...boards, ...savedBoards(), ...(project && Array.isArray(project.customBoards) ? project.customBoards : [])]) {
    const r = checkBoard(d);
    if (!r.errors.length) { const i = out.findIndex((b) => b.id === r.board.id); if (i >= 0) out[i] = r.board; else out.push(r.board); }
  }
  return out;
}
// What the editor works with before a board is picked: no pins, nothing to build or download to.
const NO_BOARD = Object.freeze({ id: '', name: 'No board yet', none: true, chip: '', network: [], pins: [], reserved: [], pio: { board: '', flags: [], extra: [] } });
const board = () => (project.board && allBoards().find((b) => b.id === project.board)) || NO_BOARD;

// ---------- dialogs: one set of manners for every popup ----------
// Each popup (.modal) is filled and shown by its own function, so none of them agreed on what a dialog does.
// This watches all of them and adds what a desktop dialog has: focus goes in when one opens, Tab stays inside,
// Enter presses the default button, and focus goes back to what had it before. Escape for the popups that
// do not handle it themselves is in the global key handler.
const MODAL_FOCUSABLE = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [tabindex]:not([tabindex="-1"])';
const modalsOpen = () => [...document.querySelectorAll('.modal')].filter((m) => !m.classList.contains('hidden'));
const focusableIn = (root) => [...root.querySelectorAll(MODAL_FOCUSABLE)].filter((el) => !el.disabled && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden');
let lastOutsideFocus = null;
// Things drawn as a div or span that act like a button (sidebar rows, program chips, the status pills) answer
// Enter and Space when they have focus.
document.addEventListener('keydown', (e) => {
  const t = e.target;
  if ((e.key === 'Enter' || e.key === ' ') && t && t.getAttribute && t.getAttribute('role') === 'button' && !/^(BUTTON|A|INPUT|SELECT|TEXTAREA)$/.test(t.tagName)) { e.preventDefault(); t.click(); }
});
function initModals() {
  document.addEventListener('focusin', (e) => { if (!e.target.closest('.modal, .ctxmenu, .tagdlg, #tagstbl, #tagsug, #dlgsug')) lastOutsideFocus = e.target; });
  const openers = new WeakMap(), was = new WeakMap();
  const intoDialog = (m) => {
    if (m.contains(document.activeElement)) return;           // the popup already put focus where it wants it
    const all = focusableIn(m);
    const field = all.find((el) => el.matches('input:not([type=checkbox]):not([type=radio]):not([type=button]), textarea, select'));
    const target = field || m.querySelector('button.primary:not(:disabled)');
    if (target) return target.focus();
    const box = m.querySelector('.dlbox, .modalbox') || m;
    box.setAttribute('tabindex', '-1'); box.focus();
  };
  const watch = new MutationObserver((list) => {
    for (const rec of list) {
      const m = rec.target, vis = !m.classList.contains('hidden');
      if (vis === !!was.get(m)) continue;
      was.set(m, vis);
      if (vis) { openers.set(m, lastOutsideFocus); intoDialog(m); }
      else {
        const o = openers.get(m), a = document.activeElement;
        if (a && a !== document.body && !m.contains(a)) continue;   // focus is somewhere sensible already
        const rest = modalsOpen().pop();
        if (rest) intoDialog(rest); else if (o && o.isConnected && !o.disabled) o.focus();
      }
    }
  });
  document.querySelectorAll('.modal').forEach((m) => { was.set(m, !m.classList.contains('hidden')); watch.observe(m, { attributes: true, attributeFilter: ['class'] }); });
  document.addEventListener('keydown', (e) => {
    const top = modalsOpen().pop();
    if (!top) return;
    if (e.key === 'Tab') {                                    // keep Tab inside the dialog
      const items = focusableIn(top);
      if (!items.length) { e.preventDefault(); return; }
      const i = items.indexOf(document.activeElement);
      if (i < 0) { e.preventDefault(); items[e.shiftKey ? items.length - 1 : 0].focus(); }
      else if (e.shiftKey && i === 0) { e.preventDefault(); items[items.length - 1].focus(); }
      else if (!e.shiftKey && i === items.length - 1) { e.preventDefault(); items[0].focus(); }
    }
  }, true);
  document.addEventListener('keydown', (e) => {               // Enter presses the default button, unless a popup already took it
    if (e.key !== 'Enter' || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return;
    const top = modalsOpen().pop();
    if (!top || !top.contains(e.target) && e.target !== document.body) return;
    if (e.target.closest && e.target.closest('button, a, textarea, select, summary')) return;
    if (e.target.tagName === 'INPUT' && !/^(checkbox|radio)$/.test(e.target.type)) return;
    const go = top.querySelector('button.primary:not(:disabled)');
    if (go && go.getClientRects().length) { e.preventDefault(); go.click(); }
  });
}

// A question with its own styled dialog, instead of the browser's confirm() and prompt() boxes. Resolves true or
// false for a confirmation, the typed text (or null) when `input` is given. A destructive question starts on
// Cancel, so Enter alone never does the damage. Escape and a click outside both cancel.
// extra: { label, run } adds a button that runs something and leaves the dialog open (the About box uses it for Copy ID and version).
function askDialog({ title, text = '', input = null, ok = 'OK', cancel = 'Cancel', danger = false, wide = false, extra = null }) {
  return new Promise((resolve) => {
    const m = $('#askModal');
    const field = input ? `<div class="fg"><label for="askIn">${esc(input.label || '')}</label><input id="askIn" ${input.number ? 'type="number" min="1"' : ''} value="${esc(input.value ?? '')}" spellcheck="false" autocomplete="off"></div>` : '';
    m.setAttribute('aria-label', title);
    m.innerHTML = `<div class="dlbox" ${wide ? 'style="max-width:640px;width:92vw"' : ''}><h3>${esc(title)}</h3>${text ? `<p class="small askText">${esc(text)}</p>` : ''}${field}
      <div class="row"><button id="askOk" class="${danger ? 'danger' : 'primary'}">${esc(ok)}</button>${cancel ? `<button id="askNo">${esc(cancel)}</button>` : ''}${extra ? `<button id="askExtra">${esc(extra.label)}</button>` : ''}</div></div>`;
    m.classList.remove('hidden');
    let done = false;
    const finish = (v) => {
      if (done) return; done = true;
      window.removeEventListener('keydown', key, true);
      m.classList.add('hidden'); m.innerHTML = ''; m.onmousedown = null;
      resolve(v);
    };
    const yes = () => finish(input ? $('#askIn').value : true);
    const no = () => finish(input ? null : false);
    const key = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); no(); }
      else if (e.key === 'Enter' && e.target.id === 'askIn') { e.preventDefault(); e.stopImmediatePropagation(); yes(); }
    };
    window.addEventListener('keydown', key, true);   // on window, so it runs before the capture handlers other popups keep on document
    m.onmousedown = (e) => { if (e.target === m) no(); };
    $('#askOk').onclick = yes;
    if ($('#askNo')) $('#askNo').onclick = no;
    if (extra && $('#askExtra')) $('#askExtra').onclick = async (e) => { const b = e.currentTarget; const was = b.textContent; b.textContent = (await extra.run()) ? extra.done || 'Done' : 'Could not copy'; setTimeout(() => { if (b.isConnected) b.textContent = was; }, 1500); };
    if (input) { $('#askIn').focus(); $('#askIn').select(); }
    else if (danger && $('#askNo')) $('#askNo').focus();
    else $('#askOk').focus();
  });
}
const askConfirm = (title, text, ok = 'OK', danger = false) => askDialog({ title, text, ok, danger });

// ---------- console (errors and download messages, bottom of the window) ----------
// Unpinned, it shows when an error arrives and hides itself a few seconds later. Pinned, it stays until closed.
const con = { lines: [], pinned: false, open: false, timer: null, hover: false };
try { con.pinned = localStorage.getItem('esp32-ladder-console-pin') === '1'; } catch { /* storage may be blocked */ }
// key: the name of a kind of problem ('download', 'board', ...). A new line with a key replaces the old one, and consClear(key)
// takes it off when the same thing next works (see conlog.js). consSettle() turns the errors with no key into grey lines.
function cons(level, msg, show, fix, key) {
  const t = new Date();
  let fx = null;
  if (fix && fix.label && fix.run) { fx = { id: ++fixSeq, label: fix.label }; FIXES.set(fx.id, fix.run); }
  con.lines = conlog.add(con.lines, { level, msg, at: t.toLocaleTimeString([], { hour12: false }), fix: fx, key: key || '' });
  if (level === 'error') queueMicrotask(updatePill);
  if (show || (con.open && level !== 'info')) { con.open = true; }
  renderConsole();
  armConsoleHide();
}
// Only compile errors pop the console open (see changed and consoleErrors); other failures go to the log, the red pill and a toast
// acting > 0 while Download or Run/Stop runs: a problem that stops one of those opens the Console; any other problem only
// adds to its count. fix: { label, run } puts a clickable fix at the end of the line.
let acting = 0;
const FIXES = new Map(); let fixSeq = 0;
const fail = (msg, fix, key) => { cons('error', msg, acting > 0, fix, key); toast(msg.length > 160 ? msg.slice(0, 157) + '...' : msg); };
// The program's own errors are already listed live above the log (and go away as they are fixed), so they are not copied here:
// only the one line saying what stopped, which goes at the next Download.
function consoleErrors(list, title) {
  cons('error', title, !con.pinned, null, 'download');
}
function consClear(key) {
  const n = con.lines.length;
  con.lines = conlog.clear(con.lines, key);
  if (con.lines.length !== n) { renderConsole(); updatePill(); }
}
function consSettle() {
  if (!con.lines.some((l) => l.level === 'error' && !l.key)) return;
  con.lines = conlog.settle(con.lines); renderConsole(); updatePill();
}
function armConsoleHide() {
  clearTimeout(con.timer);
  if (con.pinned || !con.open) return;
  con.timer = setTimeout(() => { if (!con.pinned && !con.hover) { con.open = false; renderConsole(); } else armConsoleHide(); }, 7000);
}
function renderConsole() {
  const el = $('#console');
  if (!el) return;
  el.classList.toggle('hidden', !con.open);
  document.body.classList.toggle('consoleOpen', con.open);
  if (!con.open) return;
  const r = compileResult;
  const diag = !r ? [] : [...r.errors.map((e) => ({ level: 'error', msg: e.loc && !String(e.msg).startsWith(e.loc) ? `${e.loc}: ${e.msg}` : e.msg })), ...r.warnings.map((e) => ({ level: 'warn', msg: e.msg }))];
  const nErr = conlog.errorCount(con.lines, r ? r.errors.length : 0), nWarn = r ? r.warnings.length : 0;
  $('#conCount').textContent = [nErr ? `${nErr} error${nErr > 1 ? 's' : ''}` : '', nWarn ? `${nWarn} warning${nWarn > 1 ? 's' : ''}` : ''].filter(Boolean).join(', ');
  $('#conPin').classList.toggle('on', con.pinned);
  $('#conPin').textContent = con.pinned ? 'Pinned' : 'Pin';
  const body = $('#conBody');
  const hl = (msg) => { const h = helpFor(msg); return h ? ` <a class="conlink helplink" data-help="${h.id}" title="Open Help: ${esc(h.title)}">Help</a>` : ''; };
  const head = !r ? '' : r.ok && !r.warnings.length ? `<div class="cl info">Compiles cleanly. ${r.stats.rungs} rung${r.stats.rungs === 1 ? '' : 's'}, ${r.stats.tags} tags, ${r.stats.codeBytes} bytes of code, ${r.stats.inputs} input${r.stats.inputs === 1 ? '' : 's'} and ${r.stats.outputs} output${r.stats.outputs === 1 ? '' : 's'} mapped to pins.</div>` : diag.map((l) => `<div class="cl ${l.level}">${esc(l.level === 'error' ? 'Error' : 'Warning')}: ${esc(l.msg)}${hl(l.msg)}</div>`).join('');
  body.innerHTML = head + con.lines.map((l) => {
    const h = helpFor(l.msg);
    const txt = esc(l.msg).replace(/\(error (\d+)\)/g, (m, n) => `<a class="conlink" data-help="err-${n}" title="Open Help">(error ${n})</a>`);
    const fx = l.fix && FIXES.has(l.fix.id) ? ` <a class="conlink fixlink" data-fix="${l.fix.id}" role="button" tabindex="0">${esc(l.fix.label)}</a>` : '';
    return `<div class="cl ${l.level}"><span class="ct">${esc(l.at)}</span> ${txt}${fx}${h && !/\(error \d+\)/.test(l.msg) && l.level !== 'info' ? hl(l.msg) : ''}</div>`;
  }).join('');
  body.scrollTop = body.scrollHeight;
}
function initConsole() {
  const el = $('#console');
  el.addEventListener('mouseenter', () => { con.hover = true; });
  el.addEventListener('mouseleave', () => { con.hover = false; armConsoleHide(); });
  $('#conPin').addEventListener('click', () => {
    con.pinned = !con.pinned;
    try { localStorage.setItem('esp32-ladder-console-pin', con.pinned ? '1' : '0'); } catch { /* ignore */ }
    renderConsole(); armConsoleHide();
  });
  $('#conBody').addEventListener('click', (e) => {
    const f = e.target.closest('[data-fix]');
    if (f) { const run = FIXES.get(+f.dataset.fix); if (run) { FIXES.delete(+f.dataset.fix); renderConsole(); run(); } return; }
    const a = e.target.closest('[data-help]'); if (a) openHelp(a.dataset.help);
  });
  $('#conClear').addEventListener('click', () => { con.lines = []; FIXES.clear(); renderConsole(); updatePill(); });
  $('#conClose').addEventListener('click', () => { con.open = false; renderConsole(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'F12' || (e.ctrlKey && e.key === '`')) { e.preventDefault(); con.open = !con.open; renderConsole(); armConsoleHide(); } });
  if (con.pinned) { con.open = true; renderConsole(); }
}

// ---------- persistence and undo ----------
function persist() { try { localStorage.setItem(STORE, JSON.stringify(project)); } catch { /* storage may be blocked */ } }
let noSnap = false;
function snap() { if (noSnap) return; undoStack.push(JSON.stringify(project)); if (undoStack.length > 60) undoStack.shift(); redoStack.length = 0; }
function undo(redo) {
  const from = redo ? redoStack : undoStack, to = redo ? undoStack : redoStack;
  if (!from.length) return;
  to.push(JSON.stringify(project));
  const top = project.slotTop | 0, seq = project.slotSeq | 0;
  project = adopt(JSON.parse(from.pop()));
  project.slotTop = Math.max(project.slotTop | 0, top); project.slotSeq = Math.max(project.slotSeq | 0, seq);  // a slot handed out stays burned, so undoing a tag cannot hand its slot to another one
  sel = null;
  changed();            // saved too: an undo that is not saved comes back after a reload
}
function changed(skipPersist) {
  if (flattenBranches(project)) sel = null;
  if (!skipPersist) persist();
  compileResult = compileProject(project, board());
  if (compileResult.ok) consClear('download');   // "stopped: the program has errors" is no longer true
  renderConsole();
  if (mode === 'live') sendPresets(true);   // first: it puts the new number in the live table, so the box shows it
  renderAll();
  if (mode === 'live') schedulePush();
  bgNoteChange();
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3500);
}

// ---------- program tab ----------
function flowFor(ri) { return mode === 'edit' ? null : flowRung(project, project.rungs[ri], ri, dt).map; }
const rungsWidth = () => Math.max(0, ($('#rungs')?.clientWidth || 0) - 2);
function rungSvg(ri) { return renderRung(project, ri, { flow: flowFor(ri), sel, edit: ed(), forced: forcedRefs(project), forcesOn: forcesOn(project), minW: Math.max(rungsWidth(), ...project.rungs.map((_, i) => rungNeed(project, i))) }); }

// A wide rung is drawn smaller to fit, so its comment line has to shrink with it or it covers the tag names.
function fitComments() {
  const s = $('#rungs svg.rungsvg'), h = s ? s.getBoundingClientRect().height : 0;
  if (h) $('#rungs').style.setProperty('--rs', Math.min(1, h / s.height.baseVal.value).toFixed(3));
}
function renderProgram() {
  const rungs = project.rungs.map((r, ri) => `
    <div class="rung" data-ri="${ri}">
      <div class="runghead">
        <input class="comment" data-ri="${ri}" value="${esc(r.comment)}" placeholder="Rung comment" ${ed() ? '' : 'disabled'}>
      </div>
      <div class="svgwrap">${rungSvg(ri)}</div>
    </div>`).join('');
  $('#rungs').innerHTML = rungs + (ed() ? `<button class="addrung" data-act="rungadd" data-ri="${project.rungs.length - 1}">+ Add rung</button>` : '');
  fitComments();
  renderProgBar();
  fitPalette();
  renderProps();
  renderProblems();
  if (sel && sel.editField) { const f = sel.editField, path = sel.path; sel.editField = null; editInline(path, f); }
}

function refreshRungs() {
  if (tab !== 'program' || pressed) return;
  const wraps = document.querySelectorAll('#rungs .svgwrap');
  wraps.forEach((w, ri) => { if (project.rungs[ri]) w.innerHTML = rungSvg(ri); });
}

function renderProblems() {
  $('#problems').innerHTML = '';
}

function renderProps() {
  if ($('#props').hidden) return;
  const p = $('#props');
  if (!ed()) {
    p.innerHTML = mode === 'sim'
      ? '<h4>Simulation</h4><p class="muted">Runs the compiled bytecode in this browser. Double-click (double-tap on a touch screen) the symbol of a contact or coil to toggle its bit.</p>'
      : '<h4>Online</h4><p class="muted">Showing live data from the ESP32. Double-click or double-tap the symbol of a contact or coil to toggle a memory or output bit (inputs need a force). Switch to Edit to change the program, then download again.</p>';
    return;
  }
  if (!sel) { p.innerHTML = '<h4>Properties</h4><p class="muted">Click an instruction, then pick one from the bar to add it to the right. Or drag one from the bar onto a rung. Coils always go to the end.</p>'; return; }
  if (sel.kind === 'slot') { p.innerHTML = '<h4>Insert point</h4><p class="muted">Pick an instruction from the bar above, or drag one onto a dot (or press I, N, E, L, U, B). Left and Right arrows move the insert point.</p>'; return; }
  if (sel.kind === 'rung') {
    const r = rungRange(), n = r[1] - r[0] + 1;
    p.innerHTML = `<h4>${n > 1 ? `Rungs ${r[0]} to ${r[1]}` : `Rung ${r[0]}`}</h4>
      <p class="muted small">Shift-click another rung number to select several. Keys: Ctrl+C copy, Ctrl+X cut, Ctrl+V paste below, Delete, Alt+Up and Alt+Down move.</p>
      <button data-act="rcopy">Copy</button> <button data-act="rcut">Cut</button> <button data-act="rpaste" ${rungClip.length ? '' : 'disabled'}>Paste below</button>
      <h4 class="sub">Move</h4>
      <button data-act="rup" ${r[0] > 0 ? '' : 'disabled'}>&uarr; Move up</button> <button data-act="rdown" ${r[1] < project.rungs.length - 1 ? '' : 'disabled'}>Move down &darr;</button>
      <button class="danger" data-act="rdel">Delete ${n > 1 ? 'rungs' : 'rung'}</button>`;
    return;
  }
  const el = getEl(project, sel.path);
  if (!el) { sel = null; return renderProps(); }
  if (el.t === 'BR') {
    p.innerHTML = `<h4>Branch</h4><p class="muted">${el.legs.length} legs. Each leg is an alternate path (OR).</p>
      <button data-act="addleg">Add leg</button> <button data-act="rmleg" ${el.legs.length > 1 && !el.legs[el.legs.length - 1].length ? '' : 'disabled'}>Remove last leg</button>
      <h4 class="sub">Move</h4>
      <p class="muted small">Drag a side bar up or down to move it, sideways to stretch, or use these (Alt+Left and Alt+Right also work).</p>
      ${moveButtons(sel.path, true)}
      <button class="danger" data-act="delel">Delete branch</button>`;
    return;
  }
  p.innerHTML = `<h4>${el.t} <span class="muted">${INSTR_NAMES[el.t]}</span></h4>
    <label>Type <select id="elType">${[...CONTACTS, ...COILS].map((t) => `<option ${t === el.t ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
    <label>Tag <input id="elTag" data-sug="tag" value="${esc(el.tag)}" autocomplete="off" spellcheck="false"></label>
    <p class="muted small">Type a new name to create a tag, or pick an existing one. New tags start as memory, change them to input or output in the Tags tab. Click the tag name of a selected instruction to edit it there, or right-click it and choose Edit tag or Change type.</p>
    <h4 class="sub">Move</h4>
    ${moveButtons(sel.path, false)}
    <button class="danger" data-act="delel">Delete instruction</button>`;
  const inp = $('#elTag');
  if (inp && sel.focusTag) { sel.focusTag = false; inp.focus(); inp.select(); }
}

// Right-click, Edit tag or Change type (or a click on the name of a selected instruction): the tag name or the type turns into an input box.
// Every instruction you can type in place (library functions keep their own function list)
const TYPE_LIST = Object.keys(INSTR).filter((k) => k !== 'LIB');
// Point a library instruction at another function of its library (arguments go back to the defaults)
function setLibFn(el, nf) { el.fn = nf.id; el.args = nf.args.map((a) => a.default ?? ''); el.ret = nf.ret ? el.ret || '' : ''; }
// Change an element to another instruction: keep the fields both share, add the new ones empty, drop the rest
function setInstrType(el, v) {
  el.t = v;
  for (const k of ['tag', 'a', 'b', 'inLo', 'inHi', 'outLo', 'outHi', 'dest', 'prog']) { if (!INSTR[v].includes(k)) delete el[k]; else if (el[k] === undefined) el[k] = ''; }
}
// The editable lines of a box instruction, top to bottom (each one is edited in place on the box)
function boxFields(t) {
  if ([...TIMERS, 'CTU', 'CTD'].includes(t)) return ['tag', 'pre', 'acc'];
  if (['EQU', 'NEQ', 'GRT', 'LES', 'GEQ', 'LEQ'].includes(t)) return ['a', 'b'];
  if (['ADD', 'SUB', 'MUL', 'DIV'].includes(t)) return ['a', 'b', 'dest'];
  if (t === 'SCL') return ['a', 'inLo', 'inHi', 'outLo', 'outHi', 'dest'];
  if (t === 'MOV') return ['a', 'dest'];
  if (t === 'CLR') return ['dest'];
  if (t === 'RES' || t === 'ONS') return ['tag'];
  if (t === 'JSR') return ['prog'];
  return [];
}
function maybeShowNewTagsTable() {
  if (isTabCommit || pendingNewTags.length === 0) return;
  const toShow = [...pendingNewTags];
  pendingNewTags = [];
  setTimeout(() => openNewTagsTable(toShow), 0);
}

function editInline(path, field, opts = {}) {
  closeTagEditor();
  if (!opts.continuation) { pendingNewTags = []; newTagSessionDepth = undoStack.length; }
  if (field === 'params') return openParamDialog(path);
  const hit = document.querySelector(`.elhit[data-path="${path}"]`);
  const el = getEl(project, path);
  if (!hit || !el || el.t === 'BR' || !ed()) return;
  const r = hit.getBoundingClientRect();
  const inp = document.createElement('input');
  inp.id = 'tagedit';
  inp.className = 'tagedit';
  inp.setAttribute('autocomplete', 'off');
  inp.spellcheck = false;
  const numTag = field === 'pre' || field === 'acc' ? tagByName(project, el.tag) : null;
  if ((field === 'pre' || field === 'acc') && !numTag) return toast('Give the instruction a timer or counter tag first');
  const lrr = el.t === 'LIB' ? resolveLib(project, el) : null;
  const lf = /^(ldev|lret|larg:\d+)$/.test(field);
  if (lf && (!lrr || lrr.error)) return openParamDialog(path);
  const argIx = field.startsWith('larg:') ? +field.slice(5) : -1, argDef = argIx >= 0 ? lrr.fn.args[argIx] : null;
  if (el.t === 'LIB' && field === 't' && (!lrr || lrr.error)) return openParamDialog(path);
  const isSclOp = (f) => ['inLo', 'inHi', 'outLo', 'outHi'].includes(f);
  inp.value = (field === 'a' || field === 'b' || field === 'dest' || isSclOp(field)) && el.t !== 'LIB' ? el[field] || '' : field === 'prog' ? el.prog || '' : field === 'ldev' ? el.lib || '' : field === 'lret' ? el.ret || '' : argDef ? String(el.args?.[argIx] ?? '') : field === 'tag' ? el.tag || '' : field === 'pre' ? numTag.preset ?? 0 : field === 'acc' ? numTag.acc ?? 0 : lrr ? lrr.fn.name : el.t;
  inp.style.left = `${r.left + 2}px`; inp.style.width = `${Math.max(r.width - 4, 80)}px`; inp.style.top = `${r.top + (field === 'tag' ? 0 : field === 'pre' ? 30 : field === 'acc' ? 43 : isBox(el.t) ? 3 : 20)}px`;
  const bfl = el.t !== 'LIB' && isBox(el.t) ? boxFields(el.t) : [], bix = bfl.indexOf(field);
  if (bix >= 0 && field !== 'pre' && field !== 'acc') {
    const named = field === 'tag' || field === 'prog'; // the name line is centred, the operand lines start after their label
    const lx = r.left + 20 + (named ? 0 : (field === 'dest' || isSclOp(field)) ? 30 : 16);
    inp.style.height = '16px'; inp.style.top = `${r.top + 17 + bix * 13}px`; inp.style.left = `${lx}px`; inp.style.width = `${Math.max(r.right - 20 - lx, 60)}px`;
  }
  if (lf) {
    const row = field === 'ldev' ? 0 : field === 'lret' ? 1 + lrr.fn.args.length : 1 + argIx;
    inp.style.height = '16px'; inp.style.top = `${r.top + 17 + row * 13}px`; inp.style.width = '100px'; inp.style.left = `${r.right - 14 - 100}px`; inp.style.textAlign = 'right';
  }
  if (field === 'pre' || field === 'acc') { inp.style.height = '16px'; inp.style.left = `${r.left + r.width / 2 - 30}px`; inp.style.width = `${Math.max(60, r.right - 6 - (r.left + r.width / 2 - 30))}px`; inp.style.textAlign = 'right'; inp.inputMode = 'numeric'; }   // wide enough to cover the number drawn underneath
  // suggestion list under the box: every tag (or type) that matches what has been typed
  const sug = document.createElement('div');
  sug.id = 'tagsug';
  sug.className = 'tagsug';
  const tagItems = () => project.tags.flatMap((t) => [{ v: t.name, k: t.type || 'BOOL' }, ...(BOOL_MEMBERS[t.type] || []).map((m) => ({ v: `${t.name}.${m}`, k: `${t.type.toLowerCase()} bit` }))]);
  const all = field === 'ldev' ? project.libs.filter((l) => l.id === lrr.inst.id).map((l) => ({ v: l.name, k: manName(lrr.man) }))
    : field === 'lret' ? tagItems()
    : argDef ? [...(argDef.choices || []).map((c) => ({ v: c.t, k: `value ${c.v}` })), ...(argDef.type === 'string' || argDef.choices ? [] : tagItems().map((x) => ({ ...x, n: true })))]
    : field === 'prog' ? project.programs.filter((p) => p !== project.programs[project.active]).map((p) => ({ v: p.name, k: 'program' }))
    : field === 'dest' && el.t !== 'LIB' ? tagItems()
    : (field === 'a' || field === 'b' || isSclOp(field)) && el.t !== 'LIB' ? tagItems().map((x) => ({ ...x, n: true })) // a number is just as likely: list tags only once the typing matches one
    : field === 'pre' || field === 'acc' ? [] : field === 'tag'
    ? project.tags.flatMap((t) => [{ v: t.name, k: (t.type || 'BOOL') + (t.type === 'BOOL' || !t.type ? ' ' + t.kind : '') + (t.pin !== null && t.pin !== '' && t.pin !== undefined ? ` ${pinLabel(board(), t.pin)}` : '') }, ...(BOOL_MEMBERS[t.type] || []).map((m) => ({ v: `${t.name}.${m}`, k: `${t.type.toLowerCase()} bit` }))])
    : lrr ? (lrr.man.functions || []).map((f) => ({ v: f.name, k: f.label || '' })) : TYPE_LIST.map((v) => ({ v, k: INSTR_NAMES[v] }));
  let items = [], hi = -1, typed = false;
  const drawSug = () => {
    const q = typed ? inp.value.trim().toLowerCase() : '';
    const numLike = /^[+-]?[\d.]/.test(q);
    items = all.filter((x) => (!x.n || (q && !numLike)) && (!q || x.v.toLowerCase().includes(q))).slice(0, 8);
    if (!items.length) { sug.style.display = 'none'; return; }
    hi = Math.min(hi, items.length - 1);
    sug.innerHTML = items.map((x, i) => `<div class="sugitem ${i === hi ? 'hi' : ''}" data-i="${i}"><b>${esc(x.v)}</b><span>${esc(x.k)}</span></div>`).join('');
    const ir = inp.getBoundingClientRect();
    sug.style.display = 'block';
    sug.style.left = `${ir.left}px`; sug.style.top = `${ir.bottom + 2}px`; sug.style.width = `${Math.max(ir.width, 170)}px`;
  };
  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    sug.remove();
    const v = field === 'tag' || field === 'pre' || field === 'acc' || lf || field === 'a' || field === 'b' || field === 'dest' || field === 'prog' || isSclOp(field) ? inp.value : inp.value.trim().toUpperCase();
    inp.remove();
    if (save && lf) {
      const t = v.trim();
      if (field === 'ldev') {
        const ni = project.libs.find((l) => l.name === t);
        if (!ni || ni.id !== lrr.inst.id) return toast(`Pick one of: ${project.libs.filter((l) => l.id === lrr.inst.id).map((l) => l.name).join(', ')}`);
        if (t !== el.lib) { snap(); el.lib = t; changed(); }
        return;
      }
      if (field === 'lret') {
        if (t === (el.ret || '')) return;
        snap(); el.ret = t;
        if (t && validName(t) && !tagByName(project, t) && project.tags.length < DT_SIZE) {
          const ty = lrr.fn.ret === 'float' ? 'REAL' : lrr.fn.ret === 'bool' ? 'BOOL' : 'INT';
          project.tags.push({ ...newTag(project, 'memory', ty), name: t });
          pendingNewTags.push(t);
        }
        changed(); maybeShowNewTagsTable(); return;
      }
      const ch = argDef.choices ? argDef.choices.find((c) => c.t.toLowerCase() === t.toLowerCase()) : null;
      const nv = ch ? String(ch.v) : t;
      if (nv === String(el.args?.[argIx] ?? '')) return;
      snap(); el.args = el.args || []; el.args[argIx] = nv; changed(); return;
    }
    if (save && (field === 'pre' || field === 'acc')) {
      const n = Math.trunc(+v.trim());
      if (v.trim() === '' || !Number.isFinite(n)) return toast('Type a whole number');
      if (n === (numTag[field === 'pre' ? 'preset' : 'acc'] ?? 0)) { maybeShowNewTagsTable(); return; }
      snap(); if (field === 'pre') numTag.preset = n; else numTag.acc = n; changed(); maybeShowNewTagsTable(); return;
    }
    if (save && field === 'prog') {
      const t = v.trim();
      if (t === (el.prog || '')) return;
      if (t && !project.programs.some((p) => p.name === t)) return toast(`No program named ${t}`);
      snap(); el.prog = t; changed(); return;
    }
    if (save && (field === 'a' || field === 'b' || field === 'dest' || isSclOp(field))) {
      const t = v.trim();
      if (t === (el[field] ?? '')) return;
      const q = t ? parseRef(project, t) : null;
      if (field === 'dest' && q && q.kind === 'const') return toast('Destination must be a tag');
      const isNew = q && q.error && /unknown tag/.test(q.error) && field === 'dest' && validName(t);
      if (q && q.error && !isNew) return toast(q.error.replace(/^uses /, ''));
      snap(); el[field] = t;
      if (isNew && project.tags.length < DT_SIZE) { project.tags.push({ ...newTag(project, 'memory', 'INT'), name: t }); pendingNewTags.push(t); }
      changed(); maybeShowNewTagsTable(); return;
    }
    if (save && field === 'tag') return commitTag(path, v);
    if (save && lrr) {
      const nf = (lrr.man.functions || []).find((x) => x.name === v || x.id.toUpperCase() === v);
      if (!nf) return toast(`${lrr.man.name} has no instruction ${v}`);
      if (nf.id === lrr.fn.id) return;
      snap(); setLibFn(el, nf); changed(); return;
    }
    if (!save || v === el.t) return;
    if (!TYPE_LIST.includes(v)) return toast(`Unknown instruction ${v}. Use ${TYPE_LIST.join(', ')}.`);
    snap(); setInstrType(el, v); sel = { kind: 'el', path }; changed();
  };
  inp.addEventListener('input', () => {
    typed = true; hi = -1;
    sug.style.display = 'none'; // close dropdown if open via arrow click
    if (inp.value && field !== 'pre' && field !== 'acc') {
      const ql = inp.value.toLowerCase(), numLike = /^[+-]?[\d.]/.test(ql);
      const m = all.find((x) => (!x.n || !numLike) && x.v.toLowerCase().startsWith(ql));
      if (m && m.v.length > inp.value.length) { inp.value = m.v; inp.setSelectionRange(ql.length, m.v.length); }
    }
  });
  sug.addEventListener('mousedown', (e) => {
    const it = e.target.closest('.sugitem');
    if (!it) return;
    e.preventDefault();
    inp.value = items[+it.dataset.i].v;
    finish(true);
  });
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (items.length) { hi = (hi + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; drawSug(); } }
    else if (e.key === 'Enter') { e.preventDefault(); if (hi >= 0 && items[hi]) inp.value = items[hi].v; finish(true); }
    else if (e.key === 'Escape') { e.stopPropagation(); finish(false); }
    else if (e.key === 'Tab') {
      // If autofill is pending, Tab accepts it and keeps focus in this field
      if (inp.selectionStart < inp.selectionEnd) { e.preventDefault(); inp.setSelectionRange(inp.value.length, inp.value.length); return; }
      // Tab commits and moves to the next line of the same instruction (Shift+Tab the one before), like a grid cell
      e.preventDefault();
      if (hi >= 0 && items[hi]) inp.value = items[hi].v;
      isTabCommit = true;
      finish(true);
      isTabCommit = false;
      const order = lf || (el.t === 'LIB' && lrr && !lrr.error) ? ['ldev', ...lrr.fn.args.map((_, i) => `larg:${i}`), ...(lrr.fn.ret ? ['lret'] : [])] : bfl;
      const ix = order.indexOf(field), next = ix >= 0 ? order[ix + (e.shiftKey ? -1 : 1)] : undefined;
      if (next) requestAnimationFrame(() => { if (!document.getElementById('tagstbl')) editInline(path, next, { continuation: true }); });
      else maybeShowNewTagsTable();
    }
  });
  inp.addEventListener('blur', () => finish(true));
  inp.addEventListener('click', (e) => {
    const r = inp.getBoundingClientRect();
    if (e.clientX > r.right - 22) { typed = false; hi = -1; if (sug.style.display === 'block') sug.style.display = 'none'; else drawSug(); }
  });
  document.body.appendChild(sug);
  document.body.appendChild(inp);
  inp.focus();
  inp.select();
  setTimeout(() => { if (document.activeElement === inp && inp.selectionStart === inp.selectionEnd && !typed) inp.select(); }, 40); // the click that opened it can still move the caret
}
function closeTagEditor() { document.getElementById('tagedit')?.blur(); document.getElementById('tagedit')?.remove(); document.getElementById('tagsug')?.remove(); }


function moveButtons(path, isBranch) {
  const { seqPath, idx } = splitElPath(path);
  const seq = getSeq(project, seqPath);
  const b = (act, label, ok) => `<button data-act="${act}" ${ok ? '' : 'disabled'}>${label}</button>`;
  return b('mvl', '&larr; Move left', idx > 0) + b('mvr', 'Move right &rarr;', idx < seq.length - 1) +
    (isBranch ? b('wrapprev', 'Wrap previous', idx > 0) + b('wrapnext', 'Wrap next', idx < seq.length - 1) : '');
}

// Swap the selected element with its neighbour in the same row.
function nudge(path, dir) {
  const { seqPath, idx } = splitElPath(path);
  const seq = getSeq(project, seqPath);
  const j = idx + dir;
  if (j < 0 || j >= seq.length) return;
  snap();
  [seq[idx], seq[j]] = [seq[j], seq[idx]];
  sel = { kind: 'el', path: `${seqPath}.${j}` };
  changed();
}

// Pull the neighbouring instruction into the branch's first leg.
function wrap(path, dir) {
  const { seqPath, idx } = splitElPath(path);
  const seq = getSeq(project, seqPath);
  const j = idx + dir;
  if (j < 0 || j >= seq.length || seq[idx].t !== 'BR') return;
  snap();
  const [moved] = seq.splice(j, 1);
  const bi = dir < 0 ? idx - 1 : idx;
  if (dir < 0) seq[bi].legs[0].unshift(moved); else seq[bi].legs[0].push(moved);
  sel = { kind: 'el', path: `${seqPath}.${bi}` };
  changed();
}

// Push the first or last instruction of the branch's top leg back out of the branch.
function unwrap(path, side) {
  const { seqPath, idx } = splitElPath(path);
  const seq = getSeq(project, seqPath);
  const br = seq[idx];
  if (!br || br.t !== 'BR' || !br.legs[0].length) return false;
  snap();
  if (side === 'R') seq.splice(idx + 1, 0, br.legs[0].pop());
  else seq.splice(idx, 0, br.legs[0].shift());
  sel = { kind: 'el', path: side === 'R' ? path : `${seqPath}.${idx + 1}` };
  changed();
  return true;
}

const boxCenter = (path) => {
  const n = document.querySelector(`.elhit[data-path="${path}"], .brbox[data-bpath="${path}"]`);
  if (!n) return null;
  const r = n.getBoundingClientRect();
  return r.x + r.width / 2;
};

const boxRect = (path) => document.querySelector(`.elhit[data-path="${path}"], .brbox[data-bpath="${path}"]`)?.getBoundingClientRect() || null;

// Side bar drag does not change the program until you let go: the branch stays where it is and a dashed
// outline shows the size it will get. (Older note: the edge used to follow the pointer live.)
// Passing the centre of the next instruction pulls it in (m > 0), passing back over the last
// instruction of the top leg pushes it out (m < 0). Undo records one step on release.
function stretchStart(d) {
  const { seqPath, idx } = splitElPath(d.path);
  const br = getSeq(project, seqPath)[idx];
  if (!br || br.t !== 'BR') return;
  const c = (path) => { const r = boxRect(path); return r ? r.left + r.width / 2 : null; };
  const n = br.legs[0].length, seqLen = getSeq(project, seqPath).length;
  d.inc = []; d.exc = [];
  if (d.side === 'R') {
    for (let i = idx + 1; i < seqLen; i++) d.inc.push(c(`${seqPath}.${i}`));
    for (let j = n - 1; j >= 0; j--) d.exc.push(c(`${d.path}.0.${j}`));
  } else {
    for (let i = idx - 1; i >= 0; i--) d.inc.push(c(`${seqPath}.${i}`));
    for (let j = 0; j < n; j++) d.exc.push(c(`${d.path}.0.${j}`));
  }
  d.base = JSON.stringify(project);
  d.m = 0;
}

function stretchPreview(e) {
  const d = drag;
  if (!d.base) return;
  const X = e.clientX;
  const passed = d.side === 'R' ? (c) => X > c : (c) => X < c;
  const passedBack = d.side === 'R' ? (c) => X < c : (c) => X > c;
  let m = 0;
  while (m < d.inc.length && d.inc[m] !== null && passed(d.inc[m])) m++;
  if (m === 0) while (-m < d.exc.length && d.exc[-m] !== null && passedBack(d.exc[-m])) m--;
  d.m = m;
  // Outline of the branch as it will be after release
  const { seqPath, idx } = splitElPath(d.path);
  const cur = boxRect(d.path);
  if (!cur) return;
  const n = getSeq(project, seqPath)[idx].legs[0].length;
  let left = cur.left, right = cur.right;
  if (d.side === 'R') {
    const r = m > 0 ? boxRect(`${seqPath}.${idx + m}`) : m < 0 ? (n + m - 1 >= 0 ? boxRect(`${d.path}.0.${n + m - 1}`) : null) : null;
    if (r) right = r.right; else if (m < 0) right = cur.left + 30;
  } else {
    const r = m > 0 ? boxRect(`${seqPath}.${idx - m}`) : m < 0 ? (-m < n ? boxRect(`${d.path}.0.${-m}`) : null) : null;
    if (r) left = r.left; else if (m < 0) left = cur.right - 30;
  }
  // Draw just the branch as it will be: the dashed bracket from the top rail down and across the lower leg
  const slot = document.querySelector(`.slothit[data-seq="${seqPath}"][data-idx="${idx}"]`);
  const sr = slot ? slot.getBoundingClientRect() : null;
  const railY = sr ? sr.top + sr.height / 2 : cur.top + 33;
  let o = document.getElementById('stretchline');
  if (!o) { o = document.createElement('div'); o.id = 'stretchline'; o.className = 'brpreview ok'; document.body.appendChild(o); }
  o.style.left = `${left}px`; o.style.width = `${Math.max(right - left, 30)}px`; o.style.top = `${railY}px`; o.style.height = `${Math.max(cur.bottom - 35 - railY, 30)}px`; o.style.display = 'block';
}

function applyStretch(d) {
  let path = d.path;
  const { seqPath } = splitElPath(path);
  for (let n = Math.abs(d.m); n > 0; n--) {
    if (d.m > 0) { wrap(path, d.side === 'R' ? 1 : -1); if (d.side === 'L') path = `${seqPath}.${splitElPath(path).idx - 1}`; }
    else { unwrap(path, d.side); if (d.side === 'L') path = `${seqPath}.${splitElPath(path).idx + 1}`; }
  }
}

// ---------- rung selection, copy, paste, move, delete ----------
let rungClip = [];
const rungRange = () => (sel && sel.kind === 'rung' ? [Math.min(sel.a, sel.b), Math.max(sel.a, sel.b)] : null);
function copyRungs(cut) {
  const r = rungRange();
  if (!r) return;
  rungClip = project.rungs.slice(r[0], r[1] + 1).map((x) => JSON.parse(JSON.stringify(x)));
  elClip = null;                       // the newest copy is the one Ctrl+V pastes
  toast(`${cut ? 'Cut' : 'Copied'} ${rungClip.length} rung${rungClip.length > 1 ? 's' : ''}`);
  if (cut) deleteRungs(true);
  else renderAll();
}
function pasteRungs() {
  if (!rungClip.length) return toast('Nothing copied yet');
  let at = project.rungs.length;
  const r = rungRange();
  if (r) at = r[1] + 1;
  else if (sel && sel.kind === 'el') at = +splitElPath(sel.path).seqPath.match(/^r(\d+)/)[1] + 1;
  else if (sel && sel.kind === 'slot') at = +sel.seq.match(/^r(\d+)/)[1] + 1;
  snap();
  const added = rungClip.map((x) => JSON.parse(JSON.stringify(x)));
  project.rungs.splice(at, 0, ...added);
  added.forEach((x) => ownOnsTags(project, x.elements));
  sel = { kind: 'rung', a: at, b: at + rungClip.length - 1 };
  changed();
}
function deleteRungs(quiet) {
  const r = rungRange();
  if (!r) return;
  snap();
  project.rungs.splice(r[0], r[1] - r[0] + 1);
  if (!project.rungs.length) project.rungs.push({ comment: '', elements: [] });
  sel = null;
  changed();
  if (quiet !== true) { const n = r[1] - r[0] + 1; toast(`Deleted ${n === 1 ? `rung ${r[0]}` : `${n} rungs`}. Ctrl+Z brings ${n === 1 ? 'it' : 'them'} back.`); }
}
function moveRungs(dir) {
  const r = rungRange();
  if (!r) return;
  if (r[0] + dir < 0 || r[1] + dir >= project.rungs.length) return;
  snap();
  const moved = project.rungs.splice(r[0], r[1] - r[0] + 1);
  project.rungs.splice(r[0] + dir, 0, ...moved);
  sel = { kind: 'rung', a: r[0] + dir, b: r[1] + dir };
  changed();
}

// Drop the selected rungs at gap `at` (0 = above the first rung, length = after the last).
function moveRungsTo(at) {
  const r = rungRange();
  if (!r) return;
  const n = r[1] - r[0] + 1;
  if (at >= r[0] && at <= r[1] + 1) return;   // dropped back where it came from
  snap();
  const moved = project.rungs.splice(r[0], n);
  const dest = at > r[1] ? at - n : at;       // taking them out shifts every later gap down
  project.rungs.splice(dest, 0, ...moved);
  sel = { kind: 'rung', a: dest, b: dest + n - 1 };
  changed();
}

// One instruction on the clipboard (Ctrl+C / Ctrl+X / Ctrl+V with an instruction selected). Rungs have their own.
let elClip = null;
function copyEl(cut) {
  if (!sel || sel.kind !== 'el') return false;
  const el = getEl(project, sel.path);
  if (!el || el.t === 'BR') { toast('Select a single instruction to copy it, or a rung number to copy the whole rung'); return true; }
  elClip = JSON.parse(JSON.stringify(el)); rungClip = [];
  toast(`${cut ? 'Cut' : 'Copied'} ${el.t}`);
  if (cut) deleteSelected();
  return true;
}
function pasteEl() {
  if (!elClip || !ed() || !sel) return false;      // a selected rung gets it at the end of the rung
  insertInstr(elClip.t, elClip, true);
  return true;
}
function insertInstr(type, tpl, quiet, opts = {}) {
  if (type === 'RUNG') { // click: new empty rung after the selected one (or at the end)
    if (!ed()) return;
    const m = sel && (sel.kind === 'rung' ? [0, Math.max(sel.a, sel.b)] : /^r(\d+)/.exec(sel.seq || sel.path || ''));
    const at = m ? +m[1] + 1 : project.rungs.length;
    snap(); project.rungs.splice(at, 0, { comment: '', elements: [] });
    sel = { kind: 'slot', seq: `r${at}`, idx: 0 }; changed(); return;
  }
  if (!ed()) return;
  if (sel && sel.kind === 'rung') { const ri = Math.max(sel.a, sel.b); sel = { kind: 'slot', seq: `r${ri}`, idx: project.rungs[ri].elements.length }; }
  // New instructions go to the right of the selected one; with nothing selected they go on the end of the last rung.
  if (sel && sel.kind === 'el') { const sp = splitElPath(sel.path); sel = { kind: 'slot', seq: sp.seqPath, idx: sp.idx + 1 }; }
  else if (!sel || sel.kind !== 'slot') { const ri = project.rungs.length - 1; sel = { kind: 'slot', seq: `r${ri}`, idx: project.rungs[ri].elements.length }; }
  snap();
  const seq = getSeq(project, sel.seq);
  if (isOutputLike(type) && /^r\d+$/.test(sel.seq) && !opts.noSnap) sel = { ...sel, idx: seq.length }; // coils and other outputs snap to the right edge
  const path = `${sel.seq}.${sel.idx}`;
  if (type === 'BR') {
    seq.splice(sel.idx, 0, { t: 'BR', legs: [[], []] });
    sel = { kind: 'slot', seq: `${path}.0`, idx: 0 };
  } else {
    const el = tpl ? JSON.parse(JSON.stringify(tpl)) : { t: type };
    if (!tpl) for (const f of INSTR[type] || ['tag']) el[f] = '';
    seq.splice(sel.idx, 0, el);
    ownOnsTags(project, [el]);
    sel = { kind: 'el', path, editField: quiet || type === 'ONS' ? null : isBox(type) ? 'params' : 'tag' };
  }
  changed();
}

function commitTag(path, value) {
  value = value.trim();
  const el = getEl(project, path);
  if (!el || el.tag === value) return;
  snap();
  el.tag = value;
  if (value && !tagByName(project, value) && validName(value) && project.tags.length < DT_SIZE) {
    const want = TIMERS.includes(el.t) || el.t === 'RES' ? 'TIMER' : COUNTERS.includes(el.t) ? 'COUNTER' : null;
    const [kind, why] = want ? ['memory', `${el.t} needs a ${want.toLowerCase()}`] : el.t === 'ONS' ? ['memory', 'a one shot remembers its last state in a memory tag'] : guessKind(value, el.t);
    project.tags.push({ ...newTag(project, kind, want || 'BOOL'), name: value });
    pendingNewTags.push(value);
    changed();
    maybeShowNewTagsTable();
    return;
  }
  changed();
}

function deleteSelected() {
  if (sel && sel.kind === 'rung') return deleteRungs();
  if (sel && sel.kind === 'leg') {
    const br = getEl(project, sel.path);
    snap();
    br.legs.splice(sel.leg, 1);
    if (br.legs.length === 0) {
      const { seqPath, idx } = splitElPath(sel.path);
      getSeq(project, seqPath).splice(idx, 1);
      sel = { kind: 'slot', seq: seqPath, idx };
    } else {
      sel = null;
    }
    changed();
    return;
  }
  if (!sel || sel.kind !== 'el') return;
  const { seqPath, idx } = splitElPath(sel.path);
  snap();
  getSeq(project, seqPath).splice(idx, 1);
  sel = { kind: 'slot', seq: seqPath, idx };
  changed();
}

function moveSlot(d) {
  if (!sel || sel.kind !== 'slot') return;
  const n = getSeq(project, sel.seq).length;
  sel = { ...sel, idx: Math.max(0, Math.min(n, sel.idx + d)) };
  renderAll();
}

// While the program runs the rungs are redrawn all the time, and the browser drops a click when what was pressed is gone by
// the time the button is let go. So the redraw waits while a button or finger is down on the rungs.
let pressed = false, toggledAt = 0;
function releaseRungs(e) {
  if (!pressed || (e.type === 'pointermove' && e.buttons)) return;
  pressed = false;
  if (mode !== 'edit') setTimeout(refreshRungs);
}
// How far down an instruction a click is, in drawing units (a wide rung is drawn smaller to fit).
const elY = (e, t) => { const r = t.getBoundingClientRect(); return (e.clientY - r.top) * (t.height.baseVal.value / r.height); };
const NAME_H = 18;   // a contact or coil: the tag name above this, the symbol below
// Two quick presses on the symbol of the same contact or coil toggle it (on the name they edit it). True when this press did.
function pressToggle(e) {
  if (e.button !== 0 || e.isPrimary === false) return false;
  const t = e.target.closest('[data-act="el"]'), el = t ? getEl(project, t.dataset.path) : null, now = Date.now();
  const path = el && isBitEl(el) && elY(e, t) >= NAME_H ? t.dataset.path : '';
  const again = !!path && lastClick.path === path && now - lastClick.at < 500;
  lastClick = { path, at: again ? 0 : now };
  if (again) { toggledAt = now; toggleBit(el); }
  return again;
}
// Double-click in Simulate or Online: flip the instruction's bit once (see toggleTarget in force.js).
async function toggleBit(el) {
  const r = toggleTarget(project, dt, el, mode);
  if (!r) return;
  if (r.error) { toast(r.error); return; }
  if (mode === 'sim') { dt[r.slot] = r.value; refreshRungs(); if (tab === 'tags') refreshValues(); return; }
  try {
    const res = await dev.setValue(curHost(), r.slot, r.value);
    if (res && res.ok === false) throw new Error(res.err || 'rejected');
    dt[r.slot] = r.value;
    refreshRungs();
    pollLive();
  } catch (err) {
    toast(`Could not write ${r.name} on the board: ${err.message}. Toggling needs firmware ${SET_FW} or newer.`);
  }
}

function onRungsClick(e) {
  if (suppressClick || Date.now() - toggledAt < 400) return;   // the click that ends a double-click only toggles
  const t = e.target.closest('[data-act]');
  if (!t) return;
  const act = t.dataset.act;
  const ri = +t.dataset.ri;
  if (act === 'rungsel' && ed()) { const a = +t.dataset.ri; sel = e.shiftKey && sel && sel.kind === 'rung' ? { kind: 'rung', a: sel.a, b: a } : { kind: 'rung', a, b: a }; renderAll(); }
  else if (act === 'brcorner' && ed()) { sel = { kind: 'el', path: t.dataset.path }; renderAll(); }
  else if (act === 'slot' && ed()) { sel = { kind: 'slot', seq: t.dataset.seq, idx: +t.dataset.idx }; renderAll(); }
  else if (act === 'leg' && ed()) { sel = { kind: 'leg', path: t.dataset.path, leg: +t.dataset.leg }; renderAll(); }
  else if (act === 'el') {
    if (ed()) {
      const cel = getEl(project, t.dataset.path), top = elY(e, t) < (cel?.t === 'LIB' ? 19 : cel && isBitEl(cel) ? NAME_H : 24);
      const wasSel = sel && sel.kind === 'el' && sel.path === t.dataset.path;
      // a single click on the instruction name or a parameter of an already selected instruction edits it
      // (double-click or double-tap toggles a bit in Simulate and Online; editing is also in the right-click menu, which a long press opens on touch)
      let ef = null;
      if (cel && cel.t !== 'BR') {
        const rel = elY(e, t), tc = [...TIMERS, 'CTU', 'CTD'].includes(cel.t);
        const lr = cel.t === 'LIB' ? resolveLib(project, cel) : null;
        const nrows = lr && !lr.error ? 1 + lr.fn.args.length + (lr.fn.ret ? 1 : 0) : 0;
        const row = nrows ? Math.floor((rel - 19) / 15) : -1; // library box: row 0 is the device, then each argument, then the result tag
        if (nrows && wasSel && row >= 0 && row < nrows) ef = row === 0 ? 'ldev' : row <= lr.fn.args.length ? `larg:${row - 1}` : 'lret';
        else if (isBox(cel.t)) {
          const bf = boxFields(cel.t), brow = Math.floor((rel - 19) / 15);
          ef = wasSel && rel >= 19 && brow >= 0 && brow < bf.length ? bf[brow] : top && wasSel ? 't' : null;
        }
        else ef = top && wasSel ? 'tag' : null;   // like a box: one click on the name of a selected contact edits it
      }
      sel = { kind: 'el', path: t.dataset.path, editField: ef };
      renderAll();
    }
  } else if (ed()) {
    if (act === 'rungadd') { snap(); project.rungs.splice(ri + 1, 0, { comment: '', elements: [] }); sel = { kind: 'slot', seq: `r${ri + 1}`, idx: 0 }; changed(); }
    else if (act === 'rungdel') { snap(); project.rungs.splice(ri, 1); if (!project.rungs.length) project.rungs.push({ comment: '', elements: [] }); sel = null; changed(); }
  }
}


// ---------- drag and drop, branch menu ----------
let suppressClick = false;
let lastClick = { path: '', at: 0 };
let drag = null;

function moveElement(fromPath, toSeqPath, toIdx) {
  if (toSeqPath === fromPath || toSeqPath.startsWith(fromPath + '.')) return false; // cannot drop into itself
  const { seqPath, idx } = splitElPath(fromPath);
  const moving = getEl(project, fromPath);
  if (moving && isOutputLike(moving.t) && /^r\d+$/.test(toSeqPath)) toIdx = getSeq(project, toSeqPath).length; // coils snap to the right edge
  if (toSeqPath === seqPath && (toIdx === idx || toIdx === idx + 1)) return false;     // same place
  const target = getSeq(project, toSeqPath); // array reference, stays valid after the removal below
  snap();
  const [el] = getSeq(project, seqPath).splice(idx, 1);
  target.splice(target === getSeq(project, seqPath) && toIdx > idx ? toIdx - 1 : toIdx, 0, el);
  sel = null;
  changed();
  return true;
}

function startGhost(d) {
  const el = d.path ? getEl(project, d.path) : null;
  const g = document.createElement('div');
  g.id = 'dragghost';
  g.className = 'dragghost';
  g.textContent = d.type ? (d.type === 'BR' ? 'Branch' : d.type === 'RUNG' ? 'Rung' : d.name || d.type) : el.t === 'BR' ? 'Branch' : `${el.t} ${el.tag || ''}`;
  document.body.appendChild(g);
  document.body.classList.add('dragging');
}
function clearDropMarks() { document.querySelectorAll('.slothit.drop').forEach((n) => n.classList.remove('drop')); }
// The drop spot is the one under the pointer, or else the nearest one along the same row, so you
// do not have to hit a small spot exactly (works the same on a rung and inside a branch).
function slotNear(e, accept) {
  const hit = document.elementFromPoint(e.clientX, e.clientY);
  const direct = hit?.closest?.('.slothit');
  if (direct && accept(direct)) return direct;
  const svg = hit?.closest?.('.rungsvg');
  if (!svg) return null;
  let best = null, bestD = 70;
  for (const n of svg.querySelectorAll('.slothit')) {
    const r = n.getBoundingClientRect();
    if (e.clientY < r.top - 8 || e.clientY > r.bottom + 8 || !accept(n)) continue;
    const d = e.clientX < r.left ? r.left - e.clientX : e.clientX > r.right ? e.clientX - r.right : 0;
    if (d < bestD) { bestD = d; best = n; }
  }
  return best;
}
function slotUnder(e) {
  if (!drag) return null;
  return slotNear(e, (n) => !(drag.path && (n.dataset.seq === drag.path || n.dataset.seq.startsWith(drag.path + '.'))));
}
function cancelDrag() { document.body.classList.remove('dragging', 'stretching'); drag = null; document.getElementById('dragghost')?.remove(); document.getElementById('dropoutline')?.remove(); document.getElementById('rungline')?.remove(); document.getElementById('stretchline')?.remove(); document.getElementById('brpreview')?.remove(); clearDropMarks(); }

function onPointerDown(e) {
  if (!ed() || e.button !== 0) return;
  // The rung number strip selects on click and reorders on drag.
  const rg = e.target.closest('[data-act="rungsel"]');
  if (rg) {
    const ri = +rg.dataset.ri;
    if (!e.shiftKey) {                       // shift is still "extend the selection", not a drag
      const cur = rungRange();
      if (!cur || ri < cur[0] || ri > cur[1]) { sel = { kind: 'rung', a: ri, b: ri }; renderAll(); }
      drag = { type: 'RUNGMOVE', ri, x: e.clientX, y: e.clientY, active: false };
    }
    return;
  }
  const c = e.target.closest('.brcorner');
  if (c) { drag = { stretch: true, path: c.dataset.path, side: c.dataset.side, x: e.clientX, y: e.clientY, active: false }; return; }
  const sh = e.target.closest('.slothit');
  if (sh) {
    const r = sh.getBoundingClientRect();
    drag = { branch: true, seq: sh.dataset.seq, idx: +sh.dataset.idx, x: e.clientX, y: e.clientY, sx: r.left + r.width / 2, sy: r.top + r.height / 2, active: false };
    return;
  }
  const gr = e.target.closest('.brgrab');
  if (gr) { drag = { grab: true, side: gr.dataset.side, path: gr.dataset.path, x: e.clientX, y: e.clientY, active: false }; return; }
  const t = e.target.closest('[data-act="el"]');
  if (t) drag = { path: t.dataset.path, x: e.clientX, y: e.clientY, active: false };
}
// A finger on a rung only drags once it has been held still long enough (touch.js); a swipe scrolls the page.
function onRungsPointerDown(e) {
  pressed = true;
  if (mode !== 'edit' && pressToggle(e)) return;
  onPointerDown(e);
  if (drag && e.pointerType === 'touch') drag.hold = true;
}
// Dragging an instruction from the insert bar onto a dot on a rung
function onPalettePointerDown(e) {
  if (!ed() || e.button !== 0) return;
  const b = e.target.closest('[data-ins]');
  if (b) drag = { type: b.dataset.ins, x: e.clientX, y: e.clientY, active: false };
}
// Dragging along a rung from a dot draws a new branch around everything between the two dots.
function branchTarget(e) {
  return slotNear(e, (n) => n.dataset.seq === drag.seq && +n.dataset.idx !== drag.idx);
}
function branchPreview(e) {
  if (!drag.active) {
    if (Math.abs(e.clientX - drag.x) < 6) return;
    drag.active = true;
    document.body.classList.add('dragging');
    const o = document.createElement('div');
    o.id = 'brpreview'; o.className = 'brpreview';
    document.body.appendChild(o);
  }
  const o = document.getElementById('brpreview');
  if (!o) return;
  const t = branchTarget(e);
  let tx = e.clientX;
  if (t) { const r = t.getBoundingClientRect(); tx = r.left + r.width / 2; }
  o.classList.toggle('ok', !!t);
  o.style.left = `${Math.min(drag.sx, tx)}px`; o.style.width = `${Math.abs(tx - drag.sx)}px`;
  o.style.top = `${drag.sy}px`;
  clearDropMarks();
  t?.classList.add('drop');
}

// Where a dragged Rung lands: above or below the rung under the pointer (below the last one past the end)
function rungDrop(e) {
  const list = [...document.querySelectorAll('#rungs .rung')];
  if (!list.length) return null;
  const host = document.getElementById('rungs').getBoundingClientRect();
  if (e.clientX < host.left - 40 || e.clientX > host.right + 40) return null;
  for (let i = 0; i < list.length; i++) {
    const r = list[i].getBoundingClientRect();
    if (e.clientY < r.top) return { at: i, y: r.top };
    if (e.clientY <= r.bottom) return e.clientY < r.top + r.height / 2 ? { at: i, y: r.top } : { at: i + 1, y: r.bottom };
  }
  const last = list[list.length - 1].getBoundingClientRect();
  return e.clientY < last.bottom + 60 ? { at: list.length, y: last.bottom } : null;
}
function onPointerMove(e) {
  if (!drag) return;
  if (drag.hold && e.pointerType === 'touch' && !drag.active && !touchLifted()) {
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 8) drag = null;   // a swipe, not a drag
    return;
  }
  if (drag.fromMenu && drag.active) {
    const mn = document.getElementById('ctxmenu');
    if (mn) { const r = mn.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closeMenu(); }
  }
  if (drag.type === 'RUNG' || drag.type === 'RUNGMOVE') {
    if (!drag.active) {
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
      drag.active = true;
      if (drag.type === 'RUNGMOVE') { const r = rungRange(); drag.name = r && r[1] > r[0] ? `${r[1] - r[0] + 1} rungs` : `Rung ${String(drag.ri).padStart(4, '0')}`; }
      startGhost(drag);
      const l = document.createElement('div'); l.id = 'rungline'; l.className = 'rungline'; l.style.display = 'none'; document.body.appendChild(l);
    }
    const g = document.getElementById('dragghost');
    if (g) { g.style.left = `${e.clientX + 12}px`; g.style.top = `${e.clientY + 12}px`; }
    const t = rungDrop(e), l = document.getElementById('rungline');
    if (l) {
      if (t) { const h = document.getElementById('rungs').getBoundingClientRect(); l.style.display = 'block'; l.style.left = `${h.left}px`; l.style.width = `${h.width}px`; l.style.top = `${t.y - 1}px`; } else l.style.display = 'none';
    }
    return;
  }
  if (drag.branch) { branchPreview(e); return; }
  if (drag.grab && !drag.active) { // side bar: sideways = stretch, up/down = move
    const dx = Math.abs(e.clientX - drag.x), dy = Math.abs(e.clientY - drag.y);
    if (Math.max(dx, dy) < 6) return;
    if (dx >= dy) drag.stretch = true; else drag.grab = false;
  }
  if (drag.stretch) {
    if (!drag.active) {
      if (Math.abs(e.clientX - drag.x) < 5) return;
      drag.active = true;
      document.body.classList.add('dragging', 'stretching');
      stretchStart(drag);
    }
    stretchPreview(e);
    return;
  }
  if (!drag.active) {
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
    drag.active = true;
    startGhost(drag);
    const src = drag.path ? document.querySelector(drag.path && getEl(project, drag.path)?.t === 'BR' ? `.brbox[data-bpath="${drag.path}"]` : `.elhit[data-path="${drag.path}"]`) : null;
    const r = src ? src.getBoundingClientRect() : null;
    drag.w = r ? r.width : 100; drag.h = r ? r.height : 62;
    drag.isBr = (drag.path ? getEl(project, drag.path)?.t : drag.type) === 'BR';
    const o = document.createElement('div');
    o.id = 'dropoutline';
    o.className = 'dropoutline';
    o.style.display = 'none';
    document.body.appendChild(o);
  }
  const g = document.getElementById('dragghost');
  if (g) { g.style.left = `${e.clientX + 12}px`; g.style.top = `${e.clientY + 12}px`; }
  clearDropMarks();
  const sl = slotUnder(e);
  sl?.classList.add('drop');
  const o = document.getElementById('dropoutline');
  if (o) {
    if (sl) {
      const r = sl.getBoundingClientRect();
      o.style.display = 'block';
      if (drag.isBr) { // same dashed bracket as drawing a new branch, at the branch's width and depth
        o.className = 'brpreview ok';
        o.style.width = `${drag.w}px`; o.style.height = `${Math.max(drag.h - 35, 40)}px`;
        o.style.left = `${r.left + r.width / 2 - drag.w / 2}px`; o.style.top = `${r.top + r.height / 2}px`;
      } else {
        o.style.width = `${drag.w}px`; o.style.height = `${drag.h}px`;
        o.style.left = `${r.left + r.width / 2 - drag.w / 2}px`; o.style.top = `${r.top + r.height / 2 - drag.h / 2}px`;
      }
    } else o.style.display = 'none';
  }
}
function onPointerUp(e) {
  if (!drag) return;
  const d = drag;
  const rt = (d.type === 'RUNG' || d.type === 'RUNGMOVE') && d.active ? rungDrop(e) : null;
  const bt = d.branch && d.active ? branchTarget(e) : null;
  const slot = d.active && !d.stretch && !d.branch && d.type !== 'RUNG' ? slotUnder(e) : null;
  cancelDrag();
  if (!d.active) return;
  suppressClick = true;
  setTimeout(() => { suppressClick = false; }, 0);
  if (d.type === 'RUNGMOVE') { if (rt) moveRungsTo(rt.at); return; }
  if (d.type === 'RUNG') {
    if (!rt) return;
    snap(); project.rungs.splice(rt.at, 0, { comment: '', elements: [] });
    sel = { kind: 'slot', seq: `r${rt.at}`, idx: 0 }; changed();
    return;
  }
  if (d.branch) {
    if (!bt) return;
    const lo = Math.min(d.idx, +bt.dataset.idx), hi = Math.max(d.idx, +bt.dataset.idx);
    const seq = getSeq(project, d.seq);
    snap();
    const inner = seq.splice(lo, hi - lo, { t: 'BR', legs: [[], []] });
    seq[lo].legs[0] = inner;
    sel = { kind: 'el', path: `${d.seq}.${lo}` };
    changed();
    return;
  }
  if (d.stretch) {
    if (d.m && d.base) { snap(); noSnap = true; try { applyStretch(d); } finally { noSnap = false; } changed(); }
    return;
  }
  if (!slot) return;
  if (d.type) { sel = { kind: 'slot', seq: slot.dataset.seq, idx: +slot.dataset.idx }; insertInstr(d.type, d.mk ? d.mk() : undefined); }
  else moveElement(d.path, slot.dataset.seq, +slot.dataset.idx);
}

let menuPath = null;
// Menus, with submenus. An item carrying `sub` (a list of items) opens a child menu beside it, on hover
// or on click. Open menus are stacked in menuEls, outermost first, so closing one closes everything deeper.
const menuEls = [];
// The menu bar button whose menu is open (null for a right-click menu), and a pending hover switch of a submenu.
let barOwner = null, barToggle = null, hoverPending = null;
function closeMenu(depth = 0) {
  if (hoverPending) { clearTimeout(hoverPending.timer); hoverPending = null; }
  while (menuEls.length > depth) menuEls.pop().remove();
  if (depth === 0) { document.getElementById('ctxmenu')?.remove(); menuPath = null; if (barOwner) barOwner.classList.remove('open'); barOwner = null; }
}
function openMenu(items, x, y) { closeMenu(); buildMenu(items, { x, y }, 0); }
function buildMenu(items, at, depth) {
  closeMenu(depth);
  const m = document.createElement('div');
  if (!depth) m.id = 'ctxmenu';
  m.className = 'ctxmenu';
  // `key` is the shortcut, drawn right aligned; the label stays plain words
  m.innerHTML = items.map((it, i) => (it.sep ? '<hr>'
    : `<button data-i="${i}" ${it.disabled ? 'disabled' : ''} class="${it.danger ? 'danger' : ''} ${it.check === true ? 'chk' : it.check === false ? 'nochk' : ''} ${it.sub ? 'hassub' : ''} ${it.key ? 'hasacc' : ''}">${it.label}${it.key ? `<kbd class="acc">${esc(it.key)}</kbd>` : ''}</button>`)).join('');
  document.body.appendChild(m);              // in the page first, so it can be measured
  const w = m.offsetWidth, h = m.offsetHeight;
  let L, T;
  if (at.parent) {                           // a child menu sits beside its item, flipped if it would run off
    L = at.parent.right - 4;
    if (L + w > window.innerWidth - 6) L = at.parent.left - w + 4;
    T = at.parent.top - 4;
  } else {
    L = Math.min(at.x, window.innerWidth - w - 6);
    T = at.y;
  }
  m.style.left = `${Math.max(6, L)}px`;
  m.style.top = `${Math.max(4, Math.min(T, window.innerHeight - h - 8))}px`;
  menuEls.push(m);
  const openSub = (btn, it) => {
    if (it.disabled) return;
    if (menuEls.length > depth + 1 && menuEls[depth + 1].dataset.of === btn.dataset.i) return;  // already showing
    const child = buildMenu(it.sub, { parent: btn.getBoundingClientRect() }, depth + 1);
    child.dataset.of = btn.dataset.i;
  };
  m.addEventListener('click', (ev) => {
    const b = ev.target.closest('button');
    if (!b || suppressClick) return;
    const it = items[+b.dataset.i];
    if (it.sub) { openSub(b, it); if (ev.detail === 0) menuEls[depth + 1]?.querySelector('button:not(:disabled)')?.focus(); return; }
    const owner = barOwner;
    closeMenu();
    if (owner) owner.focus();                // so a dialog the item opens hands focus back to the menu bar
    it.fn();
  });
  // Moving onto an item opens its submenu, and moving onto a plain item closes the one that was open. When a
  // submenu is already showing, switching to a neighbour waits a moment, so a diagonal move toward the open
  // submenu (which crosses the items below the parent) does not swap it for the wrong one.
  m.addEventListener('pointerover', (ev) => {
    const b = ev.target.closest('button');
    if (hoverPending && hoverPending.depth < depth) { clearTimeout(hoverPending.timer); hoverPending = null; }  // the pointer reached the submenu
    if (!b) return;
    const it = items[+b.dataset.i];
    const showing = menuEls.length > depth + 1;
    const apply = () => { hoverPending = null; if (it.sub) openSub(b, it); else closeMenu(depth + 1); };
    if (hoverPending) { clearTimeout(hoverPending.timer); hoverPending = null; }
    if (showing && !(it.sub && menuEls[depth + 1].dataset.of === b.dataset.i)) hoverPending = { depth, timer: setTimeout(apply, 220) };
    else if (it.sub) openSub(b, it);
    else closeMenu(depth + 1);
  });
  // an instruction in a menu can be dragged out of it onto any rung; the menu closes once the pointer is off it
  m.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0 || !ed()) return;
    const b = ev.target.closest('button');
    const dr = b ? items[+b.dataset.i].dr : null;
    if (dr) drag = { type: dr.type, mk: dr.mk, name: dr.name, x: ev.clientX, y: ev.clientY, active: false, fromMenu: true };
  });
  return m;
}

function openBranchMenu(path, x, y) {
  closeMenu();
  const el = getEl(project, path);
  if (!el || el.t !== 'BR') return;
  menuPath = path;
  sel = { kind: 'el', path };
  renderAll();
  const canRemove = el.legs.length > 1 && !el.legs[el.legs.length - 1].length;
  const canRemoveTop = el.legs.length > 1 && !el.legs[0].length;
  const m = document.createElement('div');
  m.id = 'ctxmenu';
  m.className = 'ctxmenu';
  m.innerHTML = `<button data-m="extend">Extend branch down</button><button data-m="extendup">Extend branch up</button><button data-m="remove" ${canRemove ? '' : 'disabled'}>Remove empty bottom leg</button><button data-m="removetop" ${canRemoveTop ? '' : 'disabled'}>Remove empty top leg</button><button data-m="delete" class="danger">Delete branch</button>`;
  m.style.left = `${Math.min(x, window.innerWidth - 220)}px`;
  m.style.top = `${Math.min(y, window.innerHeight - 190)}px`;
  m.addEventListener('click', (ev) => {
    const a = ev.target.closest('button')?.dataset.m;
    if (!a || !menuPath) return;
    const b = getEl(project, menuPath);
    if (a === 'extend') { snap(); b.legs.push([]); sel = { kind: 'slot', seq: `${menuPath}.${b.legs.length - 1}`, idx: 0 }; changed(); }
    else if (a === 'extendup') { snap(); b.legs.unshift([]); sel = { kind: 'slot', seq: `${menuPath}.0`, idx: 0 }; changed(); }
    else if (a === 'remove') { snap(); b.legs.pop(); changed(); }
    else if (a === 'removetop') { snap(); b.legs.shift(); changed(); }
    else if (a === 'delete') { sel = { kind: 'el', path: menuPath }; deleteSelected(); }
    closeMenu();
  });
  document.body.appendChild(m);
}


function onContextMenu(e) {
  // Simulate has no editing menu, but forcing belongs there as much as anywhere, so an instruction
  // still offers its force entries.
  if (mode === 'sim') {
    const h = e.target.closest('.elhit');
    if (!h) return;
    const el = getEl(project, h.dataset.path);
    if (!el || el.t === 'BR') return;
    e.preventDefault();
    const items = forceMenuItems(el, e.clientX, e.clientY);
    openMenu(items[0] && items[0].sep ? items.slice(1) : items, e.clientX, e.clientY);
    return;
  }
  if (!ed()) return;
  const g = e.target.closest('.rungsel');
  if (g) {
    e.preventDefault();
    const ri = +g.dataset.ri, r = rungRange();
    if (!r || ri < r[0] || ri > r[1]) { sel = { kind: 'rung', a: ri, b: ri }; renderAll(); }
    const rr = rungRange();
    openMenu([
      { label: 'Copy', key: 'Ctrl+C', fn: () => copyRungs(false) },
      { label: 'Cut', key: 'Ctrl+X', fn: () => copyRungs(true) },
      { label: 'Paste below', key: 'Ctrl+V', fn: pasteRungs, disabled: !rungClip.length },
      { label: 'Insert empty rung below', fn: () => { snap(); project.rungs.splice(rr[1] + 1, 0, { comment: '', elements: [] }); sel = { kind: 'slot', seq: `r${rr[1] + 1}`, idx: 0 }; changed(); } },
      { label: 'Move up', key: 'Alt+Up', fn: () => moveRungs(-1), disabled: rr[0] === 0 },
      { label: 'Move down', key: 'Alt+Down', fn: () => moveRungs(1), disabled: rr[1] >= project.rungs.length - 1 },
      { label: rr[1] > rr[0] ? 'Delete rungs' : 'Delete rung', key: 'Del', fn: deleteRungs, danger: true },
    ], e.clientX, e.clientY);
    return;
  }
  const h = e.target.closest('.elhit');
  if (h && getEl(project, h.dataset.path)?.t !== 'BR') {
    e.preventDefault();
    const path = h.dataset.path, { seqPath, idx } = splitElPath(path), n = getSeq(project, seqPath).length;
    sel = { kind: 'el', path };
    renderAll();
    const box = isBox(getEl(project, path).t);
    openMenu([
      box ? { label: 'Edit parameters', fn: () => openParamDialog(path) } : { label: 'Edit tag', fn: () => editInline(path, 'tag') },
      ...(box ? [] : [{ label: 'Change type', fn: () => editInline(path, 't') }]),
      { sep: true },
      { label: 'Copy', key: 'Ctrl+C', fn: () => copyEl(false) },
      { label: 'Cut', key: 'Ctrl+X', fn: () => copyEl(true) },
      { label: 'Paste after', key: 'Ctrl+V', fn: pasteEl, disabled: !elClip },
      { sep: true },
      { label: 'Move left', key: 'Alt+Left', fn: () => nudge(path, -1), disabled: idx === 0 },
      { label: 'Move right', key: 'Alt+Right', fn: () => nudge(path, 1), disabled: idx >= n - 1 },
      { label: 'Delete instruction', key: 'Del', fn: deleteSelected, danger: true },
      ...xrefMenuItems(getEl(project, path)),
      ...forceMenuItems(getEl(project, path), e.clientX, e.clientY),
    ], e.clientX, e.clientY);
    return;
  }
  const t = e.target.closest('[data-act="brcorner"], .brgrab, .brh');
  if (!t) return;
  e.preventDefault();
  openBranchMenu(t.dataset.path, e.clientX, e.clientY);
}

const goTab = (t) => { tab = t; sel = null; renderAll(); };
const TAB_NAMES = { program: 'Program', tags: 'Controller Tags', forces: 'Forces', xref: 'Cross reference', trend: 'Trends', libs: 'Libraries', libview: 'Library page' };

// ---------- forces ----------
// A force holds a tag (or a member) at a value whatever the program does. See editor/js/force.js for the model.
// Unlike a program edit, a force takes effect at once: in Simulate on the next scan, and on a connected board as
// soon as the list reaches it. That is the point of forcing, so there is no Download step. Every change is logged.
let deviceForces = null;      // force text last accepted by the board
let forceFwWarned = false;    // only say "this firmware has no forces" once per session

// The references of an instruction that are worth forcing from its own right-click menu.
// Timers and counters offer DN and ACC; the full member list is on the Forces page.
function forceRefsOf(el) {
  if (!el || el.t === 'BR') return [];
  const refs = [];
  const add = (r) => { const v = typeof r === 'string' ? r.trim() : ''; if (v && !refs.includes(v) && canForce(project, v)) refs.push(v); };
  if ([...TIMERS, 'CTU', 'CTD', 'RES'].includes(el.t)) { add(`${el.tag}.DN`); add(`${el.tag}.ACC`); }
  else add(el.tag);
  add(el.a); add(el.b); add(el.dest); add(el.ret);
  (el.args || []).forEach(add);
  return refs.slice(0, 4);
}

// One force changed. Saves it, redraws, and sends the list to the board when one is connected.
// inPlace: the change came from the Value column of Controller Tags, so the table is updated where it stands
// (rebuilding it would drop the keyboard focus). It also says so out loud when the board could not be reached,
// because the person typed the value to make something happen.
function forceChanged(msg, { inPlace = false } = {}) {
  if (inPlace) { persist(); syncTop(); }
  else changed();
  if (msg) cons('info', msg);
  if (mode === 'sim') applyForces(dt, forceSlots(project));
  if (mode === 'live') sendForces(!inPlace).then((sent) => { if (sent && inPlace) pollLive(); });
  updatePill();
  if (inPlace) { refreshRungs(); refreshValues(); }
}
function doForce(ref, value, opts) {
  snap();
  const why = setForce(project, ref, value);
  if (why) { undoStack.pop(); toast(why); return false; }
  const f = forceList(project).forces.find((x) => x.ref === ref);
  forceChanged(`Forced ${ref} to ${f ? forceText1(f) : value}${forcesOn(project) ? '' : ' (forces are switched off)'}`, opts);
  if (opts && opts.inPlace && !forcesOn(project)) toast(`${ref} is forced, but forces are switched off. Switch them on in Forces to apply it.`);
  return true;
}
function doUnforce(ref, opts) {
  if (!forceOf(project, ref)) return;
  snap();
  clearForce(project, ref);
  forceChanged(`Removed the force on ${ref}`, opts);
}
// Every force on a tag and its members (a timer or counter can have several).
function doUnforceTag(name, opts) {
  if (!forcesOnTag(project, name).length) return;
  snap();
  const gone = clearTagForces(project, name);
  forceChanged(`Removed the force${gone.length === 1 ? '' : 's'} on ${gone.join(', ')}`, opts);
}
function setForcesOn(on) {
  if (forcesOn(project) === !!on) return;
  snap();
  project.forcesOn = !!on;
  forceChanged(on ? `Forces switched on (${forceArr(project).length} installed)` : 'Forces switched off (they stay in the list)');
}

async function removeAllForces() {
  const n = forceArr(project).length;
  if (!n) return;
  if (!(await askConfirm('Remove all forces', `Remove ${n === 1 ? 'the 1 force' : `all ${n} forces`}?${mode === 'live' ? ` They are taken off ${hostName()} at once.` : ''}`, 'Remove', true))) return;
  snap(); clearAllForces(project); forceChanged('All forces removed');
}
// The master switch lets go of (or takes hold of) every force at once, which on a running board moves real outputs.
async function toggleForces(on) {
  if (mode === 'live' && forceArr(project).length && !(await askConfirm(on ? 'Switch forces on' : 'Switch forces off', `Switching ${forceArr(project).length === 1 ? 'the 1 force' : `all ${forceArr(project).length} forces`} ${on ? 'on' : 'off'} changes what ${hostName()} is doing, at once.`, on ? 'Switch on' : 'Switch off', true))) { renderAll(); return; }
  setForcesOn(on);
}

// Asks what to force a reference to. A bit gets On/Off/Remove at the pointer, a number gets a small value box.
function forcePrompt(ref, x, y) {
  const why = checkForce(project, ref);
  if (why) return toast(why.charAt(0).toUpperCase() + why.slice(1));
  const r = parseRef(project, ref);
  const cur = forceOf(project, ref);
  if (r.bool) {
    openMenu([
      { label: `Force ${ref} on`, check: !!cur && !!cur.value, fn: () => doForce(ref, 1) },
      { label: `Force ${ref} off`, check: !!cur && !cur.value, fn: () => doForce(ref, 0) },
      { sep: true },
      { label: 'Remove force', fn: () => doUnforce(ref), disabled: !cur, danger: true },
    ], x, y);
    return;
  }
  const now = cur ? cur.value : (r.float ? fdt[r.slot] : dt[r.slot]) || 0;
  miniPrompt(x, y, `Force ${ref} to`, String(now), (v) => {
    if (v === '') return doUnforce(ref);
    if (!Number.isFinite(+v)) return toast('Type a number, or leave it empty to remove the force');
    doForce(ref, normForce(project, ref, +v));
  });
}
// Every member of a timer or counter, so a structure tag can be forced from one button.
function forceMemberMenu(tagName, x, y) {
  const t = tagByName(project, tagName);
  const members = Object.keys(MEMBERS[t ? t.type : ''] || {});
  if (!members.length) return forcePrompt(tagName, x, y);
  const shown = forceList(project).forces;
  openMenu(members.map((m) => {
    const ref = `${tagName}.${m}`;
    const f = shown.find((z) => z.ref === ref);
    return { label: `${ref}${f ? `  (forced ${forceText1(f)})` : ''}...`, fn: () => requestAnimationFrame(() => forcePrompt(ref, x, y)) };
  }), x, y);
}

// Menu entries added to an instruction's right-click menu.
function forceMenuItems(el, x, y) {
  const refs = forceRefsOf(el);
  if (!refs.length) return [{ sep: true }, { label: 'All forces...', fn: () => goTab('forces') }];
  const items = [{ sep: true }];
  if (refs.length === 1) {
    const ref = refs[0], r = parseRef(project, ref), cur = forceOf(project, ref);
    if (r.bool) {
      items.push({ label: `Force ${ref} on`, check: !!cur && !!cur.value, fn: () => doForce(ref, 1) });
      items.push({ label: `Force ${ref} off`, check: !!cur && !cur.value, fn: () => doForce(ref, 0) });
    } else items.push({ label: `Force ${ref}...`, fn: () => requestAnimationFrame(() => forcePrompt(ref, x, y)) });
    if (cur) items.push({ label: `Remove force on ${ref}`, fn: () => doUnforce(ref), danger: true });
  } else {
    refs.forEach((ref) => items.push({ label: `Force ${ref}${forceOf(project, ref) ? ' (forced)' : ''}...`, fn: () => requestAnimationFrame(() => forcePrompt(ref, x, y)) }));
  }
  items.push({ label: 'All forces...', fn: () => goTab('forces') });
  return items;
}

// ---------- cross reference ----------
// Where a tag is used: program, rung, instruction, and whether that instruction reads it or writes it.
// A member counts as a use of its tag, so looking up Motor finds Motor.DN too.
const XREF_READ = {
  XIC: ['tag'], XIO: ['tag'],
  EQU: ['a', 'b'], NEQ: ['a', 'b'], GRT: ['a', 'b'], LES: ['a', 'b'], GEQ: ['a', 'b'], LEQ: ['a', 'b'],
  ADD: ['a', 'b'], SUB: ['a', 'b'], MUL: ['a', 'b'], DIV: ['a', 'b'], MOV: ['a'],
  SCL: ['a', 'inLo', 'inHi', 'outLo', 'outHi'],
};
const XREF_WRITE = {
  OTE: ['tag'], OTL: ['tag'], OTU: ['tag'],
  TON: ['tag'], TOF: ['tag'], RTO: ['tag'], TP: ['tag'], CTU: ['tag'], CTD: ['tag'], RES: ['tag'], ONS: ['tag'],
  ADD: ['dest'], SUB: ['dest'], MUL: ['dest'], DIV: ['dest'], MOV: ['dest'], CLR: ['dest'],
  SCL: ['dest'],
};
const FIELD_NAME = { tag: 'Tag', a: 'Source A', b: 'Source B', dest: 'Destination', inLo: 'Input Low', inHi: 'Input High', outLo: 'Output Low', outHi: 'Output High' };

function xrefUses(ref) {
  const want = String(ref || '').trim();
  if (!want) return [];
  const hit = (v) => typeof v === 'string' && (v === want || v.startsWith(`${want}.`));
  const out = [];
  (project.programs || []).forEach((pg, pi) => (pg.rungs || []).forEach((r, ri) => {
    const walk = (els) => (els || []).forEach((el) => {
      if (el.t === 'BR') return el.legs.forEach(walk);
      const put = (field, used, mode) => out.push({ pi, prog: pg.name, ri, comment: r.comment || '', instr: el.t, field, ref: used, mode });
      (XREF_READ[el.t] || []).forEach((f) => { if (hit(el[f])) put(FIELD_NAME[f] || f, el[f], 'read'); });
      (XREF_WRITE[el.t] || []).forEach((f) => { if (hit(el[f])) put(FIELD_NAME[f] || f, el[f], 'write'); });
      if (el.t === 'LIB') {
        (el.args || []).forEach((a, i) => { if (hit(a)) out.push({ pi, prog: pg.name, ri, comment: r.comment || '', instr: el.fn || 'LIB', field: `Argument ${i + 1}`, ref: a, mode: 'read' }); });
        if (hit(el.ret)) out.push({ pi, prog: pg.name, ri, comment: r.comment || '', instr: el.fn || 'LIB', field: 'Result', ref: el.ret, mode: 'write' });
      }
    });
    walk(r.elements);
  }));
  return out;
}
// How many rungs write a tag, so the page can point out the two cases that bite: nothing writes it, or several do.
const xrefCount = (ref) => { const u = xrefUses(ref); return { total: u.length, writes: u.filter((x) => x.mode === 'write').length }; };

// The tag references an instruction carries, so its right-click menu can offer Where used for each.
function xrefRefsOf(el) {
  if (!el || el.t === 'BR') return [];
  const out = [];
  const add = (v) => { const t = typeof v === 'string' ? v.trim() : ''; if (!t || out.includes(t)) return; const r = parseRef(project, t); if (!r.error && r.kind === 'slot') out.push(t); };
  add(el.tag); add(el.a); add(el.b); add(el.dest); add(el.ret);
  (el.args || []).forEach(add);
  return out.slice(0, 4);
}
function xrefMenuItems(el) {
  const refs = xrefRefsOf(el);
  if (!refs.length) return [];
  // The tag name stays in the label: an instruction with more than one reference gets one entry each.
  return [{ sep: true }, ...refs.map((r) => ({ label: `Cross reference ${r}...`, fn: () => goXref(String(r).split('.')[0]) }))];
}

let xrefRef = '', xrefQuery = '', xrefOpen = false, xrefHi = 0;
function goXref(ref) { xrefRef = ref || xrefRef; xrefOpen = false; xrefQuery = ''; xrefHi = 0; tab = 'xref'; sel = null; renderAll(); }

// The tags that match what is typed in the search bar, in tag order.
function xrefMatches() {
  const q = xrefQuery.trim().toLowerCase();
  return project.tags.filter((t) => !q || `${t.name} ${t.desc || ''} ${t.type || 'BOOL'} ${t.kind || ''}`.toLowerCase().includes(q));
}
// Pick a tag from the drop-down: show its uses and put the list away.
function xrefPick(name) {
  xrefRef = name; xrefOpen = false; xrefQuery = ''; xrefHi = 0;
  renderXref();
}
function renderXref() {
  const list = xrefMatches();
  if (xrefHi >= list.length) xrefHi = Math.max(0, list.length - 1);
  const rows = list.map((t, i) => {
    const c = xrefCount(t.name);
    return `<div class="xrtag ${t.name === xrefRef ? 'sel' : ''} ${i === xrefHi ? 'hi' : ''}" data-xref="${esc(t.name)}">
      <b>${esc(t.name)}</b><small>${esc(t.type || 'BOOL')}${t.kind && t.kind !== 'memory' ? `, ${esc(t.kind)}` : ''}</small>
      <span class="xrn ${c.total ? '' : 'none'}">${c.total || 'unused'}</span></div>`;
  }).join('');
  const uses = xrefRef ? xrefUses(xrefRef) : [];
  const cnt = xrefRef ? xrefCount(xrefRef) : null;
  const note = !xrefRef ? ''
    : !cnt.total ? `<p class="xrnote warn">${esc(xrefRef)} is not used in any rung.</p>`
    : !cnt.writes ? `<p class="xrnote warn">Nothing writes ${esc(xrefRef)}. It is only read.</p>`
    : cnt.writes > 1 ? `<p class="xrnote warn">${cnt.writes} instructions write ${esc(xrefRef)}. The last one to run each scan wins.</p>` : '';
  // The whole row jumps to the rung. The rung used to be a button, which read as a box you could type in.
  const useRows = uses.map((u, i) => `<tr class="xrgo" data-xgo="${i}" title="Go to this rung">
      <td>${esc(u.prog)}</td>
      <td class="c">Rung ${String(u.ri).padStart(4, '0')}</td>
      <td><b>${esc(u.instr)}</b> <span class="muted small">${esc(u.field)}</span></td>
      <td>${esc(u.ref)}</td>
      <td class="c"><span class="xrw ${u.mode}">${u.mode === 'write' ? 'writes' : 'reads'}</span></td>
      <td class="muted small">${esc(u.comment)}</td>
    </tr>`).join('');
  xrefHits = uses;
  $('#tab-xref').innerHTML = `<div class="xrefpage">
    <div class="xrsearch">
      <input id="xrSearch" placeholder="Search a tag by name, description or type" spellcheck="false" autocomplete="off" role="combobox" aria-expanded="${xrefOpen}" value="${esc(xrefQuery)}">
      ${xrefOpen ? `<div class="xrdrop">${rows || '<p class="muted small xrnone">No tag matches that.</p>'}</div>` : ''}
    </div>
    <div class="xrmain card">
      <h3>${xrefRef ? `Where ${esc(xrefRef)} is used` : 'Cross reference'}</h3>
      ${xrefRef ? '' : '<p class="muted small">Type in the box above to find a tag, then pick it to see every rung that uses it. You can also right-click an instruction on a rung and choose Cross reference, or use the row menu in Controller Tags. Click a row in the table to go to that rung.</p>'}
      ${note}
      ${xrefRef && uses.length ? `<div class="tablewrap"><table class="xrtable"><thead><tr><th>Program</th><th class="c">Rung</th><th>Instruction</th><th>Reference</th><th class="c">Read or write</th><th>Rung comment</th></tr></thead><tbody>${useRows}</tbody></table></div>` : ''}
    </div></div>`;
}
let xrefHits = [];
function onXrefClick(e) {
  // Clicking the box drops the list down, the same as giving it focus with the keyboard
  if (e.target.id === 'xrSearch') { if (!xrefOpen) { xrefOpen = true; renderXref(); $('#xrSearch')?.focus(); } return; }
  const t = e.target.closest('[data-xref]');
  if (t) return xrefPick(t.dataset.xref);
  const g = e.target.closest('[data-xgo]');
  if (!g) return;
  const u = xrefHits[+g.dataset.xgo];
  if (!u) return;
  project.active = u.pi;
  tab = 'program';
  sel = { kind: 'rung', a: u.ri, b: u.ri };
  renderAll();
  requestAnimationFrame(() => document.querySelector(`#rungs .rung[data-ri="${u.ri}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
}

// ---------- Forces page ----------
// How many forces the board itself holds, and whether that is the same list this project has.
const deviceForceCount = (text) => String(text || '').split('\n').filter((l) => l.startsWith('f ')).length;
function deviceForceLine() {
  if (deviceForceText === null) return `<span class="muted small">The board did not answer about forces${deviceForceErr ? ` (${esc(deviceForceErr)})` : ''}. Forces need firmware ${esc(FORCE_FW)} or newer.</span>`;
  const n = deviceForceCount(deviceForceText);
  const same = deviceForceText === forceText(project).trim();
  const off = /^on 0/m.test(deviceForceText) ? ', switched off' : '';
  return `<span class="${same ? 'muted small' : 'forcestate'}">Board: ${n} force${n === 1 ? '' : 's'}${off}${same ? ' (matches this project)' : ' (differs from this project)'}</span>`;
}
function renderForces() {
  const { forces: fs, problems } = forceList(project);
  const on = forcesOn(project);
  const all = forceArr(project);
  const bad = all.filter((f) => !!checkForce(project, f.ref));
  const rows = fs.map((f) => `<tr>
      <td><b>${esc(f.ref)}</b></td>
      <td class="muted">${esc(f.member ? `${f.tag.type} member` : (f.tag.type || 'BOOL'))}${f.tag.kind && f.tag.kind !== 'memory' ? `, ${esc(f.tag.kind)}` : ''}</td>
      <td><button class="mini fbtn set" data-act="forceedit" data-ref="${esc(f.ref)}">${esc(forceText1(f))}</button></td>
      <td class="muted small">${esc(f.tag.desc || '')}</td>
      <td class="c"><button class="mini danger" data-act="forcedel" data-ref="${esc(f.ref)}">Remove</button></td>
    </tr>`).join('')
    + bad.map((f) => `<tr class="bad"><td><b>${esc(f.ref)}</b></td><td colspan="3">${esc(checkForce(project, f.ref))}</td><td class="c"><button class="mini danger" data-act="forcedel" data-ref="${esc(f.ref)}">Remove</button></td></tr>`).join('');
  $('#tab-forces').innerHTML = `<div class="forcepage">
    <h3>Forces</h3>
    <p class="muted small">A force holds a tag at a value whatever the program does. It is written into the data table twice every scan, once before the program runs so the logic sees it, and once after so a forced output reaches its pin. Forces take effect straight away, there is no download. They are saved with the project and on the board, so they survive a power cycle. The board needs firmware ${esc(FORCE_FW)} or newer.</p>
    <div class="forcebar">
      <label class="chk"><input type="checkbox" id="forceOn" ${on ? 'checked' : ''}> Forces enabled</label>
      <span class="forcestate ${all.length && on ? '' : 'idle'}">${all.length ? (on ? `${all.length} force${all.length === 1 ? '' : 's'} active` : `${all.length} installed, switched off`) : 'no forces'}</span>
      <span class="grow"></span>
      <button class="mini" data-act="forceadd">+ Add force...</button>
      <button class="mini danger" data-act="forceclear" ${all.length ? '' : 'disabled'}>Remove all forces</button>
    </div>
    ${mode === 'live' ? `<div class="forcebar">${deviceForceLine()}<span class="grow"></span><button class="mini" data-act="forceread">Read from board</button><button class="mini primary" data-act="forcesend">Send to board</button></div>` : ''}
    ${all.length ? `<table class="forcetable"><thead><tr><th>Tag</th><th>Type</th><th>Forced to</th><th>Description</th><th class="c"></th></tr></thead><tbody>${rows}</tbody></table>`
      : '<p class="muted">Nothing is forced. Right-click an instruction on a rung, or type a value in the Value column of Controller Tags while simulating or online.</p>'}
    ${problems.length ? `<ul class="small">${problems.map((p) => `<li class="warn">${esc(p)}</li>`).join('')}</ul>` : ''}
    <p class="muted small">Limit: ${MAX_FORCES} forces. A device tag cannot be forced, the board rewrites it every scan.</p>
  </div>`;
}
function onForcesClick(e) {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const a = b.dataset.act;
  if (a === 'forceedit') forcePrompt(b.dataset.ref, e.clientX, e.clientY);
  else if (a === 'forcedel') doUnforce(b.dataset.ref);
  else if (a === 'forceclear') removeAllForces();
  else if (a === 'forceread') readDeviceForces().then(() => toast('Read the board force list'));
  else if (a === 'forcesend') sendForces(false).then((okk) => { if (okk) { toast('Forces sent to the board'); readDeviceForces(); } });
  else if (a === 'forceadd') miniPrompt(e.clientX, e.clientY, 'Force which tag? (Name or Name.MEMBER)', '', (v) => { if (v) requestAnimationFrame(() => forcePrompt(v, e.clientX, e.clientY)); });
}
function onForcesChange(e) {
  if (e.target.id === 'forceOn') toggleForces(e.target.checked);
}

// What the board says it is forcing. The board keeps its own list through a power cycle, so entering Online
// says whether it matches this project instead of quietly overwriting it.
let deviceForceText = null, deviceForceErr = '';
async function readDeviceForces() {
  deviceForceText = null; deviceForceErr = '';
  try {
    deviceForceText = (await dev.getForces(curHost())).trim();
    deviceForces = deviceForceText + '\n';
    if (deviceForceText !== forceText(project).trim()) {
      const n = deviceForceCount(deviceForceText);
      cons('warn', `The board is forcing ${n} tag${n === 1 ? '' : 's'}, this project lists ${forceArr(project).length}. Open Forces to send this project's list to the board or to clear it.`);
    }
  } catch (err) { deviceForceErr = err.message; deviceForces = null; }
  if (tab === 'forces') renderForces();
  updatePill();
}

// Sends the force list to the board. quiet = do not complain when the board is simply not there.
async function sendForces(quiet) {
  const text = forceText(project);
  try {
    const r = await dev.setForces(curHost(), text);
    if (r && r.ok === false) throw new Error(r.err || 'rejected');
    deviceForces = text;
    consClear('forces');
    return true;
  } catch (err) {
    deviceForces = null;
    if (!quiet) fail(`Could not send the forces to ${hostName()}: ${err.message}`, null, 'forces');
    else if (!forceFwWarned && forceArr(project).length) {
      forceFwWarned = true;
      cons('warn', `The board did not take the force list. Forces need firmware ${FORCE_FW} or newer; update it in Controller Properties, Firmware.`);
    }
    return false;
  }
}

// ---------- tags tab ----------
// A tag put on a pin takes that pin's invert and pull-up from the board definition (an opto input that reads LOW when on),
// so a board with quirks works without remembering them. The tag's own settings can still be changed afterwards.
function setTagPin(tg, v) {
  tg.pin = v === '' || v === null ? null : +v;
  const p = tg.pin === null ? null : board().pins.find((x) => x.pin === tg.pin);
  if (!p) {
    const lp = tg.pin === null ? null : pinByNumber(project, tg.pin);
    if (lp) {   // a pin a library supplies: its invert and pull come from where the board definition numbered it
      if (isPinKind(tg.kind)) { if (!(tg.range >= 0 && tg.range < (lp.ranges || []).length)) tg.range = 0; return; }
      tg.invert = lp.invert;
      if (tg.kind === 'input') tg.pull = lp.defPull && lp.pull.includes(lp.defPull) ? lp.defPull : 'none';
    }
    return;
  }
  if (p.invert !== undefined || p.pull !== undefined) tg.invert = !!p.invert;
  if (tg.kind === 'input' || tg.kind === 'pulseIn') tg.pull = p.pull || tg.pull;
}
// Who uses each pin: tags with a pin and library pin settings ("Name" or "Lib.setting"). skip leaves one user out (the one being edited).
function pinUsers(skip) {
  const m = new Map();
  for (const t of project.tags) if (t !== skip && t.kind !== 'memory' && t.kind !== 'device' && t.pin !== null && t.pin !== '' && t.pin !== undefined) m.set(+t.pin, t.name);
  for (const l of project.libs || []) for (const { setting, pin } of libPins(l, getManifest(project, l.id))) {
    const who = `${l.name}.${setting.name}`;
    if (pin !== null && who !== skip) m.set(pin, who);
  }
  return m;
}
const pinOpt = (p, cur, u) => {
  const lbl = pinLabel(board(), p.pin), gp = p.name ? ` (GPIO ${p.pin})` : '';
  return `<option value="${p.pin}" ${cur !== null && cur !== '' && cur !== undefined && +cur === p.pin ? 'selected' : ''}>${esc(lbl)}${gp}${p.warn ? ' (' + esc(p.warn) + ')' : ''}${u ? ' [used by ' + esc(u) + ']' : ''}</option>`;
};
function pinOptions(cur, kind, self) {
  const pins = board().pins.filter((p) => (isInKind(kind) ? p.caps !== 'o' : p.caps !== 'i'));
  const users = pinUsers(self);
  // The pins libraries supply come after the board's own: the name, or the number when there is none. Only those that can do this kind.
  const lib = pickablePins(project, kind);
  const has = cur !== null && cur !== '' && cur !== undefined;
  const known = has && (board().pins.some((p) => p.pin === +cur) || libraryPins(project).some((p) => p.number === +cur));
  const libOpts = lib.map((p) => `<option value="${p.number}" ${has && +cur === p.number ? 'selected' : ''}>${esc(libPinLabel(p))}${p.name ? ` (${p.number})` : ''} - ${esc(p.inst.name)}${users.get(p.number) ? ' [used by ' + esc(users.get(p.number)) + ']' : ''}</option>`).join('');
  const gone = has && !known ? `<option value="${+cur}" selected>${+cur} (no longer available)</option>` : '';
  return `<option value="">no pin (virtual)</option>` + pins.map((p) => pinOpt(p, cur, users.get(p.pin))).join('') + libOpts + gone;
}
// The pin picker of a library pin setting: GPIO pins of the board, and the feature pins this setting may use (the board's I2C wire of
// its role, the RGB light for a pin with no role). A pin the setting holds that is not in the list (a board's own library on a
// reserved pin, or a default from the library) stays listed so the picker shows the truth.
function libFeaturePins(setting) {
  const b = board(), out = [];
  if (setting?.role === 'sda' && b.i2c) out.push({ pin: b.i2c.sda, label: 'I2C SDA' });
  if (setting?.role === 'scl' && b.i2c) out.push({ pin: b.i2c.scl, label: 'I2C SCL' });
  if (!setting?.role && b.led && typeof b.led === 'object') out.push({ pin: b.led.pin, label: 'RGB light' });
  return out;
}
function libPinOptions(cur, who, setting) {
  const pins = board().pins;
  const users = pinUsers(who);
  const feat = libFeaturePins(setting).filter((f) => !pins.some((p) => p.pin === f.pin));
  const has = cur !== null && cur !== undefined && cur !== '' && +cur >= 0;
  const extra = has && !pins.some((p) => p.pin === +cur) && !feat.some((f) => f.pin === +cur) ? `<option value="${+cur}" selected>GPIO ${+cur} (not in this board's pin list)</option>` : '';
  const fopts = feat.map((f) => `<option value="${f.pin}" ${has && +cur === f.pin ? 'selected' : ''}>${f.label} (GPIO ${f.pin})${users.get(f.pin) ? (f.label.startsWith('I2C') ? ` [shared with ${esc(users.get(f.pin).split('.')[0])}]` : ` [used by ${esc(users.get(f.pin))}]`) : ''}</option>`).join('');
  return `<option value="" ${has ? '' : 'selected'}>not set</option>${extra}${fopts}` + pins.map((p) => pinOpt(p, cur, users.get(p.pin))).join('');
}
// What a new library pin setting starts as: the library's own default, else the board's I2C wire for an sda or scl role.
function libPinDefault(st) {
  if (st.default !== undefined && st.default !== null) return st.default;
  const f = libFeaturePins(st).find((x) => x.label.startsWith('I2C'));
  return f ? f.pin : null;
}

// Guess what a brand new tag is from its name and from the instruction it was typed into.
function guessKind(name, instr) {
  const n = name.toLowerCase();
  if (/^(m_|mem|flag|aux|tmp|temp|state|step|seq|latch|seal|auto|manual|fault|alarm|ok|done|busy)/.test(n)) return ['memory', 'the name looks like an internal flag'];
  if (/(start|stop|btn|button|pb|sw|switch|sensor|sens|limit|prox|estop|e_stop|input|^in_|key|door|float|level|photo|eye|reset|ready)/.test(n) && !COILS.includes(instr)) return ['input', 'the name looks like a button or sensor'];
  if (/(motor|pump|valve|lamp|light|led|relay|horn|siren|fan|heater|output|^out_|contactor|solenoid|buzzer|coil|run|open|close)/.test(n)) return ['output', 'the name looks like something you switch'];
  if (COILS.includes(instr)) return ['output', 'it is set by a coil'];
  return ['input', 'it is read by a contact and nothing sets it yet'];
}

function openNewTagsTable(tagNames) {
  document.getElementById('tagstbl')?.remove();
  const tags = tagNames.map((n) => tagByName(project, n)).filter(Boolean);
  if (!tags.length) return;
  const d = document.createElement('div');
  d.id = 'tagstbl';
  d.className = 'tagstbl';
  const drawRow = (tg) => {
    const ty = tg.type || 'BOOL';
    const phys = ty === 'BOOL' && tg.kind !== 'memory';
    const hasPre = ty === 'TIMER' || ty === 'COUNTER';
    const hasInit = ty === 'INT' || ty === 'REAL';
    return `<tr data-name="${esc(tg.name)}">
      <td class="nm">${esc(tg.name)}</td>
      <td><select data-f="type">${TYPES.map((k) => `<option ${ty === k ? 'selected' : ''}>${k}</option>`).join('')}</select></td>
      <td>${ty === 'BOOL' ? `<select data-f="kind">${KINDS.filter((k) => k !== 'device').map((k) => `<option ${tg.kind === k ? 'selected' : ''}>${k}</option>`).join('')}</select>` : `<span class="dash">—</span>`}</td>
      <td>${ty === 'BOOL' ? `<select data-f="pin" ${phys ? '' : 'disabled'}>${phys ? pinOptions(tg.pin, tg.kind, tg) : '<option>internal</option>'}</select>` : `<span class="dash">—</span>`}</td>
      <td>${ty === 'BOOL' ? `<select data-f="pull" ${tg.kind === 'input' ? '' : 'disabled'}>${['none', 'up', 'down'].map((x) => `<option ${tg.pull === x ? 'selected' : ''}>${x}</option>`).join('')}</select>` : `<span class="dash">—</span>`}</td>
      <td class="inv">${ty === 'BOOL' && phys ? `<label class="chk"><input type="checkbox" data-f="invert" ${tg.invert ? 'checked' : ''}></label>` : `<span class="dash">—</span>`}</td>
      <td>${hasPre ? `<input type="number" class="ntval" data-f="preset" value="${tg.preset ?? (ty === 'TIMER' ? 1000 : 10)}">` : hasInit ? `<input type="number" step="any" class="ntval" data-f="init" value="${tg.init ?? 0}">` : `<span class="dash">—</span>`}</td>
    </tr>`;
  };
  const draw = () => {
    d.innerHTML = `<h4>${tags.length === 1 ? 'New tag' : 'New tags'}</h4>
      <table class="nttab">
        <thead><tr><th>Name</th><th>Type</th><th>Kind</th><th>Pin</th><th>Pull</th><th>Invert</th><th>Preset / Init</th></tr></thead>
        <tbody>${tags.map(drawRow).join('')}</tbody>
      </table>
      <div class="row"><button class="primary" id="nttOk">OK</button><button id="nttCancel">Cancel</button></div>`;
  };
  draw();
  document.body.appendChild(d);
  d.style.left = `${Math.max(16, Math.min((window.innerWidth - d.offsetWidth) / 2, window.innerWidth - d.offsetWidth - 16))}px`;
  d.style.top = `${Math.max(16, Math.min((window.innerHeight - d.offsetHeight) / 2, window.innerHeight - d.offsetHeight - 16))}px`;
  const close = () => { d.remove(); if (mode === 'live') { sendPresets(true); schedulePush(); } renderAll(); };
  const cancel = () => { d.remove(); while (undoStack.length > newTagSessionDepth && undoStack.length) undo(false); renderAll(); };
  d.addEventListener('change', (e) => {
    const row = e.target.closest('tr[data-name]');
    if (!row) return;
    const tg = tagByName(project, row.dataset.name);
    if (!tg) return;
    const f = e.target.dataset.f;
    if (!f) return;
    snap();
    if (f === 'type') {
      tg.type = e.target.value;
      if (tg.type !== 'BOOL') { tg.kind = 'memory'; tg.pin = null; tg.pull = 'none'; tg.invert = false; }
      if (tg.type === 'TIMER') tg.preset = tg.preset ?? 1000;
      else if (tg.type === 'COUNTER') tg.preset = tg.preset ?? 10;
      if (tg.type === 'INT' || tg.type === 'REAL') tg.init = tg.init ?? 0;
    } else if (f === 'preset') tg.preset = Math.trunc(+e.target.value) || 0;
    else if (f === 'init') tg.init = tg.type === 'INT' ? Math.trunc(+e.target.value) || 0 : +e.target.value || 0;
    else if (f === 'kind') {
      tg.kind = e.target.value;
      if (tg.kind === 'memory') { tg.pin = null; tg.pull = 'none'; tg.invert = false; }
      else if (tg.kind === 'input' && tg.pull === 'none') tg.pull = 'up';
      else if (tg.kind === 'output') tg.pull = 'none';
    } else if (f === 'pin') setTagPin(tg, e.target.value);
    else if (f === 'pull') tg.pull = e.target.value;
    else if (f === 'invert') tg.invert = e.target.checked;
    persist();
    compileResult = compileProject(project, board());
    const tbody = d.querySelector('tbody');
    const rowIx = [...tbody.querySelectorAll('tr[data-name]')].indexOf(row);
    row.outerHTML = drawRow(tg);
    tbody.querySelectorAll('tr[data-name]')[rowIx]?.querySelector(`[data-f="${f}"]`)?.focus();
  });
  d.addEventListener('click', (e) => {
    if (e.target.id === 'nttOk') close();
    else if (e.target.id === 'nttCancel') cancel();
  });
  d.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
    else if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); e.stopPropagation(); close(); }
  });
  d.querySelector('[data-f="type"]')?.focus();
}

function openNewTagDialog(tagName, hint, path) {
  document.getElementById('tagdlg')?.remove();
  const tg = tagByName(project, tagName);
  if (!tg) return;
  const hit = document.querySelector(`.elhit[data-path="${path}"]`);
  const r = hit ? hit.getBoundingClientRect() : { left: 200, bottom: 200 };
  const d = document.createElement('div');
  d.id = 'tagdlg';
  d.className = 'tagdlg';
  const draw = () => {
    const ty = tg.type || 'BOOL';
    const phys = ty === 'BOOL' && tg.kind !== 'memory';
    d.innerHTML = `<h4>New tag <b>${esc(tg.name)}</b></h4>
      <p class="muted small">${esc(hint)}. Change it if that is wrong.</p>
      <label>Data type <select data-f="type">${TYPES.map((k) => `<option ${ty === k ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
      ${ty === 'BOOL' ? `<label>Type <select data-f="kind">${KINDS.filter((k) => k !== 'device').map((k) => `<option ${tg.kind === k ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
      <label>Pin <select data-f="pin" ${phys ? '' : 'disabled'}>${phys ? pinOptions(tg.pin, tg.kind, tg) : '<option>internal</option>'}</select></label>
      <label>Pull <select data-f="pull" ${tg.kind === 'input' ? '' : 'disabled'}>${['none', 'up', 'down'].map((x) => `<option ${tg.pull === x ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
      <label class="chk"><input type="checkbox" data-f="invert" ${tg.invert ? 'checked' : ''} ${phys ? '' : 'disabled'}> Invert</label>`
      : ty === 'TIMER' ? `<label>Preset (ms) <input type="number" data-f="preset" value="${tg.preset ?? 1000}"></label>`
      : ty === 'COUNTER' ? `<label>Preset (counts) <input type="number" data-f="preset" value="${tg.preset ?? 10}"></label>`
      : `<label>Initial value <input type="number" step="any" data-f="init" value="${tg.init ?? 0}"></label>`}
      <div class="row"><button class="primary" data-a="ok">OK</button><button data-a="cancel">Cancel</button></div>`;
  };
  draw();
  d.style.left = `${Math.min(r.left, window.innerWidth - 270)}px`;
  d.style.top = `${Math.min(r.bottom + 6, window.innerHeight - 290)}px`;
  // the tag already exists when this opens (the rung needed it); Cancel takes back the edit that made it
  const depth = undoStack.length;
  const close = () => { d.remove(); if (mode === 'live') { sendPresets(true); schedulePush(); } renderAll(); };
  const cancel = () => { d.remove(); while (undoStack.length >= depth && undoStack.length) undo(false); renderAll(); };
  d.addEventListener('change', (e) => {
    const f = e.target.dataset.f;
    if (!f) return;
    snap();
    if (f === 'type') {
      tg.type = e.target.value;
      if (tg.type !== 'BOOL') { tg.kind = 'memory'; tg.pin = null; tg.pull = 'none'; tg.invert = false; }
      if (tg.type === 'TIMER') tg.preset = tg.preset ?? 1000; else if (tg.type === 'COUNTER') tg.preset = tg.preset ?? 10;
      if (tg.type === 'INT' || tg.type === 'REAL') tg.init = tg.init ?? 0;
    } else if (f === 'preset') tg.preset = Math.trunc(+e.target.value) || 0;
    else if (f === 'init') tg.init = tg.type === 'INT' ? Math.trunc(+e.target.value) || 0 : +e.target.value || 0;
    else if (f === 'kind') {
      tg.kind = e.target.value;
      if (tg.kind === 'memory') { tg.pin = null; tg.pull = 'none'; tg.invert = false; }
      else if (tg.kind === 'input' && tg.pull === 'none') tg.pull = 'up';
      else if (tg.kind === 'output') tg.pull = 'none';
    } else if (f === 'pin') setTagPin(tg, e.target.value);
    else if (f === 'pull') tg.pull = e.target.value;
    else if (f === 'invert') tg.invert = e.target.checked;
    persist();
    compileResult = compileProject(project, board());
    draw();
    (d.querySelector(`[data-f="${f}"]`) || d.querySelector('[data-f="type"]'))?.focus();
  });
  d.addEventListener('click', (e) => { if (e.target.dataset.a === 'ok') close(); else if (e.target.dataset.a === 'cancel') cancel(); });
  d.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
  });
  document.body.appendChild(d);
  d.style.top = `${Math.max(8, Math.min(r.bottom + 6, window.innerHeight - d.offsetHeight - 10))}px`;
  d.querySelector('[data-f="type"]').focus();
}
function renameTag(oldName, newName) {
  const fix = (v) => (v === oldName ? newName : typeof v === 'string' && v.startsWith(oldName + '.') ? newName + v.slice(oldName.length) : v);
  const walk = (els) => els.forEach((el) => {
    if (el.t === 'BR') el.legs.forEach(walk);
    else for (const f of ['tag', 'a', 'b', 'dest']) if (typeof el[f] === 'string') el[f] = fix(el[f]);
  });
  project.programs.forEach((pg) => pg.rungs.forEach((r) => walk(r.elements)));
}

const fmtNum = (v) => (Number.isInteger(v) ? String(v) : String(+v.toFixed(4)));
function tagValueText(t, i) {
  const base = slotBase(project, i), ty = t.type || 'BOOL';
  if (ty === 'REAL') return fmtNum(fdt[base]);
  if (ty === 'INT') return String(dt[base]);
  if (ty === 'TIMER' || ty === 'COUNTER') return `${dt[base + 1]} / ${dt[base]}${dt[base + 4] ? ' DN' : ''}`;
  return dt[base] ? '1' : '0';
}
// ---- Value column of Controller Tags ----
// While simulating or online, typing a value there (or clicking a bit) forces the tag to it. A forced cell is outlined
// with a x beside it that removes the force. A timer or counter takes its accumulator, the other members are forced from
// the row menu. A device tag shows its value but cannot be forced. In Edit mode the column is empty (nothing is running).
const valRef = (t) => (t.type === 'TIMER' || t.type === 'COUNTER' ? `${t.name}.ACC` : t.name);
const forceMap = () => new Map(forceArr(project).map((f) => [f.ref, f]));
const forceShown = (ref, f) => forceText1({ bool: !!parseRef(project, ref).bool, value: f.value });
function valueTip(t, ref, f, on, bit) {
  if (t.kind === 'device') return 'The board writes this tag every scan, so it cannot be forced';
  if (!f) return bit ? `Click to force this bit to ${bit === 1 ? 'Off (0)' : 'On (1)'}` : 'Type a value and press Enter to force this tag to it';
  return `Forced to ${forceShown(ref, f)}${on ? '' : ', but forces are switched off so it is not applied'}. ${bit ? 'Click to flip it.' : 'Type a new value to change it, or leave it empty to remove the force.'} The × removes the force.`;
}
// What an analog tag counts in: the signal's unit x 1000, so a volt range shows mV. The board's own analog pins show mV.
function analogUnit(t) {
  if (t.type !== 'INT' || (t.kind !== 'analogIn' && t.kind !== 'analogOut')) return '';
  const lp = t.pin === null || t.pin === undefined || t.pin === '' || board().pins.some((p) => p.pin === +t.pin) ? null : pinByNumber(project, +t.pin);
  if (!lp) return 'mV';
  const r = lp.ranges[t.range >= 0 && t.range < lp.ranges.length ? t.range : 0];
  return r ? subUnit(r.unit) : '';
}
function valueCell(t, i) {
  if (mode === 'edit') return '';
  const ty = t.type || 'BOOL', base = slotBase(project, i), ref = valRef(t);
  const dev = t.kind === 'device', struct = ty === 'TIMER' || ty === 'COUNTER';
  let ctl;
  if (ty === 'BOOL') ctl = `<button class="mini valbtn ${dt[base] ? 'hi' : ''}" data-act="togval" data-ti="${i}" ${dev ? 'disabled' : ''}>${dt[base] ? 1 : 0}</button>`;
  else if (struct) ctl = `<input class="valnum" data-f="acc" data-ti="${i}" value="${dt[base + 1]}" size="7" spellcheck="false">`;
  else ctl = `<input class="valnum" data-f="val" data-ti="${i}" value="${esc(tagValueText(t, i))}" ${dev ? 'disabled' : ''} size="9" spellcheck="false">`;
  const fx = dev ? '' : `<button class="fx" data-act="unforce" data-ref="${esc(ref)}" aria-label="Remove the force on ${esc(ref)}">&times;</button>`;
  const tail = struct ? `<span class="valtxt" data-ti="${i}"> / ${dt[base]}${dt[base + 4] ? ' DN' : ''}</span><span class="valnote muted small"></span>` : '';
  const un = analogUnit(t);
  return `<span class="valwrap" data-ref="${esc(ref)}">${ctl}${fx}</span>${un ? `<span class="valunit muted small"> ${esc(un)}</span>` : ''}${tail}`;
}
// Outline, tooltip and the note about other forced members, for one row. Called for every row on each refresh.
function markForce(tr, t, fm, on) {
  const w = tr.querySelector('.valwrap');
  if (!w) return;
  const ref = w.dataset.ref, f = fm.get(ref);
  w.classList.toggle('forced', !!f);
  w.classList.toggle('off', !!f && !on);
  w.title = valueTip(t, ref, f, on, t.type === 'BOOL' || !t.type ? (tr.querySelector('.valbtn')?.textContent === '1' ? 1 : 2) : 0);
  const note = tr.querySelector('.valnote');
  if (note) {
    const others = [...fm.keys()].filter((r) => r.startsWith(`${t.name}.`) && r !== ref).map((r) => r.slice(t.name.length + 1));
    note.textContent = others.length ? ` (${others.join(', ')} forced)` : '';
  }
}
// refresh the live numbers in the tags tab without rebuilding it (keeps focus in boxes)
function refreshValues() {
  const fm = forceMap(), on = forcesOn(project), act = document.activeElement;
  const names = new Set([...fm.keys()].map((r) => r.split('.')[0]));
  document.querySelectorAll('#tab-tags tr[data-ti]').forEach((tr) => {
    const i = +tr.dataset.ti, t = project.tags[i];
    if (!t) return;
    const ty = t.type || 'BOOL', base = slotBase(project, i);
    const b = tr.querySelector('.valbtn');
    if (b) { b.textContent = dt[base] ? 1 : 0; b.classList.toggle('hi', !!dt[base]); }
    const n = tr.querySelector('[data-f="val"]');
    if (n && act !== n) n.value = tagValueText(t, i);
    const ac = tr.querySelector('[data-f="acc"]');
    if (ac && act !== ac) ac.value = dt[base + 1];
    const x = tr.querySelector('.valtxt');
    if (x) x.textContent = ` / ${dt[base]}${dt[base + 4] ? ' DN' : ''}`;
    tr.classList.toggle('forcedrow', names.has(t.name));
    tr.title = names.has(t.name) ? [...fm].filter(([r]) => r === t.name || r.startsWith(`${t.name}.`)).map(([r, f]) => `Forced: ${r} = ${forceShown(r, f)}${on ? '' : ' (forces are switched off)'}`).join('\n') : '';
    markForce(tr, t, fm, on);
  });
}
// Themed suggestion list for any input marked data-sug (tag, op or list). It replaces the browser's own drop-down.
// "op" fields take a number or a tag, so their list only opens once the typing starts to match a tag or member.
const gsug = { inp: null, items: [], hi: -1 };
function gsugClose() { document.getElementById('dlgsug')?.remove(); gsug.inp = null; gsug.items = []; gsug.hi = -1; }
function gsugSource(inp) {
  const k = inp.dataset.sug;
  if (k === 'tag') return { all: project.tags.map((t) => ({ v: t.name, k: t.type || 'BOOL' })), needMatch: false };
  if (k === 'op') return { all: project.tags.flatMap((t) => [{ v: t.name, k: t.type || 'BOOL' }, ...tagMembers(t).map((m) => ({ v: `${t.name}.${m}`, k: `${isPinKind(t.kind) ? kindLabel(t.kind) : (t.type || '').toLowerCase()} member` }))]), needMatch: true };
  try { return { all: JSON.parse(inp.dataset.sugList || '[]'), needMatch: false }; } catch { return { all: [], needMatch: false }; }
}
function gsugDraw(inp, typed) {
  const { all, needMatch } = gsugSource(inp);
  const q = typed ? inp.value.trim().toLowerCase() : '';
  if (needMatch && (!q || /^[+-]?[\d.]/.test(q))) return gsugClose();
  const items = all.filter((x) => !q || x.v.toLowerCase().includes(q)).filter((x) => x.v.toLowerCase() !== q || all.length === 1).slice(0, 8);
  if (!items.length) return gsugClose();
  let box = document.getElementById('dlgsug');
  if (!box) {
    box = document.createElement('div'); box.id = 'dlgsug'; box.className = 'tagsug';
    box.addEventListener('mousedown', (e) => {
      e.preventDefault(); // keep the focus in the input
      const it = e.target.closest('.sugitem'); if (!it || !gsug.inp) return;
      const x = gsug.items[+it.dataset.i], inp = gsug.inp; if (!x) return;
      inp.value = x.v; gsugClose();
      inp.dispatchEvent(new Event('input', { bubbles: true })); inp.dispatchEvent(new Event('change', { bubbles: true }));
    });
    document.body.appendChild(box);
  }
  gsug.inp = inp; gsug.items = items; gsug.hi = Math.min(gsug.hi, items.length - 1);
  box.innerHTML = items.map((x, i) => `<div class="sugitem ${i === gsug.hi ? 'hi' : ''}" data-i="${i}"><b>${esc(x.v)}</b><span>${esc(x.k)}</span></div>`).join('');
  const ir = inp.getBoundingClientRect();
  box.style.display = 'block'; box.style.left = `${ir.left}px`; box.style.top = `${ir.bottom + 2}px`; box.style.width = `${Math.max(ir.width, 170)}px`;
}
document.addEventListener('focusin', (e) => { if (e.target.dataset && e.target.dataset.sug) { gsug.hi = -1; } else if (gsug.inp) gsugClose(); });
document.addEventListener('input', (e) => {
  if (e.target.dataset && e.target.dataset.sug) {
    gsug.hi = -1; gsugClose(); // close dropdown if open via arrow click
    const inp = e.target, v = inp.value;
    if (v) {
      const { all, needMatch } = gsugSource(inp), ql = v.toLowerCase();
      if (!needMatch || !/^[+-]?[\d.]/.test(ql)) {
        const m = all.find((x) => x.v.toLowerCase().startsWith(ql));
        if (m && m.v.length > v.length) { inp.value = m.v; inp.setSelectionRange(v.length, m.v.length); }
      }
    }
  }
});
document.addEventListener('focusout', (e) => { if (e.target === gsug.inp) gsugClose(); });
document.addEventListener('click', (e) => {
  if (e.target.dataset && e.target.dataset.sug) {
    const r = e.target.getBoundingClientRect();
    if (e.clientX > r.right - 22) { gsug.hi = -1; if (gsug.inp === e.target && document.getElementById('dlgsug')) gsugClose(); else gsugDraw(e.target, false); }
  }
});
document.addEventListener('keydown', (e) => {
  // Tab accepts inline autofill for data-sug inputs
  if (e.key === 'Tab' && e.target.dataset && e.target.dataset.sug && e.target.selectionStart < e.target.selectionEnd) {
    e.preventDefault(); e.target.setSelectionRange(e.target.value.length, e.target.value.length); return;
  }
  if (!gsug.inp || e.target !== gsug.inp || !gsug.items.length) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); gsug.hi = (gsug.hi + (e.key === 'ArrowDown' ? 1 : -1) + gsug.items.length) % gsug.items.length; gsugDraw(gsug.inp, true); }
  else if (e.key === 'Enter' && gsug.hi >= 0) {
    e.preventDefault(); e.stopImmediatePropagation();
    const inp = gsug.inp, x = gsug.items[gsug.hi]; inp.value = x.v; gsugClose();
    inp.dispatchEvent(new Event('input', { bubbles: true })); inp.dispatchEvent(new Event('change', { bubbles: true }));
  } else if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); gsugClose(); }
}, true);
function syncLists() {
  $('#taglist').innerHTML = project.tags.map((t) => `<option value="${esc(t.name)}">${esc(t.type || 'BOOL')}</option>`).join('');
  $('#oplist').innerHTML = project.tags.flatMap((t) => [`<option value="${esc(t.name)}">${esc(t.type || 'BOOL')}</option>`, ...tagMembers(t).map((m) => `<option value="${esc(t.name)}.${m}">${esc(isPinKind(t.kind) ? kindLabel(t.kind) : (t.type || '').toLowerCase())} member</option>`)]).join('');
}

// View-only sort: the tag order in the project (and its data table slots) never changes.
let tagSort = { f: '', dir: 1 };
const SORT_COLS = [['name', 'Name'], ['type', 'Data type'], ['kind', 'Kind'], ['pin', 'Pin'], ['pull', 'Pull'], ['invert', 'Invert'], ['preset', 'Preset / start'], ['desc', 'Description'], ['mqtt', 'MQTT'], ['retain', 'Retain']];
function tagKey(t, f) {
  if (f === 'type') return t.type || 'BOOL';
  if (f === 'kind') return ['BOOL', 'INT'].includes(t.type || 'BOOL') ? kindLabel(t.kind || '') : '';
  if (f === 'pin') return t.pin === null || t.pin === undefined ? Infinity : +t.pin;
  if (f === 'invert') return t.invert ? 0 : 1;
  if (f === 'preset') return +(t.preset ?? t.init ?? 0);
  if (f === 'mqtt') return t.mqtt || '';
  return String(t[f] ?? '').toLowerCase();
}
function renderTags() {
  // A redraw must not cost you your place: keep the scroll position and the cell you were in.
  const wrap0 = $('#tab-tags .tablewrap'), sl = wrap0 ? wrap0.scrollLeft : 0, st = wrap0 ? wrap0.scrollTop : 0;
  const ae = document.activeElement, aeTr = ae && ae.closest ? ae.closest('#tab-tags tr[data-ti]') : null;
  const keep = aeTr && ae.dataset.f ? { ti: aeTr.dataset.ti, f: ae.dataset.f, s: ae.selectionStart, e: ae.selectionEnd } : null;
  drawTags();
  const wrap1 = $('#tab-tags .tablewrap');
  if (wrap1) { wrap1.scrollLeft = sl; wrap1.scrollTop = st; }
  if (keep) {
    const again = $(`#tab-tags tr[data-ti="${keep.ti}"] [data-f="${keep.f}"]`);
    if (again && !again.disabled) { again.focus(); try { if (keep.s !== null && keep.s !== undefined) again.setSelectionRange(keep.s, keep.e); } catch { /* not a text box */ } }
  }
}
// The data table meter: how much of the 1024 slots have been handed out, and how much of that is holes left by deleted tags.
const pctText = (n, size) => (n > 0 && n * 100 < size ? '<1%' : `${Math.round((n / size) * 100)}%`);
function slotMeterHtml() {
  const u = slotUsage(project);
  const tone = u.usedPct >= 90 ? ' hot' : u.usedPct >= 70 ? ' warm' : '';
  return `<div class="slotmeter${tone}" id="slotMeter"><div class="slotbar" title="Data table: ${u.live} slots in use, ${u.holes} holes, ${u.size - u.top} never used"><i style="width:${(u.live / u.size) * 100}%"></i><b style="width:${(u.holes / u.size) * 100}%"></b></div>
    <span class="small">Data table <b>${u.top} of ${u.size}</b> slots (${pctText(u.top, u.size)}).</span>
    <span class="slotbtns"><button class="mini" data-act="compact" title="Renumber the data table with no holes, then download. Resets all tag values.">Compact and download</button><button class="mini" data-act="slothelp">About this</button></span></div>`;
}
// Renumber every tag with no holes, then download. A full download, so the running values are reset.
async function compactAndDownload() {
  if (!compileResult.ok) { consoleErrors(compileResult.errors, 'Compact stopped: the program has errors'); return; }
  const u = slotUsage(project);
  if (!(await askConfirm('Compact the data table and download', `This renumbers the data table in tag list order, which frees ${u.holes} hole slot${u.holes === 1 ? '' : 's'} (${u.top} of ${u.size} slots handed out now, ${u.live} after). The board cannot keep its running values across that, so the download resets all tag values and restarts timers. Undo brings the old numbering back if you cancel the download.`, 'Compact and download', true))) return;
  snap();
  compactSlots(project);
  changed();
  if (!compileResult.ok) return;
  deviceSig = null; compactSure = true;  // the board's layout is not this one any more
  await download();
  compactSure = false;
}
function drawTags() {
  const b = board();
  const order = project.tags.map((_, i) => i);
  if (tagSort.f) order.sort((x, y) => { const a = tagKey(project.tags[x], tagSort.f), c = tagKey(project.tags[y], tagSort.f); return (a < c ? -1 : a > c ? 1 : x - y) * tagSort.dir; });
  const th = SORT_COLS.map(([f, l]) => `<th class="sortable" data-act="sort" data-f="${f}" title="${f === 'pin' ? `Pin on ${esc(b.name)}. ` : ''}Click to sort">${l}${tagSort.f === f ? (tagSort.dir > 0 ? ' \u25B2' : ' \u25BC') : ''}</th>`).join('');
  const rows = order.map((i) => { const t = project.tags[i];
    const ty = t.type || 'BOOL';
    const bool = ty === 'BOOL';
    const dev = t.kind === 'device';
    const pk = ty === 'INT' && isPinKind(t.kind);
    const phys = (bool && t.kind !== 'memory' && !dev) || pk;
    const preset = dev || (pk && isInKind(t.kind)) ? '' : ty === 'TIMER' || ty === 'COUNTER' ? `<input data-f="preset" type="number" value="${t.preset ?? 0}" class="numin" title="${ty === 'TIMER' ? 'Preset in milliseconds' : 'Preset count'}">`
      : ty === 'INT' || ty === 'REAL' ? `<input data-f="init" type="number" step="any" value="${t.init ?? 0}" class="numin" title="Value at start">` : '';
    return `<tr data-ti="${i}">
      <td><input data-f="name" value="${esc(t.name)}" spellcheck="false"></td>
      <td><select data-f="type">${TYPES.map((k) => `<option ${ty === k ? 'selected' : ''}>${k}</option>`).join('')}</select></td>
      <td><select data-f="kind" ${['BOOL', 'INT', 'REAL'].includes(ty) ? '' : 'disabled'}>${kindsFor(ty).map((k) => `<option value="${k}" ${t.kind === k ? 'selected' : ''}>${kindLabel(k)}</option>`).join('')}</select></td>
      <td>${dev ? `<select data-f="src" title="The board keeps this tag up to date. Read only in ladder.">${deviceSources(project).filter((s) => s.type === ty).map((s) => `<option value="${s.id}" ${t.src === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>` : `<select data-f="pin" ${phys ? '' : 'disabled'}>${phys ? pinOptions(t.pin, t.kind, t) : '<option>internal</option>'}</select>`}</td>
      <td><select data-f="pull" ${(t.kind === 'input' && bool) || (pk && t.kind === 'pulseIn') ? '' : 'disabled'}>${['none', 'up', 'down'].map((x) => `<option ${t.pull === x ? 'selected' : ''}>${x}</option>`).join('')}</select></td>
      <td class="c"><input type="checkbox" data-f="invert" ${t.invert ? 'checked' : ''} ${phys && !(pk && t.kind.startsWith('analog')) ? '' : 'disabled'}></td>
      <td>${preset}</td>
      <td><input data-f="desc" value="${esc(t.desc)}" placeholder="Description"></td>
      <td><div class="mqttcell"><select data-f="mqtt" ${['BOOL', 'INT', 'REAL'].includes(ty) ? '' : 'disabled'} title="Publish this tag to MQTT, accept writes from MQTT, or both">${MQTT_MODES.map(([v, l]) => `<option value="${v}" ${(t.mqtt || '') === v ? 'selected' : ''}>${l}</option>`).join('')}</select>${t.mqtt ? `<input data-f="topic" value="${esc(t.topic || '')}" placeholder="${esc(t.name)}" title="Name of this tag on MQTT. Plain topics: relative to the base topic, subscribe listens on {topic}/set. {base}, {name} (program name) and {client} (client id) can be typed anywhere in it. Sparkplug B: this is the metric name (slashes make folders)." spellcheck="false">` : ''}</div></td>
      <td class="c">${(() => { const tip = dev ? 'Device tags cannot be retained (the board overwrites them every scan)' : (ty === 'TIMER' || ty === 'COUNTER') ? `Timer/counter retained — accumulator saved every ${project.retainPeriod || 30} s; values from before a power cut may be off by that much` : 'Keep this tag value across power cycles (saved in NVS on the board every N seconds, set in the scan task menu)'; return `<input type="checkbox" data-f="retain" ${t.retain ? 'checked' : ''} ${dev ? 'disabled' : ''} title="${esc(tip)}">`;})()}</td>
      <td class="c valcell">${valueCell(t, i)}</td>
      <td class="c"><button class="mini rowmenu" data-act="tagmenu" data-ti="${i}" title="What you can do with this tag">⋯</button></td></tr>`;
  }).join('');
  $('#tab-tags').innerHTML = `
    ${slotMeterHtml()}
    <details class="taghelp"><summary>What do the types mean?</summary><p class="muted small">A <b>BOOL</b> tag is a bit: <b>input</b> reads a pin, <b>output</b> drives a pin, <b>memory</b> is internal (leave the pin empty for a virtual one). <b>INT</b> and <b>REAL</b> hold numbers, a <b>TIMER</b> has PRE, ACC, EN, TT and DN, a <b>COUNTER</b> has PRE, ACC, CU, CD, DN, OV and UN (use them as Name.ACC, Name.DN). Invert flips a pin's logic (use it for a button that pulls the pin to ground). A tag of kind <b>device</b> (BOOL, INT or REAL) is kept up to date by the board with something about itself, chosen in the Pin column: scan time (last, longest, average), scan overrun, free memory, uptime, WiFi signal, restart reason, chip temperature or battery voltage. Ladder can read them like any tag but cannot write them. They need firmware 0.2.4 and show 0 in Simulate.</p><p class="muted small">An <b>INT</b> tag can also sit on a pin of the board itself: <b>analog in</b> holds the pin's voltage in millivolts (0 to about 3300), <b>analog out</b> sets a voltage in millivolts (a pin without a real analog output gets PWM with the same average), <b>pulse in</b> counts pulses (Name.FREQ is the frequency in Hz, Name.WIDTH the last pulse in microseconds, and writing the tag sets the count, so MOV 0 resets it) and <b>pulse out</b> puts out pulses with the tag as the duty cycle, 0 to 100 % (Name.FREQ is the frequency). Scale them in the rungs with SCL. Edge, filter and frequency are under Tag properties in the row's ⋯ menu. In Simulate there is no signal: type a value in the Value column.</p></details>
    <div class="tablewrap"><table class="tagtable"><thead><tr>${th}<th title="While simulating or online, type a value here to force the tag to it">Value</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
    <button class="addrow" data-act="addtag">+ Add row</button>`;
  syncLists();
  refreshValues();
}

// A value was typed in the Value column: force the tag to it, or remove the force when the box is empty.
// Asking twice for the same value is harmless (Enter and the box losing focus both call this).
function commitValue(el, t, i) {
  if (mode === 'edit') return;
  const ref = valRef(t), base = slotBase(project, i);
  const shown = () => (el.dataset.f === 'acc' ? String(dt[base + 1]) : tagValueText(t, i));
  const r = parseForceInput(project, ref, el.value);
  if (r.error) { toast(r.error); el.value = shown(); return; }
  const cur = forceOf(project, ref);
  if (r.clear) { if (cur) doUnforce(ref, { inPlace: true }); el.value = shown(); return; }
  if (!cur || cur.value !== r.value) doForce(ref, r.value, { inPlace: true });
  el.value = String(el.dataset.f !== 'acc' && t.type === 'REAL' ? fmtNum(r.value) : r.value);
}
let keepTagsDom = false;
function onTagsKey(e) {
  const el = e.target;
  if (e.key === 'Escape' && el.matches && el.matches('input[data-f]:not([data-f="val"]):not([data-f="acc"])') && el.dataset.orig !== undefined) { el.value = el.dataset.orig; el.blur(); return; }   // give up the typing
  if (!el.matches || !el.matches('input[data-f="val"], input[data-f="acc"]')) return;
  const tr = el.closest('tr[data-ti]');
  if (!tr) return;
  const i = +tr.dataset.ti;
  if (e.key === 'Enter') { e.preventDefault(); commitValue(el, project.tags[i], i); }
  else if (e.key === 'Escape') { // give up the typing
    const base = slotBase(project, i);
    el.value = el.dataset.f === 'acc' ? String(dt[base + 1]) : tagValueText(project.tags[i], i);
    el.blur();
  }
}

function onTagsChange(e) {
  const tr = e.target.closest('tr[data-ti]');
  const f = e.target.dataset.f;
  if (!tr || !f) return;
  const t = project.tags[+tr.dataset.ti];
  if (f === 'val' || f === 'acc') { commitValue(e.target, t, +tr.dataset.ti); return; } // typing in the Value column
  snap();
  if (f === 'name') {
    const v = e.target.value.trim();
    if (!validName(v) || project.tags.some((x) => x !== t && x.name === v)) { toast('Tag names must be unique, start with a letter, and use letters, digits, underscore'); undoStack.pop(); return renderTags(); }
    renameTag(t.name, v);
    t.name = v;
  } else if (f === 'type') {
    t.type = e.target.value;
    if (!['BOOL', 'INT', 'REAL'].includes(t.type)) { delete t.mqtt; delete t.topic; }
    if (t.type !== 'BOOL') { t.kind = t.kind === 'device' ? 'device' : 'memory'; t.pin = null; t.pull = 'none'; t.invert = false; }
    if (t.kind === 'device' && deviceSource(t.src, project)?.type !== t.type) { t.kind = 'memory'; delete t.src; }
    if (t.type === 'TIMER') t.preset = t.preset ?? 1000; else if (t.type === 'COUNTER') t.preset = t.preset ?? 10;
    if (t.type === 'INT' || t.type === 'REAL') t.init = t.init ?? 0;
  } else if (f === 'src') t.src = +e.target.value;
  else if (f === 'kind') {
    t.kind = e.target.value;
    if (t.kind === 'device') { t.pin = null; t.pull = 'none'; t.invert = false; if (deviceSource(t.src, project)?.type !== t.type) t.src = deviceSources(project).find((s) => s.type === (t.type || 'BOOL'))?.id; }
    else delete t.src;
    if (t.kind === 'memory' || isPinKind(t.kind)) { t.pin = null; t.pull = 'none'; t.invert = false; }
    else if (t.kind === 'input' && t.pull === 'none' && t.pin === null) t.pull = 'up';
    if (t.kind !== 'pulseIn') { delete t.edge; delete t.filterUs; }
    if (t.kind !== 'pulseOut') delete t.freq;
    if (t.kind !== 'analogIn' && t.kind !== 'analogOut') delete t.range;
  } else if (f === 'pin') { t.pin = e.target.value === '' ? null : +e.target.value; if (isPinKind(t.kind) && t.pin !== null) setTagPin(t, t.pin); }
  else if (f === 'invert') t.invert = e.target.checked;
  else if (f === 'retain') t.retain = e.target.checked;
  else if (f === 'preset') t.preset = Math.trunc(+e.target.value) || 0;
  else if (f === 'init') t.init = t.type === 'INT' ? Math.trunc(+e.target.value) || 0 : +e.target.value || 0;
  else if (f === 'mqtt') { if (e.target.value) t.mqtt = e.target.value; else { delete t.mqtt; delete t.topic; } renderTags(); }
  else if (f === 'topic') { const v = e.target.value.trim(); if (v) t.topic = v; else delete t.topic; }
  else t[f] = e.target.value;
  // A cell that nothing else in the table depends on is saved without redrawing, so Tab and Enter keep working
  // from cell to cell. Type, kind and MQTT change which other cells are usable, so those do redraw.
  keepTagsDom = ['name', 'desc', 'preset', 'init', 'topic', 'pin', 'pull', 'invert', 'src', 'retain'].includes(f);
  try { changed(); } finally { keepTagsDom = false; }
  if (['name', 'desc', 'preset', 'init', 'topic'].includes(f) && e.target.isConnected) e.target.dataset.orig = e.target.value;
}

function onTagsClick(e) {
  const t = e.target.closest('[data-act]');
  if (!t) return;
  if (t.dataset.act === 'sort') {
    const f = t.dataset.f;
    if (tagSort.f !== f) tagSort = { f, dir: 1 }; else if (tagSort.dir > 0) tagSort.dir = -1; else tagSort = { f: '', dir: 1 };
    renderTags(); refreshValues();
    return;
  }
  if (t.dataset.act === 'compact') return compactAndDownload();
  if (t.dataset.act === 'slothelp') return openHelp('slots-what');
  if (t.dataset.act === 'addtag' && ed()) {
    if (project.tags.length >= DT_SIZE) return toast('Tag limit reached');
    snap();
    project.tags.push(newTag(project, t.dataset.kind || 'memory', t.dataset.type || 'BOOL'));
    changed();
  } else if (t.dataset.act === 'deltag' && ed()) {
    const name = project.tags[+t.dataset.ti].name;
    snap();
    project.tags.splice(+t.dataset.ti, 1);
    changed();
    if (compileResult.errors.some((x) => x.msg.includes(`"${name}"`))) toast(`Tag ${name} is still used in the program`);
  } else if (t.dataset.act === 'tagmenu') {
    const i = +t.dataset.ti, tg = project.tags[i];
    const struct = ['TIMER', 'COUNTER'].includes(tg.type);
    return menuUnder(t, [
      { label: 'Tag properties...', fn: () => openTagProps(tg) },
      { label: 'Cross reference...', fn: () => goXref(tg.name) },
      { sep: true },
      { label: struct ? 'Force a member...' : forceOf(project, tg.name) ? 'Change the force...' : 'Force...', fn: () => (struct ? forceMemberMenu(tg.name, e.clientX, e.clientY) : forcePrompt(tg.name, e.clientX, e.clientY)), disabled: tg.kind === 'device' },
      ...(forcesOnTag(project, tg.name).length ? [{ label: struct ? `Remove forces on ${tg.name}` : `Remove force on ${tg.name}`, fn: () => doUnforceTag(tg.name) }] : []),
      { sep: true },
      { label: `Delete ${tg.name}`, danger: true, disabled: !ed(), fn: async () => {
        const uses = xrefUses(tg.name).length;
        if (uses && !(await askConfirm(`Delete ${tg.name}`, `${tg.name} is used ${uses === 1 ? 'once' : `${uses} times`} in the program. Delete it anyway? Those instructions will show errors.`, 'Delete', true))) return;
        if (project.tags[i] !== tg) return;                 // the table changed while the question was open
        snap(); project.tags.splice(i, 1); changed();
        toast(uses ? `Deleted ${tg.name}. ${uses === 1 ? 'The instruction that used it shows' : 'The instructions that used it show'} an error. Ctrl+Z brings it back.` : `Deleted ${tg.name}`);
      } },
    ]);
  } else if (t.dataset.act === 'togval' && mode !== 'edit') { // clicking a bit forces it to the opposite of what it reads
    const i = +t.dataset.ti, tg = project.tags[i];
    if (tg.kind !== 'device') doForce(tg.name, dt[slotBase(project, i)] ? 0 : 1, { inPlace: true });
  } else if (t.dataset.act === 'unforce' && mode !== 'edit') {
    doUnforce(t.dataset.ref, { inPlace: true });
  }
}

// Tag properties: settings a tag has beyond the table's columns (pulse in: edge and filter; pulse out: frequency),
// plus its description. Opened from the row's ⋯ menu; the place more tag settings can go later.
function openTagProps(tg) {
  const m = $('#fwModal'), ty = tg.type || 'BOOL', k = ty === 'INT' && isPinKind(tg.kind) ? tg.kind : '';
  const lpin = k && tg.pin !== null && tg.pin !== undefined && tg.pin !== '' && !board().pins.some((p) => p.pin === +tg.pin) ? pinByNumber(project, +tg.pin) : null;
  const shared = k === 'pulseOut' && lpin?.sharedFreq;
  const about = {
    analogIn: lpin ? `Holds the signal as its unit x 1000 (${subUnit(lpin.ranges[tg.range || 0]?.unit || 'V')}), read by ${lpin.inst.name}. Scale it in the rungs with SCL.` : 'Holds the pin\'s voltage in millivolts (0 to about 3300), read every scan. Scale it in the rungs with SCL.',
    analogOut: 'Sets the pin\'s voltage in millivolts (0 to 3300). A pin without a real analog output gets PWM with the same average voltage.',
    pulseIn: `Holds the number of pulses. ${tg.name}.FREQ is the frequency in Hz and ${tg.name}.WIDTH the last pulse in microseconds (both read only). Writing the tag sets the count: MOV 0 resets it.`,
    pulseOut: shared ? `The tag is the duty cycle, 0 to 100 %. ${tg.name}.FREQ shows the frequency of ${lpin.inst.name}, set in its library settings (read only).` : `The tag is the duty cycle, 0 to 100 %. ${tg.name}.FREQ is the frequency in Hz; the program can change it while running.`,
  }[k] || '';
  const rangePick = lpin && (k === 'analogIn' || k === 'analogOut') && lpin.ranges.length > 1
    ? `<label>Range <select id="tpRange">${lpin.ranges.map((r, ri) => `<option value="${ri}" ${(tg.range || 0) === ri ? 'selected' : ''}>${esc(rangeLabel(r))}</option>`).join('')}</select></label>` : '';
  const fields = rangePick + (k === 'pulseIn' ? `<label>Count on <select id="tpEdge">${PULSE_EDGES.map((x) => `<option value="${x}" ${(tg.edge || 'rising') === x ? 'selected' : ''}>${x === 'both' ? 'both edges' : x + ' edge'}</option>`).join('')}</select></label>
      <label>Noise filter (us) <input id="tpFilter" type="number" min="0" max="1000000" value="${tg.filterUs ?? 0}" title="Edges closer together than this are ignored (contact bounce). 0 = off"></label>`
    : k === 'pulseOut' && !shared ? `<label>Frequency at start (Hz) <input id="tpFreq" type="number" min="1" max="40000000" value="${tg.freq ?? 1000}"></label>` : '');
  m.innerHTML = `<div class="dlbox" style="max-width:520px"><h3>Tag properties: ${esc(tg.name)}</h3>
    <p class="muted small">${esc(ty)}${ty === 'BOOL' || k ? ', ' + esc(kindLabel(tg.kind)) : ''}${tg.pin !== null && tg.pin !== undefined && tg.pin !== '' ? ' on ' + esc(lpin ? libPinLabel(lpin) : pinLabel(board(), +tg.pin)) : ''}</p>
    ${about ? `<p class="small">${esc(about)}</p>` : ''}
    <div class="tpform">${fields}<label>Description <input id="tpDesc" value="${esc(tg.desc || '')}" spellcheck="false"></label></div>
    <div class="row"><button class="primary" id="tpOk" ${ed() ? '' : 'disabled'}>OK</button><button id="tpCancel">Cancel</button></div></div>`;
  m.classList.remove('hidden');
  const close = () => { m.classList.add('hidden'); m.innerHTML = ''; m.onmousedown = null; document.removeEventListener('keydown', key, true); };
  const ok = () => {
    if (!ed()) return close();
    snap();
    tg.desc = $('#tpDesc').value;
    if (k === 'pulseIn') { tg.edge = $('#tpEdge').value; tg.filterUs = Math.max(0, Math.trunc(+$('#tpFilter').value) || 0); }
    if (rangePick) tg.range = Math.trunc(+$('#tpRange').value) || 0;
    if (k === 'pulseOut' && !shared) tg.freq = Math.max(1, Math.trunc(+$('#tpFreq').value) || 1000);
    close(); changed();
  };
  const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); } else if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); ok(); } };
  document.addEventListener('keydown', key, true);
  m.onmousedown = (e) => { if (e.target === m) close(); };
  $('#tpOk').onclick = ok; $('#tpCancel').onclick = close;
  (m.querySelector('select, input') || $('#tpDesc')).focus();
}

// ---------- device and firmware tab ----------
let devInfoText = 'Not connected yet.';
const mq = { cfg: null, msg: '', tpl: '' };
const MQ_TPL_EXAMPLE = '{"name":"{name}","controls":[{{each}}{"id":"{id}","kind":"{kind}","writable":{writable}}{,}{{end}}]}';
let fwLog = '';

// Controller Properties: sections listed on the left, the chosen one on the right.
let propSec = 'Board';
// A page the board serves has no computer behind it: nothing that builds or exports firmware.
const BOARD_HIDDEN = new Set(['Export', 'Firmware (build and flash)']);
const SEC_NAME = { 'ESP32 over WiFi': 'Connection', 'Firmware (build and flash)': 'Firmware' };
function propLayout() {
  const pane = document.querySelector('#devModal .proppane'), nav = $('#propNav');
  if (!pane || !nav) return;
  const all = [...pane.querySelectorAll('.card:not(.notice)')].filter((c) => c.querySelector('h3'));
  const cards = all.filter((c) => !(BOARD && BOARD_HIDDEN.has(c.querySelector('h3').textContent.trim())));
  all.forEach((c) => { if (!cards.includes(c)) c.classList.add('hidden'); });
  const names = cards.map((c) => c.querySelector('h3').textContent.trim());
  if (!names.includes(propSec)) propSec = names[0];
  nav.innerHTML = names.map((n) => `<button class="${n === propSec ? 'active' : ''}" data-sec="${esc(n)}">${esc(SEC_NAME[n] || n)}</button>`).join('');
  cards.forEach((c, i) => c.classList.toggle('hidden', names[i] !== propSec));
}
function openSection(name) { propSec = name; openDevice(); }
// The network a board has comes from its definition only: never guessed from the chip.
function netNote(b) {
  if (b.none) return '<p class="small"><b>No board yet.</b> Pick or add one under Board to see its network.</p>';
  const w = hasWifi(b), e = (b.network || []).includes('ethernet');
  if (!w && !e) return `<p class="small"><b>This board's definition lists no network.</b> It is reached over USB only. If the board does have WiFi or Ethernet, add it to the definition with Edit board (Board section).</p>`;
  if (!w) return `<p class="small"><b>This board's definition lists Ethernet only</b> (${esc(b.ethernet?.chip || '')}). It gets its address from your router over the cable. The WiFi settings below do nothing on it.</p>`;
  if (e) return `<p class="small">This board has <b>Ethernet</b> (${esc(b.ethernet?.chip || '')}) and WiFi. With a cable plugged in at start it uses Ethernet; it joins WiFi only when the cable is not there or a WiFi login is set.</p>`;
  return '';
}
function renderDevice() {
  const b = board();
  $('#tab-device').innerHTML = `
<div class="card"><h3>ESP32 over WiFi</h3>
      <div class="fg"><label for="devHost">Device address</label><input id="devHost" value="${esc(project.deviceHost)}" spellcheck="false" readonly title="${BOARD ? 'This page is served by the controller, so this is always its own address' : 'The WiFi board picked beside Download. To type an address, pick Enter address... in that list.'}"></div>
      ${BOARD ? '' : '<p class="muted small">Which board you talk to is picked in the list beside Download. This shows the address it uses over WiFi.</p>'}
      <div class="btngrid"><button data-act="devinfo">Check connection</button></div>
      <pre id="devinfo" class="console small">${esc(devInfoText)}</pre>
      ${BOARD ? '' : `<h4 class="sub">Editor on the board</h4>
      <p class="muted small">Puts this editor on the board itself, so a phone or tablet on the board's network can open the board's address and edit the running program with no computer. Needs firmware ${BOARD_EDITOR_FW} or newer. Firmware updates do not remove it. Adding or changing libraries still needs this computer.</p>
      <div class="btngrid"><button data-act="edput">Put the editor on the board</button><button data-act="edrm">Remove it</button></div>
      <p id="edStatus" class="small" aria-live="polite"></p>`}
</div>
    <div class="card"><h3>Network</h3>
      ${netNote(b)}
      <p class="muted small">How the board gets on a network. It can join your WiFi, make a hotspot of its own for a phone to join, or both. A board that has not joined any WiFi always makes its hotspot, so that is how you reach a brand new one: join <code>espLadder-xxxx</code> (password ladder123), set the device address (Connection) to 192.168.4.1, then fill this in. One Send writes both halves and restarts the board once.</p>
      ${(() => { const nt = project.net || {}; return `
      <h4 class="sub">Join your WiFi</h4>
      <p class="muted small">Leave the SSID empty to keep the WiFi the board already has. With the board plugged in by USB, <b>Send WiFi over USB</b> gives it just this login with no network needed (needs the espLadder helper, or Chrome or Edge; firmware ${esc(WIFI_USB_FW)} or newer).</p>
      <div class="fg">
        <label for="wifiSsid">SSID</label><input id="wifiSsid" value="${esc(nt.wssid || '')}" spellcheck="false" autocomplete="off">
        <label for="wifiPass">Password</label><input id="wifiPass" type="password" value="${esc(nt.wpass || '')}" placeholder="${!nt.wpass && nt.wpassFor && nt.wpassFor === nt.wssid ? 'Kept as the board has it' : ''}" autocomplete="new-password">
        <label for="wnHost">Web name</label><input id="wnHost" value="${esc(nt.host || '')}" placeholder="espladder-xxxxxx (default)" spellcheck="false"></div>
      <div class="inl"><input type="checkbox" id="wnFixed" ${nt.fixed ? 'checked' : ''}><label for="wnFixed">Use a fixed address</label></div>
      <div id="wnFixRest" class="fg" ${nt.fixed ? '' : 'hidden'}>
        <label for="wnIp">Fixed address</label><input id="wnIp" value="${esc(nt.fip || '')}" placeholder="192.168.1.50" spellcheck="false">
        <label for="wnGw">Gateway (router)</label><input id="wnGw" value="${esc(nt.fgw || '')}" placeholder="192.168.1.1" spellcheck="false">
        <label for="wnMask">Subnet mask</label><input id="wnMask" value="${esc(nt.fmask || '')}" placeholder="255.255.255.0 (default)" spellcheck="false">
        <label for="wnDns">DNS</label><input id="wnDns" value="${esc(nt.fdns || '')}" placeholder="same as gateway (default)" spellcheck="false"></div>
      <p id="wnReach" class="small muted"></p>
      <p class="muted small">Pick an address your router does not hand out to something else (or reserve it in the router). The web name (<code>mypump.local</code>) works from computers and iPhones on the same WiFi, often not on Android, so a fixed address is the sure way. The address settings are never built into a .bin, because another network needs other numbers.</p>
      <h4 class="sub">Device hotspot</h4>
      <p class="muted small">The board makes its own WiFi network, for standalone use with a phone or where there is no WiFi. Join it with the phone and open one of the addresses below. While the hotspot is up the board answers the phone's internet check, so the phone stays connected instead of jumping to mobile data. On the hotspot any name opens the board's page, so a phone can type a short name like <code>http://pump</code> as well as the address.</p>
      <div class="fg">
        <label for="apMode">When</label><select id="apMode">${NET_MODES.map((m, i) => `<option value="${i}" ${+(nt.mode ?? 0) === i ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select>
        <label for="apSsid">Hotspot name</label><input id="apSsid" value="${esc(nt.ssid || '')}" placeholder="espLadder-xxxx (default)" maxlength="32" spellcheck="false">
        <label for="apPass">Hotspot password</label><input id="apPass" type="password" value="${esc(nt.pass || '')}" placeholder="${!nt.pass && nt.passKept ? 'Kept as the board has it' : '8 to 63 characters (default ladder123)'}" autocomplete="new-password">
        <label for="apIp">Board address</label><input id="apIp" value="${esc(nt.ip || '')}" placeholder="192.168.4.1 (default)" spellcheck="false"></div>
      <p id="apReach" class="small muted"></p>
      <div class="inl"><input type="checkbox" id="apBake" ${nt.bake ? 'checked' : ''}><label for="apBake">Build the hotspot settings into the firmware .bin</label></div>`; })()}
      <div class="btngrid"><button data-act="netread">Read from device</button><button data-act="netusb" title="Sends only the WiFi name and password over the USB cable. Needs firmware ${esc(WIFI_USB_FW)} or newer on the board.">Send WiFi over USB</button><button class="primary" data-act="netsend">Send to device</button></div>
      <div id="netStatus" class="small"></div>
      <p class="muted small">Leave a box empty for its default. Send writes everything on this card, so read from the device first if you are not sure what it already has. Passwords are saved in the project file in plain text, and in a .bin built with the box ticked. When a board with hotspot settings baked in boots that .bin for the first time it adopts them; a later change from this card sticks until you load a .bin with different settings.</p></div>
    <div class="card"><h3>MQTT</h3>
      <p class="muted small">Broker settings are stored on the device, so changing them needs no firmware build. Mark tags to publish or subscribe in Controller Tags (MQTT column), or use the MQTT instructions from the Library menu.</p>
      <div class="fg"><label for="mqEn">Enabled</label><span class="inl"><input type="checkbox" id="mqEn" ${mq.cfg?.enabled ? 'checked' : ''}></span></div>
      <div id="mqRest" ${mq.cfg?.enabled ? '' : 'hidden'}>
      <div class="fg"><label for="mqHost">Broker</label><input id="mqHost" value="${esc(mq.cfg?.host || '')}" placeholder="192.168.1.10 or host name" spellcheck="false">
        <label for="mqPort">Port</label><input id="mqPort" type="number" value="${esc(mq.cfg?.port ?? 1883)}">
        <label for="mqUser">User</label><input id="mqUser" value="${esc(mq.cfg?.user || '')}" autocomplete="off">
        <label for="mqPass">Password</label><input id="mqPass" type="password" placeholder="${mq.cfg?.hasPass ? '(unchanged)' : ''}" autocomplete="new-password">
        <label for="mqBase" id="mqBaseL" class="${mqBaseUnused(mq.cfg?.plain !== false, mq.cfg?.announce) ? 'hidden' : ''}">Base topic</label><input id="mqBase" class="${mqBaseUnused(mq.cfg?.plain !== false, mq.cfg?.announce) ? 'hidden' : ''}" value="${esc(mq.cfg?.base || '')}" placeholder="${esc(mq.cfg?.baseeff && !mq.cfg?.base ? mq.cfg.baseeff : 'espLadder/xxxxxx')}" spellcheck="false"></div>
      </div>
      <div class="inl"><input type="checkbox" id="mqAnn" ${mq.cfg?.announce ? 'checked' : ''}><label for="mqAnn">Also publish a tag list (your own template)</label></div>
      <div id="mqAnnRest" ${mq.cfg?.announce ? '' : 'hidden'}>
        <div class="fg"><label for="mqATopic">Tag announce topic</label><input id="mqATopic" value="${esc(mq.cfg?.atopic || '')}" placeholder="{base}/announce (default)" spellcheck="false">
          <label for="mqARet">Retain it</label><span class="inl"><input type="checkbox" id="mqARet" ${mq.cfg?.aretain === false ? '' : 'checked'}></span>
          <label for="mqTpl">Template</label><textarea id="mqTpl" rows="6" spellcheck="false" placeholder="${esc(MQ_TPL_EXAMPLE)}">${esc(mq.tpl || '')}</textarea></div>
        <div class="btngrid"><button data-act="mqtplex">Insert example</button><button data-act="mqtplai" title="Copy instructions that teach your AI to write the topic and template for you">Instructions for your AI</button></div>
</div>
      <div id="mqSpBox" ${mq.cfg?.enabled ? '' : 'hidden'}>
      <div class="inl"><input type="checkbox" id="mqPlain" ${mq.cfg?.plain === false ? '' : 'checked'}><label for="mqPlain">Publish with simple topics</label></div>
      <div id="mqPlainRest" ${mq.cfg?.plain === false ? 'hidden' : ''}>
        <div class="fg"><label for="mqRet">Retain tag values</label><span class="inl"><input type="checkbox" id="mqRet" ${mq.cfg?.retain ? 'checked' : ''}></span>
          <label for="mqInt">Republish every</label><span class="inl"><input id="mqInt" type="number" min="0" value="${esc(mq.cfg?.interval ?? 60)}"> s (0 = only on change)</span></div>
      </div>
      <div class="inl"><input type="checkbox" id="mqSp" ${mq.cfg?.sp ? 'checked' : ''}><label for="mqSp">Publish with Sparkplug B</label></div>
      <div id="mqSpRest" ${mq.cfg?.sp ? '' : 'hidden'}>
        <div class="fg"><label for="mqSpGroup">Group id</label><input id="mqSpGroup" value="${esc(mq.cfg?.spgroup || '')}" placeholder="${esc(mq.cfg?.spdefgroup || 'espLadder')}" spellcheck="false">
          <label for="mqSpNode">Edge node id</label><input id="mqSpNode" value="${esc(mq.cfg?.spnode || '')}" placeholder="${esc(mq.cfg?.spdefnode || 'espLadder-xxxxxx')}" spellcheck="false">
          <label for="mqSpDev">Device id</label><input id="mqSpDev" value="${esc(mq.cfg?.spdevice || '')}" placeholder="(empty: tags belong to the edge node)" spellcheck="false">
          <label for="mqSpNtp">Time server</label><input id="mqSpNtp" value="${esc(mq.cfg?.spntp ?? SP_DEF_NTP)}" placeholder="(empty: no timestamps)" spellcheck="false"></div>
        <p class="muted small"><span id="mqSpSum">${esc(spSummary({ group: mq.cfg?.spgroup, node: mq.cfg?.spnode, device: mq.cfg?.spdevice }, { group: mq.cfg?.spdefgroup, node: mq.cfg?.spdefnode }, mqWords()))}</span></p></div></div>
      <div class="btngrid"><button class="primary" data-act="mqttsend">Send to device</button><button data-act="mqhelp">Explain this &#9662;</button></div>
      <div id="mqStatus" class="small">${esc(mq.msg)}</div>
      <div id="mqHelp" ${mq.cfg?.enabled ? '' : 'hidden'}>
      <p class="muted small"><span id="mqHelpTxt">${mqHelpLine(mq.cfg?.plain !== false, !!mq.cfg?.sp)}</span></p></div></div>
    <div class="card"><h3>Export</h3>
      <p class="muted small">Needs the local app. Uses the program as compiled now. Errors stop the export.</p>
      <div class="btngrid"><button data-act="expbin">Build firmware .bin</button></div>
      <p class="muted small"><b>.bin</b>: the full espLadder firmware with your program built in, so it runs on first boot with no download. Build it for the board type chosen under Board; a different chip will not boot it. Send it to someone with an OTA tool, esptool or a web flasher, or use the WiFi update card below to send it to your own board. Online edit and Download still work after that.</p></div>
    <div class="card" id="cardOta"><h3>WiFi update options</h3>
      <p class="muted small">Used when the board picked beside Download is a WiFi device, or to send your own .bin file to the device address.</p>
      <div class="fg"><label for="otaPw">OTA password</label><input id="otaPw" type="password" placeholder="only if one is set">
        <label for="otaFile">Upload a .bin file</label><input id="otaFile" type="file" accept=".bin">
        <label for="otaNew">Set or change password</label><input id="otaNew" type="password" placeholder="new password, empty clears"></div>
      <div class="btngrid"><button data-act="otapass">Save password</button></div>
      <p class="muted small">Without a password, anyone on your network can flash the board. Set one on a shared network. The password travels unencrypted (plain HTTP).</p></div>
    <div class="card" id="cardFirmware"><h3>Firmware (build and flash)</h3>
      <p id="helperState" class="muted small">Checking local helper...</p>
      <div class="fg"><span class="lbl">Board</span><span><b>${esc(b.name)}</b></span>
        <span class="lbl">Sends to</span><span id="fwTarget" class="small">${esc(routeLabel(topRoute()))} (picked beside Download)</span></div>
      <div class="btngrid"><button data-act="fwbuild">Build</button><button class="primary" data-act="fwupload">Build and upload</button></div>
      <pre id="fwlog" class="console">${esc(fwLog)}</pre>
      <p class="muted small">You do not need this card to get going: Download installs espLadder and the library firmware by itself when the board needs them. It is here to build by hand. Build and upload goes to the board picked beside Download. Over WiFi the board flashes itself and restarts, then runs the program that was built in; it needs firmware with WiFi update already on the board (flash it once by USB). You only need this to install the runtime the first time, or when library blocks change the firmware. Ladder changes download over WiFi without it.</p></div>`;
  propLayout();
  netReach();
  refreshHelper();
}

// USB is remembered once chosen (localStorage esp32-ladder-usb = the port the list showed, '' for "USB: auto"). Until then
// the list follows the saved WiFi address, so a person who never touches it keeps downloading over WiFi as before.
const USB_PREF_KEY = 'esp32-ladder-usb';
const usbPref = () => { try { const v = localStorage.getItem(USB_PREF_KEY); return v === null ? null : v; } catch { return null; } };
const setUsbPref = (v) => { try { if (v === null) localStorage.removeItem(USB_PREF_KEY); else localStorage.setItem(USB_PREF_KEY, v); } catch { /* storage may be blocked */ } };
let portKeep = usbPref() || '';
let portChosen = usbPref() !== null;   // the person picked USB, so "USB: auto" is a real choice and not just an empty list
// What the helper last said about updates: the kind of copy this is, its version, and whatever the once a day
// background check found. Read once at startup so the Help menu can be built without waiting for the network.
let updState = null;
async function refreshHelper() {
  helper = await helperEnv();
  if (helper) updState = await updateInfo();
  const el = $('#helperState');
  if (el) {
    if (!helper) el.textContent = 'Local helper not detected. Start it with: node helper/serve.js and open http://localhost:9091. Firmware build and flash need it.';
    else if (!helper.pio) el.textContent = 'Helper is running but PlatformIO was not found. Install the PlatformIO extension in VS Code, or pip install platformio.';
    else el.textContent = `Helper running. ${helper.pio}` + (helper.ver >= 9 ? '' : ' This helper is older than the editor: close it and start node helper/serve.js again.');
  }
  usbPorts = helper ? await helperPorts() : [];
  drawPortList();
  fillFwPort();
  if (tab === 'libs') renderLibs();   // the Libraries page shows the helper's lib folder, which is only known now
  if (helper) discoverDevices();
}

// The top bar list: USB ports, then espLadder boards found on the network (WiFi), then actions.
let usbPorts = [], wifiDevs = [], discovering = false;
// Boards that already run some other firmware with Arduino OTA: the first install of espLadder goes through it.
const AOTA_KEY = 'esp32-ladder-aota';
let aotaPw = '';
const aotaIps = () => { try { const v = JSON.parse(localStorage.getItem(AOTA_KEY) || '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; } };
const aotaAdd = (ip) => { try { localStorage.setItem(AOTA_KEY, JSON.stringify([ip, ...aotaIps().filter((x) => x !== ip)].slice(0, 8))); } catch { /* storage may be blocked */ } };
const aotaOptions = () => aotaIps().map((ip) => `<option value="aota:${esc(ip)}">Arduino OTA: ${esc(ip)} (first install)</option>`).join('');
function askAota(ip0 = '') {
  return new Promise((resolve) => {
    const m = $('#fwModal');
    m.innerHTML = `<div class="dlbox" style="max-width:460px;width:92vw"><h3>Install over Arduino OTA</h3>
      <p class="muted small">For a board that already runs other firmware with Arduino OTA. espLadder is built and sent to it. The board restarts as an espLadder board. Keep a USB cable handy in case it does not come back.</p>
      <div class="fg"><label for="aoIp">Address</label><input id="aoIp" value="${esc(ip0)}" placeholder="192.168.1.50 or name.local" spellcheck="false" autocomplete="off">
      <label for="aoPw">OTA password</label><input id="aoPw" type="password" value="${esc(aotaPw)}" placeholder="(none)" autocomplete="new-password"></div>
      <div id="aoErr" class="small" style="color:var(--bad);min-height:1.2em"></div>
      <div class="row"><button class="primary" id="aoOk">Use this board</button><button id="aoNo">Cancel</button></div></div>`;
    m.classList.remove('hidden');
    const close = (v) => { m.classList.add('hidden'); m.innerHTML = ''; m.onmousedown = null; document.removeEventListener('keydown', key, true); resolve(v); };
    // Enter on a focused button presses that button, not the default one (see the Download confirm).
    const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(null); } else if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); go(); } };
    const go = () => {
      const ip = $('#aoIp').value.trim();
      if (!/^[A-Za-z0-9.\-]{1,100}$/.test(ip)) { $('#aoErr').textContent = 'Type an IP address or a host name.'; return; }
      aotaPw = $('#aoPw').value; close(ip);
    };
    document.addEventListener('keydown', key, true);
    m.onmousedown = (e) => { if (e.target === m) close(null); };
    $('#aoOk').onclick = go; $('#aoNo').onclick = () => close(null);
    $('#aoIp').focus();
  });
}
// Build espLadder, send it through Arduino OTA, wait for it to answer as an espLadder board.
async function installViaAota(ip) {
  helper = helper || await helperEnv();
  if (!helper || !helper.pio) { fail('Installing needs the local helper with PlatformIO (node helper/serve.js).', null, 'download'); return false; }
  if (!compileResult.ok) { consoleErrors(compileResult.errors, 'Install stopped: the program has errors'); return false; }
  if (!(await askConfirm('Install espLadder on this board', `Install espLadder on ${ip} through its Arduino OTA?\n\nThe board will restart as an espLadder board. Its old firmware is replaced. If it does not come back, flash it by USB.`, 'Install', true))) return false;
  let glue; try { glue = generateGlue(project); } catch (e) { fail('Library glue: ' + e.message, null, 'download'); return false; }
  fwLog = '';
  busyShow('Building the firmware (this can take a minute or two)');
  try {
    const r = await buildBin(compileResult.bytes, buildMqttMap(project).text, glue);
    if (!r) return false;
    busyShow(`Sending the firmware to ${ip} over Arduino OTA`);
    cons('info', `Sending ${r.blob.size} bytes to ${ip} over Arduino OTA...`);
    const q = new URLSearchParams({ env: r.env, host: ip, pw: aotaPw });
    const code = await helperStream(`/api/arduinoota?${q}`, logFw);
    if (code !== 0) { fail(`Arduino OTA upload failed. ${fwLog.trim().split('\n').map((x) => x.trim()).filter((x) => x && !/^\[exit code/.test(x)).pop() || ''}`, null, 'download'); return false; }
    aotaAdd(ip);
    busyShow('Waiting for the board to restart as an espLadder board');
    for (let i = 0; i < 40; i++) {
      await new Promise((r2) => setTimeout(r2, 2000));
      try { const info = await dev.getInfo(ip); if (info && info.app) { cons('info', `${ip} now runs espLadder ${info.fw}.`); project.deviceHost = ip; portKeep = 'wifi:' + ip; portChosen = false; setUsbPref(null); fwPortSel = portKeep; persist(); await refreshHelper(); toast('espLadder installed'); return true; } } catch { /* still restarting */ }
    }
    fail(`${ip} did not answer as an espLadder board. It may have a different address now: use Refresh list, or check it by USB.`, null, 'download');
    return false;
  } catch (e) { fail('Install failed: ' + e.message, null, 'download'); return false; }
  finally { busyHide(); }
}

// What the picker beside Download currently points at. Its last two entries are actions
// (Arduino OTA board..., Enter address...), so those fall back to the remembered route.
function topRoute() {
  if (BOARD) return 'wifi:' + location.host;   // there is only this board
  const v = $('#portSel')?.value || '';
  return v === '__addr' || v === '__aota' ? portKeep : v;
}
// The Firmware card has no picker of its own: it says where Build and upload goes, which is the board picked beside Download.
function routeLabel(r) {
  if (!r) return usbPorts.length ? 'USB (the first espLadder port found)' : 'USB (plug the board in)';
  if (r.startsWith('wifi:')) return `WiFi: ${r.slice(5)}`;
  if (r.startsWith('aota:')) return `Arduino OTA board ${r.slice(5)}`;
  return `USB: ${r}`;
}
function fillFwPort() {
  const f = $('#fwTarget');
  if (f) f.textContent = routeLabel(topRoute()) + ' (picked beside Download)';
  const h = $('#devHost');
  if (h && !BOARD) h.value = project.deviceHost;
}
// The board does not know the name of the project on it, so this computer remembers what it last sent to each address.
const PROGNAMES_KEY = 'esp32-ladder-prog-names';
function progNames() { try { const v = JSON.parse(localStorage.getItem(PROGNAMES_KEY) || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; } }
function rememberProg(host) {
  const ip = String(host || '').replace(/:\d+$/, '');
  if (!ip) return;
  const m = progNames(); m[ip] = project.name || 'Untitled';
  try { localStorage.setItem(PROGNAMES_KEY, JSON.stringify(m)); } catch { /* storage may be blocked */ }
}
// "ratgdo_garage_door, running Garage" for an address the editor has found or sent to; '' when it knows nothing.
function boardLabel(host) {
  const h = String(host || '').trim(), d = wifiDevs.find((x) => x.ip === h);
  const prog = (d && d.prog) || progNames()[h.replace(/:\d+$/, '')];
  if (!d && !prog) return '';
  return `${(d && d.name) || 'A board you sent a program to'}${prog ? `, running ${prog}` : ''}`;
}
const devProgLabel = (ip) => { const d = wifiDevs.find((x) => x.ip === ip); const n = (d && d.prog) || progNames()[ip]; return n ? '  \u00b7  ' + (n.length > 28 ? n.slice(0, 27) + '\u2026' : n) : ''; };
function drawPortList() {
  const sel_ = $('#portSel');
  if (!sel_) return;
  const keep = sel_.value === '__addr' || sel_.value === '__aota' ? portKeep : sel_.value;
  const cur = project.deviceHost;
  const devs = wifiDevs.slice();
  // an address typed with "Enter address..." is listed whatever it looks like, so the box says where Download goes
  if (cur && !devs.some((d) => d.ip === cur) && (/^\d+\.\d+\.\d+\.\d+$/.test(cur) || portKeep === 'wifi:' + cur || !portChosen)) devs.push({ ip: cur, name: '', fw: '', saved: true });
  sel_.innerHTML = '<option value="">USB: auto</option>'
    + usbPorts.map((p) => `<option value="${esc(p.port)}">USB: ${esc(p.port)} ${esc(p.desc)}</option>`).join('')
    + (devs.length ? '<optgroup label="WiFi devices">' + devs.map((d) => `<option value="wifi:${esc(d.ip)}" title="${esc((d.name || 'espLadder') + (d.prog || progNames()[d.ip] ? ' running ' + (d.prog || progNames()[d.ip]) : ''))}">WiFi: ${esc(d.ip)}${esc(devProgLabel(d.ip))}${d.fw && fwOutdated(d) ? '  (old firmware)' : ''}</option>`).join('') + '</optgroup>' : '')
    + aotaOptions() + `<option value="__aota">Arduino OTA board...</option><option value="__addr">Enter address...</option>`;
  // a board whose definition lists no network is only reached over USB, so the list starts on USB for it
  const want = portChosen ? portKeep : !boardNet() ? (usbPorts[0] ? usbPorts[0].port : '') : (keep || (devs.some((d) => d.ip === cur) ? 'wifi:' + cur : ''));
  if ([...sel_.options].some((o) => o.value === want)) sel_.value = want;
}
// Where Download sends the program: the route in the list, except that a list nobody has touched means the saved WiFi
// address (the list shows it then). A USB port, or '' for "USB: auto", is only returned once the person picked USB.
const boardNet = () => (board().network || []).length > 0;
function downloadRoute() {
  const r = topRoute();
  if (r.startsWith('wifi:') || r.startsWith('aota:')) return r;
  if (!portChosen && project.deviceHost && boardNet()) return 'wifi:' + project.deviceHost;
  return r;
}
// What is picked beside Download is where everything goes, in every mode, and the app never switches to the other way by itself.
// curHost() is "usb:<port>" (port '' is the only board) or the WiFi address; device.js sends to either. project.deviceHost
// stays the WiFi address and is never set to a usb: value.
const usbRoute = () => { const r = downloadRoute(); return r.startsWith('wifi:') || r.startsWith('aota:') ? null : r; };
const onUsb = () => usbRoute() !== null;
const curHost = () => { const r = usbRoute(); return r === null ? project.deviceHost : 'usb:' + r; };
const hostName = () => (onUsb() ? 'the board on USB' : project.deviceHost);
const noAnswer = () => (onUsb() ? 'The board on USB is not answering. Check the cable and the power.' : `Could not reach ${project.deviceHost}. Check power and that this computer is on the same network.`);
// Does the board on this USB host answer web requests (firmware 0.6.0 and newer, its info line says usbhttp)? Asked with the older
// line, which every espLadder firmware from 0.3.0 answers. Remembered until firmware is uploaded.
const usbNew = new Map();
async function usbHasHttp(host = curHost()) {
  if (!dev.isUsb(host)) return false;
  if (usbNew.has(host)) return usbNew.get(host);
  helper = helper || await helperEnv();
  let port; try { port = await pickUsbPort(helper, host.slice(4)); } catch { return false; }
  if (!port) return false;
  const r = await usbInfo(port, 4000);
  if (r.ok) usbNew.set(host, !!r.info.usbhttp);
  return !!(r.ok && r.info.usbhttp);
}
// older than this editor expects, or too old to report a name
const verNum = (v) => String(v || '0').split('.').reduce((a, x) => a * 1000 + (parseInt(x, 10) || 0), 0);
const fwOutdated = (d) => !d.app || verNum(d.fw) < verNum(EDITOR_FW);
async function discoverDevices() {
  if (!helper || discovering) return;
  discovering = true; drawPortList();
  try { wifiDevs = await helperDiscover(project.deviceHost && !onUsb() && /^\d+\.\d+\.\d+\.\d+$/.test(project.deviceHost) ? project.deviceHost : ''); } finally { discovering = false; drawPortList(); fillFwPort(); }
  // the saved address is a name (like espladder.local) and a board with a known IP was found: use the IP
  if (!isIp(project.deviceHost)) {
    const h = String(project.deviceHost || '').toLowerCase().replace(/\.local$/, '');
    const d = wifiDevs.find((x) => x.name && x.name.toLowerCase() === h);   // only the same board by name: never another one behind the user's back
    if (d && d.ip) useIp(d.ip);
  }
}
const isIp = (h) => /^\d+\.\d+\.\d+\.\d+(:\d+)?$/.test(String(h || ''));
// Prefer the IP address over a .local name (mDNS does not work on some networks).
function useIp(ip) {
  // Only a plain name is swapped for the discovered address (.local does not resolve everywhere).
  // An address that was typed with a port is left alone, so the mock board on localhost:9092 is not
  // replaced by a real board that happens to be on the network.
  if (!ip || isIp(project.deviceHost) || /:\d+$/.test(String(project.deviceHost || ''))) return;
  project.deviceHost = ip; persist(); drawPortList();
  const f = $('#devHost'); if (f) f.value = ip;
}
// A WiFi device was picked: make it the target and offer the firmware update when it is out of date.
async function pickDevice(ip) {
  project.deviceHost = ip; persist(); devInfoText = ''; checkDevice();
  const d = wifiDevs.find((x) => x.ip === ip);
  let info = d;
  if (!info || !info.fw) { try { info = { ip, ...(await dev.getInfo(ip)) }; } catch { fail(`Could not reach ${ip}`, null, 'board'); return; } }
  toast(`Device: ${info.name || ip}`);
  if (fwOutdated(info)) fwUpdatePrompt(info);
}
function fwUpdatePrompt(info) {
  const m = $('#fwModal');
  m.innerHTML = `<div class="dlbox"><h3>Firmware update needed</h3>
    <p>${esc(info.name || info.ip)} (${esc(info.ip)}) runs firmware ${esc(info.fw || 'unknown')}. This editor expects ${esc(EDITOR_FW)}. Downloads may be rejected until it is updated.</p>
    <p class="muted small">Step 1 saves the program that is on the board to a file as a backup (the editor cannot turn it back into rungs; keep your project file). The board keeps its program through an update. Step 2 builds the current firmware and sends it over WiFi. Boards from before OTA existed need one USB flash instead (Controller Properties, Firmware card).</p>
    <div class="btngrid"><button id="fuSave">1. Save program from device</button><button id="fuUpd" class="primary">2. Update firmware over WiFi</button></div>
    <div class="row"><button id="fuLater">Later</button></div></div>`;
  m.classList.remove('hidden');
  const close = () => { m.classList.add('hidden'); m.innerHTML = ''; };
  m.onmousedown = (e) => { if (e.target === m) close(); };
  $('#fuLater').onclick = close;
  $('#fuSave').onclick = async () => {
    try {
      const r = await fetch(`http://${info.ip}/api/program`).then((x) => x.json());
      const hex = r.program || r.hex || r.data || '';
      if (!hex) return toast('The board has no program to save');
      const pname = `${info.name || 'espLadder'}-program.ldr3.txt`;
      if (window.showSaveFilePicker) {
        try {
          const h = await window.showSaveFilePicker({ suggestedName: pname, types: [{ description: 'Ladder program hex', accept: { 'text/plain': ['.txt'] } }] });
          const w = await h.createWritable(); await w.write(hex); await w.close();
          toast('Saved ' + h.name);
        } catch (e) { if (e.name !== 'AbortError') toast('Could not save: ' + e.message); }
      } else {
        saveBlob(new Blob([hex], { type: 'text/plain' }), pname);
        toast('Program saved');
      }
    } catch { toast('Could not read the program from the board'); }
  };
  $('#fuUpd').onclick = async () => {
    close();
    if (!project.deviceHost || project.deviceHost !== info.ip) project.deviceHost = info.ip;
    await otaAct('otabuild');
  };
}

const busyOn = () => !!busyEl;
// Busy panel: a spinner, the current step, the last build output line and the seconds so far (builds can take a minute)
let busyEl = null, busyTimer = null, busyAt = 0;
function busyShow(msg) {
  if (!busyEl) {
    busyEl = document.createElement('div');
    busyEl.className = 'busy';
    busyEl.innerHTML = '<div class="busyrow"><span class="spin"></span><b></b><i></i></div><div class="busybar"><span></span></div><small></small>';
    document.body.appendChild(busyEl);
    busyAt = Date.now();
    busyTimer = setInterval(() => { const t = busyEl && busyEl.querySelector('i'); if (t) t.textContent = `${Math.floor((Date.now() - busyAt) / 1000)} s`; }, 500);
  }
  busyEl.querySelector('b').textContent = msg;
  busyEl.querySelector('small').textContent = '';
  _lfBuf = '';
  const btn = $('#btnDownload'); if (btn) btn.disabled = true;
}
function busyHide() {
  clearInterval(busyTimer); busyTimer = null;
  if (busyEl) busyEl.remove();
  busyEl = null;
  const btn = $('#btnDownload'); if (btn) btn.disabled = !!board().none;
}
// ---------- background firmware builds (helper/bgbuild.mjs) ----------
// When the project's libraries change (added, removed, updated) or its board does, the helper builds the firmware in the
// background a few seconds after the last change, at low priority. PlatformIO builds incrementally, so the Download that
// follows only links and uploads. Download always builds what the project has now: a library removed before Download is
// never sent. A failed background build gets one Console line with Show the log; the Console does not open for it.
const BG_WAIT_MS = 4000;
const bg = { key: null, project: null, timer: null, sig: '', state: 'idle', poll: null };
// What decides the firmware: the board and the library definitions in use (settings travel with the program, not the firmware).
function bgKey() {
  const ids = [...new Set((project.libs || []).map((l) => l.id))].sort();
  return JSON.stringify([board().id, board().none ? null : boardSource(board()), ids.map((id) => project.manifests?.[id] || null)]);
}
function bgNoteChange() {
  let key; try { key = bgKey(); } catch { return; }
  // A project just opened (or a new one) sets the baseline: only changes made to it start a build.
  if (bg.project !== project) { bg.project = project; bg.key = key; return; }
  if (key === bg.key) return;
  bg.key = key;
  clearTimeout(bg.timer);
  bg.timer = setTimeout(bgKick, BG_WAIT_MS);
}
function bgSigOf(glue) {
  return (crc32(new TextEncoder().encode(JSON.stringify([board().pioEnv, boardSource(board()), glue.cpp, glue.header, glue.deps, glue.files || {}]))) >>> 0).toString(16);
}
async function bgKick() {
  bg.timer = null;
  if (board().none) return;
  if (downloading || acting) { bg.timer = setTimeout(bgKick, BG_WAIT_MS); return; }   // a Download builds anyway
  try {
    helper = helper || await helperEnv();
    if (!helper || !helper.pio || !(helper.ver >= 14)) return;
    const glue = generateGlue(project);
    // Library source files are only written once the user said yes (installLibFiles); until then there is nothing to build.
    if (Object.keys(glue.files || {}).length) {
      const pre = await libPreview(glue.files);
      if (!pre || pre.write || pre.remove || (pre.conflicts || []).length) return;
    }
    await libApply(glue);
    bg.sig = bgSigOf(glue); bg.state = 'running';
    await bgBuildStart(board().pioEnv, bg.sig);
    bgPoll();
  } catch { bg.state = 'idle'; /* quiet: Download builds as before */ }
}
function bgPoll() {
  clearTimeout(bg.poll);
  bg.poll = setTimeout(async () => {
    let st; try { st = await bgBuildStatus(board().pioEnv); } catch { return; }
    if (st.sig !== bg.sig) return;             // another build took over (a newer change, or the board changed)
    if (st.state === 'running') return bgPoll();
    bg.state = st.state;
    if (st.state === 'failed') cons('warn', `The background firmware build for ${board().name} failed. Download builds it again and stops on the same error unless it is fixed.`, false, { label: 'Show the log', run: bgShowLog });
    else if (st.state === 'ok') cons('info', `The firmware with this project's libraries is built for ${board().name}, so the next firmware Download only uploads it.`);
  }, 3000);
}
async function bgShowLog() {
  try { const st = await bgBuildStatus(board().pioEnv, true); fwLog = st.log || '(no log)'; } catch (e) { fwLog = 'Could not read the log: ' + e.message; }
  openSection('Firmware (build and flash)');
}
// Before a Download builds: if the background build for exactly this firmware is still going, let it finish (its work is
// what the upload reuses). Any other background build is stopped by the helper when the Download's build starts.
async function bgFinishFirst() {
  if (bg.state !== 'running' || !helper || !(helper.ver >= 14)) return;
  let glue; try { glue = generateGlue(project); } catch { return; }
  if (bgSigOf(glue) !== bg.sig) return;
  busyShow('Finishing the firmware build that started in the background');
  for (let i = 0; i < 600; i++) {
    let st; try { st = await bgBuildStatus(board().pioEnv); } catch { return; }
    if (st.sig !== bg.sig || st.state !== 'running') { bg.state = st.state; return; }
    await new Promise((r) => setTimeout(r, 1500));
  }
}

let _lfBuf = '', _lfBRaf = 0, _lfSRaf = 0;
function logFw(s) {
  fwLog += s;
  if (busyEl) {
    _lfBuf += s;
    if (!_lfBRaf) _lfBRaf = requestAnimationFrame(() => {
      _lfBRaf = 0;
      if (busyEl && _lfBuf) {
        const clean = _lfBuf.replace(/\x1b\[[^m]*m|\x1b\[\d+[A-Z]/gi, '');
        const ln = clean.split(/\r?\n/).map((x) => x.trim()).filter(Boolean).pop();
        if (ln) busyEl.querySelector('small').textContent = ln.slice(0, 240);
      }
      _lfBuf = '';
    });
  }
  const el = $('#fwlog');
  if (el) {
    el.append(s);
    if (!_lfSRaf) _lfSRaf = requestAnimationFrame(() => { _lfSRaf = 0; const e = $('#fwlog'); if (e) e.scrollTop = e.scrollHeight; });
  }
}

let fwRunning = false;
async function fw(action) {
  if (fwRunning) return toast('A firmware build is already running');
  fwRunning = true;
  try { await fwNow(action); } finally { fwRunning = false; }
}
async function fwNow(action) {
  consClear('firmware');
  if (!helper || !helper.pio) return fail('Firmware build needs the local helper with PlatformIO (node helper/serve.js)', null, 'firmware');
  fwLog = '';
  logFw(`Starting ${action} for ${board().pioEnv}...\n`);
  const via = topRoute();
  if (action === 'upload' && via.startsWith('aota:')) { const ok = await installViaAota(via.slice(5)); if (ok) drawPortList(); return; }
  if (action === 'upload' && via.startsWith('wifi:')) { project.deviceHost = via.slice(5); persist(); drawPortList(); await otaAct('otabuild'); return; }
  const code = action === 'upload' ? await uploadUsb(via) : await helperRun(action, board().pioEnv, via, logFw);
  if (code === 0) { toast(`${action} finished`); consSettle(); } else if (code === BOOT_CANCELLED) cons('warn', 'Upload cancelled: the board was not in upload mode.'); else fail(`Firmware ${action} failed (exit ${code}). See the Firmware log in Controller Properties.`, null, 'firmware');
}

async function checkDevice() {
  const host = curHost();
  try {
    if (onUsb() && !(await usbHasHttp(host))) {   // older firmware: only the older USB lines answer
      const port = await pickUsbPort(helper, host.slice(4)), r = port ? await usbInfo(port, 4000) : { ok: false };
      if (!r.ok) throw new Error('silent');
      devInfoText = `The board on USB runs espLadder ${r.info.fw}. Web requests over USB need a newer espLadder (Download offers to update it).`;
      setDevState(r.info);
      const el0 = $('#devinfo'); if (el0) el0.textContent = devInfoText;
      return;
    }
    const i = await dev.getInfo(host);
    if (!BOARD && !onUsb() && i.ip && !i.ap && /^\d+\.\d+\.\d+\.\d+$/.test(i.ip) && host === project.deviceHost) useIp(i.ip);
    const r = compileResult && compileResult.ok ? compileResult.bytes : null;
    const same = r ? crc32(r.subarray(0, r.length - 4)) === i.crc : null;
    consClear('board');
    devInfoText = `Connected to ${i.board} (${i.chip}), firmware ${i.fw}\nAddress ${i.ip}${i.ap ? ' (setup network)' : ''}   MAC ${i.mac}\n${i.hasProgram ? (i.run ? 'RUNNING' : 'STOPPED') + `, scan ${i.scanMs} ms` : 'No program loaded'}\nFree heap ${i.freeHeap} bytes` + (i.maxAlloc ? `, largest block ${i.maxAlloc}, lowest ever ${i.minHeap}` : '') + (i.reset ? `\nUp ${i.uptime} s, last restart: ${i.reset}` : '') +
      (same === null ? '' : same ? '\nDevice program matches the editor.' : '\nDevice program differs from the editor. Download to update it.');
    if (i.libs) {
      try {
        const need = generateGlue(project).hashes || {};
        const bad = Object.keys(need).filter((id) => String(i.libs[id]) !== String(need[id]));
        if (bad.length) devInfoText += `\nLibraries missing or outdated on the device: ${bad.join(', ')}. Press Download and it will offer to update the firmware.`;
      } catch { /* ignore */ }
    }
    live.run = i.run;
    if (boardRoute() !== 'aota') setDevState(i);
  } catch {
    if (boardRoute() !== 'aota') setDevState(null);
    devInfoText = onUsb() ? 'The board on USB is not answering. Check the cable and the power.' : `Could not reach ${host}. Check power, that this computer is on the same network, or connect it with USB and look in Controller Properties.`;
  }
  const el = $('#devinfo');
  if (el) el.textContent = devInfoText;
}

// Put the editor on the board (or take it off): the helper builds the one-file page, the board stores it and serves it at /.
async function editorAct(kind) {
  const host = curHost(), say = (m) => { const el = $('#edStatus'); if (el) el.textContent = m; };
  try {
    const info = await dev.getInfo(host);
    if (verNum(info.fw) < verNum(BOARD_EDITOR_FW)) return say(`This board runs firmware ${info.fw}. Serving the editor needs ${BOARD_EDITOR_FW} or newer, so update the firmware first.`);
    if (kind === 'rm') { await dev.removeEditor(host); return say('Removed. The board shows its plain status page again.'); }
    if (!helper) helper = await helperEnv();
    if (!helper || !(helper.ver >= 9)) return say('This needs the local helper, version 9 or newer. Close it and start it again.');
    say('Preparing the editor page...');
    const bytes = await helperEditorBundle();
    say(`Sending ${Math.round(bytes.length / 1024)} KB to the board...`);
    const r = await dev.sendEditor(host, bytes);
    if (!r || r.ok === false) return say('The board refused it: ' + ((r && r.err) || 'no answer'));
    const addrs = [info.ip, info.apip].filter(Boolean).map((a) => `http://${a}/`);
    say(`Done (${Math.round(r.bytes / 1024)} KB). On a phone or tablet on the board's network, open ${addrs.join(' or ') || 'the board address'}${info.host ? ` or http://${info.host}.local/` : ''}.`);
  } catch (e) { say('Could not do that: ' + (e && e.message ? e.message : e)); }
}

// ---------- Run/Stop beside Download ----------
// devState: what the picked board last said. known false means grey (no board, nothing answered yet, or it went away).
// WiFi boards are asked every few seconds; a USB board when it is picked and after anything is sent to it, so the
// port is not held open (a build or the serial monitor needs it).
let devState = { known: false, run: false };
function boardRoute() { const r = topRoute(); return r.startsWith('wifi:') ? 'wifi' : r.startsWith('aota:') ? 'aota' : 'usb'; }
function renderRunStop() {
  const bt = $('#btnRunStop');
  if (!bt) return;
  const st = mode === 'live' && live.ok ? { known: true, run: !!live.run } : devState;
  const why = board().none ? 'No board picked yet (Controller Properties, Board)'
    : boardRoute() === 'aota' ? 'Install espLadder on this board first (Download)'
    : !st.known ? (boardRoute() === 'usb' ? 'The board on USB has not answered yet. Plug it in, or press Download.' : `No answer from ${project.deviceHost} yet`) : '';
  bt.disabled = !!why;
  bt.classList.toggle('isrun', !why && st.run);
  bt.classList.toggle('isstop', !why && !st.run);
  bt.title = why || (st.run ? 'Running. Click to stop the program.' : 'Stopped. Click to run the program.');
  bt.setAttribute('aria-label', why ? 'Run or stop (not available)' : st.run ? 'Stop the program' : 'Run the program');
}
function setDevState(info) { if (info) consClear('board'); devState = info ? { known: true, run: !!info.run } : { known: false, run: false }; renderRunStop(); }
let usbPolling = false;
async function pollUsbState() {
  if (usbPolling || BOARD || board().none || boardRoute() !== 'usb' || mode === 'live') return;
  helper = helper || await helperEnv();
  if (!usbProgSupported(helper) || !(helper && helper.serial)) return;   // Web Serial only opens from a click
  usbPolling = true;
  try {
    let port; try { port = await pickUsbPort(helper, topRoute()); } catch { port = null; }
    if (!port) return setDevState(null);
    const r = await usbInfo(port, 4000);
    setDevState(r.ok ? r.info : null);
  } finally { usbPolling = false; }
}
let wifiPollBusy = false;
async function pollWifiState() {
  if (wifiPollBusy || document.hidden || board().none || boardRoute() !== 'wifi' || mode === 'live' || busyOn()) return;
  wifiPollBusy = true;
  try { setDevState(await dev.getInfo(curHost())); } catch { setDevState(null); } finally { wifiPollBusy = false; }
}
async function runStop(on) {
  if (on === undefined) on = !(mode === 'live' && live.ok ? live.run : devState.run);
  const usb = onUsb();
  const where = hostName();
  const who = usb ? '' : boardLabel(project.deviceHost);
  // Stop lets go of every output on a machine that may be running, so it asks, and says which board it means.
  if (!on && !(await askConfirm('Stop the program', `Stop the program on ${where}${who ? ` (${who})` : ''}? Its outputs stop being driven.`, 'Stop', true))) return;
  acting++;
  try {
    if (usb) {
      helper = helper || await helperEnv();
      if (await usbHasHttp()) {
        try { await dev.setRun(curHost(), on); consClear('run'); consSettle(); setDevState({ run: on }); toast(`${on ? 'Running' : 'Stopped'} on ${where}`); } catch { fail(noAnswer(), null, 'board'); }
        return;
      }
      let port; try { port = await pickUsbPort(helper, topRoute()); } catch (e) { return fail(e.message, null, 'run'); }
      if (!port) return toast('No USB port was picked');
      const r = await usbSetRun(port, on);
      if (!r.ok) return fail(r.text, null, 'run');
      consClear('run'); consSettle();
      setDevState({ run: r.run }); toast(`${r.run ? 'Running' : 'Stopped'} on ${where}`);
      return;
    }
    try { await dev.setRun(curHost(), on); consClear(['run', 'board']); consSettle(); setDevState({ run: on }); toast(`${on ? 'Running' : 'Stopped'} on ${project.deviceHost}`); } catch { fail(noAnswer(), null, 'board'); }
    checkDevice();
  } finally { acting--; }
}

// ---------- download and online edit ----------
// Every tag keeps its own slot (model.js assignSlots), so renaming, reordering and deleting tags move nothing. A bumpless
// push is safe when every slot the board already has still means the same thing (bumplessOver). deviceSig is the
// per slot layout the board is running, null when the editor does not know it.
let compactSure = false;
let deviceSig = null, devicePushedCrc = null, pushTimer = null, pushBusy = false, pushState = '';
let presetHold = false;   // another project was opened while Online: its numbers wait for a Download
let boardPresets = null;   // the timer and counter numbers the board was last told (presetValues), null when not known
// Online, a preset (or ACC) typed anywhere goes to the running board at once, like in other PLC software. The program with the
// new start value still needs a Download, which also sends what could not be written here.
let seenPresets = '';   // the numbers in the project at the last look, to notice one typed while the board runs another program
async function sendPresets(typed) {
  const seen = JSON.stringify([...presetValues(project)]), edited = seen !== seenPresets;
  seenPresets = seen;
  if (typed && presetHold) return false;
  if (typed && edited && !bumplessOver(deviceSig, project)) toast('Saved in the project. Press Download to put it on the board.');
  const list = bumplessOver(deviceSig, project) ? presetChanges(project, deviceSig, boardPresets) : [];
  if (!list.length) return true;
  const was = boardPresets;
  boardPresets = presetValues(project);
  for (const c of list) dt[c.slot] = c.value;
  try {
    for (const c of list) { const r = await dev.setValue(curHost(), c.slot, c.value); if (r && r.ok === false) throw new Error(r.err || 'rejected'); }
    if (typed) toast(`${list.map((c) => `${c.name} is ${c.value}`).join(', ')} on the board now. Press Download to keep it after a restart.`);
    return true;
  } catch (err) {
    boardPresets = was; lastBits = '';   // show what the board really has; the next change or Download tries again
    toast(`Could not change ${list.map((c) => c.name).join(', ')} on the board: ${err.message}. It is saved in the project.`);
    return false;
  }
}
const progCrc = () => (compileResult && compileResult.ok ? crc32(compileResult.bytes.subarray(0, compileResult.bytes.length - 4)) : null);
// After "could not reach" during a download: ask again a few seconds later and say whether the board restarted and why.
function explainReset(host) {
  setTimeout(async () => {
    try {
      const i = await dev.getInfo(host);
      if (i.uptime !== undefined && i.uptime < 40) fail(`The board restarted while receiving the program. Last restart reason: ${i.reset || 'unknown'}. Free memory ${i.freeHeap} bytes, largest free block ${i.maxAlloc || '?'} bytes. A program this size may not fit; try a smaller one.`, null, 'download');
      else cons('info', `The board is reachable again (up ${i.uptime ?? '?'} s, last restart: ${i.reset || 'unknown'}), so it did not restart during the download.`);
    } catch { cons('warn', dev.isUsb(host) ? 'The board on USB is still not answering.' : `The board still does not answer at ${host}.`); }
  }, 6000);
}
const errText = (err) => err === 9 ? 'The device firmware lacks a library this program uses. Press Download again and accept the offer to build and upload the firmware.'
  : err === 10 ? 'A library on the device is an older version. Press Download again and accept the offer to build and upload the firmware.'
  : err === 11 ? OLD_PACKAGE : `Device rejected the program (error ${err})`;

let deviceMap = null;  // MQTT tag map last sent to the device
const mapDirty = () => buildMqttMap(project).text !== deviceMap;
async function sendMqttMap() {
  const m = buildMqttMap(project);
  try { const r = await dev.setMqttMap(curHost(), m.text); if (r.ok) deviceMap = m.text; } catch { /* older firmware without MQTT */ }
}

// Sends the compiled program. keep = bumpless. Returns true when the device accepted it.
async function pushProgram(keep) {
  const res = await dev.sendProgram(curHost(), compileResult.bytes, keep, project.name);
  if (!res.ok) { fail(errText(res.err), null, 'download'); return false; }
  cons('info', `Sent ${compileResult.bytes.length} bytes to ${hostName()}${keep ? ' (kept values)' : ''}`);
  deviceSig = slotLayout(project); devicePushedCrc = progCrc();
  presetHold = false;
  if (!keep || await sendPresets(false)) boardPresets = presetValues(project);
  if (!onUsb()) rememberProg(project.deviceHost);
  drawPortList(); fillFwPort();
  await sendMqttMap();
  await sendForces(true);  // the board keeps forces of its own, so a download re-states the editor's list
  await storeProject(curHost(), res.crc);
  warnDevTags(curHost());
  warnRetainFw(curHost());
  return true;
}
// The same program, through the USB cable with the older USB lines (editor/js/usbprog.js), for a board without firmware 0.6.0.
// They carry only the program: the MQTT tag map, forces and the project copy are not touched and the Console says so.
async function pushProgramUsb(port) {
  const bytes = compileResult.bytes;
  const r = await sendProgramOverUsb(port, bytes, project.name, (t) => busyShow(t));
  if (!r.ok) {
    fail(r.err === 9 ? 'The board firmware lacks a library this program uses.'
      : r.err === 10 ? 'A library on the board is an older version.'
      : r.err === 11 ? OLD_PACKAGE
      : typeof r.err === 'number' ? `The board rejected the program (error ${r.err}).` : r.text,
      r.err === 9 || r.err === 10 ? { label: 'Build and upload', run: () => download() } : undefined, 'download');
    return false;
  }
  cons('info', `Sent ${bytes.length} bytes over USB (program checksum ${r.crc}).`);
  cons('info', 'This board has an older espLadder, so over USB only the program is sent. Update espLadder on it and Download again to send the MQTT tag map, the forces and the project copy too.');
  deviceSig = null; devicePushedCrc = null;   // the layout the board has is unknown until the editor reads it over WiFi
  toast(`Downloaded ${bytes.length} bytes over USB`);
  setTimeout(pollUsbState, 1500);
  return true;
}
// Every program is an LDR6 package, which only firmware PKG_FW and newer reads.
const needsNewFw = () => !!compileResult.ok;
// The oldest firmware that runs this program: a TP needs TP_FW, anything else PKG_FW.
const usesTP = () => tpTagNames(project).size > 0;
const neededFw = () => (usesTP() ? TP_FW : PKG_FW);
// Device tags are filled in by firmware 0.2.4 and newer; older firmware leaves them at 0.
async function warnDevTags(host) {
  if (!project.tags.some((t) => t.kind === 'device')) return;
  try {
    const i = await dev.getInfo(host);
    if (verNum(i.fw) < verNum('0.2.4')) cons('warn', `This program has device tags. They need firmware 0.2.4 or newer and stay at 0 on firmware ${i.fw}. Update the firmware in Controller Properties, Firmware.`);
    // Library core busy came later than the rest, so it gets its own line instead of pushing the whole feature's minimum up.
    else if (verNum(i.fw) < verNum(CORE_LOAD_FW) && project.tags.some((t) => t.kind === 'device' && t.src === 13)) cons('warn', `Library core busy needs firmware ${CORE_LOAD_FW} or newer. On firmware ${i.fw} it reads 0, or close to 100 whatever the board is doing, so do not trust it. The other device tags work. Update the firmware in Controller Properties, Firmware.`);
    else if (verNum(i.fw) < verNum(MQTT_DEV_FW) && project.tags.some((t) => t.kind === 'device' && t.src >= 14 && t.src <= 17)) cons('warn', `The MQTT status device tags need firmware ${MQTT_DEV_FW} or newer. On firmware ${i.fw} they stay at 0. Update the firmware in Controller Properties, Firmware.`);
  } catch { /* the download itself reports connection problems */ }
}
async function warnRetainFw(host) {
  if (!project.tags.some((t) => t.retain)) return;
  try {
    const i = await dev.getInfo(host);
    if (verNum(i.fw) < verNum(RETAIN_FW)) cons('warn', `This program has retained tags. They need firmware ${RETAIN_FW} or newer and will not persist across power cycles on firmware ${i.fw}. Update the firmware in Controller Properties, Firmware.`);
  } catch { /* the download itself reports connection problems */ }
}

// ---------- project copy on the board (editor/js/projstore.js) ----------
// A board only holds compiled bytecode, so every Download is followed by a copy of the project file. Reading it back
// (Controller > Read program from controller) is how a lost project file is recovered. Never blocks a download: the
// program is already running when this starts.
const copyWarned = new Set();  // boards already told that their firmware cannot keep a copy
let copyNote = '';             // added to the Downloaded toast when the copy was not kept, so the success toast does not hide the failure
async function storeProject(host, crc) {
  copyNote = '';
  let info;
  try { info = await dev.getInfo(host); } catch { return; }  // pushProgram has already reported a connection problem
  if (info.proj === undefined) {
    if (!copyWarned.has(host)) { copyWarned.add(host); cons('warn', `This board's firmware (${info.fw || 'old'}) cannot keep a copy of the project, so the program cannot be read back from it. Update to ${PROJECT_FW} or newer (Controller > Firmware).`); }
    return;
  }
  try {
    const bytes = await packProject(project, crc);
    const r = await dev.sendProject(host, bytes);
    if (r && r.ok !== false) cons('info', `Kept a copy of the project on the board (${bytes.length} bytes, about ${Math.round((r.fsFree || 0) / 1024)} KB of storage left).`);
    else { const m = `The board runs your program but did not keep a copy of the project (${(r && r.err) || 'rejected'}). You cannot read the project back from this board until a Download succeeds.`; cons('warn', m); copyNote = ' The project copy was NOT kept on the board (see the Console).'; toast(m); }
  } catch (e) {
    const m = `The board runs your program but did not keep a copy of the project (${e.message || 'no answer'}). You cannot read the project back from this board until a Download succeeds.`;
    cons('warn', m); copyNote = ' The project copy was NOT kept on the board (see the Console).'; toast(m);
  }
}

const nameOnly = (n) => String(n || 'project').replace(/[^\w.-]+/g, '_') || 'project';
// What Read program from controller found: { host, info, crc, savedAt, project }
const recSummary = (r) => {
  const p = r.project;
  const progs = (p.programs || [{ rungs: p.rungs || [] }]);
  const rungs = progs.reduce((n, q) => n + (q.rungs || []).length, 0);
  const when = r.savedAt ? new Date(r.savedAt).toLocaleString() : 'an unknown time';
  const nt = (p.tags || []).length;
  return `<b>${esc(p.name || 'Project')}</b>, stored ${esc(when)}: ${progs.length} program${progs.length === 1 ? '' : 's'}, ${rungs} rung${rungs === 1 ? '' : 's'}, ${nt} tag${nt === 1 ? '' : 's'}.`;
};
function readFromController() {
  const m = $('#dlModal');
  let rec = null;
  m.innerHTML = `<div class="dlbox"><h3>Read program from controller</h3>
    <p class="small">Reads the copy of the project the board stored at its last Download. Nothing in the editor changes until you choose Open.</p>
    <div class="fg"><label for="rdVia">Connection</label><select id="rdVia"><option value="wifi">WiFi</option><option value="usb">USB cable (firmware ${esc(PROJ_USB_FW)} or newer)</option></select></div>
    <div class="fg" id="rdHostRow"><label for="rdHost">Device address</label><input id="rdHost" value="${esc(project.deviceHost)}" spellcheck="false"></div>
    <p id="rdMsg" class="small" aria-live="polite"></p>
    <div class="row"><button id="rdGo" class="primary">Read</button><button id="rdOpen" hidden>Open in the editor</button><button id="rdSave" hidden>Save as a file...</button><button id="rdNo">Close</button></div></div>`;
  m.classList.remove('hidden');
  const say = (html) => { $('#rdMsg').innerHTML = html; };
  const close = () => { m.classList.add('hidden'); m.innerHTML = ''; m.onclick = null; document.removeEventListener('keydown', key, true); };
  const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); } };
  document.addEventListener('keydown', key, true);
  m.onclick = (e) => { if (e.target === m) close(); };
  $('#rdNo').onclick = close;
  $('#rdGo').onclick = async () => {
    if ($('#rdGo').disabled) return;
    const usb = $('#rdVia').value === 'usb';
    const host = usb ? (project.deviceHost || '') : ($('#rdHost').value.trim() || project.deviceHost);
    rec = null; $('#rdOpen').hidden = true; $('#rdSave').hidden = true; $('#rdGo').disabled = true;
    say(usb ? 'Reading over USB...' : 'Reading from ' + esc(host) + '...');
    try {
      let info, bytes;
      if (usb) {
        if (!helper) helper = await helperEnv();
        if (!usbProgSupported(helper)) return say('Reading over USB needs the espLadder helper with PlatformIO installed (or Chrome or Edge on localhost).');
        const rt = topRoute(), uh = 'usb:' + (rt.startsWith('wifi:') || rt.startsWith('aota:') ? '' : rt);
        if (await usbHasHttp(uh)) {
          info = await dev.getInfo(uh);
          const st = storedState(info);
          if (st.state !== 'ok') return say(esc(st.text));
          bytes = await dev.getProject(uh);
          if (!bytes) return say(esc(storedState({ ...info, proj: 0 }).text));
        } else {
          let port;
          try { port = await pickUsbPort(helper, rt.startsWith('wifi:') || rt.startsWith('aota:') ? '' : rt); } catch (e) { return say(esc(e.message)); }
          if (!port) return say('No USB port was picked.');
          const r = await readProjectOverUsb(port, (t) => say(esc(t)));
          if (!r.ok) return say(esc(r.text));
          info = r.info; bytes = r.bytes;
          const st = storedState(info);
          if (st.state !== 'ok') return say(esc(st.text));
        }
      } else {
        info = await dev.getInfo(host);
        const st = storedState(info);
        if (st.state !== 'ok') return say(esc(st.text));
        bytes = await dev.getProject(host);
        if (!bytes) return say(esc(storedState({ ...info, proj: 0 }).text));
      }
      const u = await unpackProject(bytes);
      rec = { host, info, crc: u.crc, savedAt: u.savedAt, project: u.project };
      const same = u.crc === (info.crc >>> 0);
      say(recSummary(rec) + (same ? ' It is the copy that belongs to the program running on the board.' : ' <b>It does not match the program running on the board now</b> (the board was loaded again after this copy was stored), so treat it as an older version.')
        + '<br>Open replaces the project in the editor (Undo brings yours back) and marks it as recovered until you dismiss that. Or save it as a file and leave the editor alone.');
      $('#rdOpen').hidden = false; $('#rdSave').hidden = false;
    } catch (e) { if (usb) say('Could not read over USB' + (e && e.message ? ': ' + esc(e.message) : '') + '.'); else say('Could not read from ' + esc(host) + (e && (e.name === 'AbortError' || e.name === 'TimeoutError' || /abort/i.test(e.message || '')) ? ': it did not answer in time' : e && e.message ? ': ' + esc(e.message) : ': no answer') + '. Check power and that this computer is on the same network.'); }
    finally { if ($('#rdGo')) $('#rdGo').disabled = false; }
  };
  $('#rdOpen').onclick = () => { const r = rec; close(); if (r) openRecovered(r); };
  $('#rdSave').onclick = () => { const r = rec; if (r) saveRecoveredFile(r); };
  $('#rdHost').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#rdGo').click(); });
  // the USB choice needs no address; start on it when a USB port is what is picked beside Download
  const via0 = topRoute();
  $('#rdVia').value = via0 && !via0.startsWith('wifi:') && !via0.startsWith('aota:') ? 'usb' : 'wifi';
  const viaShow = () => { $('#rdHostRow').hidden = $('#rdVia').value === 'usb'; };
  $('#rdVia').onchange = viaShow; viaShow();
  if ($('#rdVia').value === 'usb') $('#rdGo').focus(); else { $('#rdHost').focus(); $('#rdHost').select(); }
}
function recoveredMark(r) {
  return { host: r.host, at: new Date().toISOString(), savedAt: r.savedAt, matches: r.crc === (r.info.crc >>> 0), verified: null };
}
function openRecovered(r) {
  const p = adopt(r.project);
  p.libs = p.libs || [];
  p.deviceHost = r.host;
  p.recovered = recoveredMark(r);
  presetHold = true; snap(); project = p; sel = null; tab = 'program';
  changed();
  // Proof it is the same program: compile the recovered project and compare with what the board reports it is running.
  project.recovered.verified = !!compileResult.ok && progCrc() === (r.info.crc >>> 0);
  persist(); renderAll();
  toast('Opened the recovered project. Undo brings back the one you had.');
}
async function saveRecoveredFile(r) {
  const p = adopt(JSON.parse(JSON.stringify(r.project)));
  p.deviceHost = r.host; p.recovered = recoveredMark(r);
  const name = nameOnly(p.name) + '-recovered.ladder.json';
  const text = JSON.stringify(p, null, 2);
  if (window.showSaveFilePicker) {
    try {
      const h = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: 'Ladder project', accept: { 'application/json': ['.json'] } }] });
      const w = await h.createWritable(); await w.write(text); await w.close();
      toast('Saved ' + h.name);
    } catch (e) { if (e.name !== 'AbortError') toast('Could not save: ' + e.message); }
    return;
  }
  saveBlob(new Blob([text], { type: 'application/json' }), name);
  toast('Saved ' + name);
}
// The strip under the toolbar for a project that came back from a board, so it is never mistaken for the original file.
function renderRecBanner() {
  const el = $('#recBanner');
  if (!el) return;
  const r = project.recovered;
  el.classList.toggle('hidden', !r);
  if (!r) { el.innerHTML = ''; syncTopH(); return; }
  const when = r.at ? new Date(r.at).toLocaleString() : '';
  const proof = r.matches === false ? ' <b>It does not match the program the board was running when it was read</b>, so it may be an older version.'
    : r.verified === false ? ' It does not compile to exactly the program the board is running (different editor version, or edited since), so check it before you trust it.' : '';
  el.innerHTML = `<span><b>Recovered project.</b> Read back from the controller${r.host ? ' at ' + esc(r.host) : ''}${when ? ' on ' + esc(when) : ''}. It is the copy the board kept, not your original file.${proof}</span><button id="recOk" class="mini" title="Remove this mark">Dismiss</button>`;
  syncTopH();
}

// Online edits are NOT sent automatically: this only updates the status. The Download button (doPush) compiles and loads.
function schedulePush() {
  clearTimeout(pushTimer);
  if (!compileResult.ok) { pushState = 'errors'; updatePill(); return; }
  if (progCrc() === devicePushedCrc && !mapDirty()) { pushState = ''; updatePill(); return; }
  pushState = bumplessOver(deviceSig, project) ? 'pending' : 'layout';
  updatePill();
}

async function doPush(manual) {
  clearTimeout(pushTimer);
  if (pushBusy) { pushTimer = setTimeout(() => doPush(manual), 300); return; }
  if (!compileResult.ok) { pushState = 'errors'; updatePill(); if (manual) consoleErrors(compileResult.errors, 'Download stopped: the program has errors'); return; }
  const bumpless = bumplessOver(deviceSig, project);
  const sure = compactSure; compactSure = false;  // Compact and download already asked
  if (!bumpless) {
    if (!manual) { pushState = 'layout'; updatePill(); return; }
    if (!sure && !(await askConfirm('Download will reset the values', deviceSig === null ? 'The editor does not know what is running on the device. Download resets all tag values and restarts timers. Continue?'
      : 'The data table no longer lines up with what the board is running (a slot the board uses for one tag is used for another now, which happens when the table ran out of room at the end, or after Compact). Download resets all tag values and restarts timers. Continue?', 'Download', true))) return;
  }
  pushBusy = true; pushState = 'pushing'; updatePill();
  try {
    const ok = await pushProgram(bumpless);
    pushState = ok ? '' : 'failed';
    if (ok && manual) toast((bumpless ? 'Loaded into the running device, values kept' : 'Downloaded, values were reset') + copyNote);
  } catch { pushState = 'failed'; fail(noAnswer(), null, 'board'); explainReset(curHost()); }
  pushBusy = false;
  updatePill();
  if (compileResult.ok && progCrc() !== devicePushedCrc && pushState === '' ) schedulePush();
}


// ---------- device popup and download confirmation ----------
const devModal = () => $('#devModal');
// The MQTT settings live on the board, so the card reads them when Properties opens (quietly: no board or older firmware just leaves it empty).
async function loadMqttOnOpen() {
  const host = curHost();
  try {
    const c = await dev.getMqtt(host);
    if (!c || c.ok === false || devModal().classList.contains('hidden') || host !== curHost()) return;
    mq.cfg = c;
    try { mq.tpl = await dev.getMqttTpl(host); } catch { /* older firmware */ }
    mq.msg = `${mqttConnStatus(c)} Base topic ${c.base}, client ${c.clientId}, ${c.tags} tag${c.tags === 1 ? '' : 's'} mapped.${spStatus(c)}`;
    renderDevice();
    mqttWatch(!c.connected);
  } catch { /* not reachable or no MQTT in this firmware */ }
}
// While Properties is open and the broker is not (yet) connected, poll the board's own state every few seconds so the
// status line moves from "retrying" to "connected" (or shows a new error) by itself, with no Read button needed.
let mqttTimer = null;
function mqttWatch(on) {
  clearInterval(mqttTimer); mqttTimer = null;
  if (!on) return;
  mqttTimer = setInterval(async () => {
    if (devModal().classList.contains('hidden')) return mqttWatch(false);
    try {
      const c = await dev.getMqtt(curHost());
      if (!c || c.ok === false) return;
      mq.cfg = c;
      mq.msg = `${mqttConnStatus(c)} Base topic ${c.base}, client ${c.clientId}, ${c.tags} tag${c.tags === 1 ? '' : 's'} mapped.${spStatus(c)}`;
      const el = $('#mqStatus'); if (el) el.textContent = mq.msg;
      if (c.connected) mqttWatch(false);
    } catch { /* board went quiet, the next tick tries again */ }
  }, 4000);
}
function openDevice() { devModal().classList.remove('hidden'); renderDevice(); checkDevice(); loadMqttOnOpen(); }
function closeDevice() { devModal().classList.add('hidden'); mqttWatch(false); }
// One reminder per kind of download: a full download in Edit mode and an Online mode download are remembered separately.
const dlKey = (m) => `esp32-ladder-dl-skip-${m === 'live' ? 'live' : 'edit'}`;
const dlSkipped = (m = mode) => { try { return localStorage.getItem(dlKey(m)) === '1'; } catch { return false; } };
const dlSetSkip = (on, m = mode) => { try { if (on) localStorage.setItem(dlKey(m), '1'); else localStorage.removeItem(dlKey(m)); } catch { /* storage not available */ } };
// Every Download asks first (the program on the device may be replaced while it runs), unless "Don't remind me again" was ticked.
// Preferences can turn the reminder back on.
function confirmDownload(usb = false) {
  return new Promise((resolve) => {
    const m = $('#dlModal');
    const bytes = compileResult?.bytes?.length || 0;
    const how = mode === 'live' ? 'Online mode: if you only added tags at the end, the running values are kept; otherwise the device is reset. Changes can interrupt what is running.' : 'This replaces the program on the device and resets its values. If it is running a process, that process will be interrupted.';
    m.innerHTML = `<div class="dlbox"><h3>Download to the ESP32</h3>
      <p class="small">${bytes} bytes, scan every ${esc(project.scanMs || 10)} ms. ${esc(how)}</p>
      ${usb ? '<p class="small">To the board on USB.</p>' : `<div class="fg"><label for="dlHost">Device address</label><input id="dlHost" value="${esc(project.deviceHost)}" spellcheck="false"></div>`}
      <p class="muted small" id="dlWho"></p>
      <label class="chk"><input type="checkbox" id="dlSkip"> Don't remind me again for ${mode === 'live' ? 'Online mode' : 'Edit mode'} downloads</label>
      <div class="row"><button id="dlGo" class="primary">Download</button><button id="dlNo">Cancel</button></div></div>`;
    m.classList.remove('hidden');
    const done = (ok, host) => {
      m.classList.add('hidden'); m.innerHTML = ''; m.onclick = null; document.removeEventListener('keydown', key, true);
      if (ok) { project.deviceHost = host || project.deviceHost; persist(); }
      resolve(ok);
    };
    // Enter is the default button, EXCEPT on a focused button: there it presses THAT button. Without the
    // check, tabbing to Cancel and pressing Enter sent the program to the board.
    const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); done(false); } else if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); e.stopImmediatePropagation(); go(); } };
    const go = () => { const h = usb ? project.deviceHost : ($('#dlHost').value.trim() || project.deviceHost); if ($('#dlSkip').checked) dlSetSkip(true, mode); done(true, h); };
    document.addEventListener('keydown', key, true);
    const who = () => { $('#dlWho').textContent = boardLabel($('#dlHost').value); };   // which board that address is, when the editor has met it
    if (!usb) { who(); $('#dlHost').addEventListener('input', who); }
    $('#dlGo').onclick = go; $('#dlNo').onclick = () => done(false);
    m.onclick = (e) => { if (e.target === m) done(false); };
    $('#dlGo').focus();
  });
}

// Library code lives in the firmware. When the project uses libraries the board does not have yet (or has an older version of),
// Download offers to write the glue, build and upload the firmware (over the port or WiFi device chosen beside Download), then carries on.
async function libsMissingOnDevice() {
  let glue;
  try { glue = generateGlue(project); } catch { return null; }
  const ids = glue.ids || [];
  if (!ids.length) return null;
  let info;
  busyShow(`Checking which libraries ${onUsb() ? 'the board on USB has' : project.deviceHost + ' has'}`);
  try { info = await dev.getInfo(curHost()); } catch { return null; } // unreachable: the normal download reports it
  finally { busyHide(); }
  const need = glue.hashes || {};
  const bad = ids.filter((id) => String(info.libs?.[id]) !== String(need[id]));
  return bad.length ? { bad, glue } : null;
}
function confirmLibFirmware(bad, glue, via) {
  return new Promise((resolve) => {
    const m = $('#fwModal');
    const names = bad.map((id) => (project.libs || []).filter((l) => l.id === id).map((l) => l.name).join(', ') || id).join('; ');
    const route = via.startsWith('wifi:') ? `over WiFi to ${via.slice(5)}` : via ? `over USB (${via})` : 'over USB (port picked automatically)';
    m.innerHTML = `<div class="dlbox"><h3>The board needs new firmware</h3>
      <p>This project uses library code the board does not have yet: <b>${esc(names)}</b>.</p>
      <p class="muted small">The editor will write the library glue${glue.deps.length ? ` (packages: ${esc(glue.deps.join(', '))})` : ''}, build the firmware, send it ${esc(route)}, wait for the board to restart, then download the program. This takes a minute or two and interrupts anything the board is running. The route is the one chosen beside Download.</p>
      <div class="row"><button id="lfGo" class="primary">Build, upload and download</button><button id="lfNo">Cancel</button></div></div>`;
    m.classList.remove('hidden');
    const done = (ok) => { m.classList.add('hidden'); m.innerHTML = ''; m.onmousedown = null; resolve(ok); };
    $('#lfGo').onclick = () => done(true); $('#lfNo').onclick = () => done(false);
    m.onmousedown = (e) => { if (e.target === m) done(false); };
    $('#lfGo').focus();
  });
}
async function ensureLibFirmware() {
  const miss = await libsMissingOnDevice();
  if (!miss) return true;
  helper = helper || await helperEnv();
  if (BOARD && !helper) { fail('This program uses a library the board does not have, or a different version of one. Adding or changing a library needs the computer: open the editor there, which builds and loads the firmware. Library functions the board already has can be used here.', null, 'download'); return false; }
  if (!helper || !helper.pio) { fail('This project needs library firmware on the board. Building needs the local helper with PlatformIO (node helper/serve.js).', null, 'download'); return false; }
  const route = topRoute();
  if (!(await confirmLibFirmware(miss.bad, miss.glue, route))) return false;
  fwLog = '';
  busyShow('Building the library firmware (this can take a minute or two)');
  try {
    if (route.startsWith('wifi:')) {
      project.deviceHost = route.slice(5); persist();
      await bgFinishFirst();
      const r = await buildBin(compileResult.bytes, buildMqttMap(project).text, miss.glue);
      if (!r) { busyHide(); return false; }
      busyShow('Sending the firmware over WiFi');
      await otaSend(r.blob);
    } else {
      cons('info', 'Writing the library glue and building the firmware (see the Firmware log)...');
      await bgFinishFirst();
      await libApply(miss.glue);
      busyShow('Building and uploading the firmware over USB');
      const code = await uploadUsb(route);
      if (code === BOOT_CANCELLED) { busyHide(); cons('warn', 'Download stopped: the board was not in upload mode.'); return false; }
      if (code !== 0) { busyHide(); fail(`Firmware upload failed (exit ${code}). See the Firmware log in Controller Properties.`, null, 'download'); return false; }
      cons('info', 'Firmware uploaded over USB. Waiting for the board to restart...');
    }
  } catch (e) { busyHide(); fail('Firmware update failed: ' + e.message, null, 'download'); return false; }
  // wait for the board to come back with the libraries
  busyShow('Waiting for the board to restart');
  for (let i = 0; i < 25; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    try {
      const info = await dev.getInfo(curHost());
      const need = miss.glue.hashes || {};
      if (miss.bad.every((id) => String(info.libs?.[id]) === String(need[id]))) { busyHide(); cons('info', 'The board is back with the library firmware.'); return true; }
      break;
    } catch { /* still restarting */ }
  }
  busyHide();
  fail(`The board did not come back with the library firmware at ${project.deviceHost}. Check power and WiFi, then press Download again.`, null, 'download');
  return false;
}

// Online over USB needs web requests over the cable (firmware 0.6.0). A board that answers only the older lines is offered the update;
// a board that says nothing is let in, the status then says it is not answering.
async function usbLiveReady() {
  if (!onUsb() || BOARD) return true;
  if (await usbHasHttp()) return true;
  helper = helper || await helperEnv();
  let port; try { port = await pickUsbPort(helper, usbRoute()); } catch { return true; }
  if (!port) return true;
  const r = await usbInfo(port, 4000);
  if (!r.ok) return true;
  if (r.info.usbhttp) { usbNew.set(curHost(), true); return true; }
  const yes = await askDialog({ title: 'Update espLadder on this board?', wide: true, ok: 'Update', cancel: 'Not now', text: 'Online over USB needs a newer espLadder. The program stops during the update.' });
  if (!yes) return false;
  const back = await usbInstallFirmware(`Updating espLadder on ${board().name} over USB...`);
  return !!(back && back.info && back.info.usbhttp);
}
// One download at a time: the toolbar button is greyed while the busy panel shows, but the Controller menu item and the
// Firmware card were not, and a second Download could start while the first was still talking to the board.
let downloading = false;
async function download() {
  if (downloading) return toast('A download is already running');
  downloading = true; acting++;
  consClear(['download', 'build', 'firmware']);   // the last Download's errors: this one starts fresh
  try { await downloadNow(); } finally { downloading = false; acting--; }
  if (!con.lines.some((l) => l.key === 'download')) consSettle();   // it worked: errors nobody named stop counting
}
async function downloadNow() {
  if (board().none) return fail('Download needs a board: none is picked yet.', { label: 'Pick or add a board', run: () => openSection('Board') }, 'download');
  if (!compileResult.ok) { consoleErrors(compileResult.errors, 'Download stopped: the program has errors'); tab = 'program'; return renderAll(); }
  { const e = (compileResult.stats && compileResult.stats.emptyLibPins) || [];
    if (e.length) {
      const ix = (project.libs || []).findIndex((l) => l.name === e[0].lib);
      return fail(`Download stopped: ${e.map((x) => `${x.lib} has no pin set for "${x.label}"`).join(', ')}. Pick the pin on the library page.`, { label: `Open ${e[0].lib}`, run: () => libOpenPage(ix) }, 'download');
    } }
  // A USB port picked beside Download sends the program through the cable (through the helper's serial bridge, or Web Serial), in Edit and in Online mode.
  // The browser's own port picker (no helper) only opens from a click, so it comes before anything else is awaited.
  const route = downloadRoute();
  const usb = !route.startsWith('wifi:') && !route.startsWith('aota:');
  let usbPort = null;
  if (usb) {
    if (!helper) helper = await helperEnv();
    if (!usbProgSupported(helper)) return fail('Downloading over USB needs the espLadder helper with PlatformIO installed (or Chrome or Edge on localhost). Pick a WiFi board beside Download instead.', null, 'download');
    try { usbPort = await pickUsbPort(helper, route); } catch (e) { return fail(e.message, null, 'download'); }
    if (!usbPort) return toast('No USB port was picked');
    usbPort = await usbPrepare(usbPort);
    if (!usbPort) return;
  }
  { const rt = topRoute(); if (!usb && rt.startsWith('aota:')) { if (!(await installViaAota(rt.slice(5)))) return; } }
  if (!usb && !(await ensureLibFirmware())) return;
  if (!usb && needsNewFw()) {
    let fw = null; try { fw = (await dev.getInfo(curHost())).fw; } catch { fw = null; }
    if (fw && verNum(fw) < verNum(neededFw())) return fail(`This program needs espLadder ${neededFw()} or newer, and the board runs ${fw}. Update the firmware first.`, { label: 'Open the Firmware card', run: () => openSection('Firmware (build and flash)') }, 'board');
  }
  if (!dlSkipped() && !(await confirmDownload(usb))) return;
  busyShow(usb ? 'Sending the program over USB' : mode === 'live' ? 'Loading your changes into the running board' : 'Sending the program to the board');
  try {
    // A board with firmware 0.6.0 or newer takes web requests over the cable, so Download does what it does over WiFi.
    // An older one only knows the older USB lines, which carry the program alone.
    if (usb && !(await usbHasHttp())) return await pushProgramUsb(usbPort);
    if (mode === 'live') return await doPush(true);
    try {
      if (await pushProgram(false)) toast(`Downloaded ${compileResult.bytes.length} bytes to ${usb ? 'the board on USB' : 'the device'}${copyNote ? '.' + copyNote : ''}`);
    } catch { fail(noAnswer(), null, 'board'); explainReset(curHost()); }
  } finally { busyHide(); }
  checkDevice();
}

// ---------- Download over USB does whatever is missing ----------
// In order: espLadder itself on a blank board, the WiFi login when the board definition lists WiFi, the library firmware,
// and then (back in downloadNow) the program. Each step asks first. Declining one stops the Download with a Console line
// that carries the fix. Resolves the port to send the program through (a fresh one when the board restarted), or null.
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
const wifiAskedFor = new Set();   // ports already asked about WiFi in this session ("USB only" is an answer)
async function usbPort_() { try { return await pickUsbPort(helper, topRoute()); } catch { return null; } }
// Waits with no time limit for the board to answer on USB (it may take a RESET or a replug, and the port may get a new
// name). The waiting box has a Cancel button. Resolves { port, info }, or { cancelled: true }.
async function waitUsbInfo(match, say) {
  const t0 = Date.now(), st = { cancelled: false };
  for (let i = 0; !st.cancelled; i++) {
    busyShow(waitText(say, Date.now() - t0));
    busyCancel(busyEl, () => { st.cancelled = true; });
    await nap(i ? 2000 : 1500, st);
    if (st.cancelled) break;
    busyShow(waitText(say, Date.now() - t0));
    busyCancel(busyEl, () => { st.cancelled = true; });
    const port = (await usbPort_()) || await portBack();
    if (!port) continue;
    const r = await usbInfo(port, 3000);
    if (r.ok && match(r.info)) return { port, info: r.info };
  }
  return { cancelled: true };
}
// The board's port when it came back under another name (after a replug): the only board plugged in.
async function portBack() {
  try { const p = portAfterReplug(await helperPorts(), topRoute()); return p ? await pickUsbPort(helper, p) : null; } catch { return null; }
}
// Upload over USB. A board that never entered upload mode gets the BOOT steps and is tried again (editor/js/boothelp.js).
// Resolves the exit code, or BOOT_CANCELLED.
async function uploadUsb(route) {
  const r = await uploadWithBoot({
    boardId: board().id, route, ports: helperPorts, ask: async (o) => { if (busyEl) busyEl.style.visibility = 'hidden'; try { return await bootDialog(document, o); } finally { if (busyEl) busyEl.style.visibility = ''; } },
    upload: (port, onText) => helperRun('upload', board().pioEnv, port, (s) => { logFw(s); onText(s); }),
  });
  return r.code;
}
// Builds espLadder for the picked board (with this project's libraries) and uploads it over USB.
async function usbInstallFirmware(why) {
  helper = helper || await helperEnv();
  if (!helper || !helper.pio) { fail('Installing espLadder needs the local helper with PlatformIO (node helper/serve.js).', null, 'download'); return null; }
  let glue = null; try { glue = generateGlue(project); } catch { glue = null; }
  fwLog = '';
  busyShow(`Building espLadder for ${board().name}. The first download takes a little longer.`);
  try {
    await bgFinishFirst();
    busyShow(`Building espLadder for ${board().name}. The first download takes a little longer.`);
    if (glue) await libApply(glue);
    logFw(`${why}\\n`);
    const code = await uploadUsb(topRoute());
    if (code === BOOT_CANCELLED) { busyHide(); cons('warn', 'Download stopped: the board was not in upload mode.'); return null; }
    if (code !== 0) { busyHide(); fail(`The firmware build or upload failed (exit ${code}). The reason is in the Firmware log.`, { label: 'Open the Firmware log', run: () => openSection('Firmware (build and flash)') }, 'download'); return null; }
    const need = (glue && glue.hashes) || {};
    const back = await waitUsbInfo((i) => Object.keys(need).every((id) => String(i.libs?.[id]) === String(need[id])), 'Waiting for the board to start espLadder');
    busyHide();
    if (back.cancelled) { cons('warn', 'Download stopped: you cancelled the wait for the board.'); return null; }
    cons('info', `espLadder ${back.info.fw} is on the board.`);
    setDevState(back.info);
    return back;
  } catch (e) { busyHide(); fail('Installing the firmware failed: ' + e.message, null, 'download'); return null; }
}
function askWifiUsb() {
  return new Promise((resolve) => {
    const m = $('#fwModal'), nt = project.net || {};
    m.innerHTML = `<div class="dlbox"><h3>Put ${esc(board().name)} on your WiFi?</h3>
      <p class="muted small">The board has no WiFi login yet. Type it here and it goes over the USB cable, then the board restarts and joins. With WiFi you can download, watch the program and run or stop it without the cable. You can also keep using USB only.</p>
      <div class="fg"><label for="wuSsid">WiFi name (SSID)</label><input id="wuSsid" value="${esc(nt.wssid || '')}" spellcheck="false" autocomplete="off">
        <label for="wuPass">Password</label><input id="wuPass" type="password" autocomplete="new-password"></div>
      <p id="wuErr" class="small" style="color:var(--bad)"></p>
      <div class="row"><button class="primary" id="wuSend">Send over USB</button><button id="wuSkip">USB only for now</button></div></div>`;
    m.classList.remove('hidden');
    const done = (v) => { m.classList.add('hidden'); m.innerHTML = ''; resolve(v); };
    $('#wuSkip').onclick = () => done(null);
    $('#wuSend').onclick = () => {
      const ssid = $('#wuSsid').value.trim(), pass = $('#wuPass').value;
      if (!ssid) { $('#wuErr').textContent = 'Type the WiFi name, or choose USB only for now.'; return; }
      done({ ssid, pass });
    };
    $('#wuSsid').focus();
  });
}
async function usbPrepare(port) {
  const b = board();
  busyShow('Asking the board on USB');
  let r = await usbInfo(port);
  busyHide();
  if (!r.ok && !r.silent) { fail(r.text, null, 'download'); return null; }
  // 1. nothing espLadder answers: a blank board, other firmware, or espLadder too old to answer
  if (!r.ok) {
    const msg = `No espLadder firmware answered on ${topRoute() || 'the USB port'}. It is a blank board, runs something else, or has espLadder older than ${USB_INFO_FW}.`;
    const yes = await askDialog({ title: 'Install espLadder on this board?', wide: true, ok: 'Install it', text: `${msg}\n\nDownload can build espLadder for ${b.name} and upload it over USB now, with this project's libraries. Whatever the board runs now is replaced. The first download takes a little longer.` });
    if (!yes) { fail(msg, { label: 'Install it', run: () => download() }, 'download'); return null; }
    const back = await usbInstallFirmware(`Installing espLadder on ${b.name} over USB...`);
    if (!back) return null;
    port = back.port; r = { ok: true, info: back.info };
  }
  let info = r.info;
  setDevState(info);
  // 1b. analog and pulse tags need firmware that has them
  if (needsNewFw() && verNum(info.fw) < verNum(neededFw())) {
    const msg = `This program needs espLadder ${neededFw()} or newer, and the board runs ${info.fw}.`;
    const yes = await askDialog({ title: 'Update espLadder on this board?', wide: true, ok: 'Update it', text: `${msg}\n\nDownload can build espLadder ${neededFw()} for ${b.name} and upload it over USB now, with this project's libraries. The program on the board is kept.` });
    if (!yes) { fail(msg, { label: 'Update it', run: () => download() }, 'download'); return null; }
    const back = await usbInstallFirmware(`Updating espLadder on ${b.name} over USB...`);
    if (!back) return null;
    port = back.port; info = back.info;
  }
  if (info.board && info.board !== b.id) cons('warn', `The board on USB was built as "${info.board}", and this project uses "${b.id}". If the pins differ, install espLadder for this board (Controller Properties, Firmware, Build and upload).`);
  // 2. the WiFi login, only when the board definition lists WiFi
  const key = topRoute() || 'auto';
  if (hasWifi(b) && !info.wifiset && !wifiAskedFor.has(key)) {
    wifiAskedFor.add(key);
    const w = await askWifiUsb();
    if (w) {
      busyShow('Sending the WiFi login over USB');
      const sr = await sendWifiOverUsb(w.ssid, w.pass, (t) => busyShow(t), 20000, helper, topRoute());
      busyHide();
      if (!sr.ok) fail(`WiFi details not sent: ${sr.text}`, { label: 'Send WiFi over USB', run: () => openSection('Network') }, 'download');
      else {
        project.net = { ...(project.net || {}), wssid: w.ssid }; persist();
        cons('info', `WiFi login sent. The board restarts and joins ${w.ssid}; its address shows in the list beside Download once it is found.`);
        await sleepMs(1500);
        port = (await usbPort_()) || port;
      }
    } else cons('warn', 'WiFi details not sent: the board is used over USB only for now.', false, { label: 'Send WiFi over USB', run: () => openSection('Network') });
  }
  // 3. library code the board does not have
  let glue = null; try { glue = generateGlue(project); } catch { glue = null; }
  const need = (glue && glue.hashes) || {};
  const bad = ((glue && glue.ids) || []).filter((id) => String(info.libs?.[id]) !== String(need[id]));
  if (bad.length) {
    if (!(await confirmLibFirmware(bad, glue, topRoute()))) { fail('This board is missing library firmware, so the program was not sent.', { label: 'Build and upload', run: () => download() }, 'download'); return null; }
    const back = await usbInstallFirmware('Building the library firmware and uploading it over USB...');
    if (!back) return null;
    port = back.port;
  }
  return port;
}

// On entering Online mode: if the device runs what the editor has compiled, the layout is known and edits can be bumpless.
async function syncDeviceState() {
  deviceSig = null; devicePushedCrc = null; boardPresets = null; presetHold = false; seenPresets = JSON.stringify([...presetValues(project)]); pushState = ''; deviceMap = null;
  readDeviceForces();
  try {
    const i = await dev.getInfo(curHost());
    if (compileResult.ok && i.hasProgram && i.crc === progCrc()) { deviceSig = slotLayout(project); devicePushedCrc = i.crc; boardPresets = presetValues(project); }
    else if (compileResult.ok && i.hasProgram) pushState = 'layout';
  } catch { /* offline, the pill shows it */ }
  updatePill();
}

// Send to device: the only MQTT button now. Reading is automatic (loadMqttOnOpen, and mqttWatch while not connected).
async function mqttAct() {
  let warn = '';
  const show = (m) => { mq.msg = m; const el = $('#mqStatus'); if (el) el.textContent = m; };
  try {
    const v = (id) => $(id).value.replace(/[\r\n]/g, '').trim();
    let text = `enabled=${$('#mqEn').checked ? 1 : 0}\nhost=${v('#mqHost')}\nport=${v('#mqPort') || 1883}\nuser=${v('#mqUser')}\nbase=${v('#mqBase')}\nretain=${$('#mqRet').checked ? 1 : 0}\nplain=${$('#mqPlain').checked ? 1 : 0}\nannounce=${$('#mqAnn').checked ? 1 : 0}\natopic=${v('#mqATopic')}\naretain=${$('#mqARet').checked ? 1 : 0}\ninterval=${v('#mqInt') || 0}\n`;
    if ($('#mqPass').value) text += `pass=${$('#mqPass').value.replace(/[\r\n]/g, '')}\n`;
    const sp = { on: $('#mqSp').checked, group: v('#mqSpGroup'), node: v('#mqSpNode'), device: v('#mqSpDev'), ntp: v('#mqSpNtp') };
    const spBad = spCheck(sp);
    if (spBad.length) return show(spBad.join(' '));
    text += spText(sp);
    if (!$('#mqPlain').checked && !sp.on) warn += ' Warning: simple topics and Sparkplug B are both off, so no tag values are sent.';
    const sb = strayBraces(v('#mqATopic')), bb = strayBraces(v('#mqBase'), false);
    if (sb.length) warn += ` Warning: the Tag announce topic has ${sb.join(' ')}, only {base}, {name} and {client} are understood in a topic.`;
    if (bb.length) warn += ` Warning: the Base topic has ${bb.join(' ')}, only {name} and {client} are understood there ({base} would loop).`;
    const sbi = [['Group id', sp.group], ['Edge node id', sp.node], ['Device id', sp.device]].filter(([, t]) => strayBraces(t).length).map(([n, t]) => `${n} has ${strayBraces(t).join(' ')}`);
    if (sbi.length) warn += ` Warning: ${sbi.join(', ')}; only {base}, {name} and {client} are understood in a Sparkplug B id.`;
    mq.cfg = await dev.setMqtt(curHost(), text);
    if (mq.cfg.ok === false) { mq.cfg = null; return show('The device rejected the settings (check lengths and characters).'); }
    // A board with older firmware ignores settings it does not know and sends back a list without them. Say so, and keep what was typed in the
    // card (otherwise the card redraws without Sparkplug B and the typed ids, and it looks as if the settings were lost).
    { const miss = [];
      if (sp.on && mq.cfg.sp === undefined) { miss.push('Sparkplug B'); Object.assign(mq.cfg, { sp: true, spgroup: sp.group, spnode: sp.node, spdevice: sp.device, spntp: sp.ntp }); }
      if (!$('#mqPlain').checked && mq.cfg.plain === undefined) { miss.push('the simple topics switch'); mq.cfg.plain = false; }
      if (miss.length) warn += ` Warning: the board accepted the other settings, but its firmware has no ${miss.join(' or ')} yet, so that part was NOT saved on the board. Update the firmware (Properties > Firmware, Build and upload) and send again.`; }
    const tpl = $('#mqTpl').value.replace(/\r/g, '');
    if (tpl !== (mq.tpl || '')) {
      const r = await dev.setMqttTpl(curHost(), tpl);
      if (r.ok === false) return show('The template was not saved: ' + (r.err || 'rejected') + '.');
      mq.tpl = tpl;
    }
    await sendMqttMap();
    const c = mq.cfg;
    mq.msg = `${mqttConnStatus(c)} Base topic ${c.base}, client ${c.clientId}, ${c.tags} tag${c.tags === 1 ? '' : 's'} mapped.${warn}${spStatus(c)}`;
    renderDevice();
    mqttWatch(!c.connected);
  } catch { show(`${onUsb() ? 'The board on USB is not answering' : 'Could not reach ' + project.deviceHost}, or its firmware has no MQTT. Build and upload the firmware from the Firmware section of this window.`); }
}

// ---------- export ----------
function saveBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
const slugName = () => (project.name || 'ladder').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'ladder';

async function buildBin(bytes, map, glue) {
  if (!helper.pio) { fail('Building a .bin needs PlatformIO (the helper did not find it)', null, 'build'); return null; }
  const env = board().pioEnv;
  fwLog = ''; cons('info', `Building firmware.bin for ${env} with the program embedded (see the Firmware log)...`);
  logFw(`Building ${env} with the program embedded...\n`);
  await libApply(glue);  // installs the library glue and package list for this build
  let apText = '';
  if (project.net && project.net.bake) {
    const bad = checkNet(project.net);
    if (bad.length) { fail('Network settings: ' + bad[0], null, 'build'); return null; }
    apText = netText(project.net);
  }
  const code = await exportBin(env, { 'src/embedded_program.h': embedHeader(bytes, map, project.name, apText) }, logFw);
  if (code !== 0) { fail(`Firmware build failed (exit ${code}). See the Firmware log in Controller Properties.`, null, 'build'); return null; }
  return { blob: await exportBinFile(env), env };
}

async function otaSend(blob) {
  const host = project.deviceHost, pw = $('#otaPw')?.value || '';
  cons('info', `Uploading ${blob.size} bytes to ${host}...`);
  devInfoText = 'Uploading firmware...'; { const el = $('#devinfo'); if (el) el.textContent = devInfoText; }
  try {
    await dev.sendFirmware(host, blob, pw);
    cons('info', 'Firmware accepted. The board is restarting; it will be back in a few seconds.');
    toast('Firmware sent, board restarting');
  } catch (e) { fail('OTA upload failed: ' + e.message, null, 'build'); }
}

async function otaAct(a) {
  consClear('build');
  const host = curHost();
  if (a === 'otapass') {
    try {
      const r = await dev.setOtaPass(host, $('#otaPw').value, $('#otaNew').value);
      toast(r.ok ? (r.otaPass ? 'OTA password set' : 'OTA password cleared') : 'Rejected: ' + (r.err || ''));
      if (r.ok) $('#otaPw').value = $('#otaNew').value;
    } catch { fail(onUsb() ? 'The board on USB is not answering.' : 'Could not reach the device to set the password', null, 'build'); }
    return;
  }
  if (a === 'otabuild') {
    if (onUsb()) return fw('upload');   // the board picked is on USB: the firmware goes in over the cable, never over WiFi
    if (!compileResult.ok) return consoleErrors(compileResult.errors, 'Upload stopped: the program has errors');
    helper = helper || await helperEnv();
    if (!helper) return fail('Build needs the local helper (node helper/serve.js)', null, 'build');
    let glue;
    try { glue = generateGlue(project); } catch (e) { return fail('Library glue: ' + e.message, null, 'build'); }
    busyShow('Building the firmware (this can take a minute or two)');
    try {
      const r = await buildBin(compileResult.bytes, buildMqttMap(project).text, glue);
      if (r) { busyShow('Sending the firmware over WiFi'); await otaSend(r.blob); }
    } catch (e) { fail('Build failed: ' + e.message, null, 'build'); }
    finally { busyHide(); }
  }
}

async function runExport() {
  consClear('build');
  if (!compileResult.ok) return consoleErrors(compileResult.errors, 'Export stopped: the program has errors');
  helper = helper || await helperEnv();
  if (!helper) return fail('Export needs the local helper (node helper/serve.js)', null, 'build');
  let glue;
  try { glue = generateGlue(project); } catch (e) { return fail('Library glue: ' + e.message, null, 'build'); }
  try {
    const r = await buildBin(compileResult.bytes, buildMqttMap(project).text, glue);
    if (!r) return;
    const binName = `${slugName()}-${r.env}.bin`;
    if (window.showSaveFilePicker) {
      try {
        const h = await window.showSaveFilePicker({ suggestedName: binName, types: [{ description: 'Firmware binary', accept: { 'application/octet-stream': ['.bin'] } }] });
        const w = await h.createWritable(); await w.write(r.blob); await w.close();
        cons('info', `Saved ${h.name} (${r.blob.size} bytes). Send it with an OTA tool, esptool or a web flasher, or use the WiFi update card to send it to your board.`);
      } catch (e) { if (e.name !== 'AbortError') fail('Could not save: ' + e.message, null, 'build'); }
    } else {
      saveBlob(r.blob, binName);
      cons('info', `Saved ${binName} (${r.blob.size} bytes). Send it with an OTA tool, esptool or a web flasher, or use the WiFi update card to send it to your board.`);
    }
  } catch (e) { fail('Export failed: ' + e.message, null, 'build'); }
}

function readNetFields() {
  const g = (id) => ($(id) ? $(id).value : '');
  if (!$('#apMode')) return null;
  const o = project.net || {};
  const t = (id, k) => ($(id) ? g(id).trim() : (o[k] || ''));
  project.net = { mode: +g('#apMode') || 0, ssid: g('#apSsid').trim(), pass: g('#apPass'), ip: g('#apIp').trim(), host: t('#wnHost', 'host').toLowerCase(), bake: !!$('#apBake')?.checked,
    wssid: t('#wifiSsid', 'wssid'), wpass: $('#wifiPass') ? g('#wifiPass') : (o.wpass || ''),
    fixed: $('#wnFixed') ? $('#wnFixed').checked : !!o.fixed, fip: t('#wnIp', 'fip'), fgw: t('#wnGw', 'fgw'), fmask: t('#wnMask', 'fmask'), fdns: t('#wnDns', 'fdns'),
    passKept: o.passKept, wpassFor: o.wpassFor };
  persist();
  return project.net;
}
function netReach() {
  const el = $('#apReach'); if (!el) return;
  const nt = project.net || {};
  el.textContent = `Open http://${nt.ip || '192.168.4.1'} or http://${nt.host || 'espladder-xxxxxx'}.local on the phone once it has joined the network.`;
  const w = $('#wnReach');
  if (w) w.textContent = `Open ${nt.fixed && nt.fip ? `http://${nt.fip} or ` : ''}http://${nt.host || 'espladder-xxxxxx'}.local from a device on the same WiFi.`;
}
async function apAct(a) {
  const say = (m) => { const st = $('#netStatus'); if (st) st.textContent = m; };
  const host = curHost();
  if (a === 'netread') {
    try {
      const r = await dev.getAp(host);
      project.net = { ...(project.net || {}), mode: r.mode, ssid: r.ssid || '', ip: r.ip || '', host: r.host || '',
        fixed: !!r.fixed, fip: r.fip || '', fgw: r.fgw || '', fmask: r.fmask || '', fdns: r.fdns || '' };
      persist(); renderDevice();
      // the board never gives a password back, so say which ones it is keeping
      const st = $('#netStatus');
      if (st) st.textContent = `Read from the board.${r.joined ? ` It is on your WiFi at ${r.activeIp}.` : ' It is not on a WiFi right now.'}`
        + ` Its hotspot is ${r.ssid || r.defaultSsid}, ${r.hasPass ? 'with a password of its own (not shown).' : 'with the default password.'}`
        + ' Passwords are never read back: leave a password box empty to keep the one the board has.';
    } catch { say('Could not read this from the board. Older firmware has no network settings, update it first.'); }
    return;
  }
  const nt = readNetFields();
  if (a === 'netusb') {   // only the WiFi login goes over the cable, so the hotspot and address boxes are not checked
    // The USB line always replaces the stored password, so an empty box would turn the board's WiFi into an open network.
    // (The network Send treats the same state as "keep what the board has"; here there is nothing to keep it with.)
    if (!nt.wpass && nt.wpassFor && nt.wpassFor === nt.wssid) return say('Type the WiFi password again. Over USB it replaces the one on the board, and the project copy from the board does not hold it.');
    const rt = topRoute();
    if (!helper) helper = await helperEnv();
    const r = await sendWifiOverUsb(nt.wssid, nt.wpass, say, 20000, helper, rt.startsWith('wifi:') || rt.startsWith('aota:') ? '' : rt);
    if (r.ok) { say('Sent over USB. The board is restarting and will join that WiFi. Its address shows on its screen; once it is on the network, pick it in the list next to Download.'); toast('WiFi sent over USB'); }
    else say('Not sent: ' + r.text);
    return;
  }
  const bad = checkNet(nt);
  if (bad.length) return say(bad[0]);
  try {
    // One Send for the whole card: hotspot keys, address keys, then the router login.
    // netText and addrText both carry host, with the same value, and the firmware takes the last one.
    await dev.setAp(host, netText(nt) + addrText(nt) + wifiText(nt));
    say('Sent. The board is restarting'
      + (+nt.mode === 1 ? ' and will only make its hotspot. Join it to reach the board again.'
        : nt.fixed ? ` and will use ${nt.fip}. If it cannot join, it makes its hotspot instead.` : '.'));
    toast('Network settings sent');
  } catch (e) { say('Not sent: ' + (e && e.message ? e.message : 'could not reach the board')); }
}

async function restartController() {
  const who = onUsb() ? '' : boardLabel(project.deviceHost);
  if (!(await askConfirm('Restart the board', `Restart ${hostName()}${who ? ` (${who})` : ''}? Its outputs will drop while it restarts.`, 'Restart', true))) return;
  try {
    await dev.restart(curHost());
    cons('info', `Restart sent to ${hostName()}. It will be back in a few seconds.`);
    devInfoText = 'Restarting...';
    const el = $('#devinfo'); if (el) el.textContent = devInfoText;
    setTimeout(checkDevice, 6000);
  } catch {
    cons('error', onUsb() ? 'The board on USB is not answering.' : `Could not reach ${project.deviceHost}.`, false, null, 'board');
  }
}
async function onDeviceClick(e) {
  const t = e.target.closest('[data-act]');
  if (!t) return;
  const host = $('#devHost');
  if (host) { project.deviceHost = host.value.trim() || 'espladder.local'; persist(); }
  const a = t.dataset.act;
  if (a === 'devinfo') checkDevice();
  else if (a === 'edput' || a === 'edrm') editorAct(a === 'edput' ? 'put' : 'rm');
  else if (a === 'devrestart') restartController();
  else if (a === 'download') download();
  else if (a === 'devrun' || a === 'devstop') {
    try { await dev.setRun(curHost(), a === 'devrun'); toast(a === 'devrun' ? 'Running' : 'Stopped'); } catch { toast(onUsb() ? 'The board on USB is not answering' : 'Could not reach the device'); }
    checkDevice();
  } else if (a === 'wifi') {
    try { await dev.setWifi(curHost(), $('#wifiSsid').value, $('#wifiPass').value); toast('Sent. The board is restarting.'); } catch { toast(onUsb() ? 'The board on USB is not answering' : 'Could not reach the device'); }
  } else if (a === 'mqhelp') {
    // one menu instead of three About buttons scattered through the card's sub-sections
    menuUnder(t, [
      { label: 'About topics and {base}', fn: () => openHelp('mqtt-topics') },
      { label: 'About the tag list', fn: () => openHelp('ann-what') },
      { label: 'About Sparkplug B', fn: () => openHelp('sp-what') },
      { sep: true },
      { label: 'Instructions for your AI...', fn: () => openSkillPopup('espladder-mqtt-template', mqttSkillExtra()) },
    ]);
  } else if (a === 'sphelp') openHelp('sp-what');
  else if (a === 'annhelp') openHelp('ann-what');
  else if (a === 'topichelp') openHelp('mqtt-topics');
  else if (a === 'mqtplai') openSkillPopup('espladder-mqtt-template', mqttSkillExtra());
  else if (a === 'mqtplex') { const t = $('#mqTpl'); if (t) t.value = MQ_TPL_EXAMPLE; }
  else if (a === 'mqttsend') await mqttAct();
  else if (a === 'netread' || a === 'netsend' || a === 'netusb') await apAct(a);
  else if (a === 'expbin') await runExport();
  else if (a === 'otabuild' || a === 'otapass') await otaAct(a);
  else if (a === 'fwbuild') fw('build');
  else if (a === 'fwupload') fw('upload');
}

// ---------- libraries tab ----------

const renameLibInstance = (from, to) => {
  const walk = (els) => els.forEach((e) => { if (e.t === 'LIB' && e.lib === from) e.lib = to; if (Array.isArray(e.legs)) e.legs.forEach(walk); if (Array.isArray(e.elements)) walk(e.elements); });
  project.programs.forEach((pg) => pg.rungs.forEach((r) => walk(r.elements)));
};

// Where the helper keeps library source files. An installed espLadder holds the firmware project in the user's
// data folder, so this is a different path on every machine and the app is the only thing that knows it.
function libDir() {
  if (!helper) return '';
  if (helper.libdir) return helper.libdir;
  if (!helper.firmware) return '';
  return helper.firmware + (helper.firmware.includes('\\') ? '\\lib' : '/lib');
}

// A manifest can bring the library's own C++ with it. Write it as soon as the manifest is added, so a bad file
// is reported while the user is still looking at the manifest instead of at the first build.
async function installLibFiles(man) {
  const files = man.files || {};
  if (!Object.keys(files).length) return;
  const where = libDir();
  if (!helper || !where) {
    cons('warn', `${libFilesSummary(files)}: the files travel in the project and are written into the firmware lib folder the first time you build with the local app.`);
    return;
  }
  if (!(helper.ver >= 7)) {
    cons('warn', `${libFilesSummary(files)}: the running helper is older than this editor and cannot write library files. Close it and start node helper/serve.js again, then paste the library definition once more.`);
    toast('Restart the helper to install this library');
    return;
  }
  const list = Object.keys(files).sort().map((f) => '  ' + f).join('\n');
  // Everything already on disk and ours: nothing to ask. The glue still needs writing, which is quiet.
  const pre = helper.ver >= 13 ? await libPreview(files) : null;
  const nothingToWrite = !!pre && !pre.write && !pre.remove && !(pre.conflicts || []).length;
  if (!nothingToWrite && !(await askDialog({ title: 'Write the library files', text: `This library definition brings ${libFilesSummary(files)}.\n\nThey will be written into:\n${where}\n\n${list}\n\nWrite them now?`, ok: 'Write them', wide: true }))) {
    cons('warn', 'The library source files were not written. They stay in the project and the next firmware build writes them.');
    return;
  }
  let glue;
  try { glue = generateGlue(project); } catch (e) { return fail('Library files: ' + e.message, null, 'library'); }
  const done = (r) => {
    consClear('library'); consSettle();
    const bits = [`${r.wrote} written`];
    if (r.unchanged) bits.push(`${r.unchanged} already up to date`);
    if (r.removed) bits.push(`${r.removed} removed`);
    cons('info', `Library source files in ${where}: ${bits.join(', ')}.`);
    if (r.wrote) toast(`${r.wrote} library file${r.wrote === 1 ? '' : 's'} written into the firmware folder`);
  };
  try { done(await libApply(glue)); } catch (e) {
    if (!e.conflicts) return fail('Library files: ' + e.message, null, 'library');
    if (!(await askDialog({ title: 'A folder is already there', text: `${e.conflicts.join(', ')} already exists in\n${where}\nand espLadder did not put it there.\n\nOverwrite the files this library definition brings? Nothing else in that folder is touched, and there is no undo.`, ok: 'Overwrite', danger: true, wide: true }))) {
      cons('warn', `Left ${e.conflicts.join(', ')} alone. The library will not build until the folder is removed or the library definition uses another name.`);
      return;
    }
    try { done(await libApply(glue, true)); } catch (e2) { fail('Library files: ' + e2.message, null, 'library'); }
  }
}

function renderLibs() {
  libUpdatesRefresh();
  const inst = project.libs || [];
  const rows = inst.map((l, i) => {
    const man = getManifest(project, l.id);
    const nset = man ? (man.settings || []).length : 0;
    const need = l.needBy && l.needBy === board().id ? '<span class="regtag" title="The board definition asks for this library">needed by this board</span>' : '';
    const up = man && libUpdate(man);
    const upd = up ? ` <button class="mini upmark" data-lact="update" data-i="${i}" title="Version ${esc(up.version)} is ${up.source === 'saved' ? 'saved on this computer' : 'in the shared libraries'}. Click to see what changed.">Update to ${esc(up.version)}</button>` : '';
    return `<tr><td><input data-iname="${i}" value="${esc(l.name)}" style="width:110px"></td><td>${esc(man ? manName(man) : l.id + ' (no library definition)')}${man && man.version ? ` <span class="muted small">${esc(man.version)}</span>` : ''}${need}${upd}</td><td class="small">${nset ? `${nset} setting${nset === 1 ? '' : 's'}` : '<span class="muted">none</span>'}</td>
      <td class="small">${!man ? '' : hasPins(man) ? `${channelCount(man)} pins` : `${(man.functions || []).length} functions`}</td><td class="c"><button class="mini rowmenu" data-lact="rowmenu" data-i="${i}" title="What you can do with this library">⋯</button></td></tr>`;
  }).join('');
  $('#tab-libs').innerHTML = `
    <div class="card"><h3>Libraries in this project</h3>
      <p class="muted small">Each library gets a name. To add a new Arduino or PlatformIO library, ask your AI to write a library definition with the espladder-library-manifest skill, then use Paste a library definition. Its functions appear under Library in the insert bar. Settings are sent with the program, no firmware change needed for those. A new library (or new functions) needs one firmware build: Download notices when the board does not have it yet and offers to build and upload it for you.</p>
      ${inst.length ? `<table class="libtab"><tr><th>Name</th><th>Library</th><th>Settings</th><th></th><th></th></tr>${rows}</table>` : '<p class="muted">No libraries added yet.</p>'}
      <div class="row"><button class="primary" data-lact="addlib">+ Add library...</button></div>
      <div id="manbox" class="hidden"><p class="muted small">Paste a library definition your AI wrote. It describes the library's settings and the instructions it adds to the insert bar.</p>
        <textarea id="manText" spellcheck="false" style="width:100%;height:160px;font:12px ui-monospace,Consolas,monospace"></textarea>
        <div id="manErr" class="manerr hidden"></div>
        <div class="row"><button class="primary" data-lact="manok">Add from this library definition</button><button data-lact="manskill" title="Get the instructions your AI needs to write a library definition">Need the skill?</button><button data-lact="manclose">Close</button></div></div></div>`;
}

async function libEnvOk() {
  helper = helper || await helperEnv();
  if (!helper) { toast('Local helper not detected'); return false; }
  return true;
}
const pioEnv = () => board().pioEnv;

// Adds a library from a manifest object (a paste, or one from the shared registry): checked, then the add form (name and
// settings, pins first) unless a board asked for it, then added to the project. Resolves null when the form was cancelled.
async function addManifest(m, settings, opt = {}) {
  const bad = checkManifest(m);
  if (bad.length) { const e = new Error(bad.slice(0, 6).join('; ') + (bad.length > 6 ? `; and ${bad.length - 6} more` : '')); e.errors = bad; throw e; }
  m.settings = m.settings || []; m.include = m.include || []; m.deps = m.deps || []; m.functions = m.functions || [];
  // A library the board is still waiting for, added by hand: it gets the settings, pin numbers and names from the board definition.
  const b = board(), req = opt.needBy ? null : unmetRequires(project, b).find((x) => x.id === m.id);
  if (req) {
    settings = { ...(settings || {}), ...requiredSettings(m, req, b) };
    opt = { ...opt, needBy: b.id, quiet: true, pins: req.pins };
    toast(`Added ${m.name || m.id} with the settings and pins from ${b.name}.`);
  }
  if (!opt.needBy && (m.settings.length || hasPins(m))) {
    const f = await libAddForm(m, newLibInstance(project, m).name);
    if (!f) return null;
    settings = { ...(settings || {}), ...f.settings }; opt = { ...opt, name: f.name, pins: f.pins };
  }
  addInstance(m, settings, opt);
  consClear('library'); consSettle();
  keepOnThisComputer(m);
  return m;
}
// The add form: the instance name and each setting with its default. A pin uses the same picker as a tag pin (GPIO of the
// board only, with what uses each pin); a pin may be left empty, and Download then stops until it is set.
function libAddForm(man, name) {
  return new Promise((resolve) => {
    const m = $('#askModal');
    const sets = man.settings || [];
    const field = (st, i) => {
      const lab = `<label for="lfS${i}">${esc(st.label || st.name)}</label>`;
      if (st.type === 'pin') return `${lab}<select id="lfS${i}" data-lf="${esc(st.name)}">${libPinOptions(libPinDefault(st), '', st)}</select>`;
      if (st.type === 'bool') return `${lab}<div class="inl"><input type="checkbox" id="lfS${i}" data-lf="${esc(st.name)}" ${+st.default ? 'checked' : ''}></div>`;
      return `${lab}<input type="number" id="lfS${i}" data-lf="${esc(st.name)}" value="${esc(st.default ?? 0)}">`;
    };
    const pins = sets.filter((st) => st.type === 'pin').length;
    const nch = hasPins(man) ? channelCount(man) : 0;
    const first = nch ? suggestFirst(project, board(), nch) : null;
    m.setAttribute('aria-label', `Add ${manName(man)}`);
    m.innerHTML = `<div class="dlbox" style="max-width:560px;width:92vw"><h3>Add ${esc(manName(man))}</h3>
      <p class="muted small">${pins ? `Pick the pin${pins === 1 ? '' : 's'} it is wired to. ` : ''}These can be changed later on the library page.</p>
      <div class="fg tpform"><label for="lfName">Name</label><input id="lfName" value="${esc(name)}" spellcheck="false" autocomplete="off">
        ${[...sets.map((st, i) => ({ st, i })).filter((x) => x.st.type === 'pin'), ...sets.map((st, i) => ({ st, i })).filter((x) => x.st.type !== 'pin')].map((x) => field(x.st, x.i)).join('')}
        ${nch ? `<label for="lfFirst">First pin number</label><input id="lfFirst" type="number" min="100" max="9999" value="${first ?? ''}" title="${nch} pins are numbered from here. Each can be renumbered or named later.">` : ''}</div>
      <p id="lfErr" class="small" style="color:var(--bad)"></p>
      <div class="row"><button class="primary" id="lfOk">Add</button><button id="lfNo">Cancel</button></div></div>`;
    m.classList.remove('hidden');
    let done = false;
    const finish = (v) => { if (done) return; done = true; window.removeEventListener('keydown', key, true); m.classList.add('hidden'); m.innerHTML = ''; m.onmousedown = null; resolve(v); };
    const ok = () => {
      const nm = $('#lfName').value.trim();
      if (!/^[A-Za-z_]\w*$/.test(nm) || (project.libs || []).some((l) => l.name === nm)) { $('#lfErr').textContent = 'Use a unique name with letters, digits and underscores.'; return; }
      const out = {};
      for (const st of sets) {
        const el = m.querySelector(`[data-lf="${CSS.escape(st.name)}"]`); if (!el) continue;
        if (st.type === 'pin') out[st.name] = el.value === '' ? null : +el.value;
        else if (st.type === 'bool') out[st.name] = el.checked ? 1 : 0;
        else out[st.name] = Number.isFinite(+el.value) ? +el.value : 0;
      }
      let pinList;
      if (nch) {
        const r = fillPins(project, board(), { pins: [] }, man, $('#lfFirst').value);
        if (r.error) { $('#lfErr').textContent = r.error; return; }
        pinList = r.pins;
      }
      finish({ name: nm, settings: out, pins: pinList });
    };
    const key = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); finish(null); }
      else if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); e.stopImmediatePropagation(); ok(); }
    };
    window.addEventListener('keydown', key, true);
    m.onmousedown = (e) => { if (e.target === m) finish(null); };
    $('#lfOk').onclick = ok; $('#lfNo').onclick = () => finish(null);
    (m.querySelector('select[data-lf]') || $('#lfName')).focus();
  });
}
// Every library added to a project is also saved on this computer (helper/libstore.mjs), so it can be added to another project
// later without pasting it again. Best effort: without the helper there is no place to keep it, and a failure only gets a note.
async function keepOnThisComputer(man) {
  try {
    helper = helper || await helperEnv();
    if (!helper || !(helper.ver >= 12)) return;
    await libStoreSave(man);
    consClear('library');
  } catch (err) { cons('error', `Could not keep ${man.name} on this computer for next time: ${err.message}`, false, null, 'library'); }
}
// Adds a library kept on this computer, with the same custom code warning as one from the shared registry.
async function addSavedLibrary(id) {
  try {
    const r = await libStoreEntry(id);
    if (r.tier === 'source' || (r.review && r.review.length)) {
      const why = (r.review || []).slice(0, 5).map((x) => '- ' + x).join('\n');
      if (!(await askDialog({ title: `${r.data.name} includes custom code`, text: `This library carries C++ that will be built into your firmware and run on your board. It is the copy saved on this computer when it was added before.${why ? `\n\nFlagged for a closer look:\n${why}` : ''}`, ok: 'Add anyway', wide: true }))) return null;
    }
    const added = await addManifest(r.data);
    if (added) await installLibFiles(added);
    return added;
  } catch (err) { toast(`Library: ${err.message}`); return null; }
}

// ---------- libraries a board requires (boardcheck.js "requires") ----------
// When a board is picked or loaded, the libraries it asks for are added by themselves and marked "needed by this board"
// on the Libraries page. A library with custom code still asks first (the code runs on the board). A library that can't
// be found gets a popup with the reason (not at start up: ask false). Until it is added the compiler warns too. The next Download puts them on the board.
let requiresBusy = false;
async function offerRequires(b, ask = true) {
  if (requiresBusy || !b || b.none) return;
  const unmet = unmetRequires(project, b);
  if (!unmet.length) return;
  requiresBusy = true;
  try {
    let reg = null, saved = [];
    helper = helper || await helperEnv();
    if (helper && helper.ver >= 12) { try { saved = await libStoreList(); } catch { saved = []; } }
    if (helper) { try { const r = await registryList(); reg = { list: r.entries.filter((e) => e.kind === 'library'), revoked: (r.revoked || []).filter((x) => x.kind === 'library') }; } catch { reg = null; } }
    const plan = planRequires(unmet, reg, saved);
    const ready = [];
    for (const p of plan.add) {
      try { const r = p.source === 'saved' ? await libStoreEntry(p.req.id) : await registryEntry('library', p.req.id); ready.push({ ...p, man: p.source === 'registry' && r.entry && r.entry.version ? { ...r.data, version: r.entry.version } : r.data, name: r.data.name, code: r.tier === 'source' || (r.review && r.review.length), review: r.review || [] }); }
      catch { plan.missing.push({ req: p.req, why: 'it could not be fetched from the shared libraries' }); }
    }
    const added = [];
    for (const r of ready) {
      if (r.code) {
        const how = r.source === 'registry' ? 'It is signed by the registry owner and matches what was published, but read what it does before you rely on it.'
          : r.source === 'saved' ? 'It is the copy saved on this computer when it was added before. Read what it does before you rely on it.' : 'Read what it does before you rely on it.';
        const text = [`${b.name} needs the library ${r.name}. It includes custom code, which is built into your firmware and runs on your board. ${how}`, '', ...r.review.slice(0, 5).map((x) => `  - ${x}`)].join('\n');
        if (!(await askDialog({ title: `Add ${r.name}?`, text, ok: 'Add it', cancel: 'Leave it out', wide: true }))) { cons('warn', `${r.name} was left out. ${b.name} needs it; add it from Libraries when you want it.`); continue; }
      }
      try {
        const settings = requiredSettings(r.man, r.req, b);
        const m = await addManifest(r.man, settings, { needBy: b.id, quiet: true, pins: r.req.pins }); await installLibFiles(m);
        added.push(r.name);
      } catch (err) { cons('warn', `Library ${r.req.id} (needed by ${b.name}) was not added: ${err.message}`); }
    }
    if (plan.missing.length && ask) {
      const names = plan.missing.flatMap((m) => (m.req.pins || []).map((p) => p.name || p.number));
      const text = [...plan.missing.map((m) => `${b.name} needs the library ${m.req.id}, but ${m.why}.`), ...(names.length ? ['', `Until you add it, these pins do not work: ${names.join(', ')}.`] : [])].join('\n');
      askDialog({ title: plan.missing.length === 1 ? 'This board needs a library' : 'This board needs libraries', text, ok: 'Add library...', cancel: 'Later', wide: true }).then((yes) => { if (yes) { closeDevice(); tab = 'libs'; renderAll(); openAddLibrary(); } });
    }
    if (added.length) toast(`Added ${added.join(', ')}, needed by ${b.name}. The next Download puts ${added.length === 1 ? 'it' : 'them'} on the board.`);
  } finally { requiresBusy = false; }
}

// ---------- shared registry (browse.js) ----------
// A board from the registry goes where a pasted one goes: checked again here, kept on this computer and in the project.
function installSharedBoard(board) {
  const { custom: _c, ...def } = board;
  const r = checkBoard(def);
  if (r.errors.length) { toast('That board did not pass the check: ' + r.errors[0]); return false; }
  const drop = (b) => b.id !== r.board.id;
  const mine = savedBoards().filter(drop); mine.push(def);
  saveMyBoards(mine);
  snap();
  project.customBoards = (project.customBoards || []).filter(drop); project.customBoards.push(def);
  project.board = r.board.id;
  changed(); toast(`Added ${r.board.name}. Check the pin assignments in Controller Tags.`);
  offerRequires(r.board);   // not board(): this function's own parameter is called board
  return true;
}
async function installSharedLibrary(man, entry) {
  let added;
  try { added = await addManifest({ ...man, ...(entry && entry.version ? { version: entry.version } : {}), ...(entry && entry.description && !man.description ? { description: entry.description } : {}) }); } catch (err) { toast('Library: ' + err.message); return false; }
  if (!added) return false;
  await installLibFiles(added);
  return true;
}
function browseShared(kind, back) {
  openBrowse(kind, {
    m: $('#fwModal'), esc, toast, back,
    ask: (title, text, ok) => askDialog({ title, text, ok, wide: true }),
    hasHelper: () => !!helper,
    have: () => ({
      board: new Set([...savedBoards(), ...(project.customBoards || [])].map((b) => b && b.id)),
      library: new Set(Object.keys(project.manifests || {})),
    }),
    install: (k, data, entry) => (k === 'board' ? installSharedBoard(data) : installSharedLibrary(data, entry)),
  });
}

// opt.needBy: the id of the board that asked for it (shown as "needed by this board"). opt.quiet: no next-steps note.
function addInstance(man, settings, opt = {}) {
  snap();
  project.manifests = project.manifests || {};
  project.manifests[man.id] = man;
  const i = newLibInstance(project, man);
  if (opt.name) i.name = opt.name;
  if (settings) Object.assign(i.settings, settings);
  if (opt.needBy) i.needBy = opt.needBy;
  if (hasPins(man)) i.pins = (opt.pins || []).map((p) => ({ ...p }));
  project.libs.push(i);
  changed();
  if (!opt.quiet) libNextSteps(i, man);
}
// After adding a library: what happens next, in one place.
function libNextSteps(inst, man) {
  const set = (man.settings || []).length;
  askDialog({ title: `Added ${inst.name}`, ok: 'OK', cancel: '', wide: false, text: [
    set ? `- Its settings (${(man.settings || []).map((x) => x.name).join(', ')}) are on the Libraries page: click ${inst.name} in the left panel.` : '- It has no settings.',
    `- Its instructions are in the insert bar under Library > ${inst.name}, and in Insert > Library functions.`,
    '- The next Download builds it into the board\'s firmware and puts it on the board (it asks first, and takes a minute or two the first time).',
  ].join('\n') });
}

// "Add board" popup: paste a board definition written by an AI (skill espladder-board-definition).
// "Need the skill?": the instructions for the AI skills, to copy into any AI (they are part of the editor, so they always match it).
// The tags that use MQTT in this project, appended to the template instructions so the AI knows what it is describing.
// The Base topic box is only needed when something uses it: simple topics or the tag list announce topic.
// A saved value is kept while the box is hidden.
function mqBaseUnused(plain, ann) { return !plain && !ann; }
function mqHelpLine(plain, sp) {
  const a = plain ? 'A published tag goes to <code>{base}/{tag}</code> and a subscribed tag listens on <code>{base}/{tag}/set</code>.' : '';
  const b = sp ? (plain ? 'With Sparkplug B, tags also go to ' : 'Tags go out as Sparkplug B, to ') + '<code>spBv1.0/{group}/DDATA/{node}/{device}</code>, and commands arrive on the matching DCMD topic.' : '';
  return (a + ' ' + b).trim() || 'Both switches are off, so no tag values are sent.';
}
function mqHelpShow() { const t = $('#mqHelpTxt'); if (t) t.innerHTML = mqHelpLine($('#mqPlain').checked, $('#mqSp').checked); }
function mqBaseShow() { const h = mqBaseUnused($('#mqPlain')?.checked, $('#mqAnn')?.checked); const a = $('#mqBase'), b = $('#mqBaseL'); a?.classList.toggle('hidden', h); b?.classList.toggle('hidden', h); }  // the hidden class, a plain hidden attribute loses to label and input display rules
// The values the board gives {base}, {name} and {client} (only the ones known so far, the rest stay as typed).
function mqWords() { return { base: mq.cfg?.baseeff, name: project.name || 'espLadder', client: mq.cfg?.clientId }; }
function mqttSkillExtra() {
  const rows = project.tags.filter((t) => t.mqtt).map((t) => `- ${mqttTopicOf(t)}: ${t.type || 'BOOL'}, ${t.mqtt === 'both' ? 'publishes and accepts writes' : t.mqtt === 'sub' ? 'accepts writes' : 'publishes'}`);
  return `\n\n## This project (added by the editor)\nProgram name: ${project.name || 'espLadder'}\nBase topic: ${mq.cfg?.baseeff || mq.cfg?.base || '(not read from the board yet, use {base})'}\nTags that use MQTT (${rows.length}):\n${rows.join('\n') || '(none yet)'}\n`;
}
function openSkillPopup(startId, extra) {
  const m = $('#fwModal');
  const opts = SKILLS.map((s) => `<option value="${s.id}" ${s.id === startId ? 'selected' : ''}>${esc(s.title)}</option>`).join('');
  m.innerHTML = `<div class="dlbox" style="max-width:700px;width:92vw"><h3>Skills for your AI</h3>
    <p class="muted small">Each skill is a set of instructions that teaches an AI how to write something espLadder understands. Copy one into your AI's chat (or save it as a skill if your AI supports skills), then describe what you need. Skills work with any AI that can follow written instructions.</p>
    <div class="fg"><label for="skSel">Skill</label><select id="skSel">${opts}</select></div>
    <p id="skUse" class="small"></p>
    <textarea id="skText" readonly spellcheck="false" style="width:100%;height:260px;font:12px ui-monospace,Menlo,Consolas,monospace"></textarea>
    <div class="row"><button class="primary" id="skCopy">Copy</button><button id="skClose">Close</button></div></div>`;
  m.classList.remove('hidden');
  const show = () => { const s = SKILLS.find((x) => x.id === $('#skSel').value) || SKILLS[0]; $('#skUse').textContent = s.use; $('#skText').value = s.text + (extra && s.id === startId ? extra : ''); $('#skCopy').textContent = 'Copy'; };
  const close = () => { m.classList.add('hidden'); m.innerHTML = ''; m.onmousedown = null; document.removeEventListener('keydown', key, true); };
  const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); } };
  document.addEventListener('keydown', key, true);
  m.onmousedown = (e) => { if (e.target === m) close(); };
  $('#skClose').onclick = close;
  $('#skSel').onchange = show;
  $('#skCopy').onclick = async () => {
    const t = $('#skText');
    try { await navigator.clipboard.writeText(t.value); $('#skCopy').textContent = 'Copied'; } catch { t.focus(); t.select(); toast('Press Ctrl+C to copy'); }
  };
  show();
}
// Help > Check for updates. The helper does the asking, the fetching and the checksum; this window only shows it.
// An install replaces the helper under this page, so the stream simply stops: that is what success looks like.
function openUpdatePopup() {
  const m = $('#fwModal');
  const info = updState || { kind: 'dev', version: '', canApply: false, auto: true, last: null };
  const where = UPD_MANUAL[info.kind] || '';
  m.innerHTML = `<div class="dlbox" style="max-width:620px;width:92vw"><h3>Updates</h3>
    <p class="muted small">${info.version ? `This copy is espLadder <b>${esc(info.version)}</b>.` : 'This copy runs from the source folder.'}${where ? ' ' + esc(where) : ''}</p>
    <div id="upResult" class="small"></div>
    <pre id="upLog" hidden style="max-height:220px;overflow:auto;white-space:pre-wrap;font:12px ui-monospace,Menlo,Consolas,monospace"></pre>
    <p class="small"><label><input type="checkbox" id="upAuto"> Look for updates when espLadder starts (once a day, it downloads nothing)</label></p>
    <details class="small"><summary>Where updates come from</summary>
      <p class="muted small">An https address, or a folder on this computer, a share or a synced folder. A folder is the way to keep new versions to yourself: point it at the <b>dist/installer</b> that <code>node tools/build_installer.mjs</code> writes, and that folder is your release channel. Nothing is uploaded anywhere.</p>
      <div class="fg"><label for="upUrl">Look in</label><input id="upUrl" spellcheck="false" value="${esc(info.url || '')}"></div>
      <div class="row"><button id="upSave">Save</button></div>
      <p id="upUrlMsg" class="muted small"></p>
    </details>
    <div class="row"><button class="primary" id="upCheck">Check now</button><button id="upGo" hidden>Download and install</button><button id="upClose">Close</button></div></div>`;
  m.classList.remove('hidden');
  const say = (html) => { $('#upResult').innerHTML = html; };
  const close = () => { m.classList.add('hidden'); m.innerHTML = ''; m.onmousedown = null; document.removeEventListener('keydown', key, true); };
  const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); } };
  document.addEventListener('keydown', key, true);
  m.onmousedown = (e) => { if (e.target === m && $('#upUrl').value.trim() === (info.url || '')) close(); };
  $('#upClose').onclick = close;
  $('#upUrl').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#upSave').click(); } });
  $('#upAuto').checked = info.auto !== false;
  $('#upSave').onclick = async () => {
    const want = $('#upUrl').value.trim();
    $('#upSave').disabled = true;
    try {
      const saved = await setUpdateSource(want);
      info.url = saved;
      if (updState) { updState.url = saved; updState.last = null; }
      $('#upUrlMsg').className = 'muted small';
      $('#upUrlMsg').textContent = 'Saved. Press Check now to look there.';
      say('');
      $('#upGo').hidden = true;
    } catch (err) {
      $('#upUrlMsg').className = 'warn small';
      $('#upUrlMsg').textContent = String(err.message || err);
    }
    $('#upSave').disabled = false;
  };
  $('#upAuto').onchange = async (e) => { try { await setAutoCheck(e.target.checked); } catch (err) { toast(String(err.message || err)); e.target.checked = !e.target.checked; } };

  let found = null;
  const show = (r) => {
    found = r;
    if (!r.newer) {
      say(r.current ? `<p>You have the newest version (${esc(r.latest)}).</p>`
        : `<p>The newest version there is <b>${esc(r.latest)}</b>. This copy runs from the source folder, so there is no version to compare it with.</p>`);
      $('#upGo').hidden = true; return;
    }
    const mb = r.file && r.file.size ? ` (${(r.file.size / 1048576).toFixed(1)} MB)` : '';
    const notes = r.notes ? `<p class="muted small" style="white-space:pre-wrap">${esc(r.notes)}</p>` : '';
    const link = r.notesUrl ? ` <a href="${esc(r.notesUrl)}" target="_blank" rel="noreferrer">Release notes</a>` : '';
    if (r.canApply) say(`<p><b>espLadder ${esc(r.latest)} is available${mb}.</b>${link}</p>${notes}<p class="muted small">Your project is kept and your firmware folder, libraries and boards are kept. espLadder closes and opens again on the new version.</p>`);
    else if (r.file) say(`<p><b>espLadder ${esc(r.latest)} is available${mb}.</b>${link}</p>${notes}<p><a href="${esc(r.file.url)}">Download it</a></p><p class="muted small">${esc(where)}</p>`);
    else say(`<p><b>espLadder ${esc(r.latest)} is available.</b>${link}</p>${notes}<p class="muted small">That release has no download for this kind of copy.</p>`);
    $('#upGo').hidden = !r.canApply;
  };
  if (info.last) show(info.last);

  $('#upCheck').onclick = async () => {
    $('#upCheck').disabled = true;
    say('<p class="muted">Asking...</p>');
    try { const r = await updateCheck(); updState = { ...info, last: r.newer ? r : null }; show(r); }
    catch (e) { say(`<p class="warn">Could not check for updates: ${esc(String(e.message || e))}</p>`); }
    $('#upCheck').disabled = false;
  };
  $('#upGo').onclick = async () => {
    if (!found || !found.canApply) return;
    if (!(await askConfirm(`Install espLadder ${found.latest}`, 'espLadder closes and opens again by itself. Your project, firmware folder, libraries and boards are kept.', 'Install'))) return;
    $('#upGo').disabled = true; $('#upCheck').disabled = true; $('#upAuto').disabled = true;
    const log = $('#upLog');
    log.hidden = false; log.textContent = '';
    cons('info', `Installing espLadder ${found.latest}.`);
    const code = await updateApply((t) => { log.textContent += t; log.scrollTop = log.scrollHeight; });
    if (code === 0) say('<p>The installer is running. This window stops working in a moment and espLadder opens again.</p>');
    else { say('<p class="warn">The update did not finish. The reason is in the log below.</p>'); $('#upGo').disabled = false; $('#upCheck').disabled = false; $('#upAuto').disabled = false; }
  };
}
// editId: the id of a board to edit (its definition fills the box); without it the box is empty and a pasted board is added.
// Any board can be edited. Saving offers "This project only" (the default: the changed definition lives in this project file
// and the boards on this computer are untouched) or "Save as a new board" (kept on this computer too, under a new name).
function openAddBoard(editId) {
  const m = $('#fwModal');
  const old = editId ? allBoards().find((b) => b.id === editId) : null;
  if (editId && !old) return toast('That board is not on this computer or in this project any more.');
  m.innerHTML = `<div class="dlbox bfbox"><h3>${old ? 'Edit board: ' + esc(old.name) : 'Add a board'}</h3>
    <p class="muted small">${old ? 'This is the definition of the board: pins, network, LED, build settings. Change what you need, then save it for this project only, or as a new board you can pick in other projects too.' : 'Ask your AI to write a board definition with the espladder-board-definition skill (give it the board\'s name or a link to its pinout), then paste the result in the JSON view.'} <a href="#" id="abSkill">Need the skill?</a></p>
    <div id="abBody"></div>
    <div id="abErr" class="small" style="color:var(--bad);white-space:pre-wrap;margin-top:6px"></div>
    <div class="row">${old ? '<button class="primary" id="abAdd" title="The changed board is kept inside this project file. Other projects keep the board as it was.">Save for this project only</button><button id="abNew" title="Keep it on this computer too, under a new name, to pick in other projects">Save as a new board...</button>' : '<button class="primary" id="abAdd">Add board</button><button id="abBrowse" title="Boards other people have shared, ready to add">Browse shared boards...</button>'}<button id="abClose">Close</button></div></div>`;
  const bf = mountBoardForm($('#abBody'), { def: old ? boardSource(old) : null, taken: (id) => allBoards().some((b) => b.id === id) });
  m.classList.remove('hidden');
  const close = () => { m.classList.add('hidden'); m.innerHTML = ''; m.onmousedown = null; document.removeEventListener('keydown', key, true); };
  const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); } };
  document.addEventListener('keydown', key, true);
  m.onmousedown = (e) => { if (e.target === m && bf.blank()) close(); };  // pasted AI output is not thrown away by a stray click
  $('#abClose').onclick = close;
  if ($('#abBrowse')) $('#abBrowse').onclick = async () => { helper = helper || await helperEnv(); close(); browseShared('board', () => openAddBoard()); };
  $('#abSkill').onclick = (e) => { e.preventDefault(); close(); openSkillPopup('espladder-board-definition'); };
  const read = () => {
    const def = bf.def(); if (!def) return null;
    const r = checkBoard(def);
    if (r.errors.length) { bf.showErrors(r.errors); return null; }
    return { def, r };
  };
  // where: 'project' (this project only) or 'mine' (on this computer and in this project)
  const save = (def, r, where) => {
    const drop = (b) => b && b.id !== r.board.id && !(old && where === 'project' && b.id === old.id);
    if (where === 'mine') { const mine = savedBoards().filter((b) => b && b.id !== r.board.id); mine.push(def); saveMyBoards(mine); }
    snap();
    project.customBoards = (project.customBoards || []).filter(drop); project.customBoards.push(def);
    project.board = r.board.id;
    close(); changed();
    toast(`${old ? 'Saved' : 'Added'} ${r.board.name}${where === 'project' && old ? ' for this project' : ''}. Check the pin assignments in Controller Tags.`);
    offerRequires(board());
  };
  $('#abAdd').onclick = () => {
    const x = read(); if (!x) return;
    // changing the id of a board must not land on another board
    if (old && x.r.board.id !== old.id && allBoards().some((b) => b.id === x.r.board.id)) { bf.showErrors([`"id" ${x.r.board.id} is already a board, pick another`]); return; }
    save(x.def, x.r, old ? 'project' : 'mine');
  };
  if ($('#abNew')) $('#abNew').onclick = async () => {
    const x = read(); if (!x) return;
    let { def, r } = x;
    if (r.board.id === old.id || allBoards().some((b) => b.id === r.board.id)) {
      const name = await askDialog({ title: 'Save as a new board', text: 'A new board needs a name of its own. It is kept on this computer and can be picked in any project.', input: { label: 'Name', value: `${def.name} (copy)` }, ok: 'Save' });
      if (name === null || !name.trim()) return;
      let id = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'my_board';
      if (id.length < 3) id = (id + '_board').slice(0, 40);
      for (let n = 2; allBoards().some((b) => b.id === id); n++) id = `${id.replace(/_\d+$/, '')}_${n}`.slice(0, 40);
      def = { ...def, id, name: name.trim().slice(0, 80) };
      r = checkBoard(def);
      if (r.errors.length) { bf.showErrors(r.errors); return; }
    }
    save(def, r, 'mine');
  };
  bf.focus();
}

// "Add library" popup: a searchable list of the libraries that can be added, each with an Add button.
// "Add a library": one list. The libraries in this project, the ones saved on this computer, and the shared libraries
// (when the registry answers), with "Add your own..." at the bottom for a library definition written by an AI.
// No library ships with the app.
function openAddLibrary() {
  const m = $('#fwModal');
  const nInstr = (man) => { const n = (man.functions || []).length; return `${n} instruction${n === 1 ? '' : 's'}`; };
  const mine = Object.values(project.manifests || {});
  const rows = mine.map((man) => ({ man, src: 'In this project', desc: man.description || nInstr(man) }));
  const known = () => new Set(rows.map((r) => r.man.id));
  let note = 'Looking for libraries saved on this computer and shared ones...';
  // filled in when the helper answers: saved on this computer, then the shared registry
  (async () => {
    try {
      helper = helper || await helperEnv();
      if (!helper) { note = 'Saved and shared libraries need the espLadder helper.'; return; }
      if (helper.ver >= 12) {
        try { for (const e of await libStoreList()) if (!known().has(e.id)) rows.push({ man: { id: e.id, name: e.name, version: e.version }, saved: true, src: 'Saved on this computer', desc: e.description || `${e.functions} instruction${e.functions === 1 ? '' : 's'}` }); } catch { /* none saved */ }
      }
      try {
        const r = await registryList();
        for (const e of r.entries.filter((x) => x.kind === 'library')) if (!known().has(e.id)) rows.push({ man: { id: e.id, name: e.name, version: e.version }, reg: e, src: 'Shared' + (e.author ? ` by ${e.author}` : ''), desc: e.description || '' });
        note = '';
      } catch { note = 'The shared libraries could not be reached right now.'; }
    } finally { if ($('#alRows') && $('#alSearch')) draw($('#alSearch').value); }
  })();
  const draw = (q) => {
    const k = (q || '').trim().toLowerCase();
    const list = rows.filter((r) => !k || `${r.man.name} ${r.man.id} ${r.desc} ${r.src} ${(r.man.functions || []).map((f) => f.name).join(' ')}`.toLowerCase().includes(k));
    $('#alRows').innerHTML = list.map((r) => {
      const tag = r.reg && r.reg.tier === 'source' ? '<span class="regtag warn" title="Carries C++ that is built into your firmware. You are asked before it is added.">custom code</span>' : '';
      return `<tr><td><b>${esc(manName(r.man))}</b>${tag}<div class="muted small">${esc(r.src)}</div></td><td class="small">${esc(r.desc)}</td><td class="r"><button class="primary" data-al="${esc(r.man.id)}">Add</button> <button class="mini rowmenu" data-alm="${esc(r.man.id)}" title="More about this library" aria-label="More about ${esc(manName(r.man))}">⋯</button></td></tr>`;
    }).join('') + (note ? `<tr><td colspan="3" class="muted small">${esc(note)}</td></tr>` : '')
      + `<tr><td><b>Add your own...</b><div class="muted small">Any Arduino or PlatformIO library</div></td><td class="small">Ask your AI to write a library definition with the espladder-library-manifest skill, then paste it here.</td><td class="r"><button data-al="__paste">Paste a library definition...</button><button data-al="__skill" title="Get the instructions your AI needs to write a library definition">Need the skill?</button></td></tr>`;
  };
  m.innerHTML = `<div class="dlbox" style="max-width:760px;width:92vw"><h3>Add a library</h3>
    <div class="row"><input id="alSearch" placeholder="Search libraries" spellcheck="false" autocomplete="off" style="flex:1"></div>
    <div style="max-height:52vh;overflow:auto"><table class="libtab" style="width:100%"><tr><th>Library</th><th>What it does</th><th></th></tr><tbody id="alRows"></tbody></table></div>
    <div class="row"><button id="alClose">Close</button></div></div>`;
  m.classList.remove('hidden');
  draw('');
  const close = () => { m.classList.add('hidden'); m.innerHTML = ''; m.onmousedown = null; m.onclick = null; document.removeEventListener('keydown', key, true); };
  const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); } };
  document.addEventListener('keydown', key, true);
  m.onmousedown = (e) => { if (e.target === m) close(); };
  $('#alClose').onclick = close;
  $('#alSearch').addEventListener('input', (e) => draw(e.target.value));
  $('#alSearch').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#alRows button.primary[data-al]')?.click(); } });  // Enter adds the first match
  m.onclick = async (e) => {
    const more = e.target.closest('[data-alm]');
    if (more) { const r = rows.find((x) => x.man.id === more.dataset.alm); if (r) menuUnder(more, [{ label: 'About', fn: () => libAbout(r.man) }]); return; }
    const b = e.target.closest('[data-al]'); if (!b || b.disabled) return;
    const id = b.dataset.al;
    if (id === '__paste') { close(); $('#manbox')?.classList.remove('hidden'); if ($('#manText')) { $('#manText').value = ''; $('#manText').focus(); } return; }
    if (id === '__skill') { close(); openSkillPopup('espladder-library-manifest'); return; }
    const r = rows.find((x) => x.man.id === id); if (!r) return;
    const swap = (added) => { if (added) rows.splice(rows.indexOf(r), 1, { man: added, src: 'In this project', desc: added.description || nInstr(added) }); };
    if (r.saved) {
      b.disabled = true;
      swap(await addSavedLibrary(id));
      if ($('#alSearch')) draw($('#alSearch').value);
      return;
    }
    if (r.reg) {
      b.disabled = true; b.textContent = 'Checking...';
      try {
        const x = await registryEntry('library', id);
        if (x.tier === 'source' || (x.review && x.review.length)) {
          const why = (x.review || []).slice(0, 5).map((y) => '- ' + y).join('\n');
          if (!(await askDialog({ title: `${r.man.name} includes custom code`, text: `This library carries C++ that will be built into your firmware and run on your board.\n\nIt is signed by the registry owner and matches what was published, but read what it does before you rely on it.${why ? `\n\nFlagged for a closer look:\n${why}` : ''}`, ok: 'Add anyway', wide: true }))) { draw($('#alSearch').value); return; }
        }
        if (await installSharedLibrary(x.data, x.entry)) swap(project.manifests[x.data.id]);
      } catch (err) { toast(`${r.man.name}: ${err.message}`); }
      if ($('#alSearch')) draw($('#alSearch').value);
      return;
    }
    await addManifest(r.man);
    if ($('#alSearch')) draw($('#alSearch').value);
  };
  $('#alSearch').focus();
}

// ---------- library updates ----------
// A newer version of a library in the project, saved on this computer or in the shared libraries, puts an Update mark on its row.
// Update shows the change notes since the project's version and, closed by default, the instructions and settings added and
// removed. Updating keeps the instances, their names and the settings that are still there; the next Download builds it in.
const libUpd = { at: 0, busy: false, found: new Map() };   // id -> { version, source: 'saved' | 'registry' }
const libUpdate = (man) => { const u = libUpd.found.get(man.id); return u && cmpVersion(u.version, man.version) > 0 ? u : null; };
async function libUpdatesRefresh(force = false) {
  if (libUpd.busy || (!force && Date.now() - libUpd.at < 60000) || !(project.libs || []).length) return;
  libUpd.busy = true;
  const found = new Map();
  const offer = (id, version, source) => { const u = found.get(id); if (version && (!u || cmpVersion(version, u.version) > 0)) found.set(id, { version, source }); };
  try {
    helper = helper || await helperEnv();
    if (!helper) return;
    if (helper.ver >= 12) { try { for (const e of await libStoreList()) offer(e.id, e.version, 'saved'); } catch { /* none saved */ } }
    try { const r = await registryList(); for (const e of r.entries.filter((x) => x.kind === 'library')) offer(e.id, e.version, 'registry'); } catch { /* offline */ }
  } finally {
    libUpd.busy = false; libUpd.at = Date.now();
    const before = JSON.stringify([...libUpd.found]); libUpd.found = found;
    if (JSON.stringify([...found]) !== before && tab === 'libs') renderLibs();
  }
}
async function libUpdateOpen(id) {
  const cur = getManifest(project, id), up = cur && libUpdate(cur);
  if (!up) return;
  let next, review = [], code = false;
  try {
    if (up.source === 'saved') { const r = await libStoreEntry(id); next = r.data; review = r.review || []; code = r.tier === 'source' || review.length > 0; }
    else { const r = await registryEntry('library', id); next = r.entry && r.entry.version ? { ...r.data, version: r.entry.version } : r.data; review = r.review || []; code = r.tier === 'source' || review.length > 0; }
  } catch (err) { return toast(`${manName(cur)}: ${err.message}`); }
  const bad = checkManifest(next);
  if (bad.length) return fail(`The newer ${manName(cur)} did not pass the check: ${bad[0]}`, null, 'library');
  const ok = await libUpdateDialog(cur, next, up, review, code);
  if (!ok) return;
  libApplyUpdate(cur, next);
  await installLibFiles(project.manifests[id]);
}
function libUpdateDialog(cur, next, up, review, code) {
  return new Promise((resolve) => {
    const m = $('#askModal');
    const notes = notesSince(next, cur.version);
    const d = manifestDiff(cur, next);
    const diff = [...d.removed.map((x) => `<div class="dl del">- ${esc(x)}</div>`), ...d.added.map((x) => `<div class="dl add">+ ${esc(x)}</div>`)].join('');
    m.setAttribute('aria-label', `Update ${manName(cur)}`);
    m.innerHTML = `<div class="dlbox" style="max-width:640px;width:92vw"><h3>Update ${esc(manName(cur))}</h3>
      <p class="small">${esc(cur.version || 'No version')} to <b>${esc(next.version)}</b>, ${up.source === 'saved' ? 'saved on this computer' : 'from the shared libraries'}.</p>
      ${next.description ? `<p class="small">${esc(next.description)}</p>` : ''}
      ${notes.length ? `<div class="upnotes">${notes.map((c) => `<p class="small"><b>${esc(c.version)}</b> ${esc(c.notes)}</p>`).join('')}</div>` : '<p class="muted small">This version has no change notes.</p>'}
      <details class="updiff"><summary class="small">Instructions and settings: ${d.added.length} added, ${d.removed.length} removed</summary>${diff || '<div class="muted small">No instruction or setting changed.</div>'}</details>
      ${code ? `<p class="small" style="color:var(--warn,#b45309)">It includes custom code, built into your firmware and run on your board.${review.length ? ' Flagged for a closer look: ' + review.slice(0, 3).map(esc).join('; ') : ''}</p>` : ''}
      ${d.removed.some((x) => !x.startsWith('setting ')) ? '<p class="small">Rungs that use a removed instruction show an error until they are changed.</p>' : ''}
      <p class="muted small">The next Download builds the new version into the firmware (it asks first).</p>
      <div class="row"><button class="primary" id="upOk">Update</button><button id="upNo">Cancel</button></div></div>`;
    m.classList.remove('hidden');
    let done = false;
    const finish = (v) => { if (done) return; done = true; window.removeEventListener('keydown', key, true); m.classList.add('hidden'); m.innerHTML = ''; m.onmousedown = null; resolve(v); };
    const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); finish(false); } };
    window.addEventListener('keydown', key, true);
    m.onmousedown = (e) => { if (e.target === m) finish(false); };
    $('#upOk').onclick = () => finish(true); $('#upNo').onclick = () => finish(false);
    $('#upOk').focus();
  });
}
// Swaps in the new definition. Instances keep their names and the settings still declared; a new setting starts at its default
// (a new pin starts empty unless it has one, so Download asks for it).
function libApplyUpdate(cur, next) {
  snap();
  next.settings = next.settings || []; next.include = next.include || []; next.deps = next.deps || [];
  project.manifests[cur.id] = next;
  for (const l of project.libs || []) {
    if (l.id !== cur.id) continue;
    const old = l.settings || {}, fresh = newLibInstance({ libs: [] }, next).settings;
    l.settings = {};
    for (const st of next.settings) l.settings[st.name] = Object.prototype.hasOwnProperty.call(old, st.name) && st.type === ((cur.settings || []).find((x) => x.name === st.name) || {}).type ? old[st.name] : fresh[st.name];
  }
  changed();
  keepOnThisComputer(next);
  toast(`${manName(next)} updated to ${next.version}`);
}

// About box for a library, from the Add library list and from a library's menu.
function libAbout(man) {
  if (!man) return;
  const a = aboutLib(man);
  askDialog({ title: `About ${a.name}`, text: `Name:  ${a.name}\nID:  ${a.id}\nVersion:  ${a.version}`, ok: 'OK', cancel: '',
    extra: { label: 'Copy ID and version', done: 'Copied', run: async () => { try { await navigator.clipboard.writeText(requiresSnippet(man)); return true; } catch { return false; } } } });
}
function libOpenPage(i) { tab = 'libview'; libViewIx = i; renderAll(); }
function libShowManifest(i) {
  const man = getManifest(project, project.libs[i].id);
  $('#manbox').classList.remove('hidden'); $('#manText').value = JSON.stringify(man, null, 2);
}
async function libRemove(i) {
  const name = project.libs[i].name;
  const used = []; const walk = (els) => els.forEach((x) => { if (x.t === 'LIB' && x.lib === name) used.push(1); if (Array.isArray(x.legs)) x.legs.forEach(walk); if (Array.isArray(x.elements)) walk(x.elements); });
  project.programs.forEach((pg) => pg.rungs.forEach((r) => walk(r.elements)));
  if (used.length && !(await askConfirm(`Remove ${name}`, `${name} is used by ${used.length} instruction${used.length === 1 ? '' : 's'}. Remove it anyway? They will show errors.`, 'Remove', true))) return;
  if (!project.libs[i] || project.libs[i].name !== name) return;      // the list changed while the question was open
  snap(); project.libs.splice(i, 1); changed();
}

// A pasted library definition that fails the check: every problem listed under the box, with Copy errors to paste them back
// into the AI that wrote it.
let manErrText = '';
function manShowErrors(list) {
  const box = $('#manErr'); if (!box) return;
  if (!list || !list.length) { box.classList.add('hidden'); box.innerHTML = ''; manErrText = ''; return; }
  manErrText = `espLadder refused this library definition:\n${list.map((x) => '- ' + x).join('\n')}`;
  box.innerHTML = `<p class="small"><b>This library definition did not pass the check (${list.length} problem${list.length === 1 ? '' : 's'}).</b> Copy the errors and give them to the AI that wrote it.</p>
    <ul class="small">${list.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
    <div class="row"><button data-lact="mancopy">Copy errors</button></div>`;
  box.classList.remove('hidden');
}
async function onLibsClick(e) {
  const t = e.target.closest('[data-lact]');
  if (!t) return;
  const a = t.dataset.lact, i = +t.dataset.i;
  if (a === 'rowmenu') {
    const man = getManifest(project, project.libs[i].id), nset = man ? (man.settings || []).length : 0;
    return menuUnder(t, [
      { label: 'Open the library page', fn: () => libOpenPage(i) },
      { label: `Settings (${nset})...`, fn: () => libOpenPage(i), disabled: !nset },
      { label: 'About', fn: () => libAbout(man), disabled: !man },
      { sep: true },
      { label: 'Show the library definition', fn: () => libShowManifest(i) },
      { sep: true },
      { label: 'Remove from this project', danger: true, fn: () => libRemove(i) },
    ]);
  }
  if (a === 'update') return libUpdateOpen(project.libs[i]?.id);
  if (a === 'addlib') openAddLibrary();
  else if (a === 'view') libOpenPage(i);
  else if (a === 'remove') libRemove(i);
  else if (a === 'export') libShowManifest(i);
  else if (a === 'paste') { $('#manbox').classList.remove('hidden'); $('#manText').value = ''; }
  else if (a === 'manclose') $('#manbox').classList.add('hidden');
  else if (a === 'manskill') openSkillPopup('espladder-library-manifest');
  else if (a === 'mancopy') {
    try { await navigator.clipboard.writeText(manErrText); t.textContent = 'Copied'; } catch { t.textContent = 'Could not copy'; }
    setTimeout(() => { if (t.isConnected) t.textContent = 'Copy errors'; }, 1500);
  }
  else if (a === 'manok') {
    let added = null, m = null;
    manShowErrors(null);
    try { m = JSON.parse($('#manText').value); } catch (err) { return manShowErrors([`It is not valid JSON: ${err.message}`]); }
    try { added = await addManifest(m); } catch (err) { return manShowErrors(err.errors || [err.message]); }
    if (added) { $('#manbox')?.classList.add('hidden'); await installLibFiles(added); }
  }
}

// Rename a library instance and every instruction that uses it. Returns false when nothing changed.
// A change on the library page's Pins: fill (first number), number, name or delete. Returns the reason in plain words when it is refused.
function libPinsAction(ix, act, a, b) {
  const inst = project.libs[ix], man = inst && getManifest(project, inst.id);
  if (!inst || !man) return 'No such library.';
  if (act === 'fill') {
    const r = fillPins(project, board(), inst, man, a);
    if (r.error) return r.error;
    snap(); const was = new Map((inst.pins || []).map((p) => [p.ch, p.number]));
    inst.pins = r.pins;
    for (const p of r.pins) { const o = was.get(p.ch); if (o !== undefined && o !== p.number) for (const t of project.tags) if (t.kind !== 'memory' && t.kind !== 'device' && t.pin !== null && t.pin !== '' && t.pin !== undefined && +t.pin === o) t.pin = p.number; }
    changed(); return null;
  }
  if (act === 'number') {
    const why = pinNumberProblem(project, board(), inst, a, b);
    if (why) return why;
    snap(); renumberPin(project, board(), inst, a, b); changed(); return null;
  }
  if (act === 'name') {
    const why = pinNameProblem(project, board(), inst, a, b);
    if (why) return why;
    snap(); const p = inst.pins.find((x) => x.ch === a); if (p) { if (b) p.name = b; else delete p.name; } changed(); return null;
  }
  if (act === 'delete') { snap(); inst.pins = (inst.pins || []).filter((p) => p.ch !== a); changed(); return null; }
  return null;
}
function renameInstance(i, value) {
  const from = project.libs[i].name, to = String(value).trim();
  if (!to || to === from) return false;
  if (!/^[A-Za-z_]\w*$/.test(to) || project.libs.some((l) => l.name === to)) { toast('Use a unique name with letters, digits and underscores'); return false; }
  snap(); project.libs[i].name = to; renameLibInstance(from, to); changed();
  return true;
}

async function onLibsChange(e) {
  const t = e.target;
  if (t.dataset.iname !== undefined) {
    if (!renameInstance(+t.dataset.iname, t.value)) renderLibs();
  } else if (t.dataset.set !== undefined) {
    const [i, k] = t.dataset.set.split(':'); snap(); project.libs[+i].settings[k] = +t.value; changed();
  }
}

// ---------- simulator library hooks ----------
// Library code does not run in Simulate: a library function's result stays as it is (type a value in the Value column).
function simLibCall() { return undefined; }

// ---------- top bar, tabs, modes ----------
function syncTop() {
  $('#projName').textContent = (project.name || 'New project') + (project.recovered ? ' (recovered)' : '');
  renderRecBanner();
  const bl = allBoards(), missing = project.board && !bl.some((b) => b.id === project.board);
  $('#boardSel').innerHTML = (board().none ? `<option value="" selected>${missing ? esc(project.board) + ' (not on this computer)' : 'No board yet'}</option>` : '') +
    bl.map((b) => `<option value="${b.id}" ${b.id === project.board ? 'selected' : ''}>${esc(b.name)}</option>`).join('');
  $('#boardNone').classList.toggle('hidden', !board().none);
  $('#btnEditBoard').disabled = !!board().none;
  if (!BOARD) drawPortList();
  $('#btnDownload').disabled = !!board().none;
  $('#btnDownload').title = board().none ? 'Pick or add a board first (Controller Properties, Board)' : 'Compile and send the program to the ESP32';
  $('#modeSeg').value = mode;
  document.body.dataset.tab = tab;
  renderProgBar();
  document.querySelectorAll('#side button[data-tab]').forEach((bt) => bt.classList.toggle('active', bt.dataset.tab === tab));
  renderSide();
  ['program', 'tags', 'forces', 'xref', 'libs', 'libview', 'trend'].forEach((n) => $(`#tab-${n}`).classList.toggle('hidden', n !== tab));
  updatePill();
}
function updatePill() {
  const p = $('#pill');
  // Forces are never hidden: the status bar names them in every mode, like the FORCED light on a controller.
  const fp = $('#forcePill'), fsum = forceSummary(project);
  if (fp) {
    fp.hidden = !fsum;
    fp.textContent = fsum ? `FORCED, ${fsum}` : '';
    fp.className = 'pill ' + (fsum && forcesOn(project) ? 'forced' : '');
    fp.title = fsum ? 'Tags are being held at a value whatever the program does. Click to open the Forces page.' : '';
  }
  if (mode === 'live') {
    const ps = { pushing: ' \u00B7 pushing...', pending: ' \u00B7 changes not loaded, press Download', errors: ' \u00B7 fix errors before Download', layout: ' \u00B7 differs from device, press Download', failed: ' \u00B7 push failed' }[pushState] || ' \u00B7 in sync';
    p.textContent = live.ok ? `Online ${live.run ? 'RUN' : 'STOP'}${ps}` : live.asking ? 'Connecting to the board...' : onUsb() ? 'The board on USB is not answering' : 'Device offline';
    p.className = 'pill ' + (live.asking ? '' : live.ok && !['errors', 'failed'].includes(pushState) ? 'ok' : 'bad');
    p.title = live.ok ? `Scan ${live.scan}. Press Download to load edits into the running device without stopping it.` : '';
  }
  else if (mode === 'sim') { p.textContent = 'Simulating \u25BE'; p.className = 'pill ok'; }
  else { const r = compileResult; p.textContent = (!r ? '' : r.ok ? (r.warnings.length ? `Compiles, ${r.warnings.length} warning${r.warnings.length > 1 ? 's' : ''}` : 'Compiles') : `${r.errors.length} error${r.errors.length > 1 ? 's' : ''}`) + ' \u25BE'; p.className = 'pill ' + (r && r.ok ? 'ok' : 'bad'); }
  // Any error line in the Console turns the status red, whatever the mode
  const ce = con.lines.filter((l) => l.level === 'error').length;
  if (ce) { p.className = 'pill bad'; p.textContent = p.textContent.replace(/ \u25BE$/, '') + ` \u00B7 ${ce} console error${ce > 1 ? 's' : ''} \u25BE`; }
  renderRunStop();
}

// Back button (top left of the work area): returns to the page you were on before the current one
let lastTab = null; const tabStack = [];
function goBack() {
  let t = tabStack.pop();
  while (t === tab && tabStack.length) t = tabStack.pop();
  lastTab = t || 'program'; tab = lastTab; renderAll();
}
function renderAll() {
  if (tab !== lastTab) { if (lastTab !== null && lastTab !== tab) { tabStack.push(lastTab); if (tabStack.length > 20) tabStack.shift(); } lastTab = tab; }
  $('#btnBack')?.classList.toggle('hidden', tab === 'program');
  syncTop();
  syncLists();
  if (tab === 'program') renderProgram();
  else if (tab === 'tags') { if (!keepTagsDom) renderTags(); }
  else if (tab === 'forces') renderForces();
  else if (tab === 'xref') renderXref();
  else if (tab === 'trend') trendUI.render();
  else if (tab === 'libview') libView.render(libViewIx);
  else {
    renderLibs();
  }
  fitPalette();
}

// Online mode: show each program's own run time (without the programs it calls) on its chip. The board measures it
// with two clock reads per program run, so it costs the scan almost nothing.
function updateProgTimes() {
  document.querySelectorAll('#progbar .progchip').forEach((c) => {
    const i = +c.dataset.pi, el = c.querySelector('.pt');
    if (!el) return;
    const on = mode === 'live' && liveProg && liveProg.us[i] !== undefined;
    el.textContent = on ? `${liveProg.us[i]} us` : '';
    el.title = on ? `Own run time of this program, last scan. Longest ${liveProg.max[i] ?? '?'} us. Programs it calls are not counted here.` : '';
  });
}
function stopTimers() { clearInterval(simTimer); clearInterval(liveTimer); simTimer = liveTimer = null; }

// A library chip that stopped answering, or answers again: the board keeps the last few as [number, library, 1 lost | 2 back].
let lastIoEv = -1;
function ioEvents(list) {
  if (!Array.isArray(list)) return;
  for (const [seq, inst, kind] of list) {
    if (seq <= lastIoEv && !(lastIoEv > 60000 && seq < 1000)) continue;
    lastIoEv = seq;
    const name = project.libs?.[inst]?.name || `Library ${inst + 1}`;
    if (kind === 1) cons('error', `${name} is not answering. Check its wiring and address.`, false, null, 'lib:' + name);
    else if (kind === 2) { consClear('lib:' + name); cons('info', `${name} is back.`); }
  }
}
let usbSilent = false;   // the board on USB stopped answering while Online, and the Console has said so
// Asks again only when the last answer is in, so a slow USB adapter gets fewer updates, not a growing queue.
async function pollLive() {
  if (polling) return;
  polling = true;
  try {
    const s = await dev.getState(curHost());
    consClear('board');
    live = { ok: true, run: s.run, scan: `${s.scanUs} us (avg ${s.avgUs ?? '?'}, max ${s.scanMaxUs})${s.over ? `, ${s.over} overrun${s.over === 1 ? '' : 's'}` : ''}` };
    liveProg = s.pus ? { us: s.pus, max: s.pmax || [] } : null;
    ioEvents(s.ev);
    updateProgTimes();
    if (usbSilent) { usbSilent = false; cons('info', 'The board on USB is back.'); }
    if (s.data !== lastBits) { lastBits = s.data; dev.decodeTable(s.data, dt); refreshRungs(); if (tab === 'tags') refreshValues(); }
  } catch { live.ok = live.asking = false; if (onUsb() && !usbSilent) { usbSilent = true; cons('error', 'The board on USB is not answering. It keeps trying.', false, null, 'board'); } }
  polling = false;
  updatePill();
}

const simHooks = { libCall: (i, f, a) => simLibCall(i, f, a) };
let usbHeld = false;   // Online keeps the USB port open (usblink.js)
function setMode(m) {
  stopTimers(); trendUI.reset(); liveProg = null;
  if (usbHeld && m !== 'live') { usbHeld = false; usblink.hold(false); }
  if (m === 'live' && !usbHeld) { usbHeld = true; usblink.hold(true); usbSilent = false; }
  if (m === 'sim') {
    if (!compileResult.ok) { consoleErrors(compileResult.errors, 'Cannot simulate: the program has errors'); m = 'edit'; }
    else {
      simPkg = parsePackage(compileResult.bytes);
      initTable(simPkg, dt);
      applyForces(dt, forceSlots(project));
      simRt = createRuntime(simPkg);
      simLast = performance.now();
      simTimer = setInterval(() => {
        // run as many scans as real time allows so timers keep true time
        const now = performance.now(), elapsed = Math.min(Math.max(now - simLast, 1), 250);
        simLast = now;
        const n = Math.max(1, Math.round(elapsed / simPkg.scanMs)), ms = Math.max(1, Math.round(elapsed / n));
        const fs = forceSlots(project);  // same two places as the firmware scan task: before the scan and before the outputs
        for (let i = 0; i < n; i++) {
          applyForces(dt, fs);
          scan(simPkg, dt, simRt, ms, simHooks);
          applyForces(dt, fs);
          trendUI.simSample(Math.round((now - (n - 1 - i) * ms) * 1000));
        }
        refreshRungs();
        if (tab === 'tags') refreshValues();
      }, 50);
    }
  } else if (m === 'live') {
    dt.fill(0); lastBits = ''; lastIoEv = -1;
    live = { ok: false, run: false, scan: '', asking: true };
    syncDeviceState();
    pollLive();
    liveTimer = setInterval(pollLive, 250);
  }
  mode = m;
  // Remembered so a browser refresh can put you back in Online (see restoreMode).
  try { localStorage.setItem('esp32-ladder-mode', m); } catch { /* storage may be blocked */ }
  sel = null;
  $('#btnDownload').title = m === 'live' ? 'Compile and load your changes into the running ESP32 (values and timers are kept)' : 'Compile and send the program to the ESP32';
  renderAll();
}


// ---------- File menu ----------
async function renameProject() {
  const n = await askDialog({ title: 'Rename project', input: { label: 'Project name', value: project.name || '' }, ok: 'Rename' });
  if (n === null) return;
  snap(); project.name = n.trim() || 'New project'; persist(); renderAll();
}
async function newProjectFile() {
  if (!(await askConfirm('New project', 'Start a new project? Unsaved changes in the current one are lost (Undo can bring them back).', 'New project'))) return;
  presetHold = true; snap(); project = emptyProject(board()); sel = null; tab = 'program'; fileHandle = null; changed(); toast('New project');
}
// The file the project was last opened from or saved to. Save writes back to it, like any desktop program;
// browsers without the file picker fall back to a download.
let fileHandle = null;
const FILE_TYPES = [{ description: 'Ladder project', accept: { 'application/json': ['.json'] } }];
const projectFileBase = () => (project.name || 'project').replace(/[^\w.-]+/g, '_') + (project.recovered ? '-recovered' : '');
async function openProjectFile() {
  if (!window.showOpenFilePicker) return $('#fileIn').click();
  try {
    const [h] = await window.showOpenFilePicker({ types: FILE_TYPES });
    if (loadText(await (await h.getFile()).text())) fileHandle = h;
  } catch (e) { if (e.name !== 'AbortError') toast('Could not open: ' + e.message); }
}
async function saveFile() {
  if (!fileHandle) return window.showSaveFilePicker ? saveAsFile() : downloadProject();
  try {
    const w = await fileHandle.createWritable(); await w.write(JSON.stringify(project, null, 2)); await w.close();
    toast('Saved ' + fileHandle.name);
  } catch (e) { toast('Could not save: ' + e.message); }
}
async function saveAsFile() {
  const base = projectFileBase();
  const text = JSON.stringify(project, null, 2);
  if (window.showSaveFilePicker) {
    try {
      const h = await window.showSaveFilePicker({ suggestedName: `${base}.ladder.json`, types: FILE_TYPES });
      const w = await h.createWritable(); await w.write(text); await w.close();
      fileHandle = h;
      // a recovered project keeps its own name: the '-recovered' in the file name is only there so it cannot replace the original file
      const nm = h.name.replace(/\.ladder\.json$|\.json$/i, '');
      project.name = (project.recovered ? nm.replace(/-recovered$/, '') : nm) || project.name; persist(); renderAll(); toast('Saved ' + h.name);
    } catch (e) { if (e.name !== 'AbortError') toast('Could not save: ' + e.message); }
    return;
  }
  const n = await askDialog({ title: 'Save as', input: { label: 'File name', value: base }, ok: 'Save' });
  if (n === null || !n.trim()) return;
  project.name = n.trim(); persist(); renderAll(); downloadProject();
}
const themeNow = () => document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
const themeApply = (t) => { document.documentElement.dataset.theme = t; };
// Preferences popup: theme and the saved download confirmations
// ---------- Help popup (error and message catalog, js/help.js) ----------
function goHelp(go) {
  if (go === 'fw') openSection('Firmware (build and flash)');
  else if (go === 'wifi') openSection('ESP32 over WiFi');
  else if (go === 'tags') { tab = 'tags'; renderAll(); }
  else if (go === 'libs') { tab = 'libs'; renderAll(); }
  else if (go === 'prefs') openPrefs();
  else if (go === 'mqtt') openSection('MQTT');
}
function openHelp(id) {
  const m = $('#helpModal');
  const groups = [...new Set(HELP.map((h) => h.group))];
  m.innerHTML = `<div class="dlbox helpbox"><div class="helphead"><h3>Help</h3><button id="hpClose" class="ico" title="Close" aria-label="Close">&times;</button></div>
    <div class="muted small">Getting started, what the Console messages mean and what to do, and how some settings work. Click Help or (error N) in the Console to land on the right entry.</div>
    <h4>Getting started</h4>
    ${START.map((x) => `<div class="helpitem startitem" id="help-${x.id}" data-id="${x.id}"><b>${esc(x.title)}</b>${(x.paras || []).map((t) => `<p>${esc(t)}</p>`).join('')}${x.steps ? `<ol>${x.steps.map((t) => `<li>${esc(t)}</li>`).join('')}</ol>` : ''}${x.tip ? `<p class="muted"><i>${esc(x.tip)}</i></p>` : ''}</div>`).join('')}
    ${groups.map((g) => `<h4>${esc(g)}</h4>` + HELP.filter((h) => h.group === g && h.id !== 'err-n').map((h) => `<div class="helpitem" id="help-${h.id}" data-id="${h.id}"><b>${esc(h.title)}</b><p>${esc(h.what)}</p>${h.fix ? `<p><i>What to do:</i> ${esc(h.fix)}</p>` : ''}${h.go ? `<button data-go="${h.go}">${esc(GO_LABEL[h.go])}</button>` : ''}</div>`).join('')).join('')}</div>`;
  m.classList.remove('hidden');
  const close = () => { m.classList.add('hidden'); m.innerHTML = ''; };
  m.onmousedown = (e) => { if (e.target === m) close(); };
  $('#hpClose').onclick = close;
  m.onclick = (e) => { const b = e.target.closest('button[data-go]'); if (b) { close(); goHelp(b.dataset.go); } };
  const hit = id ? m.querySelector('#help-' + id) : null;
  if (hit) { hit.classList.add('hit'); hit.scrollIntoView({ block: 'start' }); }
}

function openPrefs() {
  const m = $('#prefModal');
  const dark = themeNow() === 'dark';
  const skE = dlSkipped('edit'), skL = dlSkipped('live');
  m.innerHTML = `<div class="dlbox"><h3>Preferences</h3>
    <div class="fg"><span class="lbl">Theme</span><span class="inl"><label><input type="radio" name="pfTheme" value="light" ${dark ? '' : 'checked'}> Day</label> <label><input type="radio" name="pfTheme" value="dark" ${dark ? 'checked' : ''}> Night</label></span>
      <span class="lbl">Reminder, Edit mode</span><span class="inl"><button id="pfDlE" ${skE ? '' : 'disabled'}>Turn back on</button><span class="muted small">${skE ? 'Off' : 'On: full downloads ask first'}</span></span>
      <span class="lbl">Reminder, Online mode</span><span class="inl"><button id="pfDlL" ${skL ? '' : 'disabled'}>Turn back on</button><span class="muted small">${skL ? 'Off' : 'On: Online downloads ask first'}</span></span>
      ${libDir() ? `<span class="lbl">Library folder</span><span class="inl"><code>${esc(libDir())}</code><button id="pfLibDir">Open folder</button></span>` : ''}</div>
    <div class="row"><button id="pfClose" class="primary">Close</button></div></div>`;
  m.classList.remove('hidden');
  const close = () => { m.classList.add('hidden'); m.innerHTML = ''; };
  m.onmousedown = (e) => { if (e.target === m) close(); };
  $('#pfClose').onclick = close;
  m.querySelectorAll('input[name="pfTheme"]').forEach((r) => r.addEventListener('change', () => {
    themeApply(r.value); try { localStorage.setItem('esp32-ladder-theme', r.value); } catch { /* ignore */ } refreshRungs();
  }));
  if ($('#pfLibDir')) $('#pfLibDir').onclick = async () => { try { await libReveal(); } catch (err) { fail('Could not open the folder: ' + err.message); } };
  $('#pfDlE').onclick = () => { dlSetSkip(false, 'edit'); toast('Full downloads will ask first again'); openPrefs(); };
  $('#pfDlL').onclick = () => { dlSetSkip(false, 'live'); toast('Online downloads will ask first again'); openPrefs(); };
}
// ---------- menu bar ----------
// Everything the app can do has a home here, so nothing is reachable only by right-click or by a tooltip.
// The toolbar keeps the things you reach for constantly (Download, Run/Stop, mode, the common instructions);
// the menus name them too, with their shortcuts.
const menuAt = (id, items) => menuUnder($(id), items);
// Row menus in tables and cards use this: the menu hangs under the button that opened it.
function menuUnder(el, items) {
  if (!el) return;
  const r = el.getBoundingClientRect();
  openMenu(items, r.left, r.bottom + 4);
  if (el.closest('.menubar')) { barOwner = el; el.classList.add('open'); }
}
// The menu bar behaves like one: once a menu is open, moving onto another title opens that one; a click on the
// open title closes it; arrow keys move through the items and across the bar; Tab and Escape close it.
const BAR = { btnFile: () => openFileMenu(), btnEdit: () => openEditMenu(), btnView: () => openViewMenu(), btnInsert: () => openInsertMenu(), btnCtl: () => openControllerMenu(), btnHelp: () => openHelpMenu() };
function openBar(btn, viaKey) {
  BAR[btn.id]();
  if (viaKey) menuEls[0]?.querySelector('button:not(:disabled)')?.focus();
}
function initMenuBar() {
  const bar = [...document.querySelectorAll('.menubar button')];
  for (const b of bar) {
    b.addEventListener('click', (e) => {
      if (barToggle === b) { barToggle = null; return; }          // the pointerdown just closed it: this click is the "close" half
      barToggle = null;
      if (barOwner === b && e.detail === 0) { closeMenu(); return; }
      openBar(b, e.detail === 0);
    });
    b.addEventListener('pointerover', () => { if (barOwner && barOwner !== b) openBar(b, false); });
  }
  document.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.ctxmenu')) return;
    const b = e.target.closest('.menubar button');
    barToggle = b && b === barOwner ? b : null;
    closeMenu();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (!menuEls.length) return;
    const m = menuEls[menuEls.length - 1];
    const list = [...m.querySelectorAll('button:not(:disabled)')];
    const i = list.indexOf(document.activeElement);
    const k = e.key;
    const stop = () => { e.preventDefault(); e.stopPropagation(); };
    if (k === 'ArrowDown' || k === 'ArrowUp') { stop(); if (list.length) list[i < 0 ? (k === 'ArrowDown' ? 0 : list.length - 1) : (i + (k === 'ArrowDown' ? 1 : -1) + list.length) % list.length].focus(); }
    else if (k === 'Home' || k === 'End') { stop(); if (list.length) list[k === 'Home' ? 0 : list.length - 1].focus(); }
    else if (k === 'ArrowRight') {
      stop();
      const cur = document.activeElement;
      if (cur && m.contains(cur) && cur.classList.contains('hassub')) cur.click();
      else if (barOwner) { const n = bar[(bar.indexOf(barOwner) + 1) % bar.length]; openBar(n, true); }
    } else if (k === 'ArrowLeft') {
      stop();
      if (menuEls.length > 1) { const depth = menuEls.length - 1, of = m.dataset.of; closeMenu(depth); menuEls[depth - 1].querySelector(`button[data-i="${of}"]`)?.focus(); }
      else if (barOwner) { const n = bar[(bar.indexOf(barOwner) - 1 + bar.length) % bar.length]; openBar(n, true); }
    } else if (k === 'Tab') { stop(); const o = barOwner; closeMenu(); if (o) o.focus(); }
    else if (k === 'Escape') { stop(); const o = barOwner; if (menuEls.length > 1) { const depth = menuEls.length - 1, of = m.dataset.of; closeMenu(depth); menuEls[depth - 1].querySelector(`button[data-i="${of}"]`)?.focus(); } else { closeMenu(); if (o) o.focus(); } }
  }, true);
}

function openFileMenu() {
  menuAt('#btnFile', [
    { label: 'New project', fn: newProjectFile },
    { label: 'Open...', key: 'Ctrl+O', fn: openProjectFile },
    { label: 'Save', key: 'Ctrl+S', fn: saveFile },
    { label: 'Save As...', key: 'Ctrl+Shift+S', fn: saveAsFile },
    { sep: true },
    { label: 'Import and Export', sub: [
      { label: 'Import a project file...', fn: openProjectFile },
      { label: 'Export the project to a file...', fn: saveAsFile },
      ...(BOARD ? [] : [{ label: 'Export firmware .bin...', fn: () => openSection('Export') }]),
    ] },
    { sep: true },
    { label: 'Rename project...', fn: renameProject },
    { sep: true },
    { label: 'Preferences...', fn: openPrefs },
  ]);
}

function openEditMenu() {
  const rungSel = !!sel && sel.kind === 'rung';
  const elSel = !!sel && sel.kind === 'el';
  const n = rungSel ? Math.abs(sel.b - sel.a) + 1 : 0;
  const many = n > 1 ? 's' : '';
  menuAt('#btnEdit', [
    { label: 'Undo', key: 'Ctrl+Z', fn: () => undo(false), disabled: !undoStack.length },
    { label: 'Redo', key: 'Ctrl+Y', fn: () => undo(true), disabled: !redoStack.length },
    { sep: true },
    { label: rungSel ? `Cut rung${many}` : 'Cut instruction', key: 'Ctrl+X', fn: () => (rungSel ? copyRungs(true) : copyEl(true)), disabled: !ed() || !(rungSel || elSel) },
    { label: rungSel ? `Copy rung${many}` : 'Copy instruction', key: 'Ctrl+C', fn: () => (rungSel ? copyRungs(false) : copyEl(false)), disabled: !ed() || !(rungSel || elSel) },
    { label: elClip ? 'Paste instruction' : 'Paste rungs below', key: 'Ctrl+V', fn: elClip ? pasteEl : pasteRungs, disabled: !ed() || (elClip ? !sel : !rungClip.length || !rungSel) },
    { label: `Delete rung${many}`, key: 'Del', fn: deleteRungs, disabled: !ed() || !rungSel, danger: true },
    { sep: true },
    { label: 'Delete instruction', key: 'Del', fn: deleteSelected, disabled: !ed() || !elSel, danger: true },
    { sep: true },
    { label: 'Select all rungs', key: 'Ctrl+A', fn: () => { sel = { kind: 'rung', a: 0, b: project.rungs.length - 1 }; renderAll(); }, disabled: !ed() || tab !== 'program' },
    { label: 'Select the whole rung', fn: () => { if (sel && sel.path) { sel = { kind: 'rung', a: +sel.path.slice(1).split('.')[0], b: +sel.path.slice(1).split('.')[0] }; renderAll(); } }, disabled: !elSel },
  ]);
}

function openViewMenu() {
  const go = (t) => ({ label: TAB_NAMES[t], check: tab === t, fn: () => goTab(t) });
  const dark = themeNow() === 'dark';
  const setTheme = (v) => { themeApply(v); try { localStorage.setItem('esp32-ladder-theme', v); } catch { /* storage may be blocked */ } refreshRungs(); };
  menuAt('#btnView', [
    go('program'), go('tags'), go('forces'), go('xref'), go('trend'), go('libs'),
    { sep: true },
    { label: 'Console', key: 'Ctrl+`', check: con.open, fn: () => { con.open = !con.open; renderConsole(); armConsoleHide(); } },
    { sep: true },
    { label: 'Day', check: !dark, fn: () => setTheme('light') },
    { label: 'Night', check: dark, fn: () => setTheme('dark') },
  ]);
}

// The Insert menu holds every instruction, the common ones included, even though those also sit on the
// toolbar. The group lists (timers, counters, compare, math, other, library) live only here.
// The functions of every library in the project, grouped by library. Used by the Insert menu and the
// toolbar's Library list, so both show the same thing.
function libraryItems() {
  const items = [], seen = new Set();
  for (const inst of project.libs) {
    if (seen.has(inst.id)) continue; seen.add(inst.id);
    const man = getManifest(project, inst.id);
    if (!man || !(man.functions || []).length) continue;
    const names = project.libs.filter((l) => l.id === inst.id).map((l) => l.name);
    items.push({ label: `${esc(manName(man))} <span class="muted">${esc(names.join(', '))}</span>`,
      sub: (man.functions || []).map((f) => ({ label: `${esc(f.name)}&nbsp; <span class="muted">${esc(f.label || '')}</span>`, fn: () => insertInstr('LIB', newLibElement(inst, f)), dr: { type: 'LIB', mk: () => newLibElement(inst, f), name: f.name } })) });
  }
  if (!items.length) items.push({ label: 'No libraries yet. Open Library Manager to add one.', fn: () => goTab('libs') });
  return items;
}
// The instruction list. The group families are submenus, so the menu stays short enough to read.
function insertItems(withCommon) {
  const on = ed() && tab === 'program';
  const KEYS = { XIC: 'I', XIO: 'N', OTE: 'E', OTL: 'L', OTU: 'U' };   // the letter that inserts it (see the key handler)
  const one = (t) => ({ label: `<b>${t}</b>&nbsp; ${INSTR_NAMES[t]}`, key: KEYS[t], fn: () => insertInstr(t), dr: { type: t }, disabled: !on });
  const group = (g) => ({ label: g[0].toUpperCase() + g.slice(1), disabled: !on, sub: GROUPS[g].map(one) });
  const items = [];
  if (withCommon) {
    items.push({ label: '<b>Rung</b>&nbsp; add a rung', fn: () => insertInstr('RUNG'), dr: { type: 'RUNG' }, disabled: !on });
    items.push({ label: '<b>BR</b>&nbsp; Branch', key: 'B', fn: () => insertInstr('BR'), dr: { type: 'BR' }, disabled: !on });
    items.push({ sep: true });
    for (const t of ['XIC', 'XIO', 'OTE', 'OTL', 'OTU']) items.push(one(t));
    items.push({ sep: true });
  }
  for (const g of ['timer', 'counter', 'compare', 'math', 'other']) items.push(group(g));
  items.push({ sep: true }, { label: 'Library functions', disabled: !on, sub: libraryItems() });
  return items;
}

function openInsertMenu() { menuAt('#btnInsert', insertItems(true)); }

function openControllerMenu() {
  const nForced = forceArr(project).length;
  menuAt('#btnCtl', [
    { label: 'Restart controller...', fn: restartController },
    { label: 'Read program from controller...', fn: readFromController },
    { sep: true },
    { label: `Forces...${nForced ? ` (${nForced})` : ''}`, fn: () => goTab('forces') },
    { sep: true },
    { label: 'Controller Properties...', fn: openDevice },
  ]);
}

function openHelpMenu() {
  menuAt('#btnHelp', [
    { label: 'Getting started', fn: () => openHelp('gs-what') },
    { label: 'Help topics', fn: () => openHelp() },
    { sep: true },
    { label: 'Skills for your AI...', fn: () => openSkillPopup('espladder-program-writer') },
    { label: updateMenuLabel(updState), fn: openUpdatePopup, disabled: !helper },
  ]);
}

// Browsers without a file picker (Firefox, Safari) can only download: every Save makes a new file, so say where it went.
function downloadProject() {
  const name = `${projectFileBase()}.ladder.json`;
  saveBlob(new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' }), name);
  toast(`Saved ${name} to your downloads folder`);
}
function loadText(text) {
  try {
    const p = JSON.parse(text);
    if (p.format !== 'esp32-ladder' || !(Array.isArray(p.rungs) || Array.isArray(p.programs)) || !Array.isArray(p.tags)) throw new Error('not a ladder project');
    presetHold = true; snap(); project = adopt(p); project.libs = project.libs || []; sel = null; fileHandle = null; changed();
    toast('Project loaded');
    offerRequires(board());
    return true;
  } catch (e) { toast('Could not open that project: ' + e.message); return false; }
}
function openFile(file) {
  const rd = new FileReader();
  rd.onload = () => loadText(rd.result);
  rd.readAsText(file);
}

// ---------- instruction groups and the parameter dialog ----------
const GROUPS = {
  timer: ['TON', 'TOF', 'RTO', 'TP'],
  counter: ['CTU', 'CTD', 'RES'],
  compare: ['EQU', 'NEQ', 'GRT', 'LES', 'GEQ', 'LEQ'],
  math: ['ADD', 'SUB', 'MUL', 'DIV', 'SCL', 'MOV', 'CLR'],
  other: ['ONS', 'JSR', 'RET'],
};
// ---------- customizable toolbar ----------
const TOOLBAR_ICONS = {
  XIC:  `<path d="M0 12H14M26 12H40M14 5V19M26 5V19"/>`,
  XIO:  `<path d="M0 12H14M26 12H40M14 5V19M26 5V19M16 17L24 7"/>`,
  OTE:  `<path d="M0 12H11M29 12H40M14 5Q6 12 14 19M26 5Q34 12 26 19"/>`,
  OTL:  `<path d="M0 12H11M29 12H40M14 5Q6 12 14 19M26 5Q34 12 26 19"/><text x="20" y="16.5" text-anchor="middle">L</text>`,
  OTU:  `<path d="M0 12H11M29 12H40M14 5Q6 12 14 19M26 5Q34 12 26 19"/><text x="20" y="16.5" text-anchor="middle">U</text>`,
  RUNG: `<path d="M3 3V21M37 3V21M3 12H37"/>`,
  BR:   `<path d="M0 6H40M8 6V18M32 6V18M8 18H32"/>`,
};
const TOOLBAR_DEFAULT = ['XIC', 'XIO', 'OTE', 'OTL', 'OTU', 'RUNG', 'BR'];
const TOOLBAR_GROUPS = [
  { g: 'Contacts',  items: ['XIC', 'XIO'] },
  { g: 'Coils',     items: ['OTE', 'OTL', 'OTU'] },
  { g: 'Structural',items: ['RUNG', 'BR'] },
  { g: 'Timer',     items: ['TON', 'TOF', 'RTO', 'TP'] },
  { g: 'Counter',   items: ['CTU', 'CTD', 'RES'] },
  { g: 'Compare',   items: ['EQU', 'NEQ', 'GRT', 'LES', 'GEQ', 'LEQ'] },
  { g: 'Math',      items: ['ADD', 'SUB', 'MUL', 'DIV', 'MOV', 'CLR'] },
  { g: 'Other',     items: ['ONS', 'JSR', 'RET'] },
];

function loadToolbar() {
  try {
    const v = JSON.parse(localStorage.getItem('esp32-ladder-toolbar'));
    if (Array.isArray(v) && v.length) return v.filter((t) => t === 'RUNG' || t === 'BR' || INSTR[t]);
  } catch (_) {}
  return [...TOOLBAR_DEFAULT];
}
function saveToolbar(list) { localStorage.setItem('esp32-ladder-toolbar', JSON.stringify(list)); }

function renderPaletteButtons() {
  const p = $('#palette');
  if (!p) return;
  [...p.querySelectorAll('[data-ins], .sep, .palcust')].forEach((el) => el.remove());
  const list = loadToolbar();
  const more = p.querySelector('.more');
  const frag = document.createDocumentFragment();
  for (const t of list) {
    const b = document.createElement('button');
    b.dataset.ins = t;
    b.title = `${t} – ${INSTR_NAMES[t] || t}${INSTR_HINT[t] ? `. ${INSTR_HINT[t]}` : ''}`;
    b.setAttribute('aria-label', INSTR_NAMES[t] || t);
    const ico = TOOLBAR_ICONS[t];
    b.innerHTML = ico ? `<svg viewBox="0 0 40 24" aria-hidden="true">${ico}</svg>` : `<span class="tbtext">${esc(t)}</span>`;
    frag.appendChild(b);
  }
  const sep = document.createElement('span');
  sep.className = 'sep';
  frag.appendChild(sep);
  const cust = document.createElement('button');
  cust.className = 'palcust';
  cust.title = 'Customize toolbar';
  cust.setAttribute('aria-label', 'Customize toolbar');
  cust.innerHTML = '&#9881;';
  cust.addEventListener('click', (e) => { e.stopPropagation(); openCustomizeToolbar(cust); });
  frag.appendChild(cust);
  p.insertBefore(frag, more);
}

function openCustomizeToolbar(anchor) {
  document.getElementById('tbcust')?.remove();
  let list = loadToolbar();
  const d = document.createElement('div');
  d.id = 'tbcust';
  d.className = 'tbcust';
  const draw = () => {
    const avail = TOOLBAR_GROUPS.map(({ g, items }) => {
      const unused = items.filter((t) => !list.includes(t));
      if (!unused.length) return '';
      return unused.map((t) => `<button class="tbadd" data-t="${esc(t)}" title="${esc(INSTR_NAMES[t] || t)}">${esc(t)}</button>`).join('');
    }).filter(Boolean).join('');
    d.innerHTML = `<h4>Toolbar instructions</h4>
      <div class="tbcust-cur">${list.map((t, i) => `<div class="tbrow">
        <span>${esc(t)} <span class="muted">${esc(INSTR_NAMES[t] || '')}</span></span>
        <div class="tbrow-btns">
          <button class="tbup" data-i="${i}" ${i === 0 ? 'disabled' : ''} title="Move up">&#8679;</button>
          <button class="tbdn" data-i="${i}" ${i === list.length - 1 ? 'disabled' : ''} title="Move down">&#8681;</button>
          <button class="tbrm" data-i="${i}" title="Remove">&times;</button>
        </div>
      </div>`).join('')}</div>
      ${avail ? `<div class="tbcust-addlabel">Add</div><div class="tbcust-avail">${avail}</div>` : ''}
      <div class="tbcust-foot">
        <button class="tbdef">Reset defaults</button>
        <button class="primary tbclose">Done</button>
      </div>`;
    d.querySelectorAll('.tbup').forEach((b) => b.addEventListener('click', () => {
      const i = +b.dataset.i; if (i > 0) { [list[i - 1], list[i]] = [list[i], list[i - 1]]; saveToolbar(list); renderPaletteButtons(); fitPalette(); draw(); }
    }));
    d.querySelectorAll('.tbdn').forEach((b) => b.addEventListener('click', () => {
      const i = +b.dataset.i; if (i < list.length - 1) { [list[i], list[i + 1]] = [list[i + 1], list[i]]; saveToolbar(list); renderPaletteButtons(); fitPalette(); draw(); }
    }));
    d.querySelectorAll('.tbrm').forEach((b) => b.addEventListener('click', () => {
      list.splice(+b.dataset.i, 1); saveToolbar(list); renderPaletteButtons(); fitPalette(); draw();
    }));
    d.querySelectorAll('.tbadd').forEach((b) => b.addEventListener('click', () => {
      list.push(b.dataset.t); saveToolbar(list); renderPaletteButtons(); fitPalette(); draw();
    }));
    d.querySelector('.tbdef')?.addEventListener('click', () => {
      list = [...TOOLBAR_DEFAULT]; saveToolbar(list); renderPaletteButtons(); fitPalette(); draw();
    });
    d.querySelector('.tbclose')?.addEventListener('click', () => d.remove());
  };
  draw();
  const ar = anchor.getBoundingClientRect();
  d.style.top = `${ar.bottom + 4}px`;
  d.style.left = `${Math.min(ar.left, window.innerWidth - 295)}px`;
  document.body.appendChild(d);
  const away = (e) => { if (!d.contains(e.target) && e.target !== anchor) { d.remove(); document.removeEventListener('pointerdown', away, true); } };
  setTimeout(() => document.addEventListener('pointerdown', away, true), 0);
}

function syncTopH() { const t = $('#topwrap'); if (t) document.documentElement.style.setProperty('--topH', t.getBoundingClientRect().height + 'px'); }
function fitPalette() {
  const p = $('#palette');
  if (!p) return;
  const show = ed() && tab === 'program';
  p.classList.toggle('hidden', !show);
  if (!show) { syncTopH(); return; }
  p.classList.remove('narrow');
  if (p.scrollWidth > p.clientWidth + 1) p.classList.add('narrow');
  syncTopH();
}
window.addEventListener('resize', () => { fitPalette(); syncTopH(); });
function onPaletteGroup(e) {
  const b = e.target.closest('[data-grp]');
  if (!b || !ed()) return;
  const r = e.forceRect || b.getBoundingClientRect();
  // More shows the same grouped list as the Insert menu, without the common instructions that are
  // already buttons on the bar beside it.
  if (b.dataset.grp === 'more') return openMenu(insertItems(false), r.left, r.bottom + 4);
  if (b.dataset.grp === 'lib') return openMenu(libraryItems(), r.left, r.bottom + 4);
  openMenu(GROUPS[b.dataset.grp].map((t) => ({ label: `<b>${t}</b>&nbsp; ${INSTR_NAMES[t]}`, fn: () => insertInstr(t), dr: { type: t } })), r.left, r.bottom + 4);
}

// Small popup with one input (used for renaming a program and for a timer interval).
function miniPrompt(x, y, title, value, cb, isNumber) {
  document.getElementById('tagdlg')?.remove();
  const d = document.createElement('div');
  d.id = 'tagdlg';
  d.className = 'tagdlg';
  d.innerHTML = `<h4>${esc(title)}</h4><input ${isNumber ? 'type="number" min="1"' : 'type="text"'} value="${esc(value)}" spellcheck="false" autocomplete="off"><div class="row"><button class="primary" data-a="ok">OK</button></div>`;
  d.style.left = `${Math.max(8, Math.min(x, window.innerWidth - 270))}px`;
  d.style.top = `${Math.max(8, Math.min(y, window.innerHeight - 140))}px`;
  const inp = d.querySelector('input');
  let done = false;
  const close = (ok) => { if (done) return; done = true; document.removeEventListener('pointerdown', away, true); d.remove(); if (ok) cb(inp.value.trim()); };
  const away = (ev) => { if (!d.contains(ev.target)) close(true); };    // clicking away keeps what was typed, like the in place editors
  d.addEventListener('click', (ev) => { if (ev.target.dataset.a === 'ok') close(true); });
  d.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); close(true); } else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); close(false); } });
  document.body.appendChild(d);
  setTimeout(() => document.addEventListener('pointerdown', away, true));
  inp.focus(); inp.select();
}

function ensureTagFor(field, value) {
  value = value.trim();
  if (!value || !validName(value) || tagByName(project, value) || project.tags.length >= DT_SIZE) return;
  return value;
}

// Edit all parameters of a box instruction (compare, math, timer, counter, JSR ...) in one popup.
function openParamDialog(path) {
  document.getElementById('tagdlg')?.remove();
  const el = getEl(project, path);
  if (!el || el.t === 'BR' || !ed()) return;
  const group = Object.values(GROUPS).find((g) => g.includes(el.t)) || [el.t];
  const hit = document.querySelector(`.elhit[data-path="${path}"]`);
  const r = hit ? hit.getBoundingClientRect() : { left: 200, bottom: 200 };
  const cur = project.programs[project.active];
  const d = document.createElement('div');
  d.id = 'tagdlg';
  d.className = 'tagdlg';
  const isTC = () => [...TIMERS, 'CTU', 'CTD', 'RES'].includes(el.t);
  // library functions: fields come from the manifest (arg0, arg1 ... and the result tag)
  const libInfo = () => (el.t === 'LIB' ? resolveLib(project, el) : null);
  const fieldsOf = () => {
    if (el.t !== 'LIB') return INSTR[el.t];
    const r = libInfo();
    return r.error ? [] : [...r.fn.args.map((_, i) => `arg${i}`), ...(r.fn.ret ? ['ret'] : [])];
  };
  const libRow = (f) => {
    const r = libInfo();
    const i = f === 'ret' ? -1 : +f.slice(3);
    const a = i >= 0 ? r.fn.args[i] : null;
    const label = a ? `${esc(a.label || a.name)} <span class="muted">${a.unit ? esc(a.unit) : a.type}</span>` : `Result tag <span class="muted">${r.fn.ret}</span>`;
    const val = a ? el.args?.[i] ?? '' : el.ret ?? '';
    const list = a ? (a.type === 'string' ? '' : 'data-sug="op"') : 'data-sug="tag"';
    if (a && a.choices) {
      const cur = String(val);
      const opts = a.choices.map((c) => `<option value="${esc(c.v)}" ${String(c.v) === cur ? 'selected' : ''}>${esc(c.t)}</option>`).join('');
      return `<label class="prow"><span>${label}</span><select data-f="${f}">${cur !== '' && !a.choices.some((c) => String(c.v) === cur) ? `<option value="${esc(cur)}" selected>${esc(cur)} (tag or value)</option>` : ''}${opts}</select><small class="perr muted" data-e="${f}">${esc(a.help || '')}</small></label>`;
    }
    return `<label class="prow"><span>${label}</span><input data-f="${f}" ${list} value="${esc(val)}" autocomplete="off" spellcheck="false"><small class="perr muted" data-e="${f}"></small></label>`;
  };
  const libHint = (f, v) => {
    const r = libInfo();
    if (f === 'ret') {
      if (v && !tagByName(project, v) && validName(v)) return 'New tag, it will be created';
      if (v && !tagByName(project, v) && !/^[A-Za-z_]\w*\.\w+$/.test(v)) return 'Not a valid tag name';
      return '';
    }
    const a = r.fn.args[+f.slice(3)];
    const h = a.help || '';
    if (!v) return a.default === '' || a.default === undefined ? 'Needed' : h;
    if (a.type === 'string') return /^".*"$/.test(v) ? h : 'Text goes in quotes, like "Hello"';
    const q = parseRef(project, v);
    return q.error ? q.error.replace(/^uses /, '') : h;
  };
  const hints = () => {
    for (const f of fieldsOf()) {
      const node = d.querySelector(`[data-e="${f}"]`);
      if (!node) continue;
      const v = (el.t === 'LIB' ? (f === 'ret' ? el.ret : el.args?.[+f.slice(3)]) : el[f] ?? '').toString().trim();
      let msg = '';
      if (el.t === 'LIB') { node.textContent = libHint(f, v); continue; }
      if (f === 'tag') {
        const t = v ? tagByName(project, v) : null;
        if (v && !t && validName(v)) msg = 'New tag, it will be created';
        else if (v && !t) msg = 'Not a valid tag name';
        else if (t && isTC()) {
          const need = el.t === 'RES' ? ['TIMER', 'COUNTER'] : [TIMERS.includes(el.t) ? 'TIMER' : 'COUNTER'];
          if (!need.includes(t.type || 'BOOL')) msg = `Needs a ${need.join(' or ').toLowerCase()} tag, this is ${(t.type || 'BOOL')}`;
        } else if (t && el.t === 'ONS' && (t.type || 'BOOL') !== 'BOOL') msg = 'Needs a BOOL memory tag';
      } else if (v) {
        const q = parseRef(project, v);
        if (q.error && /unknown tag/.test(q.error) && f === 'dest' && validName(v)) msg = 'New integer tag, it will be created';
        else if (q.error) msg = q.error.replace(/^uses /, '');
        else if (f === 'dest' && q.kind === 'const') msg = 'Destination must be a tag';
      }
      node.textContent = msg;
    }
    const pre = d.querySelector('[data-f="@preset"]');
    if (pre) { const t = tagByName(project, (el.tag || '').trim()); const ok = t && ['TIMER', 'COUNTER'].includes(t.type); pre.readOnly = !ok; pre.title = ok ? '' : 'Name the timer or counter tag first'; if (ok && document.activeElement !== pre) pre.value = t.preset ?? 0; }
  };
  const draw = () => {
    const rows = fieldsOf().map((f) => {
      if (el.t === 'LIB') return libRow(f);
      if (f === 'prog') return `<label class="prow"><span>Program to run</span><select data-f="prog"><option value="">choose...</option>${project.programs.filter((p) => p !== cur).map((p) => `<option ${el.prog === p.name ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>`;
      return `<label class="prow"><span>${PARAM_LABEL[f]}</span><input data-f="${f}" data-sug="${f === 'tag' || f === 'dest' ? 'tag' : 'op'}" value="${esc(el[f] ?? '')}" autocomplete="off" spellcheck="false"><small class="perr muted" data-e="${f}"></small></label>`;
    }).join('');
    const pre = [...TIMERS, 'CTU', 'CTD'].includes(el.t) ? `<label class="prow"><span>${TIMERS.includes(el.t) ? 'Preset (ms)' : 'Preset (counts)'}</span><input type="number" data-f="@preset"></label>` : '';
    const lr = libInfo();
    const sameInst = lr && !lr.error ? project.libs.filter((l) => l.id === lr.inst.id) : [];
    const head = lr ? (lr.error ? `<h4>LIB <span class="muted">${esc(lr.error)}</span></h4>` : `<h4>${esc(lr.fn.name)} <span class="muted">${esc(lr.fn.label || '')}</span></h4>
      <label class="prow"><span>Device</span><input data-f="lib" data-sug="list" data-sug-list="${esc(JSON.stringify(sameInst.map((l) => ({ v: l.name, k: manName(lr.man) }))))}" value="${esc(el.lib)}" autocomplete="off" spellcheck="false"><small class="perr muted" data-e="lib">which ${esc(manName(lr.man))} to use</small></label><datalist id="dlgLibs">${sameInst.map((l) => `<option value="${esc(l.name)}">`).join('')}</datalist>
      <label class="prow"><span>Instruction</span><input data-f="fn" data-sug="list" data-sug-list="${esc(JSON.stringify((lr.man.functions || []).map((f) => ({ v: f.name, k: f.label || '' }))))}" value="${esc(lr.fn.name)}" autocomplete="off" spellcheck="false" style="text-transform:uppercase"></label><datalist id="dlgFns">${lr.man.functions.map((f) => `<option value="${esc(f.name)}">${esc(f.label || '')}</option>`).join('')}</datalist>`)
      : `<h4>${el.t} <span class="muted">${esc(INSTR_NAMES[el.t])}</span></h4>`;
    d.innerHTML = `${head}
      ${rows}${pre}${INSTR_HINT[el.t] ? `<p class="muted small">${esc(INSTR_HINT[el.t])}</p>` : ''}
      <div class="row"><button class="primary" data-a="ok">OK</button></div>`;
    hints();
  };
  draw();
  d.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 270))}px`;
  let closed = false;
  const madeHere = new Set();   // tags this popup created, so retyping the name can take them back
  const close = () => { if (closed) return; closed = true; document.removeEventListener('pointerdown', away, true); d.remove(); renderAll(); };
  const away = (ev) => { if (!d.contains(ev.target) && !ev.target.closest('#tagsug') && !ev.target.closest('#dlgsug')) close(); };
  d.addEventListener('input', (e) => { // live hints while typing
    const f = e.target.dataset.f;
    if (el.t === 'LIB' && /^(arg\d+|ret)$/.test(f || '')) { if (f === 'ret') el.ret = e.target.value; else { el.args = el.args || []; el.args[+f.slice(3)] = e.target.value; } hints(); return; }
    if (f && !f.startsWith('@') && f !== 't' && f !== 'prog' && f !== 'fn' && f !== 'lib') { el[f] = e.target.value; hints(); }
  });
  d.addEventListener('change', (e) => {
    const f = e.target.dataset.f;
    if (!f) return;
    snap();
    if (el.t === 'LIB' && (f === 'lib' || f === 'fn' || f === 'ret' || /^arg\d+$/.test(f))) {
      if (f === 'lib') {
        const lr0 = libInfo(), nm = e.target.value.trim(), ni = project.libs.find((l) => l.name === nm);
        if (!ni || !lr0 || lr0.error || ni.id !== lr0.inst.id) { toast(`Pick one of: ${project.libs.filter((l) => lr0 && !lr0.error && l.id === lr0.inst.id).map((l) => l.name).join(', ')}`); e.target.value = el.lib; return; }
        el.lib = nm; changed(); draw(); return;
      }
      if (f === 'fn') {
        const lr = libInfo();
        const nv = e.target.value.trim().toUpperCase();
        const nf = (lr.man.functions || []).find((x) => x.name === nv || x.id.toUpperCase() === nv);
        if (!nf) { toast(`${lr.man.name} has no instruction ${nv}`); e.target.value = lr.fn.name; return; }
        setLibFn(el, nf);
        draw();
        d.querySelector('[data-f="fn"]')?.focus();
      } else if (f === 'ret') {
        const v = e.target.value.trim();
        el.ret = v;
        if (v && validName(v) && !tagByName(project, v) && project.tags.length < DT_SIZE) {
          const ty = libInfo().fn.ret === 'float' ? 'REAL' : libInfo().fn.ret === 'bool' ? 'BOOL' : 'INT';
          project.tags.push({ ...newTag(project, 'memory', ty), name: v });
          toast(`Created ${ty} tag ${v}`);
        }
      } else { el.args = el.args || []; el.args[+f.slice(3)] = e.target.value.trim(); }
      changed();
      hints();
      return;
    }
    if (f === 't') {
      const nv = e.target.value.trim().toUpperCase();
      if (!TYPE_LIST.includes(nv)) { toast(`Unknown instruction ${nv}`); e.target.value = el.t; return; }
      setInstrType(el, nv);
      draw();
      d.querySelector('[data-f="t"]')?.focus();
    } else if (f === '@preset') {
      const t = tagByName(project, (el.tag || '').trim());
      if (t) t.preset = Math.trunc(+e.target.value) || 0;
    } else if (f === 'prog') el.prog = e.target.value;
    else {
      const v = e.target.value.trim();
      el[f] = v;
      // a tag this popup made a moment ago that nothing uses any more (the name was retyped) does not stay behind
      for (const nm of [...madeHere]) if (!xrefUses(nm).length) { const ix = project.tags.findIndex((x) => x.name === nm); if (ix >= 0) project.tags.splice(ix, 1); madeHere.delete(nm); }
      const mk = ensureTagFor(f, v);
      if (mk && f === 'tag') {
        const type = TIMERS.includes(el.t) || el.t === 'RES' ? 'TIMER' : COUNTERS.includes(el.t) ? 'COUNTER' : 'BOOL';
        project.tags.push({ ...newTag(project, 'memory', type), name: mk }); madeHere.add(mk);
        toast(`Created ${type.toLowerCase()} tag ${mk}`);
      } else if (mk && f === 'dest' && !/^[+-]?[\d.]/.test(v) && !v.includes('.')) {
        project.tags.push({ ...newTag(project, 'memory', 'INT'), name: mk }); madeHere.add(mk);
        toast(`Created integer tag ${mk}. Change its type in Controller Tags if it should be a real.`);
      }
    }
    changed();
    hints();
  });
  d.addEventListener('click', (e) => { if (e.target.dataset.a === 'ok') close(); });
  d.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); e.target.blur?.(); close(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
  });
  document.body.appendChild(d);
  d.style.top = `${Math.max(8, Math.min(r.bottom + 6, window.innerHeight - d.offsetHeight - 10))}px`;
  setTimeout(() => document.addEventListener('pointerdown', away, true));
  // the first field you need: the tag (or first operand), not the instruction name you almost never change
  (d.querySelector('[data-f="tag"], [data-f="a"], [data-f="prog"], [data-f="lib"]') || d.querySelector('input:not([data-f="t"]):not([data-f="@preset"]), select') || d.querySelector('input, select') || d).focus();
}

// ---------- programs (files) ----------
// How a program runs is named in its tooltip and set from its right-click menu, so the chip itself stays just the name.
const progTitle = (p) => `${PROG_MODE_NAMES[p.mode]}${p.mode === 'timer' ? `, every ${p.intervalMs} ms` : ''}. Right-click to choose how it runs.`;
// Controller organizer: controller name, task scan time, library instances and the physical I/O, all linking to the tabs.
function renderSide() {
  const b = board();
  $('#ctlName').textContent = 'Controller';
  $('#taskName').innerHTML = `Main Task <small>scan ${esc(project.scanMs || 10)} ms</small>`;
  $('#taskName').title = 'Right-click to set the scan time';
  const libs = project.libs || [];
  $('#treeLibs').innerHTML = libs.length ? libs.map((l, i) => `<div class="treeitem link" role="button" tabindex="0" data-go="libview" data-lib="${i}" title="Open ${esc(l.name)}: settings, functions and the library code${l.needBy && l.needBy === board().id ? ' (needed by this board)' : ''}">${esc(l.name)}${l.needBy && l.needBy === board().id ? ' <small>board</small>' : ''}</div>`).join('') : '<div class="treeitem">none added</div>';
  const phys = project.tags.filter((t) => (t.type || 'BOOL') === 'BOOL' && t.kind !== 'memory');
  const row = (t) => `<div class="treeitem link" role="button" tabindex="0" data-go="tags" title="${esc(t.kind)} on ${esc(pinLabel(b, t.pin))}">${esc(t.name)} <small>${esc(pinLabel(b, t.pin))}</small></div>`;
  const ins = phys.filter((t) => t.kind === 'input'), outs = phys.filter((t) => t.kind === 'output');
  $('#treeIO').innerHTML = `<div class="treegrp board" title="${esc(b.name)}">${esc(b.name)}</div><div class="treegrp">Inputs (${ins.length})</div>${ins.map(row).join('')}<div class="treegrp">Outputs (${outs.length})</div>${outs.map(row).join('')}`;
}
function renderProgBar() {
  const bar = $('#progbar');
  if (!bar) return;
  bar.innerHTML = project.programs.map((p, i) => `<span role="button" tabindex="0" class="progchip ${i === project.active ? 'active' : ''} ${p.mode === 'off' ? 'off' : ''}" data-pi="${i}" title="${esc(progTitle(p))}"><span>${esc(p.name)}</span><small class="pt"></small></span>`).join('') +
    (ed() ? '<button class="mini" data-act="addprog" title="Add a program">+ Program</button>' : '');
  updateProgTimes();
}
function uniqueProgName(base) {
  let n = 1, name = base;
  while (project.programs.some((p) => p.name === name)) name = `${base}${++n}`;
  return name;
}
function onProgBarClick(e) {
  if (e.target.closest('[data-act="addprog"]') && ed()) {
    snap();
    project.programs.push({ name: uniqueProgName('Program'), mode: 'scan', intervalMs: 100, rungs: [{ comment: '', elements: [] }] });
    project.active = project.programs.length - 1;
    sel = null;
    changed();
    return;
  }
  const c = e.target.closest('.progchip');
  if (!c) return;
  project.active = +c.dataset.pi;
  tab = 'program';
  sel = null;
  persist();
  renderAll();
}
function setProgMode(i, m, x, y) {
  const p = project.programs[i];
  if (m === 'timer') {
    miniPrompt(x, y, `Run ${p.name} every (ms)`, String(p.intervalMs >= 1 ? p.intervalMs : 100), (v) => {
      const n = Math.trunc(+v);
      if (!(n >= 1)) return toast('Enter a number of milliseconds');
      snap(); p.mode = 'timer'; p.intervalMs = n; changed();
    }, true);
    return;
  }
  snap(); p.mode = m; changed();
}
function renameProgram(i, x, y) {
  const p = project.programs[i];
  miniPrompt(x, y, 'Program name', p.name, (v) => {
    if (v === p.name) return;
    if (!validName(v) || project.programs.some((q) => q !== p && q.name === v)) return toast('Program names must be unique and use letters, digits and underscore');
    snap();
    const old = p.name;
    const walk = (els) => els.forEach((el) => { if (el.t === 'BR') el.legs.forEach(walk); else if (el.t === 'JSR' && el.prog === old) el.prog = v; });
    project.programs.forEach((pg) => pg.rungs.forEach((r) => walk(r.elements)));
    p.name = v;
    changed();
  });
}
// Scan time belongs to the task, so it is set from the task's own menu (Controller Properties no longer has a card).
function setScanTime(x, y) {
  miniPrompt(x, y, 'Scan every (ms)', String(project.scanMs || 10), (v) => {
    const n = Math.min(1000, Math.max(1, Math.round(+v) || 0));
    if (!(n >= 1)) return toast('Enter 1 to 1000 milliseconds');
    if (n === project.scanMs) return;
    snap(); project.scanMs = n; changed();
    toast(`Scan time ${n} ms. Download to apply it.`);
  }, true);
}
function setRetainPeriod(x, y) {
  miniPrompt(x, y, 'Save retained tags every (s)', String(project.retainPeriod || 30), (v) => {
    const n = Math.min(65535, Math.max(1, Math.round(+v) || 0));
    if (!(n >= 1)) return toast('Enter 1 to 65535 seconds');
    if (n === project.retainPeriod) return;
    snap(); project.retainPeriod = n; changed();
    toast(`Retained tags saved every ${n} s. Download to apply it.`);
  }, true);
}
function onTaskMenu(e) {
  e.preventDefault();
  openMenu([
    { label: `Scan time (${project.scanMs || 10} ms)...`, fn: () => setScanTime(e.clientX, e.clientY) },
    { label: `Retain period (${project.retainPeriod || 30} s)...`, fn: () => setRetainPeriod(e.clientX, e.clientY) },
    { label: 'Add a program', fn: () => $('#progbar [data-act="addprog"]')?.click(), disabled: !ed() },
  ], e.clientX, e.clientY);
}

function onProgBarMenu(e) {
  const c = e.target.closest('.progchip');
  if (!c || !ed()) return;
  e.preventDefault();
  const i = +c.dataset.pi, p = project.programs[i], x = e.clientX, y = e.clientY;
  const act = project.programs[project.active];
  const modeItem = (m, label) => ({ label, check: p.mode === m, fn: () => setProgMode(i, m, x, y) });
  const swap = (a, b) => { snap(); [project.programs[a], project.programs[b]] = [project.programs[b], project.programs[a]]; project.active = project.programs.indexOf(act); changed(); };
  openMenu([
    modeItem('scan', 'Every scan'),
    modeItem('timer', p.mode === 'timer' ? `Timer based (${p.intervalMs} ms)...` : 'Timer based...'),
    modeItem('start', 'Once at start'),
    modeItem('call', 'Called only (JSR)'),
    modeItem('off', 'Disabled'),
    { sep: true },
    { label: 'Rename...', fn: () => renameProgram(i, x, y) },
    { label: 'Duplicate', fn: () => { snap(); const cp = JSON.parse(JSON.stringify(p)); cp.name = uniqueProgName(p.name + '_copy'); project.programs.splice(i + 1, 0, cp); project.active = i + 1; sel = null; changed(); } },
    { label: 'Move left', fn: () => swap(i, i - 1), disabled: i === 0 },
    { label: 'Move right', fn: () => swap(i, i + 1), disabled: i === project.programs.length - 1 },
    { sep: true },
    { label: 'Delete program', fn: async () => {
      const n = p.rungs.filter((r) => r.elements.length).length;
      if (n && !(await askConfirm(`Delete ${p.name}`, `${p.name} has ${n} rung${n === 1 ? '' : 's'} with instructions in ${n === 1 ? 'it' : 'them'}. Delete the program? Ctrl+Z brings it back.`, 'Delete', true))) return;
      if (project.programs[i] !== p) return;
      snap(); project.programs.splice(i, 1); project.active = Math.max(0, Math.min(project.active - (i < project.active ? 1 : 0), project.programs.length - 1)); sel = null; changed(); toast(`Deleted ${p.name}. Any JSR that called it now shows an error.`); }, danger: true, disabled: project.programs.length < 2 },
  ], x, y);
}

// ---------- boot ----------
async function init() {
  boards = Array.isArray(window.__BOARDS__) ? window.__BOARDS__ : [];  // no built in boards
  try { project = JSON.parse(localStorage.getItem(STORE) || 'null'); } catch { project = null; }
  const hadSaved = !!project && project.format === 'esp32-ladder';
  if (!project || project.format !== 'esp32-ladder') project = emptyProject(null);
  else adopt(project);
  setBeforeBuild(async () => { const b = board(); if (b.none) throw new Error('No board picked yet: pick or add one in Controller Properties, Board'); await boardApply(b); });

  usblink.setResolver(async (name) => { helper = helper || await helperEnv(); return pickUsbPort(helper, name); });
  trendUI = createTrendUI({ $, project: () => project, mode: () => mode, dt, toast, fail, persist: () => persist(), host: () => curHost(), hostName: () => hostName() });
  trendUI.init();
  libView = createLibView({ $, esc, getProject: () => project, getManifest, getLibDir: libDir, onRename: (ix, v) => renameInstance(ix, v), onSetting: (ix, name, v) => { snap(); project.libs[ix].settings[name] = v === null ? null : Number.isFinite(v) ? v : 0; changed(); }, pinOptions: (cur, who, st) => libPinOptions(cur, who, st), onPins: (ix, act, a, b) => libPinsAction(ix, act, a, b), suggestFirst: (n, inst) => suggestFirst(project, board(), n, inst) });
  $('#propNav').addEventListener('click', (e) => { const b = e.target.closest('button[data-sec]'); if (b) { propSec = b.dataset.sec; propLayout(); } });
  $('#projName').addEventListener('click', renameProject);
  initMenuBar();
  $('#recBanner').addEventListener('click', (e) => { if (e.target.closest('#recOk')) { snap(); delete project.recovered; persist(); renderAll(); } });
  $('#boardSel').addEventListener('change', (e) => { if (!e.target.value) return; snap(); project.board = e.target.value; changed(); toast('Board changed. Check the pin assignments in Controller Tags.'); offerRequires(board()); });
  $('#btnAddBoard').addEventListener('click', () => openAddBoard());
  $('#btnBrowseBoard').addEventListener('click', async () => { helper = helper || await helperEnv(); browseShared('board', () => openDevice()); });
  $('#btnEditBoard').addEventListener('click', () => openAddBoard(project.board));
  $('#btnBoardSkill').addEventListener('click', () => openSkillPopup('espladder-board-definition'));
  $('#modeSeg').addEventListener('change', async (e) => {
    const m = e.target.value;
    if (m === 'live' && !(await usbLiveReady())) { e.target.value = mode; return; }
    setMode(m);
  });
  $('#side').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab]'); if (b) { tab = b.dataset.tab; renderAll(); return; }
    const li = e.target.closest('.treeitem.link'); if (li) { tab = li.dataset.go; if (li.dataset.lib !== undefined) libViewIx = +li.dataset.lib; renderAll(); }
  });
  try { const st = JSON.parse(localStorage.getItem('esp32-ladder-tree') || '{}'); document.querySelectorAll('#side details[data-key]').forEach((d) => { if (st[d.dataset.key] === false) d.open = false; }); } catch { /* ignore */ }
  document.querySelectorAll('#side details[data-key]').forEach((d) => d.addEventListener('toggle', () => { try { const st = JSON.parse(localStorage.getItem('esp32-ladder-tree') || '{}'); st[d.dataset.key] = d.open; localStorage.setItem('esp32-ladder-tree', JSON.stringify(st)); } catch { /* ignore */ } }));
  $('#pill').addEventListener('click', () => { con.open = !con.open; renderConsole(); armConsoleHide(); });
  try { const t = localStorage.getItem('esp32-ladder-theme'); if (t === 'dark' || t === 'light') document.documentElement.dataset.theme = t; } catch { /* storage not available */ }
  $('#btnBack').addEventListener('click', goBack);
  $('#btnDownload').addEventListener('click', download);
  $('#devClose').addEventListener('click', closeDevice);
  $('#devModal').addEventListener('mousedown', (e) => { if (e.target === $('#devModal')) closeDevice(); });
  $('#btnRefreshPorts').addEventListener('click', async () => {
    const btn = $('#btnRefreshPorts');
    btn.classList.add('spinning'); btn.disabled = true;
    try { await refreshHelper(); toast('Port and device list refreshed'); } finally { btn.classList.remove('spinning'); btn.disabled = false; }
  });
  $('#portSel').addEventListener('change', async (e) => {
    const v = e.target.value;
    if (v === '__aota') {
      e.target.value = portKeep;
      const ip = await askAota(aotaIps()[0] || '');
      if (ip) { aotaAdd(ip); portKeep = 'aota:' + ip; portChosen = false; setUsbPref(null); drawPortList(); $('#portSel').value = portKeep; fillFwPort(); toast(`Press Download to install espLadder on ${ip}`); }
      return;
    }
    if (v === '__addr') {
      e.target.value = portKeep;
      const a = ((await askDialog({ title: 'Device address', input: { label: 'IP address or name', value: project.deviceHost }, ok: 'Use this address' })) || '').trim();
      if (a) {
        portKeep = 'wifi:' + a; portChosen = false; setUsbPref(null); project.deviceHost = a; persist();
        const show = () => { drawPortList(); if ([...$('#portSel').options].some((o) => o.value === portKeep)) $('#portSel').value = portKeep; fillFwPort(); };
        show(); await pickDevice(a); show();
      }
      return;
    }
    portKeep = v; devState = { known: false, run: false }; renderRunStop();
    portChosen = !v.startsWith('wifi:'); setUsbPref(portChosen ? v : null);   // a USB port (or "USB: auto") is remembered across reloads
    if (v.startsWith('wifi:')) { await pickDevice(v.slice(5)); fillFwPort(); return; }
    fillFwPort();
    pollUsbState();
  });
  refreshHelper();
  // Run/Stop sits beside Download: red square when running, green triangle when stopped, grey when unknown.
  $('#btnRunStop').addEventListener('click', () => runStop());
  setInterval(pollWifiState, 5000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pollWifiState(); });
  $('#fileIn').addEventListener('change', (e) => { if (e.target.files[0]) openFile(e.target.files[0]); e.target.value = ''; });
  renderPaletteButtons();
  $('#palette').addEventListener('click', (e) => { if (suppressClick) return; const b = e.target.closest('[data-ins]'); if (b) insertInstr(b.dataset.ins); });
  $('#palette').addEventListener('pointerdown', onPalettePointerDown);
  $('#rungs').addEventListener('click', onRungsClick);
  initTouch();
  initDrawer();
  $('#rungs').addEventListener('pointerdown', onRungsPointerDown);
  for (const t of ['pointerup', 'pointercancel', 'pointermove']) window.addEventListener(t, releaseRungs, true);
  $('#rungs').addEventListener('contextmenu', onContextMenu);

  document.addEventListener('pointermove', onPointerMove);
  document.addEventListener('pointerup', onPointerUp);
  document.addEventListener('pointercancel', cancelDrag);
  $('#rungs').addEventListener('input', (e) => { if (e.target.classList.contains('comment')) { project.rungs[+e.target.dataset.ri].comment = e.target.value; persist(); } });
  $('#props').addEventListener('click', (e) => {
    const a = e.target.closest('[data-act]')?.dataset.act;
    if (a === 'delel') deleteSelected();
    else if (a === 'addleg' && sel) { snap(); getEl(project, sel.path).legs.push([]); changed(); }
    else if (a === 'rmleg' && sel) { snap(); getEl(project, sel.path).legs.pop(); changed(); }
    else if (a === 'rcopy') copyRungs(false);
    else if (a === 'rcut') copyRungs(true);
    else if (a === 'rpaste') pasteRungs();
    else if (a === 'rup') moveRungs(-1);
    else if (a === 'rdown') moveRungs(1);
    else if (a === 'rdel') deleteRungs();
    else if (a === 'mvl' && sel) nudge(sel.path, -1);
    else if (a === 'mvr' && sel) nudge(sel.path, 1);
    else if (a === 'wrapprev' && sel) wrap(sel.path, -1);
    else if (a === 'wrapnext' && sel) wrap(sel.path, 1);
  });
  $('#props').addEventListener('change', (e) => {
    if (!sel || sel.kind !== 'el') return;
    if (e.target.id === 'elType') { snap(); getEl(project, sel.path).t = e.target.value; changed(); }
    else if (e.target.id === 'elTag') commitTag(sel.path, e.target.value);
  });
  $('#props').addEventListener('keydown', (e) => {
    if (e.target.id === 'elTag' && e.key === 'Enter') {
      const path = sel.path;
      commitTag(path, e.target.value);
      const { seqPath, idx } = splitElPath(path);
      sel = { kind: 'slot', seq: seqPath, idx: idx + 1 };
      renderAll();
    }
  });
  $('#tab-tags').addEventListener('change', onTagsChange);
  $('#tab-tags').addEventListener('click', onTagsClick);
  $('#tab-tags').addEventListener('keydown', onTagsKey);
  $('#tab-tags').addEventListener('contextmenu', (e) => {
    const row = e.target.closest('tr[data-ti]');
    if (!row) return;
    e.preventDefault();
    const i = +row.dataset.ti, tg = project.tags[i];
    if (!tg) return;
    const struct = ['TIMER', 'COUNTER'].includes(tg.type);
    openMenu([
      { label: 'Cross reference...', fn: () => goXref(tg.name) },
      { sep: true },
      { label: struct ? 'Force a member...' : forceOf(project, tg.name) ? 'Change the force...' : 'Force...', fn: () => (struct ? forceMemberMenu(tg.name, e.clientX, e.clientY) : forcePrompt(tg.name, e.clientX, e.clientY)), disabled: tg.kind === 'device' },
      ...(forcesOnTag(project, tg.name).length ? [{ label: struct ? `Remove forces on ${tg.name}` : `Remove force on ${tg.name}`, fn: () => doUnforceTag(tg.name) }] : []),
      { sep: true },
      { label: `Delete ${tg.name}`, danger: true, disabled: !ed(), fn: async () => {
        const uses = xrefUses(tg.name).length;
        if (uses && !(await askConfirm(`Delete ${tg.name}`, `${tg.name} is used ${uses === 1 ? 'once' : `${uses} times`} in the program. Delete it anyway? Those instructions will show errors.`, 'Delete', true))) return;
        if (project.tags[i] !== tg) return;
        snap(); project.tags.splice(i, 1); changed();
        toast(uses ? `Deleted ${tg.name}. ${uses === 1 ? 'The instruction that used it shows' : 'The instructions that used it show'} an error. Ctrl+Z brings it back.` : `Deleted ${tg.name}`);
      } },
    ], e.clientX, e.clientY);
  });
  $('#tab-tags').addEventListener('focusin', (e) => { if (e.target.matches && e.target.matches('input[data-f]')) e.target.dataset.orig = e.target.value; });  // what Escape goes back to
  $('#tab-xref').addEventListener('click', onXrefClick);
  // The search bar is a combobox: the list drops down while it has focus, and a pick puts it away.
  // Every change rebuilds the page, so the caret has to be put back where it was.
  const xrKeepFocus = () => { const f = $('#xrSearch'); if (!f) return; const at = xrefQuery.length; f.focus(); f.setSelectionRange(at, at); };
  $('#tab-xref').addEventListener('input', (e) => {
    if (e.target.id !== 'xrSearch') return;
    xrefQuery = e.target.value; xrefOpen = true; xrefHi = 0;
    renderXref(); xrKeepFocus();
  });
  $('#tab-xref').addEventListener('focusin', (e) => { if (e.target.id === 'xrSearch' && !xrefOpen) { xrefOpen = true; renderXref(); xrKeepFocus(); } });
  $('#tab-xref').addEventListener('keydown', (e) => {
    if (e.target.id !== 'xrSearch') return;
    if (e.key === 'Escape') { if (!xrefOpen) return; xrefOpen = false; renderXref(); xrKeepFocus(); e.stopPropagation(); return; }
    const list = xrefMatches();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!list.length) return;
      if (!xrefOpen) xrefOpen = true;
      else xrefHi = (xrefHi + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length;
      renderXref(); xrKeepFocus();
      $('#tab-xref .xrtag.hi')?.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (e.key === 'Enter' && xrefOpen && list[xrefHi]) { e.preventDefault(); xrefPick(list[xrefHi].name); }
  });
  // A click anywhere else puts the list away
  document.addEventListener('pointerdown', (e) => { if (xrefOpen && !e.target.closest('.xrsearch')) { xrefOpen = false; if (tab === 'xref') renderXref(); } });
  $('#tab-forces').addEventListener('click', onForcesClick);
  $('#tab-forces').addEventListener('change', onForcesChange);
  $('#forcePill').addEventListener('click', () => goTab('forces'));
  $('#tab-device').addEventListener('click', onDeviceClick);
  $('#tab-device').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'devHost') { e.preventDefault(); project.deviceHost = e.target.value.trim() || 'espladder.local'; persist(); drawPortList(); checkDevice(); } });
  $('#tab-device').addEventListener('input', (e) => {
    if (/^(ap(Mode|Ssid|Pass|Ip|Bake)|wn(Host|Ip|Gw|Mask|Dns)|wifi(Ssid|Pass))$/.test(e.target.id)) { readNetFields(); netReach(); }
    if (/^mqSp(Group|Node|Dev)$/.test(e.target.id)) $('#mqSpSum').textContent = spSummary({ group: $('#mqSpGroup').value, node: $('#mqSpNode').value, device: $('#mqSpDev').value }, { group: mq.cfg?.spdefgroup, node: mq.cfg?.spdefnode }, mqWords());
  });
  $('#tab-device').addEventListener('change', async (e) => {
    // A typed Device address is kept when you leave the box, not only when you press one of the card's buttons.
    if (e.target.id === 'devHost') { project.deviceHost = e.target.value.trim() || 'espladder.local'; persist(); drawPortList(); return; }
    // Picking a different route in the Firmware card overrides the top bar until the top bar changes.
    if (e.target.id === 'wnFixed') { $('#wnFixRest').hidden = !e.target.checked; readNetFields(); netReach(); return; }
    if (/^ap(Mode|Bake)$/.test(e.target.id)) { readNetFields(); netReach(); return; }
    if (e.target.id === 'mqAnn') { $('#mqAnnRest').hidden = !e.target.checked; mqBaseShow(); return; }
    if (e.target.id === 'mqEn') { for (const id of ['#mqRest', '#mqHelp', '#mqSpBox']) $(id).hidden = !e.target.checked; return; }
    if (e.target.id === 'mqSp') { $('#mqSpRest').hidden = !e.target.checked; mqBaseShow(); mqHelpShow(); return; }
    if (e.target.id === 'mqPlain') { $('#mqPlainRest').hidden = !e.target.checked; mqBaseShow(); mqHelpShow(); return; }
    if (e.target.id !== 'otaFile' || !e.target.files[0]) return;
    const f = e.target.files[0]; e.target.value = '';
    const hostEl = $('#devHost'); if (hostEl) { project.deviceHost = hostEl.value.trim() || 'espladder.local'; persist(); }
    await otaSend(f);
  });
  $('#tab-libs').addEventListener('click', onLibsClick);
  $('#tab-libs').addEventListener('change', onLibsChange);

  // Open a floating input at the selected slot so the user can type an instruction abbreviation.
  // The selection is resolved to a concrete slot first, so Enter inserts at exactly that position.
  function openAbbrevInput(firstChar) {
    if (!sel || !ed() || tab !== 'program') return;
    let seq, idx;
    if (sel.kind === 'slot') {
      seq = sel.seq; idx = sel.idx;
    } else if (sel.kind === 'el') {
      const sp = splitElPath(sel.path);
      seq = sp.seqPath; idx = sp.idx + 1;
    } else if (sel.kind === 'rung') {
      const ri = Math.max(sel.a, sel.b);
      seq = `r${ri}`; idx = project.rungs[ri].elements.length;
    } else { return; }
    const slotEl = document.querySelector(`.slothit[data-seq="${seq}"][data-idx="${idx}"]`);
    if (!slotEl) return;
    sel = { kind: 'slot', seq, idx };
    const r = slotEl.getBoundingClientRect();
    const inp = document.createElement('input');
    inp.id = 'tagedit';
    inp.className = 'tagedit';
    inp.value = firstChar.toUpperCase();
    inp.style.left = `${r.left}px`;
    inp.style.width = `${Math.max(r.width, 80)}px`;
    inp.style.top = `${r.top}px`;
    inp.setAttribute('autocomplete', 'off');
    inp.spellcheck = false;
    document.body.appendChild(inp);
    inp.setSelectionRange(inp.value.length, inp.value.length);
    inp.focus();
    const abbrevs = TYPE_LIST.concat(['BR']);
    const sug = document.createElement('div');
    sug.id = 'tagsug';
    sug.className = 'tagsug';
    document.body.appendChild(sug);
    let items = [], hi = 0;
    const drawSug = () => {
      const q = inp.value.trim().toUpperCase();
      const byStart = abbrevs.filter((a) => a.startsWith(q));
      const byName = abbrevs.filter((a) => !a.startsWith(q) && (INSTR_NAMES[a] || '').toLowerCase().includes(q.toLowerCase()));
      items = [...byStart, ...byName].slice(0, 8).map((v) => ({ v, k: INSTR_NAMES[v] || '' }));
      hi = items.length ? Math.min(hi, items.length - 1) : -1;
      if (!items.length) { sug.style.display = 'none'; return; }
      sug.innerHTML = items.map((x, i) => `<div class="sugitem ${i === hi ? 'hi' : ''}" data-i="${i}"><b>${esc(x.v)}</b><span>${esc(x.k)}</span></div>`).join('');
      const ir = inp.getBoundingClientRect();
      sug.style.display = 'block';
      sug.style.left = `${ir.left}px`; sug.style.top = `${ir.bottom + 2}px`; sug.style.width = `${Math.max(ir.width, 170)}px`;
    };
    let done = false;
    const finish = (save) => {
      if (done) return;
      done = true;
      sug.remove(); inp.remove();
      if (save) {
        const chosen = hi >= 0 && items[hi] ? items[hi].v : inp.value.trim().toUpperCase();
        if (abbrevs.includes(chosen)) insertInstr(chosen, null, false, { noSnap: true });
        else if (items.length === 1) insertInstr(items[0].v, null, false, { noSnap: true });
        else toast(`Unknown instruction: ${inp.value.trim().toUpperCase()}`);
      }
    };
    inp.addEventListener('input', () => { hi = 0; drawSug(); });
    inp.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); ev.stopPropagation(); finish(true); }
      else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); finish(false); }
      else if (ev.key === 'ArrowDown') { ev.preventDefault(); hi = Math.min(items.length - 1, hi + 1); drawSug(); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); hi = Math.max(0, hi - 1); drawSug(); }
      else if (ev.key === 'Tab') { ev.preventDefault(); if (items.length) { inp.value = items[hi >= 0 ? hi : 0].v; inp.setSelectionRange(inp.value.length, inp.value.length); drawSug(); } }
    }, true);
    sug.addEventListener('mousedown', (ev) => {
      const d = ev.target.closest('[data-i]');
      if (!d) return;
      ev.preventDefault();
      inp.value = items[+d.dataset.i].v;
      finish(true);
    });
    inp.addEventListener('blur', () => { if (!done) setTimeout(() => finish(false), 120); });
    drawSug();
  }

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (e.shiftKey) saveAsFile(); else saveFile(); return; }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'o' && !document.querySelector('.modal:not(.hidden)')) { e.preventDefault(); openProjectFile(); return; }
    if (e.key === 'Escape') { cancelDrag(); closeMenu(); if (!$('#helpModal').classList.contains('hidden')) { $('#hpClose')?.click(); return; } if (!$('#prefModal').classList.contains('hidden')) { $('#pfClose')?.click(); return; } if (!devModal().classList.contains('hidden') && $('#dlModal').classList.contains('hidden')) closeDevice(); }
    // A dialog swallows the keyboard. Before this only Controller Properties did, so Delete with Preferences
    // (or Help, Skills, Updates) open emptied the rung selected on the page behind it. `.tagdlg` is the small
    // tag and parameter popup, which is not a .modal but takes the keyboard the same way.
    if (document.querySelector('.modal:not(.hidden)') || document.getElementById('tagdlg') || document.getElementById('tagstbl') || menuEls.length) return;
    const tag = e.target.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(e.shiftKey); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); undo(true); return; }
    if (tab !== 'program' || !ed()) return;
    const k = e.key.toLowerCase();
    const mod = e.ctrlKey || e.metaKey;
    if (mod && k === 'c' && sel?.kind === 'rung') { e.preventDefault(); return copyRungs(false); }
    if (mod && k === 'x' && sel?.kind === 'rung') { e.preventDefault(); return copyRungs(true); }
    if (mod && (k === 'c' || k === 'x') && sel?.kind === 'el') { e.preventDefault(); return copyEl(k === 'x'); }
    if (mod && k === 'v') { e.preventDefault(); if (elClip && sel) return pasteEl(); return pasteRungs(); }
    if (mod && k === 'a') { e.preventDefault(); sel = { kind: 'rung', a: 0, b: project.rungs.length - 1 }; return renderAll(); }
    if (e.altKey && sel?.kind === 'rung' && (k === 'arrowup' || k === 'arrowdown')) { e.preventDefault(); return moveRungs(k === 'arrowup' ? -1 : 1); }
    // With something selected, Up and Down walk the rungs (Shift extends the selection); with nothing selected they
    // scroll the page as usual. Enter or F2 edits the selected instruction.
    if (sel && !mod && !e.altKey && (k === 'arrowup' || k === 'arrowdown') && !(e.target.closest && e.target.closest('[role="button"], button, summary'))) {
      e.preventDefault();
      const cur = sel.kind === 'rung' ? sel.b : +(/^r(\d+)/.exec(sel.path || sel.seq || '')?.[1] ?? 0);
      const nx = Math.max(0, Math.min(project.rungs.length - 1, cur + (k === 'arrowdown' ? 1 : -1)));
      sel = e.shiftKey && sel.kind === 'rung' ? { kind: 'rung', a: sel.a, b: nx } : { kind: 'rung', a: nx, b: nx };
      renderAll();
      document.querySelector(`.rung[data-ri="${nx}"]`)?.scrollIntoView({ block: 'nearest' });
      return;
    }
    if ((k === 'enter' || k === 'f2') && sel?.kind === 'el' && !(e.target.closest && e.target.closest('button, [role="button"], summary'))) { e.preventDefault(); const c = getEl(project, sel.path); if (c && c.t !== 'BR') return editInline(sel.path, isBox(c.t) ? 'params' : 'tag'); }
    if (!e.ctrlKey && !e.metaKey && !e.altKey && /^[a-z]$/.test(k) && sel) {
      e.preventDefault();
      openAbbrevInput(k);
    } else if (k === 'delete' || k === 'backspace') { e.preventDefault(); deleteSelected(); }
    else if (k === 'arrowleft') { e.preventDefault(); if (e.altKey && sel?.kind === 'el') nudge(sel.path, -1); else moveSlot(-1); }
    else if (k === 'arrowright') { e.preventDefault(); if (e.altKey && sel?.kind === 'el') nudge(sel.path, 1); else moveSlot(1); }
  });

  // A copy run from the source folder says so. The badge is made here, only when the helper reports kind "dev", so no
  // installed copy (which has VERSION.json beside it) can show it and there is nothing to strip out of a release.
  helperEnv().then((e) => {
    if (!e || e.kind !== 'dev') return;
    document.title = 'DEV ' + document.title;
    const b = document.createElement('span');
    b.className = 'devbadge'; b.textContent = 'DEV'; b.title = 'Running from the source folder (port ' + location.port + '), not the installed espLadder';
    $('#projName').before(b);
  });

  let rz; window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { refreshRungs(); fitComments(); }, 120); });
  $('#palette').addEventListener('click', onPaletteGroup);
  $('#progbar').addEventListener('click', onProgBarClick);
  $('#progbar').addEventListener('contextmenu', onProgBarMenu);
  $('#taskName').addEventListener('contextmenu', onTaskMenu);
  $('#progbar').addEventListener('dblclick', (e) => { const c = e.target.closest('.progchip'); if (c && ed()) renameProgram(+c.dataset.pi, e.clientX, e.clientY); });
  initConsole();
  initModals();
  if (BOARD) { $('#portSel').style.display = 'none'; project.deviceHost = location.host; }
  changed(true);
  if (BOARD) boardStart(hadSaved).then(restoreMode); else restoreMode();
  if (hadSaved) offerRequires(board(), false);
}

// First thing on a page the board serves: the controller is the one it was loaded from, and a browser that has no
// saved project of its own (a phone or tablet opened it for the first time) takes the project the board keeps.
// A browser that does have one keeps it, so edits made here are never replaced behind your back; the status pill
// says when it differs from what is running and Controller > Read program from controller still opens the board's copy.
async function boardStart(hadSaved) {
  const host = location.host;
  let info;
  try { info = await dev.getInfo(host); } catch { cons('error', 'This controller did not answer, so the editor opened without its program.', false); return; }
  if (hadSaved) return;
  if (info.proj > 0) {
    try {
      const bytes = await dev.getProject(host);
      if (bytes) {
        const u = await unpackProject(bytes);
        openRecovered({ host, info, crc: u.crc, savedAt: u.savedAt, project: u.project });
        cons('info', 'Opened the project the controller keeps.');
        return;
      }
    } catch (e) { cons('error', 'Could not read the project the controller keeps: ' + (e && e.message || e), false); }
  } else if (info.hasProgram) {
    cons('info', 'The controller runs a program, but it has no stored project (it was loaded before it kept one), so only a blank project could be opened. Download once from the computer to give it one.');
  }
  if (info.board && allBoards().some((b) => b.id === info.board)) { project.board = info.board; changed(); offerRequires(board()); }
}

// Online is remembered across a reload (owner: a refresh dropped him back to Edit and he lost the live view).
// It is not entered blind: the board has to answer first, otherwise a page load would start polling something
// that is not there. Simulate is NOT restored, a reload would silently start running the program.
async function restoreMode() {
  let want = null;
  try { want = localStorage.getItem('esp32-ladder-mode'); } catch { /* storage may be blocked */ }
  if (BOARD && !want) want = 'live';   // a controller's own page is for watching and editing the running program
  if (want !== 'live' || !curHost()) return;
  try {
    await dev.getInfo(curHost());
  } catch {
    cons('info', `Was in Online mode last time, but ${hostName()} did not answer, so this opened in Edit mode.`);
    return;
  }
  $('#modeSeg').value = 'live';
  setMode('live');
  cons('info', `Back in Online mode with ${hostName()}.`);
}

init();
