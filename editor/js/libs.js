// Libraries: a manifest describes a library's settings and functions, and how to call it from C++.
// The editor turns functions into ladder instructions. The glue generator (libgen.js) turns manifests into
// firmware/src/lib_glue.cpp. Nothing about a library is hard coded in the VM.
//
// Manifest:
// { id, name, include:[headers], deps:[platformio lib names], preamble:"C++ at file level", type:"C++ class" (optional),
//   files:{"MyLib/library.json":"...","MyLib/src/MyLib.h":"..."},  // optional, written into firmware/lib by the helper (libfiles.js)
//   settings:[{name,type:'int'|'bool'|'pin',label,default}],  // become constructor or init values, set per instance, no rebuild.
//                 A 'pin' is a GPIO of the board, picked with the tag pin picker and checked like a tag pin; it has no default
//                 unless the chip has a normal one (I2C SDA/SCL). An empty pin reaches the code as -1 and stops Download.
//   new:"new Dht(pin, type)",  (optional, creates the object, settings are in scope by name, then it is {obj})
//   init:"{obj}.begin();" (optional, runs once when a program is loaded),
//   post:"u8g2.sendBuffer();" (optional, runs after a scan in which any function of the instance ran),
//   functions:[{id,name,label,args:[{name,type:'int'|'float'|'bool'|'string',default,
//                 label:'plain words shown in the popup instead of the name', unit:'ms', help:'one more sentence',
//                 choices:[{v:'0',t:'Celsius'},{v:'1',t:'Fahrenheit'}]  // a short pick list, v is what goes in the code
//               }],ret:'float'|'int'|'bool'|null,
//               code:"statements, args are in scope by name" | expr:"expression returning ret"}] }
// A library can also supply PINS that work like the ESP32's own (tags are put on them, the rungs use the tags):
//   pins:[{count:8, kinds:['input','output'], pull:['up']}]   groups, channels count up from 0 through the groups; pull is left out when the chip has none
//   scan:'background'   left out for a fast chip, handled in the scan
//   settings[].role:'sda'|'scl'|'address'|'sck'|'miso'|'mosi'|'cs'   what the setting is wired as, the app never guesses it from the name
//   A library with pins needs type and new (a C++ class that extends PinLib, firmware/src/pinlib.h) and may have no functions.
//   The pins get numbers (100 to 9999) and names when the library is added: project.libs[].pins:[{ch, number, name}] (editor/js/libpins.js).
// Optional: description:"one or two plain sentences" (shown in the Add library list), version:"1.2.0",
//   changes:[{version:"1.2.0", notes:"what changed, in plain words"}, ...] newest first (shown when the library is updated).
// Instruction names (function.name): UPPER_CASE, LIBRARY_THING, one meaning per instruction (DHT_TEMP_C and DHT_TEMP_F,
// not one with a flag). checkManifest(man) lists everything wrong with a manifest before it is added.
// {obj} in any snippet means the instance's object. A project holds instances in project.libs:
//   { name:'Temp1', id:'dht', settings:{...} }  and custom manifests in project.manifests[id].
import { crc32 } from './package.js';
import { checkLibFiles } from './libfiles.js';

// espLadder has no libraries of its own: every library is a definition the user added to the project.
export const getManifest = (project, id) => project.manifests?.[id] || null;
export const getInstance = (project, name) => (project.libs || []).find((l) => l.name === name) || null;
export const instIndex = (project, name) => (project.libs || []).findIndex((l) => l.name === name);

// Resolves a LIB element to { inst, index, man, fn, fnIndex } or { error }.
export function resolveLib(project, el) {
  const inst = getInstance(project, el.lib);
  if (!inst) return { error: `uses library "${el.lib || '?'}" which is not added (Libraries tab)` };
  const man = getManifest(project, inst.id);
  if (!man) return { error: `library "${inst.id}" has no library definition` };
  const fnIndex = (man.functions || []).findIndex((f) => f.id === el.fn);
  if (fnIndex < 0) return { error: `library ${inst.name} has no function "${el.fn}"` };
  return { inst, index: instIndex(project, el.lib), man, fn: man.functions[fnIndex], fnIndex };
}

export const SETTING_TYPES = ['int', 'bool', 'pin'];
export const PIN_ROLES = ['sda', 'scl', 'address', 'sck', 'miso', 'mosi', 'cs', 'freq'];   // freq: the one PWM frequency of the library (sharedFreq)
export const PIN_KINDS_DIGITAL = ['input', 'output'];
export const PIN_KINDS = ['input', 'output', 'analogIn', 'analogOut', 'pulseIn', 'pulseOut'];   // what a pin group says its pins can do (the tag kinds)
export const MAX_RANGES = 3, MAX_PIN_GROUPS = 4;   // ranges per group, groups per library (they travel with the program, see compiler.js libCfg)
export const MAX_CHANNELS = 64;   // firmware/src/pinlib.h PINLIB_MAX_CH
const VER_RE = /^\d+(\.\d+){0,2}$/;
// Compares two versions like 1.2.0 (missing parts are 0). A missing or odd version counts as the oldest.
export function cmpVersion(a, b) {
  const p = (v) => (VER_RE.test(String(v || '')) ? String(v).split('.').map(Number) : [-1]);
  const x = p(a), y = p(b);
  for (let i = 0; i < 3; i++) { const d = (x[i] ?? 0) - (y[i] ?? 0); if (d) return d < 0 ? -1 : 1; }
  return 0;
}
// The change notes a library update brings: the entries of the new definition newer than the version in the project.
export function notesSince(newMan, fromVersion) {
  return (Array.isArray(newMan?.changes) ? newMan.changes : []).filter((c) => cmpVersion(c.version, fromVersion) > 0 && cmpVersion(c.version, newMan.version) <= 0)
    .sort((a, b) => cmpVersion(b.version, a.version));
}
// What an update changes in the instructions and settings, as +/- lines (GitHub style): { added: [...], removed: [...] }.
// An instruction or setting whose arguments, result or type changed shows as removed and added again.
export function manifestDiff(oldMan, newMan) {
  const fnLine = (f) => `${f.name}(${(f.args || []).map((a) => `${a.name}: ${a.type}`).join(', ')})${f.ret ? ' -> ' + f.ret : ''}${f.label ? '  ' + f.label : ''}`;
  const stLine = (st) => `setting ${st.name}: ${st.type}${st.label ? '  ' + st.label : ''}`;
  const lines = (m) => [...(m?.functions || []).map(fnLine), ...(m?.settings || []).map(stLine)];
  const a = lines(oldMan), b = lines(newMan);
  return { added: b.filter((x) => !a.includes(x)), removed: a.filter((x) => !b.includes(x)) };
}
const isEmpty = (v) => v === null || v === undefined || v === '';
// The pin settings of a library instance: [{ setting, pin }] with pin null when it is not set yet.
export function libPins(inst, man) {
  return (man?.settings || []).filter((st) => st.type === 'pin').map((st) => {
    const v = inst.settings?.[st.name];
    return { setting: st, pin: isEmpty(v) || !Number.isFinite(+v) || +v < 0 ? null : +v };
  });
}
// The number a setting sends to the board: an empty pin is -1, other empty settings their default (or 0).
export function settingValue(inst, st) {
  const v = inst.settings?.[st.name];
  if (st.type === 'pin') return isEmpty(v) || !Number.isFinite(+v) ? -1 : Math.trunc(+v);
  return Math.trunc(+(isEmpty(v) ? st.default ?? 0 : v)) || 0;
}

export function checkManifest(m) {
  const bad = [];
  if (!m || typeof m !== 'object') return ['Not a library definition'];
  if (!m.id || !/^[a-z][a-z0-9_]*$/i.test(m.id)) bad.push('id must be letters, digits, underscore');
  if (!m.name) bad.push('name is missing');
  bad.push(...checkLibFiles(m.files));
  if (m.description !== undefined && (typeof m.description !== 'string' || m.description.length > 300)) bad.push('description must be text, 300 characters at most');
  if (m.version !== undefined && !VER_RE.test(String(m.version))) bad.push('version must look like 1.2.0');
  if (m.changes !== undefined) {
    if (!Array.isArray(m.changes)) bad.push('changes must be a list of {version, notes}');
    else for (const c of m.changes) {
      if (!c || !VER_RE.test(String(c.version || ''))) bad.push('changes: each entry needs a version like 1.2.0');
      else if (typeof c.notes !== 'string' || !c.notes.trim() || c.notes.length > 1000) bad.push(`changes ${c.version}: notes must be text, 1000 characters at most`);
    }
  }
  if (m.settings !== undefined && !Array.isArray(m.settings)) bad.push('settings must be a list');
  const sn = new Set();
  for (const st of Array.isArray(m.settings) ? m.settings : []) {
    const w = `setting ${(st && st.name) || '?'}`;
    if (!st || !st.name || !/^[A-Za-z_]\w*$/.test(st.name)) { bad.push(`${w}: name is not a C++ name`); continue; }
    if (sn.has(st.name)) bad.push(`${w}: duplicate name`); sn.add(st.name);
    if (!SETTING_TYPES.includes(st.type)) bad.push(`${w}: type must be int, bool or pin`);
    if (st.type === 'pin' && st.default !== undefined && st.default !== null && !(Number.isInteger(st.default) && st.default >= 0 && st.default < 64)) bad.push(`${w}: a pin default must be a GPIO number (0 to 63), or left out`);
    if (st.type !== 'pin' && st.default !== undefined && !Number.isFinite(+st.default)) bad.push(`${w}: default must be a number`);
    if (st.role !== undefined) {
      if (!PIN_ROLES.includes(st.role)) bad.push(`${w}: role must be one of ${PIN_ROLES.join(', ')}`);
      else if ((st.role === 'address' || st.role === 'freq') ? st.type !== 'int' : st.type !== 'pin') bad.push(`${w}: role ${st.role} needs type ${(st.role === 'address' || st.role === 'freq') ? 'int' : 'pin'}`);
      else if ((m.settings || []).some((o) => o !== st && o.role === st.role)) bad.push(`${w}: two settings have the role ${st.role}`);
    }
  }
  const pinsLib = m.pins !== undefined;
  if (pinsLib) {
    if (!Array.isArray(m.pins) || !m.pins.length) bad.push('pins must be a list of groups like {count: 8, kinds: ["input", "output"]}');
    else {
      let total = 0;
      m.pins.forEach((g, i) => {
        const w = `pins group ${i + 1}`;
        if (!g || !Number.isInteger(g.count) || g.count < 1 || g.count > MAX_CHANNELS) return bad.push(`${w}: count must be a whole number from 1 to ${MAX_CHANNELS}`);
        total += g.count;
        if (!Array.isArray(g.kinds) || !g.kinds.length || g.kinds.some((k) => !PIN_KINDS.includes(k))) bad.push(`${w}: kinds must list ${PIN_KINDS.join(', ')}`);
        const analog = Array.isArray(g.kinds) && g.kinds.some((k) => k === 'analogIn' || k === 'analogOut');
        if (analog) {
          if (!Array.isArray(g.ranges) || !g.ranges.length || g.ranges.length > MAX_RANGES) bad.push(`${w}: analog pins need ranges, 1 to ${MAX_RANGES}, like {unit: "V", min: 0, max: 10}`);
          else g.ranges.forEach((r, k) => {
            if (!r || typeof r.unit !== 'string' || !/^[A-Za-z%\u00b0\u00b5]{1,4}$/.test(r.unit) || !Number.isFinite(r.min) || !Number.isFinite(r.max) || !(r.min < r.max) || Math.abs(r.min) > 2e6 || Math.abs(r.max) > 2e6) bad.push(`${w}: range ${k + 1} needs a unit (V, mA...) and min below max`);
          });
        } else if (g.ranges !== undefined) bad.push(`${w}: ranges only belong to analog pins`);
        if (g.sharedFreq !== undefined) {
          if (g.sharedFreq !== true || !Array.isArray(g.kinds) || !g.kinds.includes('pulseOut')) bad.push(`${w}: sharedFreq is true, on pulseOut pins`);
          else if (!(m.settings || []).some((x) => x.role === 'freq')) bad.push(`${w}: sharedFreq needs a setting with the role freq (the frequency, type int)`);
        }
        if (g.pull !== undefined && (!Array.isArray(g.pull) || !g.pull.length || g.pull.some((x) => !['up', 'down'].includes(x)))) bad.push(`${w}: pull is left out or lists up and/or down`);
      });
      if (total > MAX_CHANNELS) bad.push(`pins: at most ${MAX_CHANNELS} pins in all (there are ${total})`);
      if (m.pins.length > MAX_PIN_GROUPS) bad.push(`pins: at most ${MAX_PIN_GROUPS} groups`);
    }
    if (m.scan !== undefined && m.scan !== 'background') bad.push('scan is left out or "background"');
    if (typeof m.new !== 'string' || !m.new.trim()) bad.push('a library with pins needs "new" (a C++ class that extends PinLib)');
    if (typeof m.type !== 'string' || !m.type.trim()) bad.push('a library with pins needs "type" (the C++ class name)');
  } else if (m.scan !== undefined) bad.push('scan only belongs in a library with pins');
  if (sn.size > 8) bad.push('at most 8 settings');
  if (pinsLib && (m.functions === undefined || (Array.isArray(m.functions) && !m.functions.length))) return bad;   // the app fills in an empty list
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

// What the About box shows for a library: its name, the id a board uses to ask for it, and its version.
// Only a library that came from the shared registry has a version (it is stored when it is added); a pasted manifest has none unless its author wrote one.
export function aboutLib(man) {
  const version = (typeof man.version === 'string' && man.version) ? man.version : 'Not stated';
  return { name: manName(man), id: man.id, version };
}
// The text the About box copies: a ready-to-paste entry for a board's "requires" list. The version is the minimum the board asks for,
// so it is left out for one with no stated version (a board then accepts any).
export function requiresSnippet(man) {
  const a = aboutLib(man);
  const v = /^\d+(\.\d+){0,2}$/.test(String(man.version || '')) ? man.version : null;
  return v ? `{ "id": "${a.id}", "version": "${v}" }` : `"${a.id}"`;
}
export const manName = (man) => String((man && man.name) || '');

// Hash of what the VM and firmware must agree on: id, settings and the function signatures (not the C++ code).
export function manifestHash(man) {
  // A pin reaches the C++ as an int, so it hashes as one: marking a setting as a pin does not need a firmware build.
  // A library with pins also agrees on its roles, its channels and how it is scanned: the glue wires them into the firmware.
  const base = [man.id, (man.settings || []).map((s) => (s.type === 'pin' ? 'int' : s.type)), (man.functions || []).map((f) => (f.off ? [f.id, (f.args || []).map((a) => a.type), f.ret || null, 'off'] : [f.id, (f.args || []).map((a) => a.type), f.ret || null]))];
  if (man.pins) base.push((man.settings || []).map((s) => s.role || ''), man.pins.map((g) => g.count), man.scan || '');
  const sig = JSON.stringify(base);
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
  for (const s of man.settings || []) settings[s.name] = s.type === 'pin' ? (s.default ?? null) : (s.default ?? 0);
  return { name, id: man.id, settings };
}
