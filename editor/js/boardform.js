// The board form: the window behind "Add board" and "Edit board". Two views of one definition: Form and JSON.
// The definition is kept as the object it came from. The form changes only the field a person touches, so whatever the
// form does not show (unknown fields, a library's settings, a pin's other keys) stays as it was, and opening a board and
// saving it without a change gives the same definition. checkBoard (boardcheck.js) still says what is wrong.

import { CHIPS } from './boardcheck.js';
import { LIMITS } from './package.js';

const PIONEER = 'https://github.com/pioarduino/platform-espressif32/releases/download/53.03.13/platform-espressif32.zip';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---- chips: the usual usable pins, the reserved ones, the boot pins' warnings and the build settings ----
const io = (pin, warn) => ({ pin, caps: 'io', ...(warn ? { warn } : {}) });
const range = (a, b, skip = [], warns = {}) => { const o = []; for (let n = a; n <= b; n++) if (!skip.includes(n)) o.push(io(n, warns[n])); return o; };
const resv = (a, b, why) => range(a, b).map((p) => ({ pin: p.pin, why }));
const inOnly = (pin) => ({ pin, caps: 'i', warn: 'Input only, no pull resistors' });
// Chips the firmware can build: ESP32, S3 and C3 on the stock platform, C6 on the pioarduino platform (Arduino core 3).
export const CHIP_TEMPLATES = {
  'ESP32': () => ({
    chip: 'ESP32', network: ['wifi'],
    pins: [io(0, 'BOOT button, boot strap'), io(2, 'Boot strap, on-board LED on most boards'), io(4), io(5, 'Boot strap'), io(12, 'Boot strap, must be low at boot'),
      ...range(13, 14), io(15, 'Boot strap'), ...range(16, 19), ...range(21, 23), ...range(25, 27), ...range(32, 33), inOnly(34), inOnly(35), inOnly(36), inOnly(39)],
    reserved: [{ pin: 1, why: 'UART0 TX' }, { pin: 3, why: 'UART0 RX' }, ...resv(6, 11, 'Flash')],
    pio: { board: 'esp32dev', flags: [], extra: ['board_build.partitions = default.csv'] },
  }),
  'ESP32-S3': () => ({
    chip: 'ESP32-S3', network: ['wifi'],
    pins: [io(0, 'BOOT button, boot strap'), ...range(1, 18, [], { 3: 'Boot strap' }), io(21), ...range(38, 42), io(45, 'Boot strap (flash voltage)'), io(46, 'Boot strap'), io(47), io(48)],
    reserved: [{ pin: 19, why: 'USB D-' }, { pin: 20, why: 'USB D+' }, ...resv(26, 32, 'Flash / PSRAM'), ...resv(33, 37, 'Octal PSRAM on some modules'), { pin: 43, why: 'UART0 TX' }, { pin: 44, why: 'UART0 RX' }],
    pio: { board: 'esp32-s3-devkitc-1', flags: ['-DARDUINO_USB_CDC_ON_BOOT=1'], extra: ['board_build.partitions = default.csv'] },
  }),
  'ESP32-C3': () => ({
    chip: 'ESP32-C3', network: ['wifi'],
    pins: [io(0), io(1), io(2, 'Boot strap'), ...range(3, 7), io(8, 'Boot strap'), io(9, 'BOOT button, boot strap'), io(10)],
    reserved: [...resv(11, 17, 'Flash'), { pin: 18, why: 'USB D-' }, { pin: 19, why: 'USB D+' }, { pin: 20, why: 'UART0 RX' }, { pin: 21, why: 'UART0 TX' }],
    pio: { board: 'esp32-c3-devkitm-1', flags: ['-DARDUINO_USB_CDC_ON_BOOT=1'], extra: ['board_build.partitions = default.csv'] },
  }),
  'ESP32-C6': () => ({
    chip: 'ESP32-C6', network: ['wifi'],
    pins: [...range(0, 3), io(4, 'Boot strap'), io(5, 'Boot strap'), ...range(6, 7), io(8, 'Boot strap'), io(9, 'BOOT button, boot strap'), ...range(10, 11), io(14), io(15, 'Boot strap'), ...range(18, 23)],
    reserved: [{ pin: 12, why: 'USB D-' }, { pin: 13, why: 'USB D+' }, { pin: 16, why: 'UART0 TX' }, { pin: 17, why: 'UART0 RX' }, ...resv(24, 30, 'Flash')],
    pio: { platform: PIONEER, board: 'esp32-c6-devkitc-1', flags: ['-DARDUINO_USB_CDC_ON_BOOT=1'], extra: ['board_build.partitions = default.csv'] },
  }),
};
export const TEMPLATE_CHIPS = Object.keys(CHIP_TEMPLATES);

// A new board's definition: the chip's template with an empty name. The id is made from the name.
export function newBoardDef(chip) {
  const t = (CHIP_TEMPLATES[chip] || CHIP_TEMPLATES['ESP32-S3'])();
  return { format: 'espladder-board', id: '', name: '', chip: t.chip, network: t.network, pins: t.pins, reserved: t.reserved, pio: t.pio };
}
// The id for a new board's name: lower case letters, digits and underscores, 3 to 40 long, not one that is taken.
export function idFromName(name, taken = () => false) {
  let id = String(name || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  if (!id) return '';
  if (id.length < 3) id = (id + '_board').slice(0, 40);
  for (let n = 2; taken(id); n++) id = `${id.replace(/_\d+$/, '').slice(0, 36)}_${n}`;
  return id;
}

// JSON text of a definition, and a definition from text (a code fence around it is taken off). { def } or { error }.
export const boardText = (def) => JSON.stringify(def, null, 2);
export function parseBoardText(text) {
  let def;
  try { def = JSON.parse(String(text).trim().replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch (er) { return { error: `That is not valid JSON: ${er.message}` }; }
  if (!def || typeof def !== 'object' || Array.isArray(def)) return { error: 'That is not a board definition (it must be a JSON object, { ... }).' };
  return { def };
}

// Which field an error of checkBoard is about: a key the form puts on that field, or null (shown at the bottom).
export function errorKey(msg, isNew = false) {
  let m;
  if (/^"name"/.test(msg)) return 'name';
  if (/^"id"/.test(msg)) return isNew ? 'name' : null;
  if (/^"chip"/.test(msg)) return 'chip';
  if ((m = msg.match(/^"ethernet\.(\w+)"/))) return `eth.${m[1]}`;
  if (/^"ethernet"/.test(msg) || /^"network" lists ethernet/.test(msg)) return 'eth.chip';
  if (/^"network"/.test(msg)) return 'network';
  if (/^"led/.test(msg)) return 'led';
  if ((m = msg.match(/^"battery\.(\w+)"/))) return `battery.${m[1]}`;
  if (/^"battery"/.test(msg)) return 'battery.pin';
  if (/"i2c"/.test(msg)) return 'i2c';
  if ((m = msg.match(/^"pio\.(\w+)"/))) return `pio.${m[1]}`;
  if (/^"pio"/.test(msg)) return 'pio.board';
  if ((m = msg.match(/^pins\[(\d+)\]/))) return `pin:${m[1]}`;
  if ((m = msg.match(/^pins pin (\d+):/)) || (m = msg.match(/^pin (\d+) is listed twice/))) return `pinno:${m[1]}`;
  if ((m = msg.match(/^pin (\d+) is both usable and reserved/))) return `resno:${m[1]}`;
  if (/^"pins"/.test(msg)) return 'pins';
  if (/^"reserved" must/.test(msg)) return 'reserved';
  if ((m = msg.match(/^reserved\[(\d+)\]/))) return `res:${m[1]}`;
  if ((m = msg.match(/^requires\[(\d+)\]/))) return `req:${m[1]}`;
  if ((m = msg.match(/^requires "(\w+)"/)) || (m = msg.match(/^requires lists "(\w+)"/))) return `reqid:${m[1]}`;
  if (/^"requires"/.test(msg)) return 'requires';
  return null;
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (v === null || v === undefined ? '' : String(v)));
const options = (list, value) => {
  const have = list.some(([v]) => v === value);
  return (have || value === undefined ? '' : `<option value="${esc(value)}" selected>${esc(value)}</option>`)
    + list.map(([v, t]) => `<option value="${esc(v)}"${v === value ? ' selected' : ''}>${esc(t)}</option>`).join('');
};
const CAPS = [['io', 'Input or output'], ['i', 'Input only'], ['o', 'Output only']];
const PULLS = [['', 'No pull'], ['up', 'Pull up'], ['down', 'Pull down']];
const LED_KINDS = [['', 'None'], ['plain', 'Plain'], ['rgb', 'RGB'], ['rgbs', 'RGB, red and green swapped']];
const ETH_CLK = [['gpio0_in', 'GPIO0 in'], ['gpio0_out', 'GPIO0 out'], ['gpio16_out', 'GPIO16 out'], ['gpio17_out', 'GPIO17 out']];

function ledKind(led) {
  if (led === undefined || led === null) return '';
  if (typeof led === 'number') return 'plain';
  if (led && led.type === 'rgb') return led.order === 'rgb' ? 'rgbs' : 'rgb';
  return led && led.type === 'plain' ? 'plain' : '';
}
const ledPin = (led) => (typeof led === 'number' ? led : (led && typeof led === 'object' ? led.pin : undefined));
const ethFields = (x) => (x && x.chip === 'lan8720' ? [['mdc', 'MDC'], ['mdio', 'MDIO'], ['power', 'Power'], ['addr', 'Address']] : [['cs', 'CS'], ['sck', 'SCK'], ['miso', 'MISO'], ['mosi', 'MOSI'], ['int', 'INT'], ['rst', 'RST']]);

// The HTML of the form for a definition. isNew: the chip list is the four templates, else every chip.
export function formHtml(def, isNew) {
  const d = def, net = Array.isArray(d.network) ? d.network : [];
  const n = (a, v, extra = '') => `<input type="number" min="0" max="54" inputmode="numeric" data-a="${a}" value="${esc(num(v))}" ${extra}>`;
  const row = (label, body, key, id) => `<div class="fg"${key ? ` data-err="${key}"` : ''}><label${id ? ` for="${id}"` : ''}>${label}</label><div class="bfcell">${body}</div></div>`;
  const chips = isNew ? TEMPLATE_CHIPS : CHIPS;
  let h = '';
  h += row('Name', `<input id="bfName" data-a="name" value="${esc(d.name)}" maxlength="80" spellcheck="false" autocomplete="off" placeholder="The name of the board">`, 'name', 'bfName');
  h += row('Chip', `<select id="bfChip" data-a="chip">${options(chips.map((c) => [c, c]), d.chip)}</select>`, 'chip', 'bfChip');
  const x = d.ethernet && typeof d.ethernet === 'object' ? d.ethernet : null;
  h += row('Network', `<label class="chk"><input type="checkbox" data-a="net.wifi"${net.includes('wifi') ? ' checked' : ''}> WiFi</label><label class="chk"><input type="checkbox" data-a="net.ethernet"${net.includes('ethernet') ? ' checked' : ''}> Ethernet</label>`, 'network');
  if (net.includes('ethernet')) {
    h += row('Ethernet chip', `<select data-a="eth.chip" id="bfEth">${options([['w5500', 'W5500 (SPI)'], ['lan8720', 'LAN8720 (the ESP32 port)']], x ? x.chip : undefined)}</select>`, 'eth.chip', 'bfEth');
    h += `<div class="fg" data-err="eth.pins"><span class="lbl">Ethernet pins</span><div class="bfcell">${ethFields(x).map(([k, t]) => `<label class="bfpin" data-err="eth.${k}">${t} ${n('eth.' + k, x ? x[k] : undefined, `aria-label="Ethernet ${t}"`)}</label>`).join('')}`
      + (x && x.chip === 'lan8720' ? `<label class="bfpin" data-err="eth.clock">Clock <select data-a="eth.clock" aria-label="Ethernet clock">${options(ETH_CLK, x.clock)}</select></label>` : '') + '</div></div>';
  }
  const lp = ledPin(d.led), lk = ledKind(d.led);
  h += row('Status light', `<select data-a="led.kind" id="bfLed">${options(LED_KINDS, lk)}</select>${lk ? `<label class="bfpin">Pin ${n('led.pin', lp, 'aria-label="Status light pin"')}</label>` : ''}`, 'led', 'bfLed');
  const i2 = d.i2c && typeof d.i2c === 'object' ? d.i2c : {};
  h += row('I2C wires', `<label class="bfpin" data-err="i2c">SDA ${n('i2c.sda', i2.sda, 'aria-label="I2C SDA pin"')}</label><label class="bfpin">SCL ${n('i2c.scl', i2.scl, 'aria-label="I2C SCL pin"')}</label>`, 'i2c');
  const b = d.battery && typeof d.battery === 'object' ? d.battery : {};
  h += `<div class="fg"><span class="lbl">Battery</span><div class="bfcell"><label class="bfpin" data-err="battery.pin">Pin ${n('bat.pin', b.pin, 'aria-label="Battery pin"')}</label>`
    + `<label class="bfpin" data-err="battery.ratio">Divider ratio <input type="number" step="any" min="0.5" max="50" data-a="bat.ratio" value="${esc(num(b.ratio))}" aria-label="Battery divider ratio"></label>`
    + `<label class="bfpin" data-err="battery.enable">Enable pin ${n('bat.enable', b.enable, 'aria-label="Battery enable pin"')}</label>`
    + (b.enable !== undefined ? `<label class="bfpin" data-err="battery.enableLevel">Enabled when <select data-a="bat.level" aria-label="Battery enable level">${options([['0', 'Low'], ['1', 'High']], String(b.enableLevel ?? 0))}</select></label>` : '') + '</div></div>';

  const pins = Array.isArray(d.pins) ? d.pins : [];
  h += `<h4 class="bfh" data-err="pins">Pins</h4><p class="muted small">The pins a program may use. On when low: the part is on when the pin reads low.</p>`;
  h += `<div class="bfscroll"><table class="bftab"><thead><tr><th>Pin</th><th>Direction</th><th>Name</th><th>On when low</th><th>Pull</th><th>Warning</th><th></th></tr></thead><tbody>`
    + pins.map((p, i) => {
      p = p && typeof p === 'object' ? p : {};
      return `<tr data-err="pin:${i}" data-pinno="${esc(p.pin)}"><td data-l="Pin">${n(`pin.${i}.pin`, p.pin, 'aria-label="Pin number"')}</td>`
        + `<td data-l="Direction"><select data-a="pin.${i}.caps" aria-label="Direction of pin ${esc(p.pin)}">${options(CAPS, p.caps)}</select></td>`
        + `<td data-l="Name"><input data-a="pin.${i}.name" value="${esc(p.name)}" maxlength="16" spellcheck="false" aria-label="Name of pin ${esc(p.pin)}"></td>`
        + `<td data-l="On when low" class="c"><input type="checkbox" data-a="pin.${i}.invert"${p.invert ? ' checked' : ''} aria-label="Pin ${esc(p.pin)} is on when low"></td>`
        + `<td data-l="Pull"><select data-a="pin.${i}.pull" aria-label="Pull of pin ${esc(p.pin)}">${options(PULLS, p.pull === 'up' || p.pull === 'down' ? p.pull : '')}</select></td>`
        + `<td data-l="Warning"><input data-a="pin.${i}.warn" value="${esc(p.warn)}" maxlength="80" spellcheck="false" aria-label="Warning of pin ${esc(p.pin)}"></td>`
        + `<td class="c"><button class="mini" data-a="pin.${i}.del" title="Remove this pin" aria-label="Remove pin ${esc(p.pin)}">Remove</button></td></tr>`;
    }).join('') + `</tbody></table></div><div class="row"><button data-a="pin.add">Add pin</button></div>`;

  const res = Array.isArray(d.reserved) ? d.reserved : [];
  h += `<details class="bfdet" data-det="reserved" data-err="reserved"><summary>Reserved pins (${res.length})</summary><p class="muted small">Pins that would break the board: flash, PSRAM, USB, UART0. A tag cannot use them.</p>`
    + `<div class="bfscroll"><table class="bftab"><thead><tr><th>Pin</th><th>Why</th><th></th></tr></thead><tbody>`
    + res.map((p, i) => { p = p && typeof p === 'object' ? p : {}; return `<tr data-err="res:${i}" data-resno="${esc(p.pin)}"><td data-l="Pin">${n(`res.${i}.pin`, p.pin, 'aria-label="Reserved pin number"')}</td><td data-l="Why"><input data-a="res.${i}.why" value="${esc(p.why)}" maxlength="80" spellcheck="false" aria-label="Why pin ${esc(p.pin)} is reserved"></td><td class="c"><button class="mini" data-a="res.${i}.del" aria-label="Remove reserved pin ${esc(p.pin)}">Remove</button></td></tr>`; }).join('')
    + `</tbody></table></div><div class="row"><button data-a="res.add">Add reserved pin</button></div></details>`;

  const reqs = Array.isArray(d.requires) ? d.requires : [];
  h += `<h4 class="bfh" data-err="requires">Libraries the board needs</h4><p class="muted small">A chip on the board that a program uses, like a relay or input expander. Its ID is in the library's About box (Copy ID and version).</p>`;
  h += reqs.map((r0, i) => {
    const r = typeof r0 === 'string' ? { id: r0 } : (r0 && typeof r0 === 'object' ? r0 : {});
    const lp = Array.isArray(r.pins) ? r.pins : [];
    const st = r.settings && typeof r.settings === 'object' ? Object.entries(r.settings).map(([k, v]) => `${k} ${v}`).join(', ') : '';
    return `<div class="bflib" data-err="req:${i}" data-reqid="${esc(r.id)}"><div class="bflibhead"><label class="bfpin" data-err="reqid">ID <input data-a="req.${i}.id" value="${esc(r.id)}" spellcheck="false" aria-label="Library ID"></label>`
      + `<label class="bfpin">Version <input data-a="req.${i}.version" value="${esc(r.version)}" placeholder="1.0.0" size="8" spellcheck="false" aria-label="Library version, a minimum"></label>`
      + `<button class="mini" data-a="req.${i}.del" aria-label="Remove library ${esc(r.id)}">Remove</button></div>`
      + (st ? `<p class="muted small">Settings kept as they are: ${esc(st)}. Change them in the JSON view.</p>` : '')
      + (lp.length ? `<div class="bfscroll"><table class="bftab"><thead><tr><th>Place</th><th>Number</th><th>Name</th><th></th></tr></thead><tbody>${lp.map((p, k) => { p = p && typeof p === 'object' ? p : {}; return `<tr data-err="reqpin:${i}:${k}"><td data-l="Place"><input type="number" min="0" max="63" data-a="rp.${i}.${k}.ch" value="${esc(num(p.ch))}" aria-label="Place on the library"></td><td data-l="Number"><input type="number" min="100" max="9999" data-a="rp.${i}.${k}.number" value="${esc(num(p.number))}" aria-label="Pin number"></td><td data-l="Name"><input data-a="rp.${i}.${k}.name" value="${esc(p.name)}" maxlength="16" spellcheck="false" aria-label="Pin name"></td><td class="c"><button class="mini" data-a="rp.${i}.${k}.del" aria-label="Remove this library pin">Remove</button></td></tr>`; }).join('')}</tbody></table></div>` : '')
      + `<div class="row"><button class="mini" data-a="rp.${i}.add">Add pin</button></div></div>`;
  }).join('');
  h += `<div class="row"><button data-a="req.add"${reqs.length >= LIMITS.libs ? ' disabled' : ''}>Add library</button></div>`;

  const pio = d.pio && typeof d.pio === 'object' ? d.pio : {};
  const lines = (v) => (Array.isArray(v) ? v.join('\n') : '');
  h += `<details class="bfdet" data-det="pio"><summary>Build settings</summary>`
    + row('PlatformIO board', `<input id="bfPioBoard" data-a="pio.board" value="${esc(pio.board)}" spellcheck="false" placeholder="esp32dev">`, 'pio.board', 'bfPioBoard')
    + row('Build flags', `<textarea rows="3" id="bfFlags" data-a="pio.flags" spellcheck="false" placeholder="-DNAME=value">${esc(lines(pio.flags))}</textarea><span class="muted small">One per line.</span>`, 'pio.flags', 'bfFlags')
    + row('Extra settings', `<textarea rows="3" id="bfExtra" data-a="pio.extra" spellcheck="false" placeholder="board_build.partitions = default.csv">${esc(lines(pio.extra))}</textarea><span class="muted small">One per line, like board_build.partitions = default.csv.</span>`, 'pio.extra', 'bfExtra')
    + row('Platform', `<input id="bfPlat" data-a="pio.platform" value="${esc(pio.platform)}" spellcheck="false" placeholder="espressif32">`, 'pio.platform', 'bfPlat')
    + '</details>';
  return h;
}

// ---- the window's body ----
// host: an element. opts: { def (to edit, or null for a new board), taken(id) true when an id is a board already }.
// Returns { def(), blank(), showErrors(list), focus() }. def() is the definition from the view that is open, or null with the reason shown.
export function mountBoardForm(host, { def: edit = null, taken = () => false } = {}) {
  const isNew = !edit;
  let def = edit ? JSON.parse(JSON.stringify(edit)) : newBoardDef('ESP32-S3');
  let base = isNew ? JSON.stringify({ ...def, name: '', id: '' }) : null;   // the chip's template, to know when pins and the rest are untouched
  let autoId = isNew, lastAuto = '';
  let view = 'form', pasted = false;
  const opened = {};   // which folded parts are open, kept across redraws
  const first = JSON.stringify(def);
  host.innerHTML = `<div class="bftabs" role="tablist" aria-label="View"><button type="button" role="tab" id="bfTabForm" aria-controls="bfForm">Form</button><button type="button" role="tab" id="bfTabJson" aria-controls="bfJson">JSON</button></div>
    <div id="bfForm" class="bfbody" role="tabpanel" aria-labelledby="bfTabForm"></div>
    <div id="bfJson" class="bfbody" role="tabpanel" aria-labelledby="bfTabJson" hidden><textarea id="abText" spellcheck="false" aria-label="Board definition (JSON)" placeholder='{ "format": "espladder-board", ... }'></textarea></div>`;
  const $f = host.querySelector('#bfForm'), $j = host.querySelector('#bfJson'), $t = host.querySelector('#abText');
  const bottom = () => document.getElementById('abErr');
  const setBottom = (t) => { const e = bottom(); if (e) e.textContent = t; };

  const clearErrors = () => { host.querySelectorAll('.fielderr, .errrow').forEach((e) => e.remove()); host.querySelectorAll('.bad').forEach((e) => e.classList.remove('bad')); setBottom(''); };
  const render = (focusSel) => {
    const keep = focusSel === undefined ? (document.activeElement && host.contains(document.activeElement) ? document.activeElement.getAttribute('data-a') : null) : focusSel;
    $f.innerHTML = formHtml(def, isNew);
    $f.querySelectorAll('details[data-det]').forEach((d) => { d.open = !!opened[d.getAttribute('data-det')]; });
    if (keep) { const el = $f.querySelector(`[data-a="${keep}"]`); if (el) el.focus(); }
  };
  const show = (v) => {
    view = v;
    host.querySelector('#bfTabForm').setAttribute('aria-selected', v === 'form'); host.querySelector('#bfTabJson').setAttribute('aria-selected', v === 'json');
    host.querySelector('#bfTabForm').tabIndex = v === 'form' ? 0 : -1; host.querySelector('#bfTabJson').tabIndex = v === 'json' ? 0 : -1;
    $f.hidden = v !== 'form'; $j.hidden = v !== 'json';
    if (v === 'form') render(null); else $t.value = boardText(def);
  };
  // Takes a definition read from the JSON view. For a new board the id stays made from the name unless the text brings its own.
  const adopt = (d) => {
    def = d;
    if (isNew) { if (typeof d.id === 'string' && d.id && d.id !== lastAuto) autoId = false; else if (!d.id) { autoId = true; } if (autoId) { lastAuto = def.id = idFromName(def.name, taken); } }
  };
  const readJson = () => {
    const r = parseBoardText($t.value);
    if (r.error) { setBottom(r.error); return null; }
    setBottom(''); adopt(r.def); return r.def;
  };
  const switchTo = (v) => {
    if (v === view) return;
    if (view === 'json') { if (!readJson()) return; }
    clearErrors(); show(v);
  };
  host.querySelector('#bfTabForm').onclick = () => switchTo('form');
  host.querySelector('#bfTabJson').onclick = () => switchTo('json');
  host.querySelector('.bftabs').onkeydown = (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault(); const to = view === 'form' ? 'json' : 'form'; switchTo(to);
    if (view === to) host.querySelector(to === 'form' ? '#bfTabForm' : '#bfTabJson').focus();
  };
  $t.addEventListener('input', () => { pasted = true; const r = parseBoardText($t.value); if (r.error) setBottom(r.error); else { setBottom(''); adopt(r.def); } });

  // one change in the form. Each handler writes only its own field.
  const setNum = (o, k, v, keep) => { if (v === '') { if (keep) o[k] = null; else delete o[k]; } else o[k] = Number(v); };
  const wire = (o, k, v) => { if (v === '') delete o[k]; else o[k] = v; };
  const reqAt = (i) => { if (typeof def.requires[i] === 'string') def.requires[i] = { id: def.requires[i] }; return def.requires[i]; };
  const act = (a, el) => {
    const v = el.type === 'checkbox' ? el.checked : el.value;
    let m;
    if (a === 'name') { def.name = v; if (isNew && autoId) lastAuto = def.id = idFromName(v, taken); return false; }
    if (a === 'chip') {
      const untouched = isNew && JSON.stringify({ ...def, name: '', id: '', chip: undefined }) === JSON.stringify({ ...JSON.parse(base), chip: undefined });
      if (isNew && untouched && CHIP_TEMPLATES[v]) { const t = newBoardDef(v); base = JSON.stringify(t); def = { ...t, name: def.name, id: def.id }; return true; }
      def.chip = v; return true;
    }
    if (a === 'net.wifi' || a === 'net.ethernet') {
      const k = a.slice(4), set = new Set(Array.isArray(def.network) ? def.network : []);
      v ? set.add(k) : set.delete(k);
      def.network = ['wifi', 'ethernet'].filter((x) => set.has(x));
      if (k === 'ethernet') { if (v && !def.ethernet) def.ethernet = { chip: 'w5500' }; if (!v) delete def.ethernet; }
      return true;
    }
    if (a === 'eth.chip') { def.ethernet = { chip: v, ...(v === 'lan8720' ? { addr: 0, clock: 'gpio17_out' } : {}) }; return true; }
    if ((m = a.match(/^eth\.(\w+)$/))) { def.ethernet = def.ethernet || {}; if (m[1] === 'clock') def.ethernet.clock = v; else setNum(def.ethernet, m[1], v); return false; }
    if (a === 'led.kind') {
      const pin = ledPin(def.led), old = def.led && typeof def.led === 'object' ? def.led : {};
      if (v === '') delete def.led;
      else if (v === 'plain') def.led = pin === undefined ? { type: 'plain' } : pin;
      else { const o = { ...old, ...(pin === undefined ? {} : { pin }), type: 'rgb' }; delete o.order; if (v === 'rgbs') o.order = 'rgb'; def.led = o; }
      return true;
    }
    if (a === 'led.pin') {
      const n = v === '' ? undefined : Number(v);
      if (typeof def.led === 'number') { if (n === undefined) def.led = { type: 'plain' }; else def.led = n; }
      else if (def.led && typeof def.led === 'object') { if (n === undefined) delete def.led.pin; else def.led.pin = n; if (def.led.type === 'plain' && n !== undefined && Object.keys(def.led).length === 2) def.led = n; }
      return false;
    }
    if (a === 'i2c.sda' || a === 'i2c.scl') {
      const o = def.i2c && typeof def.i2c === 'object' ? def.i2c : {}; setNum(o, a.slice(4), v);
      if (o.sda === undefined && o.scl === undefined && Object.keys(o).length === 0) delete def.i2c; else def.i2c = o; return false;
    }
    if ((m = a.match(/^bat\.(\w+)$/))) {
      const o = def.battery && typeof def.battery === 'object' ? def.battery : {}, had = o.enable !== undefined;
      if (m[1] === 'level') o.enableLevel = Number(v); else setNum(o, m[1] === 'ratio' ? 'ratio' : m[1], v);
      if (m[1] === 'enable') { if (v === '') delete o.enableLevel; else if (o.enableLevel === undefined) o.enableLevel = 0; }
      if (!Object.keys(o).length) delete def.battery; else def.battery = o;
      return m[1] === 'enable' && had !== (o.enable !== undefined);
    }
    if (a === 'pin.add') { def.pins = Array.isArray(def.pins) ? def.pins : []; def.pins.push({ pin: null, caps: 'io' }); render(`pin.${def.pins.length - 1}.pin`); return false; }
    if ((m = a.match(/^pin\.(\d+)\.(\w+)$/))) {
      const i = +m[1], p = def.pins[i], k = m[2];
      if (k === 'del') { def.pins.splice(i, 1); return true; }
      if (k === 'pin') setNum(p, 'pin', v, true);
      else if (k === 'invert') { if (v) p.invert = true; else delete p.invert; }
      else wire(p, k, v);
      if (k === 'caps') p.caps = v;
      return false;
    }
    if (a === 'res.add') { def.reserved = Array.isArray(def.reserved) ? def.reserved : []; def.reserved.push({ pin: null, why: '' }); opened.reserved = true; render(`res.${def.reserved.length - 1}.pin`); return false; }
    if ((m = a.match(/^res\.(\d+)\.(\w+)$/))) {
      const i = +m[1], p = def.reserved[i];
      if (m[2] === 'del') { def.reserved.splice(i, 1); return true; }
      if (m[2] === 'pin') setNum(p, 'pin', v, true); else p.why = v;
      return false;
    }
    if (a === 'req.add') { def.requires = Array.isArray(def.requires) ? def.requires : []; def.requires.push({ id: '' }); render(`req.${def.requires.length - 1}.id`); return false; }
    if ((m = a.match(/^req\.(\d+)\.(\w+)$/))) {
      const i = +m[1];
      if (m[2] === 'del') { def.requires.splice(i, 1); if (!def.requires.length) delete def.requires; return true; }
      const r = reqAt(i); if (m[2] === 'id') r.id = v; else wire(r, 'version', v);
      return false;
    }
    if ((m = a.match(/^rp\.(\d+)\.add$/))) {
      const r = reqAt(+m[1]); r.pins = Array.isArray(r.pins) ? r.pins : [];
      const top = Math.max(100, ...r.pins.map((p) => Number(p.number) || 0)) + (r.pins.length ? 1 : 0);
      const ch = r.pins.length ? Math.max(...r.pins.map((p) => Number(p.ch) || 0)) + 1 : 0;
      r.pins.push({ ch, number: r.pins.length ? top : 101 }); render(`rp.${m[1]}.${r.pins.length - 1}.number`); return false;
    }
    if ((m = a.match(/^rp\.(\d+)\.(\d+)\.(\w+)$/))) {
      const r = reqAt(+m[1]), k = +m[2], p = r.pins[k];
      if (m[3] === 'del') { r.pins.splice(k, 1); if (!r.pins.length) delete r.pins; return true; }
      if (m[3] === 'name') wire(p, 'name', v); else setNum(p, m[3], v, true);
      return false;
    }
    if ((m = a.match(/^pio\.(\w+)$/))) {
      def.pio = def.pio && typeof def.pio === 'object' ? def.pio : {};
      if (m[1] === 'flags' || m[1] === 'extra') { const l = v.split('\n').map((x) => x.trim()).filter(Boolean); if (l.length) def.pio[m[1]] = l; else delete def.pio[m[1]]; }
      else wire(def.pio, m[1], v.trim());
      return false;
    }
    return false;
  };
  const onEvent = (ev) => (e) => {
    const el = e.target.closest('[data-a]'); if (!el || !$f.contains(el)) return;
    const isBtn = el.tagName === 'BUTTON', pick = el.tagName === 'SELECT' || el.type === 'checkbox';
    // text and number fields write as they are typed; a list or tick writes when it changes; a button when it is pressed
    if (ev === 'click' ? !isBtn : ev === 'change' ? !pick : (isBtn || pick)) return;
    clearErrors();
    if (act(el.getAttribute('data-a'), el)) render(isBtn ? null : undefined);
  };
  $f.addEventListener('input', onEvent('input'));
  $f.addEventListener('change', onEvent('change'));
  $f.addEventListener('click', onEvent('click'));
  $f.addEventListener('toggle', (e) => { const k = e.target.getAttribute && e.target.getAttribute('data-det'); if (k) opened[k] = e.target.open; }, true);

  // errors of checkBoard: beside the field when they name one, else at the bottom
  const place = (key, msg) => {
    let el = null;
    const by = (s) => $f.querySelector(s);
    if (key.startsWith('pinno:')) el = by(`tr[data-pinno="${key.slice(6)}"]`);
    else if (key.startsWith('resno:')) { el = by(`tr[data-resno="${key.slice(6)}"]`); }
    else if (key.startsWith('reqid:')) el = by(`.bflib[data-reqid="${key.slice(6)}"]`);
    else el = by(`[data-err="${key}"]`) || (key.startsWith('eth.') ? by('[data-err="eth.pins"]') : null);
    if (!el || view !== 'form') return false;
    const det = el.matches('details') ? el : el.closest('details'); if (det) { det.open = true; opened[det.getAttribute('data-det')] = true; }
    el.classList.add('bad');
    if (el.tagName === 'TR') { const t = document.createElement('tr'); t.className = 'errrow'; t.innerHTML = '<td colspan="7"><div class="fielderr" role="alert"></div></td>'; t.querySelector('div').textContent = msg; el.after(t); }
    else {
      const d = document.createElement('div'); d.className = 'fielderr'; d.setAttribute('role', 'alert'); d.textContent = msg;
      if (el.tagName === 'H4') el.after(d); else (el.querySelector(':scope > .bfcell') || el.closest('.bfcell') || el).append(d);
    }
    return true;
  };
  const showErrors = (list) => {
    clearErrors();
    const rest = [];
    if (isNew && list.some((m) => /^"name"/.test(m))) list = list.filter((m) => !/^"id"/.test(m));   // the id is made from the name
    let seen = false;
    for (const msg of list) { const key = errorKey(msg, isNew); if (!(key && place(key, msg))) rest.push(msg); else if (!seen) { seen = true; $f.querySelector('.fielderr')?.scrollIntoView({ block: 'nearest' }); } }
    setBottom(rest.map((x) => '- ' + x).join('\n'));
  };

  show('form');
  return {
    // the definition from the open view, or null (the reason is shown, the JSON view stays or opens)
    def() { if (view === 'json') { const d = readJson(); if (!d) return null; return d; } return def; },
    // true while nothing was typed or pasted: a stray click outside may close the window
    blank() { return view === 'json' ? !$t.value.trim() || ($t.value.trim() === boardText(JSON.parse(first)) && !pasted) : JSON.stringify(def) === first; },
    showErrors,
    focus() { (view === 'json' ? $t : $f.querySelector('#bfName'))?.focus(); },
    setDef(d) { adopt(d); if (view === 'json') $t.value = boardText(def); else render(null); },
  };
}
