// Compiles a project (tags + programs) into an LDR6 package (see package.js).
// Tags are referenced by name (or Name.MEMBER for timers and counters). Slots are assigned by model.js slotMap.
import { buildMqttMap } from './mqtt.js';
import { deviceSource, OPS, CONTACTS, COILS, COMPARES, MATHS, TIMERS, COUNTERS, KINDS, DT_SIZE, PROG_MODES, TYPES, TYPE_SIZE, MEMBERS, INSTR, validName, tagByName, slotMap, slotUsage, parseRef, adopt, isOutputLike, PIN_KINDS, isPinKind, isInKind, kindLabel, tagLayout, READONLY_MEMBERS, PULSE_EDGES, tpTagNames } from './model.js';
import { buildPackage, LIMITS, SRC_BOARD, SRC_LIB, SRC_DEV, IN_RETAIN, AIO_RETAIN, LIB_CFG } from './package.js';
import { pinLabel, boardNetworks, pinBlock } from './boardcheck.js';
import { resolveLib, getManifest, manifestHash, ARG_TYPE_CODE, RET_TYPE_CODE, libPins, settingValue } from './libs.js';
import { libraryPins, checkLibraryPins, PIN_MIN, rangeTable, hasPins } from './libpins.js';
import { checkWiring } from './libwiring.js';
import { unmetRequires } from './requires.js';
const MAX_RETAIN = LIMITS.retain;

// Chip facts for the analog kinds (not board facts: every board with the chip has them).
// DAC: pins with a real analog output. ADC: pins that can read a voltage; adc2 ones do not work while WiFi is on (ESP32) or may fail.
export const DAC_PINS = { ESP32: [25, 26], 'ESP32-S2': [17, 18] };
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
export const ADC_PINS = {
  ESP32: { adc1: range(32, 39), adc2: [0, 2, 4, 12, 13, 14, 15, 25, 26, 27] },
  'ESP32-S2': { adc1: range(1, 10), adc2: range(11, 20) },
  'ESP32-S3': { adc1: range(1, 10), adc2: range(11, 20) },
  'ESP32-C3': { adc1: range(0, 4), adc2: [5] },
  'ESP32-C6': { adc1: range(0, 6), adc2: [] },
  'ESP32-H2': { adc1: range(1, 5), adc2: [] },
  'ESP32-P4': { adc1: range(16, 23), adc2: range(49, 54) },
};
const AIO_CODE = { analogIn: 1, analogOut: 2, pulseIn: 3, pulseOut: 4 };
// Where a tag's pin number points in the package: a pin of the board itself.
const place = (pin) => ({ source: SRC_BOARD, index: 0, number: pin });

const u32 = (v) => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff];
const f32bits = (v) => { const b = new DataView(new ArrayBuffer(4)); b.setFloat32(0, v, true); return b.getInt32(0, true); };

export function compileProject(project, board) {
  adopt(project);
  const errors = [], warnings = [];
  const err = (msg, loc) => errors.push({ msg, loc });
  const warn = (msg, loc) => warnings.push({ msg, loc });
  const names = new Set();
  const sm = slotMap(project);

  const use = slotUsage(project);
  if (sm.total > DT_SIZE) err(`Too many tags (the data table holds ${DT_SIZE} slots, timers use 5 and counters 7${use.holes ? `; ${use.holes} slots are holes left by deleted tags, Controller > Compact the data table frees them` : ''})`, 'tags');
  else if (use.usedPct >= 90 && use.holes > 0) warn(`The data table is ${use.usedPct}% used and ${use.holes} slots of it are holes left by deleted tags. Compact it before it runs out (Controller > Compact the data table and download, or Help > Tags and the data table).`, 'tags');

  // Tags, I/O mapping and initial values
  const inputs = [], outputs = [], inits = [], aios = [];
  const usedPins = new Map();
  const pinInfo = (p) => board?.pins.find((x) => x.pin === p);
  const reservedInfo = (p) => pinBlock(board, p);   // what blocks a pin: a feature of the board first, then its reserved list (boardcheck.js)
  // Pins that libraries supply, by their number. A pin of the board itself wins when a number is in both.
  const libPinMap = new Map(libraryPins(project).map((p) => [p.number, p]));
  const libPinOf = (pin) => (pinInfo(pin) ? null : libPinMap.get(pin) || null);
  const kindLabelOf = (k) => (k === 'input' || k === 'output' ? k : kindLabel(k));
  // The frequency of a library that has one for all its pulse out pins (a setting with the role freq), or null.
  const sharedFreqOf = (lp) => { const st = (lp.man.settings || []).find((x) => x.role === 'freq'); return st ? settingValue(lp.inst, st) : null; };
  const sharedFreqTag = (t) => t.kind === 'pulseOut' && t.pin !== null && t.pin !== undefined && t.pin !== '' && !!libPinOf(+t.pin)?.sharedFreq;
  for (const m of checkLibraryPins(project, board)) err(m, 'libs');
  project.tags.forEach((t, i) => {
    const slot = sm.baseOfIndex[i];
    const type = t.type || 'BOOL';
    if (!validName(t.name)) err(`Tag name "${t.name}" is not valid (letters, digits, underscore, max 32)`, 'tags');
    if (names.has(t.name)) err(`Duplicate tag name "${t.name}"`, 'tags');
    names.add(t.name);
    if (!TYPES.includes(type)) { err(`Tag "${t.name}" has an unknown type`, 'tags'); return; }
    if (t.kind === 'device') {
      const s = deviceSource(t.src, project);
      if (!['BOOL', 'INT', 'REAL'].includes(type)) err(`Device tag "${t.name}" must be BOOL, INT or REAL`, 'tags');
      else if (!s) err(`Device tag "${t.name}" has no source (pick one in the Pin column)`, 'tags');
      else if (s.type !== type) err(`Device tag "${t.name}" must be ${s.type} for the source "${s.name}"`, 'tags');
      else {
        if (s.id === 12 && board && !board.none && !board.battery) warn(`Device tag "${t.name}" reads the battery, but the definition of ${board.name} has no battery sense: it stays 0`, 'tags');
        inputs.push({ bit: slot, source: SRC_DEV, index: 0, number: s.id, mode: 0, invert: 0 });
      }
      return;
    }
    if (type === 'TIMER' || type === 'COUNTER') {
      const pre = Math.trunc(+t.preset);
      if (Number.isFinite(pre) && pre !== 0) inits.push({ slot: slot + MEMBERS[type].PRE, value: pre });
      const acc = Math.trunc(+t.acc); // optional start value of the accumulator
      if (Number.isFinite(acc) && acc !== 0) inits.push({ slot: slot + MEMBERS[type].ACC, value: acc });
      return;
    }
    if (isPinKind(t.kind) && type !== 'INT') { err(`Tag "${t.name}" is ${kindLabel(t.kind)}, which needs data type INT`, 'tags'); return; }
    if (type === 'INT' && isPinKind(t.kind)) { pinKindTag(t, slot); return; }
    if (type === 'INT') { const v = Math.trunc(+t.init); if (Number.isFinite(v) && v !== 0) inits.push({ slot, value: v }); return; }
    if (type === 'REAL') { const v = +t.init; if (Number.isFinite(v) && v !== 0) inits.push({ slot, value: f32bits(v) }); return; }
    if (!KINDS.includes(t.kind)) { err(`Tag "${t.name}" has an unknown kind`, 'tags'); return; }
    const hasPin = t.pin !== null && t.pin !== undefined && t.pin !== '';
    if (t.kind === 'memory') {
      if (hasPin) err(`Memory tag "${t.name}" cannot have a pin`, 'tags');
      return;
    }
    if (!hasPin) return; // virtual input/output, no hardware
    const pin = +t.pin;
    const lp = libPinOf(pin);
    if (lp) {   // a pin a library supplies
      const lbl = lp.name || String(lp.number);
      if (t.kind === 'output' && !lp.kinds.includes('output')) { err(`${lbl} (${t.name}) is input only`, 'tags'); return; }
      if (t.kind === 'input' && !lp.kinds.includes('input')) { err(`${lbl} (${t.name}) is output only`, 'tags'); return; }
      if (t.kind === 'input' && t.pull && t.pull !== 'none' && !lp.pull.includes(t.pull)) warn(`${lbl} (${t.name}) is on ${lp.inst.name}, which has no internal pull-${t.pull === 'down' ? 'down' : 'up'}: the setting is ignored`, 'tags');
      if (usedPins.has(pin)) { err(`${lbl} is used by both "${usedPins.get(pin)}" and "${t.name}"`, 'tags'); return; }
      usedPins.set(pin, t.name);
      const e = { bit: slot, source: SRC_LIB, index: lp.instIndex, number: lp.ch, mode: t.kind === 'input' ? (t.pull === 'up' && lp.pull.includes('up') ? 1 : t.pull === 'down' && lp.pull.includes('down') ? 2 : 0) : 0, invert: t.invert ? 1 : 0, ...(t.kind === 'input' && t.retain ? { flags: IN_RETAIN } : {}) };
      (t.kind === 'input' ? inputs : outputs).push(e);
      return;
    }
    if (pin >= PIN_MIN && !pinInfo(pin)) { err(`${t.name} is on pin ${pin}, which no library supplies any more. Pick another pin.`, 'tags'); return; }
    const lbl = pinLabel(board, pin);
    if (board && !board.none) {
      const r = reservedInfo(pin);
      if (r) { err(`${lbl} (${t.name}) is reserved: ${r.why}`, 'tags'); return; }
      const pi = pinInfo(pin);
      if (!pi) { err(`${lbl} (${t.name}) is not in the pin list for ${board.name}`, 'tags'); return; }
      if (t.kind === 'output' && pi.caps === 'i') { err(`${lbl} (${t.name}) is input only`, 'tags'); return; }
      if (t.kind === 'input' && pi.caps === 'o') { err(`${lbl} (${t.name}) is output only`, 'tags'); return; }
      if (t.kind === 'input' && board.chip === 'ESP32' && pin >= 34 && t.pull && t.pull !== 'none')
        warn(`${lbl} (${t.name}) has no internal pull resistor on the ESP32`, 'tags');
    }
    if (usedPins.has(pin)) { err(`${lbl} is used by both "${usedPins.get(pin)}" and "${t.name}"`, 'tags'); return; }
    usedPins.set(pin, t.name);
    if (t.kind === 'input') inputs.push({ bit: slot, ...place(pin), mode: t.pull === 'up' ? 1 : t.pull === 'down' ? 2 : 0, invert: t.invert ? 1 : 0 });
    else outputs.push({ bit: slot, ...place(pin), mode: 0, invert: t.invert ? 1 : 0 });
  });

  // An analog or pulse tag: a GPIO of the board itself, or a pin a library supplies (package table "aio").
  function pinKindTag(t, slot) {
    const k = t.kind, lbl0 = kindLabel(k);
    if (!isInKind(k)) { const v = Math.trunc(+t.init); if (Number.isFinite(v) && v !== 0) inits.push({ slot, value: v }); }
    const lpin = t.pin !== null && t.pin !== undefined && t.pin !== '' ? libPinOf(+t.pin) : null;
    const shared = k === 'pulseOut' && lpin && lpin.sharedFreq ? sharedFreqOf(lpin) : null;   // the library's one frequency
    const freq = shared !== null ? shared : Math.trunc(+(t.freq ?? 1000));
    if (k === 'pulseOut') {
      if (!(freq >= 1 && freq <= 40000000)) err(`Tag "${t.name}" (pulse out): the frequency must be 1 to 40000000 Hz (Tag properties)`, 'tags');
      inits.push({ slot: slot + MEMBERS.PULSEOUT.FREQ, value: freq });
    }
    const filter = Math.trunc(+(t.filterUs ?? 0));
    if (k === 'pulseIn' && !(filter >= 0 && filter <= 1000000)) err(`Tag "${t.name}" (pulse in): the noise filter must be 0 to 1000000 us (Tag properties)`, 'tags');
    const hasPin = t.pin !== null && t.pin !== undefined && t.pin !== '';
    if (!hasPin) { if (isInKind(k)) warn(`Tag "${t.name}" (${lbl0}) has no pin, it stays 0`, 'tags'); return; }
    const pin = +t.pin, lbl = pinLabel(board, pin);
    const lp = libPinOf(pin);
    if (lp) {   // a pin a library supplies
      const ll = lp.name || String(lp.number);
      if (!lp.kinds.includes(k)) { err(`${ll} (${t.name}) cannot be ${lbl0}. ${lp.inst.name} offers it as ${lp.kinds.map(kindLabelOf).join(' or ')}`, 'tags'); return; }
      const rg = Math.trunc(+(t.range ?? 0));
      if ((k === 'analogIn' || k === 'analogOut') && !(rg >= 0 && rg < lp.ranges.length)) { err(`${ll} (${t.name}): the range is not one of ${lp.inst.name}'s ranges (Tag properties)`, 'tags'); return; }
      if (usedPins.has(pin)) { err(`${ll} is used by both "${usedPins.get(pin)}" and "${t.name}"`, 'tags'); return; }
      usedPins.set(pin, t.name);
      const pullL = t.pull === 'up' && lp.pull.includes('up') ? 1 : t.pull === 'down' && lp.pull.includes('down') ? 2 : 0;
      if (k === 'pulseIn' && t.pull && t.pull !== 'none' && !pullL) warn(`${ll} (${t.name}) is on ${lp.inst.name}, which has no internal pull-${t.pull === 'down' ? 'down' : 'up'}: the setting is ignored`, 'tags');
      const edgeL = Math.max(0, PULSE_EDGES.indexOf(t.edge || 'rising'));
      const fl = (k === 'pulseIn' ? pullL | (edgeL << 2) | (t.invert ? 16 : 0) : k === 'pulseOut' ? (t.invert ? 16 : 0) : 0) | (isInKind(k) && t.retain ? AIO_RETAIN : 0);
      aios.push({ slot, source: SRC_LIB, index: lp.instIndex, number: lp.ch, kind: AIO_CODE[k], flags: fl, range: k === 'analogIn' || k === 'analogOut' ? rg : 0, param: k === 'pulseIn' ? filter : k === 'pulseOut' ? freq : 0 });
      return;
    }
    if (pin >= PIN_MIN && !pinInfo(pin)) { err(`${t.name} is on pin ${pin}, which no library supplies any more. Pick another pin.`, 'tags'); return; }
    if (board && !board.none) {
      const r = reservedInfo(pin);
      if (r) { err(`${lbl} (${t.name}) is reserved: ${r.why}`, 'tags'); return; }
      const pi = pinInfo(pin);
      if (!pi) { err(`${lbl} (${t.name}) is not in the pin list for ${board.name}`, 'tags'); return; }
      if (!isInKind(k) && pi.caps === 'i') { err(`${lbl} (${t.name}) is input only`, 'tags'); return; }
      if (isInKind(k) && pi.caps === 'o') { err(`${lbl} (${t.name}) is output only`, 'tags'); return; }
      if (k === 'analogOut' && !(DAC_PINS[board.chip] || []).includes(pin)) warn(`${lbl} (${t.name}) has no real analog output on the ${board.chip}: it puts out PWM with the same average voltage (add a filter for a steady voltage)`, 'tags');
      const adc = ADC_PINS[board.chip];
      if (k === 'analogIn' && adc && !adc.adc1.includes(pin) && !adc.adc2.includes(pin)) warn(`${lbl} (${t.name}) cannot read a voltage on the ${board.chip}: it stays 0. Pick an analog pin`, 'tags');
      else if (k === 'analogIn' && adc && adc.adc2.includes(pin) && boardNetworks(board).includes('wifi')) warn(`${lbl} (${t.name}) is on the second ADC of the ${board.chip}, which ${board.chip === 'ESP32' ? 'does not work' : 'may not read'} while WiFi is on: use pin ${adc.adc1[0]} to ${adc.adc1[adc.adc1.length - 1]}`, 'tags');
      if (k === 'pulseIn' && board.chip === 'ESP32' && pin >= 34 && t.pull && t.pull !== 'none') warn(`${lbl} (${t.name}) has no internal pull resistor on the ESP32`, 'tags');
    }
    if (usedPins.has(pin)) { err(`${lbl} is used by both "${usedPins.get(pin)}" and "${t.name}"`, 'tags'); return; }
    usedPins.set(pin, t.name);
    const pull = t.pull === 'up' ? 1 : t.pull === 'down' ? 2 : 0;
    const edge = Math.max(0, PULSE_EDGES.indexOf(t.edge || 'rising'));
    const flags = k === 'pulseIn' ? pull | (edge << 2) | (t.invert ? 16 : 0) : k === 'pulseOut' ? (t.invert ? 16 : 0) : 0;
    aios.push({ slot, ...place(pin), kind: AIO_CODE[k], flags, range: 0, param: k === 'pulseIn' ? filter : k === 'pulseOut' ? freq : 0 });
  }
  if (aios.length > LIMITS.aio) err(`At most ${LIMITS.aio} analog and pulse tags with a pin (there are ${aios.length})`, 'tags');
  if (inputs.filter((i) => i.source !== SRC_DEV).length > LIMITS.inputs) err(`At most ${LIMITS.inputs} digital inputs with a pin`, 'tags');
  if (inputs.filter((i) => i.source === SRC_DEV).length > LIMITS.dev) err(`At most ${LIMITS.dev} device tags`, 'tags');
  if (outputs.length > LIMITS.outputs) err(`At most ${LIMITS.outputs} digital outputs with a pin`, 'tags');
  if (inits.length > LIMITS.inits) err(`Too many tags with a start value (at most ${LIMITS.inits})`, 'tags');

  const progIndex = new Map(project.programs.map((p, i) => [p.name, i]));
  if (progIndex.size !== project.programs.length) err('Program names must be unique', 'programs');
  const oteWrites = new Map();
  const readOnly = new Set();
  const written = new Set();
  const tpTags = tpTagNames(project);   // a RES on one of these keeps .EN (kind 2), so the pulse does not start again
  const calls = project.programs.map(() => new Set());
  const progs = [];
  const strBytes = [], strOff = new Map();
  const addString = (text) => {
    if (strOff.has(text)) return strOff.get(text);
    const off = strBytes.length;
    strBytes.push(...new TextEncoder().encode(text), 0);
    strOff.set(text, off);
    return off;
  };
  let totalRungs = 0;

  project.programs.forEach((prog, pi) => {
    const code = [];
    const emit = (...b) => code.push(...b);
    const emitU16 = (v) => emit(v & 0xff, (v >> 8) & 0xff);
    const emitOperand = (o) => {
      if (o.kind === 'const') {
        const v = o.float ? f32bits(o.value) : (o.value | 0);
        emit(o.float ? 3 : 1, v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff);
      } else emit(o.float ? 2 : 0, o.slot & 0xff, o.slot >> 8, 0, 0);
    };
    if (!PROG_MODES.includes(prog.mode)) err(`Program ${prog.name} has an unknown run mode`, prog.name);
    if (!validName(prog.name)) err(`Program name "${prog.name}" is not valid (letters, digits, underscore)`, prog.name);
    const scanMs = Math.min(1000, Math.max(1, project.scanMs | 0 || 10));
    if (prog.mode === 'timer' && !(prog.intervalMs >= scanMs)) err(`Program ${prog.name}: the timer interval must be at least the scan time (${scanMs} ms)`, prog.name);
    let rungNo = 0;
    for (const rung of prog.rungs) {
      const label = `${prog.name} rung ${rungNo}`;
      rungNo++;
      totalRungs++;
      if (!rung.elements.length) { warn(`${label} is empty and was skipped`, label); continue; }
      let outCount = 0;
      const ref = (text, what, loc, opts = {}) => {
        const r = parseRef(project, text);
        if (r.error) { err(`${label}: ${what} ${r.error}`, loc); return null; }
        if (opts.writable && r.kind === 'const') { err(`${label}: ${what} must be a tag, not a number`, loc); return null; }
        if (opts.writable && r.tag?.kind === 'device') { err(`${label}: ${what} writes to device tag ${r.tag.name}, which only the board updates`, loc); return null; }
        if (opts.writable && r.tag?.kind === 'input' && (r.tag.type || 'BOOL') === 'BOOL') { err(`${label}: ${what} writes to input tag ${r.tag.name}`, loc); return null; }
        if (opts.writable && r.tag?.kind === 'analogIn' && (r.tag.type || 'BOOL') === 'INT') { err(`${label}: ${what} writes to ${r.tag.name}, an analog in tag the board reads every scan`, loc); return null; }
        if (opts.writable && r.member && (READONLY_MEMBERS[tagLayout(r.tag)] || []).concat(sharedFreqTag(r.tag) ? ['FREQ'] : []).includes(r.member)) { err(`${label}: ${what} writes to ${r.tag.name}.${r.member}, which the board measures (read only)`, loc); return null; }
        if (r.kind === 'slot' && !opts.writable && r.tag) readOnly.add(r.tag.name);
        if (r.kind === 'slot' && opts.writable) written.add(r.tag.name);
        return r;
      };
      const tagOfType = (el, types, what) => {
        if (!el.tag) { err(`${label}: ${el.t} has no tag`, label); return null; }
        const t = tagByName(project, el.tag);
        if (!t) { err(`${label}: unknown tag "${el.tag}"`, label); return null; }
        if (!types.includes(t.type || 'BOOL')) { err(`${label}: ${el.t} needs a ${what} tag, "${el.tag}" is ${(t.type || 'BOOL')}`, label); return null; }
        return { tag: t, base: sm.bases.get(t.name).base };
      };
      const seq = (els) => {
        for (const el of els) {
          if (CONTACTS.includes(el.t)) {
            const r = ref(el.tag, 'the tag', label);
            if (r && r.kind === 'slot' && !r.bool && !(r.tag && ['INT', 'REAL'].includes(r.tag.type))) err(`${label}: ${el.t} needs a bit, "${el.tag}" is not one (use a member such as ${el.tag}.DN)`, label);
            else if (r && r.kind === 'const') err(`${label}: ${el.t} needs a tag`, label);
            else if (r) emit(OPS[el.t], r.slot & 0xff, r.slot >> 8);
          } else if (COILS.includes(el.t)) {
            outCount++;
            const r = ref(el.tag, 'the tag', label, { writable: true });
            if (!r) continue;
            if (!r.bool) { err(`${label}: ${el.t} needs a BOOL tag or bit member`, label); continue; }
            if (el.t === 'OTE') {
              if (oteWrites.has(r.slot)) warn(`${label}: ${el.tag} already has an OTE in ${oteWrites.get(r.slot)}`, label);
              else oteWrites.set(r.slot, label);
            }
            emit(OPS[el.t], r.slot & 0xff, r.slot >> 8);
          } else if (COMPARES.includes(el.t)) {
            const a = ref(el.a, 'Source A', label), b = ref(el.b, 'Source B', label);
            if (a && b) { emit(OPS[el.t]); emitOperand(a); emitOperand(b); }
          } else if (MATHS.includes(el.t)) {
            outCount++;
            const a = ref(el.a, 'Source A', label), b = ref(el.b, 'Source B', label), d = ref(el.dest, 'Destination', label, { writable: true });
            if (a && b && d) { emit(OPS[el.t]); emitOperand(a); emitOperand(b); emitOperand(d); }
          } else if (el.t === 'SCL') {
            outCount++;
            const a = ref(el.a, 'Source', label), iLo = ref(el.inLo, 'Input Low', label), iHi = ref(el.inHi, 'Input High', label), oLo = ref(el.outLo, 'Output Low', label), oHi = ref(el.outHi, 'Output High', label), d = ref(el.dest, 'Destination', label, { writable: true });
            if (a && iLo && iHi && oLo && oHi && d) { emit(OPS.SCL); emitOperand(a); emitOperand(iLo); emitOperand(iHi); emitOperand(oLo); emitOperand(oHi); emitOperand(d); }
          } else if (el.t === 'MOV') {
            outCount++;
            const a = ref(el.a, 'Source', label), d = ref(el.dest, 'Destination', label, { writable: true });
            if (a && d) { emit(OPS.MOV); emitOperand(a); emitOperand(d); }
          } else if (el.t === 'CLR') {
            outCount++;
            const d = ref(el.dest, 'Destination', label, { writable: true });
            if (d) { emit(OPS.CLR); emitOperand(d); }
          } else if (TIMERS.includes(el.t) || COUNTERS.includes(el.t)) {
            outCount++;
            const x = tagOfType(el, [TIMERS.includes(el.t) ? 'TIMER' : 'COUNTER'], TIMERS.includes(el.t) ? 'TIMER' : 'COUNTER');
            if (x) { written.add(x.tag.name); readOnly.add(x.tag.name); emit(OPS[el.t]); emitU16(x.base); }
          } else if (el.t === 'RES') {
            outCount++;
            const x = tagOfType(el, ['TIMER', 'COUNTER'], 'TIMER or COUNTER');
            if (x) { written.add(x.tag.name); emit(OPS.RES); emitU16(x.base); emit(x.tag.type !== 'TIMER' ? 1 : tpTags.has(x.tag.name) ? 2 : 0); }
          } else if (el.t === 'ONS') {
            const x = tagOfType(el, ['BOOL'], 'BOOL');
            if (x) {
              if (x.tag.kind !== 'memory') err(`${label}: ONS needs a memory tag to remember the last state, "${el.tag}" is ${x.tag.kind}`, label);
              else { written.add(x.tag.name); readOnly.add(x.tag.name); emit(OPS.ONS); emitU16(x.base); }
            }
          } else if (el.t === 'JSR') {
            outCount++;
            const target = progIndex.get(el.prog);
            if (!el.prog) err(`${label}: JSR has no program`, label);
            else if (target === undefined) err(`${label}: JSR calls unknown program "${el.prog}"`, label);
            else if (target === pi) err(`${label}: ${prog.name} cannot call itself`, label);
            else { calls[pi].add(target); emit(OPS.JSR, target); }
          } else if (el.t === 'LIB') {
            outCount++;
            const r = resolveLib(project, el);
            if (r.error) { err(`${label}: ${r.error}`, label); continue; }
            const fn = r.fn, args = fn.args || [];
            const ops = [];
            let bad = false;
            args.forEach((a, i) => {
              const text = String(el.args?.[i] ?? '').trim();
              if (a.type === 'string') {
                const m = /^"(.*)"$/.exec(text);
                if (!m) { err(`${label}: ${r.inst.name}.${fn.name} ${a.name} needs text in quotes, like "Hello"`, label); bad = true; return; }
                ops.push({ type: 2, bytes: [4, ...u32(addString(m[1]))] });
                return;
              }
              const q = ref(text, `${a.name} of ${fn.name}`, label);
              if (!q) { bad = true; return; }
              ops.push({ type: ARG_TYPE_CODE[a.type] ?? 0, op: q });
            });
            let retOp = null;
            const retText = String(el.ret ?? '').trim();
            if (retText) {
              if (!fn.ret) { err(`${label}: ${fn.name} returns nothing, clear the result tag`, label); bad = true; }
              else { retOp = ref(retText, `result of ${fn.name}`, label, { writable: true }); if (!retOp) bad = true; }
            }
            if (bad) continue;
            emit(OPS.LIB, r.index, r.fnIndex, args.length, fn.ret ? RET_TYPE_CODE[fn.ret] ?? 0 : 0xff);
            for (const o of ops) { emit(o.type); if (o.bytes) emit(...o.bytes); else emitOperand(o.op); }
            if (retOp) emitOperand(retOp); else emit(0xff, 0, 0, 0, 0); // kind 0xff: no result tag
          } else if (el.t === 'RET') {
            outCount++;
            emit(OPS.RET);
          } else if (el.t === 'BR') {
            if (!el.legs?.length) { err(`${label}: branch has no legs`, label); continue; }
            emit(OPS.BRS);
            el.legs.forEach((leg, i) => {
              if (i > 0) emit(OPS.BRN);
              seq(leg);
            });
            emit(OPS.BRE);
          } else err(`${label}: unknown instruction ${el.t}`, label);
        }
      };
      emit(OPS.SOR);
      seq(rung.elements);
      emit(OPS.EOR);
      if (!outCount) warn(`${label} has no output instruction`, label);
    }

    // Branch depth limit (matches firmware stack)
    let depth = 0, maxDepth = 0;
    const LEN = (op) => (op >= 0x40 && op <= 0x45 ? 10 : op >= 0x50 && op <= 0x53 ? 15 : op === OPS.SCL ? 30 : op === OPS.MOV ? 10 : op === OPS.CLR ? 5 : op === OPS.RES ? 3 : (op >= 0x60 && op <= 0x66) ? 2 : op === OPS.JSR ? 1 : (op >= 0x10 && op <= 0x22) ? 2 : 0);
    for (let pc = 0; pc < code.length; ) {
      const op = code[pc++];
      if (op === OPS.LIB) pc += 4 + code[pc + 2] * 6 + 5;
      else if (op === OPS.BRS) { depth += 2; maxDepth = Math.max(maxDepth, depth); }
      else if (op === OPS.BRE) depth -= 2;
      else pc += LEN(op);
    }
    if (maxDepth > 16) err(`${prog.name}: branches are nested too deeply (limit is 8 levels)`, 'program');
    if (code.length > 30000) err(`${prog.name} is too large`, 'program');
    progs.push({ mode: prog.mode, intervalMs: prog.mode === 'timer' ? prog.intervalMs | 0 : 0, code: Uint8Array.from(code) });
  });

  // JSR calls cannot loop (no recursion), and depth is limited
  const state = new Map();
  const visit = (i, depth) => {
    if (state.get(i) === 1) { err(`Programs call each other in a loop (${project.programs[i].name})`, 'programs'); return; }
    if (state.get(i) === 2) return;
    if (depth > 8) { err('Programs call each other too deeply (limit is 8 levels)', 'programs'); return; }
    state.set(i, 1);
    for (const c of calls[i]) visit(c, depth + 1);
    state.set(i, 2);
  };
  project.programs.forEach((_, i) => visit(i, 1));
  const called = new Set([].concat(...calls.map((c) => [...c])));
  project.programs.forEach((p, i) => { if (p.mode === 'call' && !called.has(i)) warn(`Program ${p.name} is call-only but nothing calls it`, p.name); });
  if (!project.programs.some((p) => p.mode === 'scan' || p.mode === 'timer' || p.mode === 'start')) warn('No program runs on its own, nothing will execute', 'programs');

  for (const t of project.tags) {
    if ((t.type || 'BOOL') === 'BOOL' && t.kind === 'input' && (t.pin === null || t.pin === undefined || t.pin === '') && readOnly.has(t.name))
      warn(`Input tag "${t.name}" has no pin, it will always be off`, 'tags');
    if (readOnly.has(t.name) && !written.has(t.name) && t.kind === 'memory' && (t.type || 'BOOL') === 'BOOL')
      warn(`Memory tag "${t.name}" is read but never written`, 'tags');
  }

  const scanMs = Math.min(1000, Math.max(1, project.scanMs | 0 || 10));
  const libs = [], emptyLibPins = [];
  const sharedRole = new Map();   // pin -> role, for a library pin another library may share
  for (const inst of project.libs || []) {
    const man = getManifest(project, inst.id);
    if (!man) { err(`Library ${inst.name} has no library definition "${inst.id}"`, 'libs'); continue; }
    const settingArgs = (man.settings || []).map((st) => settingValue(inst, st));
    // A library that supplies pins also sends its ranges: the numbers after the settings, the last one says where they start (pinrt_core.h pinRange)
    const cfgArgs = hasPins(man) ? [...settingArgs, ...rangeTable(man), settingArgs.length] : settingArgs;
    if (cfgArgs.length > LIB_CFG) err(`Library ${man.id} has too many settings and ranges (${cfgArgs.length}, at most ${LIB_CFG})`, 'libs');
    libs.push({ name: man.id, hash: manifestHash(man), args: cfgArgs });
    // Library pins are checked like tag pins. A library the board itself asks for may use pins the board reserves for it.
    const boardLib = !!(board && !board.none && inst.needBy && inst.needBy === board.id);
    for (const { setting, pin } of libPins(inst, man)) {
      const who = `${inst.name}.${setting.name}`;
      if (pin === null) { emptyLibPins.push({ lib: inst.name, setting: setting.name, label: setting.label || setting.name }); warn(`Library ${inst.name}: the pin "${setting.label || setting.name}" is not set. Download stops until it is (Libraries, ${inst.name})`, 'libs'); continue; }
      const lbl = pinLabel(board, pin);
      if (board && !board.none && !boardLib) {
        const r = reservedInfo(pin);
        // a library may use the board's I2C wire of its own role, and the RGB light's pin
        const mayUse = r && ((r.role && setting.role === r.role) || (r.rgb && !setting.role));
        if (r && !mayUse) { err(`${lbl} (${who}) is reserved: ${r.why}`, 'libs'); continue; }
        if (!mayUse && !pinInfo(pin)) { err(`${lbl} (${who}) is not in the pin list for ${board.name}`, 'libs'); continue; }
      }
      // a wire two libraries share (the same role, not cs) is fine: it is one bus
      if (usedPins.has(pin) && !(setting.role && setting.role !== 'cs' && sharedRole.get(pin) === setting.role)) { err(`${lbl} is used by both "${usedPins.get(pin)}" and "${who}"`, 'libs'); continue; }
      if (!usedPins.has(pin)) usedPins.set(pin, who);
      if (setting.role && setting.role !== 'cs' && !sharedRole.has(pin)) sharedRole.set(pin, setting.role);
    }
  }
  if (board && !board.none) for (const m of checkWiring(project, board)) err(m, 'libs');
  if (board && !board.none) for (const q of unmetRequires(project, board)) warn(`${board.name} needs the library ${q.id}. Add it on the Libraries page`, 'libs');
  if (libs.length > LIMITS.libs) err(`At most ${LIMITS.libs} library instances`, 'libs');
  const retains = [];
  for (const t of project.tags) {
    if (!t.retain) continue;
    if (t.kind === 'device') { warn(`Device tag "${t.name}" cannot be retained (the board overwrites it every scan)`, 'tags'); continue; }
    const ty = t.type || 'BOOL', base = sm.bases.get(t.name)?.base;
    if (base === undefined) continue;
    const size = TYPE_SIZE[tagLayout(t)] || 1;
    if (retains.length + size > MAX_RETAIN) { warn(`Too many retained slots (max ${MAX_RETAIN}); "${t.name}" and later tags were skipped`, 'tags'); break; }
    if (ty === 'TIMER' || ty === 'COUNTER') warn(`Tag "${t.name}" is a ${ty.toLowerCase()} — its accumulator changes every scan; values from up to ${project.retainPeriod || 30} s before a power cut may be lost`, 'tags');
    for (let i = 0; i < size; i++) retains.push(base + i);
  }
  const retainPeriod = Math.min(65535, Math.max(1, project.retainPeriod | 0 || 30));
  const ok = errors.length === 0;
  const bytes = ok ? buildPackage({ scanMs, nSlots: Math.min(sm.total, DT_SIZE), inputs, outputs, inits, progs, libs, strings: Uint8Array.from(strBytes), retains, retainPeriod: retains.length ? retainPeriod : 0, aios }) : null;
  for (const m of buildMqttMap(project).problems) warn(m, 'Tags');
  return { ok, errors, warnings, bytes, stats: { rungs: totalRungs, programs: project.programs.length, codeBytes: progs.reduce((a, p) => a + p.code.length, 0), inputs: inputs.filter((i) => i.source !== SRC_DEV).length, outputs: outputs.length, aios: aios.length, emptyLibPins, tags: project.tags.length, slots: sm.total } };
}
