// Libraries: a manifest describes a library's settings and functions, and how to call it from C++.
// The editor turns functions into ladder instructions. The glue generator (libgen.js) turns manifests into
// firmware/src/lib_glue.cpp. Nothing about a library is hard coded in the VM.
//
// Manifest:
// { id, name, include:[headers], deps:[platformio lib names], preamble:"C++ at file level", type:"C++ class" (optional),
//   files:{"MyLib/library.json":"...","MyLib/src/MyLib.h":"..."},  // optional, written into firmware/lib by the helper (libfiles.js)
//   settings:[{name,type:'int'|'bool',label,default}],       // become constructor or init values, set per instance, no rebuild
//   new:"new Dht(pin, type)",  (optional, creates the object, settings are in scope by name, then it is {obj})
//   init:"{obj}.begin();" (optional, runs once when a program is loaded),
//   post:"u8g2.sendBuffer();" (optional, runs after a scan in which any function of the instance ran),
//   functions:[{id,name,label,args:[{name,type:'int'|'float'|'bool'|'string',default,
//                 label:'plain words shown in the popup instead of the name', unit:'ms', help:'one more sentence',
//                 choices:[{v:'0',t:'Celsius'},{v:'1',t:'Fahrenheit'}]  // a short pick list, v is what goes in the code
//               }],ret:'float'|'int'|'bool'|null,
//               code:"statements, args are in scope by name" | expr:"expression returning ret"}] }
// Instruction names (function.name): UPPER_CASE, LIBRARY_THING, one meaning per instruction (DHT_TEMP_C and DHT_TEMP_F,
// not one with a flag). checkManifest(man) lists everything wrong with a manifest before it is added.
// {obj} in any snippet means the instance's object. A project holds instances in project.libs:
//   { name:'Disp', id:'oled', settings:{...} }  and custom manifests in project.manifests[id].
import { crc32 } from './package.js';
import { checkLibFiles } from './libfiles.js';

export const OLED_MANIFEST = {
  id: 'oled', name: 'OLED display (SSD1306)', builtin: true,
  include: ['U8g2lib.h'], deps: [],
  preamble: 'extern U8G2_SSD1306_128X64_NONAME_F_HW_I2C u8g2;\nextern const char* lib_status_line();',
  settings: [],
  post: 'u8g2.sendBuffer();',
  functions: [
    { id: 'clear', name: 'OLED_CLEAR', label: 'Clear the screen', args: [], ret: null, code: 'u8g2.clearBuffer();' },
    { id: 'font', name: 'OLED_FONT', label: 'Text size (0 small, 1 medium, 2 large)', args: [{ name: 'size', type: 'int', default: '0' }], ret: null,
      code: 'u8g2.setFont(size >= 2 ? u8g2_font_10x20_tf : size == 1 ? u8g2_font_7x13_tf : u8g2_font_6x10_tf);' },
    { id: 'text', name: 'OLED_TEXT', label: 'Draw text', args: [{ name: 'x', type: 'int', default: '0' }, { name: 'y', type: 'int', default: '10' }, { name: 'text', type: 'string', default: '"Hello"' }], ret: null,
      code: 'u8g2.drawStr(x, y, text);' },
    { id: 'value', name: 'OLED_VALUE', label: 'Draw a number', args: [{ name: 'x', type: 'int', default: '0' }, { name: 'y', type: 'int', default: '10' }, { name: 'v', type: 'float', default: '' }, { name: 'decimals', type: 'int', default: '0' }], ret: null,
      code: 'char b[24]; snprintf(b, sizeof b, "%.*f", decimals < 0 ? 0 : decimals > 6 ? 6 : decimals, (double)v); u8g2.drawStr(x, y, b);' },
    { id: 'line', name: 'OLED_LINE', label: 'Draw a line', args: [{ name: 'x1', type: 'int', default: '0' }, { name: 'y1', type: 'int', default: '0' }, { name: 'x2', type: 'int', default: '127' }, { name: 'y2', type: 'int', default: '0' }], ret: null,
      code: 'u8g2.drawLine(x1, y1, x2, y2);' },
    { id: 'box', name: 'OLED_BOX', label: 'Draw a box (fill 1 = solid)', args: [{ name: 'x', type: 'int', default: '0' }, { name: 'y', type: 'int', default: '0' }, { name: 'w', type: 'int', default: '20' }, { name: 'h', type: 'int', default: '10' }, { name: 'fill', type: 'int', default: '0' }], ret: null,
      code: 'if (fill) u8g2.drawBox(x, y, w, h); else u8g2.drawFrame(x, y, w, h);' },
    { id: 'bar', name: 'OLED_BAR', label: 'Draw a progress bar', args: [{ name: 'x', type: 'int', default: '0' }, { name: 'y', type: 'int', default: '0' }, { name: 'w', type: 'int', default: '100' }, { name: 'h', type: 'int', default: '8' }, { name: 'v', type: 'float', default: '' }, { name: 'lo', type: 'float', default: '0' }, { name: 'hi', type: 'float', default: '100' }], ret: null,
      code: 'u8g2.drawFrame(x, y, w, h); float span = hi - lo; float f = span != 0 ? (v - lo) / span : 0; if (f < 0) f = 0; if (f > 1) f = 1; int fw = (int)((w - 4) * f); if (fw > 0) u8g2.drawBox(x + 2, y + 2, fw, h - 4 > 0 ? h - 4 : 1);' },
    { id: 'status', name: 'OLED_STATUS', label: 'Draw the status line (IP and run state)', args: [{ name: 'x', type: 'int', default: '0' }, { name: 'y', type: 'int', default: '10' }], ret: null,
      code: 'u8g2.drawStr(x, y, lib_status_line());' },
    { id: 'contrast', name: 'OLED_CONTRAST', label: 'Brightness 0 to 255', args: [{ name: 'level', type: 'int', default: '255' }], ret: null, code: 'u8g2.setContrast(level);' },
  ],
};

// Pulse input: edge interrupt on a GPIO pin (firmware/src/ioext.cpp). The instance counts and times pulses all the time,
// whether or not a rung calls it; the instructions read the results. Add one instance per signal.
export const PULSE_MANIFEST = {
  id: 'pulse', name: 'Pulse input (count, frequency, width)', builtin: true,
  include: ['ioext.h'], deps: [], type: 'PulseIn',
  settings: [
    { name: 'pin', type: 'int', label: 'GPIO pin', default: 0 },
    { name: 'edge', type: 'int', label: 'Count edge (0 rising, 1 falling, 2 both)', default: 0 },
    { name: 'filterUs', type: 'int', label: 'Ignore edges closer than (us)', default: 0 },
    { name: 'pull', type: 'int', label: 'Pull (0 none, 1 up, 2 down)', default: 0 },
  ],
  new: 'new PulseIn(pin, edge, filterUs, pull)',
  init: '{obj}.begin();',
  functions: [
    { id: 'count', name: 'PULSE_COUNT', label: 'Result is the number of pulses counted since start or reset', args: [], ret: 'int', expr: '(int32_t){obj}.core.count' },
    { id: 'reset', name: 'PULSE_RESET', label: 'Set the count back to zero when the rung is true', args: [], ret: null, code: '{obj}.reset();' },
    { id: 'freq', name: 'PULSE_FREQ', label: 'Result is the frequency in Hz, averaged over a gate time (ms). Put it on an always true rung', args: [{ name: 'gateMs', type: 'int', default: '1000' }], ret: 'float', expr: '{obj}.core.freq(millis(), gateMs < 10 ? 10 : (uint32_t)gateMs)' },
    { id: 'width', name: 'PULSE_WIDTH', label: 'Result is the width in microseconds of the last pulse (level 1 = high, 0 = low)', args: [{ name: 'level', type: 'int', default: '1' }], ret: 'float', expr: '{obj}.core.widthUs(level != 0)' },
    { id: 'period', name: 'PULSE_PERIOD', label: 'Result is the time in microseconds between the last two rising edges', args: [], ret: 'float', expr: '(float){obj}.core.periodUs' },
  ],
};
// Analog input (ADC). On the original ESP32 use ADC1 pins (32 to 39) when WiFi is on, ADC2 pins do not work with WiFi.
export const AIN_MANIFEST = {
  id: 'ain', name: 'Analog input (ADC, scaling)', builtin: true,
  include: ['ioext.h'], deps: [], type: 'AnalogIn',
  settings: [
    { name: 'pin', type: 'int', label: 'GPIO pin', default: 0 },
    { name: 'samples', type: 'int', label: 'Samples averaged (1 to 64)', default: 8 },
    { name: 'atten', type: 'int', label: 'Range (0 1.1V, 1 1.5V, 2 2.2V, 3 3.1V)', default: 3 },
  ],
  new: 'new AnalogIn(pin, samples, atten)',
  init: '{obj}.begin();',
  functions: [
    { id: 'raw', name: 'AIN_RAW', label: 'Result is the raw reading, 0 to 4095', args: [], ret: 'int', expr: '{obj}.raw()' },
    { id: 'mv', name: 'AIN_MV', label: 'Result is the calibrated reading in millivolts', args: [], ret: 'int', expr: '{obj}.mv()' },
    { id: 'scale', name: 'AIN_SCALE', label: 'Result is the reading scaled from raw low/high to engineering low/high (clamped)', args: [{ name: 'rawLo', type: 'float', default: '0' }, { name: 'rawHi', type: 'float', default: '4095' }, { name: 'engLo', type: 'float', default: '0' }, { name: 'engHi', type: 'float', default: '100' }], ret: 'float', expr: 'iox_scale((float){obj}.raw(), rawLo, rawHi, engLo, engHi)' },
  ],
};
// PWM output (any output pin) or DAC (original ESP32 pins 25 and 26 only, the S3 has none).
export const AOUT_MANIFEST = {
  id: 'aout', name: 'Analog output (PWM or DAC)', builtin: true,
  include: ['ioext.h'], deps: [], type: 'AnalogOut',
  settings: [
    { name: 'pin', type: 'int', label: 'GPIO pin', default: 0 },
    { name: 'freq', type: 'int', label: 'PWM frequency (Hz)', default: 1000 },
    { name: 'mode', type: 'int', label: 'Mode (0 PWM, 1 DAC)', default: 0 },
  ],
  new: 'new AnalogOut(pin, freq, mode)',
  init: '{obj}.begin();',
  functions: [
    { id: 'set', name: 'AOUT_SET', label: 'Set the output to a percentage, 0 to 100. Output goes to 0 when the rung is false', args: [{ name: 'percent', type: 'float', default: '' }], ret: null, code: '{obj}.set(percent);', off: '{obj}.set(0);' },
  ],
};
export const BUILTIN = { oled: OLED_MANIFEST, pulse: PULSE_MANIFEST, ain: AIN_MANIFEST, aout: AOUT_MANIFEST };

export const getManifest = (project, id) => project.manifests?.[id] || BUILTIN[id] || null;
export const getInstance = (project, name) => (project.libs || []).find((l) => l.name === name) || null;
export const instIndex = (project, name) => (project.libs || []).findIndex((l) => l.name === name);

// Resolves a LIB element to { inst, index, man, fn, fnIndex } or { error }.
export function resolveLib(project, el) {
  const inst = getInstance(project, el.lib);
  if (!inst) return { error: `uses library "${el.lib || '?'}" which is not added (Libraries tab)` };
  const man = getManifest(project, inst.id);
  if (!man) return { error: `library "${inst.id}" has no library definition` };
  const fnIndex = man.functions.findIndex((f) => f.id === el.fn);
  if (fnIndex < 0) return { error: `library ${inst.name} has no function "${el.fn}"` };
  return { inst, index: instIndex(project, el.lib), man, fn: man.functions[fnIndex], fnIndex };
}

// Hash of what the VM and firmware must agree on: id, settings and the function signatures (not the C++ code).
export function checkManifest(m) {
  const bad = [];
  if (!m || typeof m !== 'object') return ['Not a library definition'];
  if (!m.id || !/^[a-z][a-z0-9_]*$/i.test(m.id)) bad.push('id must be letters, digits, underscore');
  if (!m.name) bad.push('name is missing');
  bad.push(...checkLibFiles(m.files));
  if (!Array.isArray(m.functions) || !m.functions.length) { bad.push('functions is empty'); return bad; }
  const ids = new Set(), names = new Set();
  for (const f of m.functions) {
    const w = `function ${f.name || f.id || '?'}`;
    if (!f.id || !/^[a-z][a-z0-9_]*$/i.test(f.id)) bad.push(`${w}: id must be letters, digits, underscore`);
    if (ids.has(f.id)) bad.push(`${w}: duplicate id`); ids.add(f.id);
    if (!f.name || !/^[A-Z][A-Z0-9_]{1,23}$/.test(f.name)) bad.push(`${w}: name must be UPPER_CASE, 2 to 24 characters`);
    if (names.has(f.name)) bad.push(`${w}: duplicate name`); names.add(f.name);
    if (!f.label) bad.push(`${w}: label (one plain sentence) is missing`);
    if (!f.code && !f.expr) bad.push(`${w}: needs code or expr`);
    if (f.expr && !f.ret) bad.push(`${w}: expr needs ret`);
    if (f.off !== undefined && (typeof f.off !== 'string' || !f.off.trim())) bad.push(`${w}: off must be C++ code (what to do when the rung is no longer true), or left out`);
    if (f.off && m.functions.indexOf(f) >= 32) bad.push(`${w}: only the first 32 functions can have off`);
    if (f.ret && !['int', 'float', 'bool'].includes(f.ret)) bad.push(`${w}: ret must be int, float, bool or null`);
    const an = new Set();
    for (const a of f.args || []) {
      if (!a.name || !/^[A-Za-z_]\w*$/.test(a.name)) bad.push(`${w}: argument name "${a.name}" is not a C++ name`);
      if (an.has(a.name)) bad.push(`${w}: duplicate argument ${a.name}`); an.add(a.name);
      if (!['int', 'float', 'bool', 'string'].includes(a.type)) bad.push(`${w}: argument ${a.name} type must be int, float, bool or string`);
      if (a.choices !== undefined && (!Array.isArray(a.choices) || a.choices.length < 2 || a.choices.some((c) => c.v === undefined || !c.t))) bad.push(`${w}: argument ${a.name} choices need at least two {v, t} entries`);
      if (a.choices && a.default !== undefined && a.default !== '' && !a.choices.some((c) => String(c.v) === String(a.default))) bad.push(`${w}: argument ${a.name} default is not one of the choices`);
    }
  }
  return bad;
}

// The name to show. Built-in manifests used to carry a "built in" tag in their name; a project saved
// then still holds the old text, so it is stripped here instead of in each place that shows a name.
// What the About box shows for a library: its name, the id a board uses to ask for it, and its version.
// Only a library that came from the shared registry has a version (it is stored when it is added); a pasted manifest has none unless its author wrote one.
export function aboutLib(man) {
  const builtin = !!BUILTIN[man.id];
  const version = builtin ? 'Built in, comes with espLadder' : (typeof man.version === 'string' && man.version) ? man.version : 'Not stated';
  return { name: manName(man), id: man.id, version, builtin };
}
// The text the About box copies: a ready-to-paste entry for a board's "requires" list. The version is the minimum the board asks for,
// so it is left out for a built in library and for one with no stated version (a board then accepts any).
export function requiresSnippet(man) {
  const a = aboutLib(man);
  const v = !a.builtin && /^\d+(\.\d+){0,2}$/.test(String(man.version || '')) ? man.version : null;
  return v ? `{ "id": "${a.id}", "version": "${v}" }` : `"${a.id}"`;
}
export const manName = (man) => String((man && man.name) || '').replace(/ \(built in\)$/, '').replace(/, built in\)$/, ')');

export function manifestHash(man) {
  const sig = JSON.stringify([man.id, (man.settings || []).map((s) => s.type), man.functions.map((f) => (f.off ? [f.id, (f.args || []).map((a) => a.type), f.ret || null, 'off'] : [f.id, (f.args || []).map((a) => a.type), f.ret || null]))]);
  return crc32(new TextEncoder().encode(sig));
}

export const ARG_TYPE_CODE = { int: 0, bool: 0, float: 1, string: 2 };
export const RET_TYPE_CODE = { int: 0, bool: 0, float: 1 };

// New element for a manifest function, with default operand values.
export function newLibElement(inst, fn) {
  return { t: 'LIB', lib: inst.name, fn: fn.id, args: (fn.args || []).map((a) => a.default ?? ''), ret: '' };
}

export function newLibInstance(project, man) {
  let n = 1, name = man.id;
  while (getInstance(project, name)) name = `${man.id}${++n}`;
  const settings = {};
  for (const s of man.settings || []) settings[s.name] = s.default ?? 0;
  return { name, id: man.id, settings };
}
