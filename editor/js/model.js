// Shared constants and helpers for the project model.
// Tag based: programs reference tags by name only. There are no file addresses (no I:0/0, B3:0/0).
// Each tag has a kind: input (reads a pin), output (drives a pin) or memory (internal).
// The compiler assigns every tag a slot in the data table (its position in project.tags);
// users never see or type slot numbers.
export const DT_SIZE = 1024;      // size of the data table in slots (one 32 bit value per slot)
export const OPS = {
  SOR: 0x01, EOR: 0x02,
  XIC: 0x10, XIO: 0x11,
  OTE: 0x20, OTL: 0x21, OTU: 0x22,
  BRS: 0x30, BRN: 0x31, BRE: 0x32,
  EQU: 0x40, NEQ: 0x41, GRT: 0x42, LES: 0x43, GEQ: 0x44, LEQ: 0x45,
  ADD: 0x50, SUB: 0x51, MUL: 0x52, DIV: 0x53, MOV: 0x54, CLR: 0x55,
  TON: 0x60, TOF: 0x61, RTO: 0x62, CTU: 0x63, CTD: 0x64, RES: 0x65, ONS: 0x66, TP: 0x67,
  JSR: 0x70, RET: 0x71,
  LIB: 0x80,
  SCL: 0x56,
};
export const CONTACTS = ['XIC', 'XIO'];
export const COILS = ['OTE', 'OTL', 'OTU'];
export const COMPARES = ['EQU', 'NEQ', 'GRT', 'LES', 'GEQ', 'LEQ'];
export const MATHS = ['ADD', 'SUB', 'MUL', 'DIV'];
export const TIMERS = ['TON', 'TOF', 'RTO', 'TP'];
export const COUNTERS = ['CTU', 'CTD'];
export const CMP_SYM = { EQU: '=', NEQ: '<>', GRT: '>', LES: '<', GEQ: '>=', LEQ: '<=' };
export const MATH_SYM = { ADD: '+', SUB: '-', MUL: '*', DIV: '/' };
export const KINDS = ['input', 'output', 'memory', 'device'];
// Kinds of an INT tag on a pin of the board itself (never a library pin), part of espLadder like input and output:
//  analogIn   millivolts (0 to about 3300), read every scan; scale it in the rungs with SCL
//  analogOut  millivolts 0 to 3300; a pin without a real analog output (DAC) gets PWM with the same average voltage
//  pulseIn    the count; Name.FREQ (REAL, Hz) and Name.WIDTH (us of the last pulse) are read only; writing the tag sets the count (MOV 0 resets it)
//  pulseOut   duty cycle 0 to 100 %; Name.FREQ (Hz) can be read and written
// Their settings (pulse in: edge and filter, pulse out: frequency) are in the Tag properties popup.
export const PIN_KINDS = ['analogIn', 'analogOut', 'pulseIn', 'pulseOut'];
export const KIND_LABEL = { analogIn: 'analog in', analogOut: 'analog out', pulseIn: 'pulse in', pulseOut: 'pulse out' };
export const kindLabel = (k) => KIND_LABEL[k] || k;
export const isPinKind = (k) => PIN_KINDS.includes(k);
export const isInKind = (k) => k === 'input' || k === 'analogIn' || k === 'pulseIn';  // reads its pin
export const PULSE_EDGES = ['rising', 'falling', 'both'];
// Device tags: the firmware keeps these tags up to date with values about the board itself. Read only in ladder.
// id is sent to the board as an input entry with source 2 (editor/js/package.js). Keep in sync with main.cpp devValue().
export const DEVICE_SOURCES = [
  { id: 0, name: 'Scan time, last (us)', type: 'INT', fast: true },
  { id: 1, name: 'Scan time, longest since load (us)', type: 'INT', fast: true },
  { id: 2, name: 'Scan time, average (us)', type: 'INT', fast: true },
  { id: 3, name: 'Scan overrun (scan took longer than its period)', type: 'BOOL', fast: true },
  { id: 4, name: 'Scan overrun count', type: 'INT', fast: true },
  { id: 5, name: 'Free heap (bytes)', type: 'INT' },
  { id: 6, name: 'Lowest free heap ever (bytes)', type: 'INT' },
  { id: 7, name: 'Uptime (seconds)', type: 'INT' },
  { id: 8, name: 'WiFi signal (dBm)', type: 'INT' },
  { id: 9, name: 'WiFi connected', type: 'BOOL' },
  { id: 10, name: 'Last restart reason (1 power on, 3 software, 4 crash, 5 to 7 watchdog, 9 brownout)', type: 'INT' },
  { id: 11, name: 'Chip temperature (deg C)', type: 'REAL' },
  { id: 12, name: 'Battery voltage (V, boards whose definition has battery sense)', type: 'REAL' },
  { id: 13, name: 'Library core busy (%) (libraries, WiFi and the web server share that core)', type: 'INT' },
  { id: 14, name: 'MQTT enabled (broker host set and the switch is on)', type: 'BOOL' },
  { id: 15, name: 'MQTT connected to the broker', type: 'BOOL' },
  { id: 16, name: 'MQTT last connect error (0 none, 4 bad login, 5 not allowed, 3 broker unavailable, -2 no answer, -4 timed out)', type: 'INT' },
  { id: 17, name: 'Sparkplug B online (birth sent, session open)', type: 'BOOL' },
];
// "<library> answering": one device value for each library instance that supplies pins, source id DEV_LIB_BASE + the instance number.
// 1 while its chip answers (DEV_LIB_BASE in ladder_vm.h). Instances are numbered as in the project's libs list.
export const DEV_LIB_BASE = 64;
export function deviceSources(project) {
  const out = DEVICE_SOURCES.slice();
  (project?.libs || []).forEach((l, i) => {
    const m = project.manifests?.[l.id];
    if (Array.isArray(m?.pins) && m.pins.length) out.push({ id: DEV_LIB_BASE + i, name: `${l.name} answering`, type: 'BOOL' });
  });
  return out;
}
export const deviceSource = (id, project) => (project ? deviceSources(project) : DEVICE_SOURCES).find((s) => s.id === id) || null;
export const kindsFor = (type) => (type === 'BOOL' ? KINDS : type === 'INT' ? ['memory', 'device', ...PIN_KINDS] : ['memory', 'device']);
export const TYPES = ['BOOL', 'INT', 'REAL', 'TIMER', 'COUNTER'];
export const TYPE_SIZE = { BOOL: 1, INT: 1, REAL: 1, TIMER: 5, COUNTER: 7, PULSEIN: 3, PULSEOUT: 2 };
// Members of structured tags. Each member is its own slot after the tag's base slot. PULSEIN and PULSEOUT are not types
// you pick: they are the layout of an INT tag of kind pulseIn or pulseOut (tagLayout), whose bare name is the value.
export const MEMBERS = {
  TIMER: { PRE: 0, ACC: 1, EN: 2, TT: 3, DN: 4 },
  COUNTER: { PRE: 0, ACC: 1, CU: 2, CD: 3, DN: 4, OV: 5, UN: 6 },
  PULSEIN: { FREQ: 1, WIDTH: 2 },
  PULSEOUT: { FREQ: 1 },
};
export const REAL_MEMBERS = { PULSEIN: ['FREQ'] };
export const READONLY_MEMBERS = { PULSEIN: ['FREQ', 'WIDTH'] };
// What a tag's slots hold: its type, or PULSEIN / PULSEOUT for the pulse kinds.
export const tagLayout = (t) => ((t.type || 'BOOL') === 'INT' && t.kind === 'pulseIn' ? 'PULSEIN' : (t.type || 'BOOL') === 'INT' && t.kind === 'pulseOut' ? 'PULSEOUT' : t.type || 'BOOL');
export const tagMembers = (t) => Object.keys(MEMBERS[tagLayout(t)] || {});
export const BOOL_MEMBERS = { TIMER: ['EN', 'TT', 'DN'], COUNTER: ['CU', 'CD', 'DN', 'OV', 'UN'] };
export const PROG_MODES = ['scan', 'timer', 'start', 'call', 'off'];
export const PROG_MODE_NAMES = { scan: 'Every scan', timer: 'Timer based', start: 'Once at start', call: 'Called only (JSR)', off: 'Disabled' };
// Parameters of each instruction (element fields). Tag fields name a tag, others take a tag, a member or a number.
export const INSTR = {
  XIC: ['tag'], XIO: ['tag'], OTE: ['tag'], OTL: ['tag'], OTU: ['tag'],
  EQU: ['a', 'b'], NEQ: ['a', 'b'], GRT: ['a', 'b'], LES: ['a', 'b'], GEQ: ['a', 'b'], LEQ: ['a', 'b'],
  ADD: ['a', 'b', 'dest'], SUB: ['a', 'b', 'dest'], MUL: ['a', 'b', 'dest'], DIV: ['a', 'b', 'dest'],
  SCL: ['a', 'inLo', 'inHi', 'outLo', 'outHi', 'dest'],
  MOV: ['a', 'dest'], CLR: ['dest'],
  TON: ['tag'], TOF: ['tag'], RTO: ['tag'], TP: ['tag'], CTU: ['tag'], CTD: ['tag'], RES: ['tag'], ONS: ['tag'],
  JSR: ['prog'], RET: [],
  LIB: [], // library function: fields come from the library manifest (see libs.js)
};
export const PARAM_LABEL = { tag: 'Tag', a: 'Source A', b: 'Source B', dest: 'Destination', prog: 'Program', inLo: 'Input Low', inHi: 'Input High', outLo: 'Output Low', outHi: 'Output High' };
export const INSTR_NAMES = {
  XIC: 'Examine If Closed',
  XIO: 'Examine If Open',
  OTE: 'Output Energize',
  OTL: 'Output Latch',
  OTU: 'Output Unlatch',
  EQU: 'Equal', NEQ: 'Not equal', GRT: 'Greater than', LES: 'Less than', GEQ: 'Greater or equal', LEQ: 'Less or equal',
  ADD: 'Add', SUB: 'Subtract', MUL: 'Multiply', DIV: 'Divide', SCL: 'Scale', MOV: 'Move', CLR: 'Clear',
  TON: 'Timer On Delay', TOF: 'Timer Off Delay', RTO: 'Retentive Timer On', TP: 'Timer Pulse',
  CTU: 'Count Up', CTD: 'Count Down', RES: 'Reset timer or counter', ONS: 'One Shot',
  JSR: 'Jump to Subroutine (run a program)', RET: 'Return',
  LIB: 'Library function',
  BR: 'Branch',
};
// A line of help for an instruction, shown in its tooltip and its properties
export const INSTR_HINT = { TP: 'On during the pulse: .TT' };
// Instructions that sit in a rung as a box (not a contact or coil symbol)
export const isBox = (t) => !!INSTR[t] && !CONTACTS.includes(t) && !COILS.includes(t);
// Instructions that belong at the right edge of a rung
export const isOutputLike = (t) => COILS.includes(t) || MATHS.includes(t) || TIMERS.includes(t) || COUNTERS.includes(t) || ['SCL', 'MOV', 'CLR', 'RES', 'JSR', 'RET', 'LIB'].includes(t);

export const validName = (n) => /^[A-Za-z_][A-Za-z0-9_]{0,31}$/.test(n);

export function tagByName(project, name) {
  return project.tags.find((t) => t.name === name);
}

// Slot layout. A tag keeps the slot it was given (tag.slot, with tag.slotType saying what it was given it for and
// tag.slotId a number that is new every time a slot is handed out), whatever
// its place in the list, so renaming, reordering and deleting tags never moves another tag's data. That is what lets an
// Online download keep the running values. BOOL, INT and REAL use one slot, TIMER five, COUNTER seven.
//  - A tag with no slot (new, or a project saved before slots were stored) gets the next free one at the end. The first
//    time an old project opens, every tag is without a slot, so they are numbered in list order: the same layout as before.
//  - A deleted tag leaves a hole. Holes are not reused, because the board may still hold the old tag's value there. They
//    stay until Compact (compactSlots), which renumbers everything in list order and needs a full download.
//  - Changing a tag's type gives it a new slot (a BOOL and a REAL do not mean the same bits); the old slot becomes a hole.
//  - project.slotTop is the high-water mark: the end of the furthest slot ever handed out since the last compact.
//    project.slotSeq counts the slotIds handed out. A board's slot is only the same tag if its slotId is the same, so a
//    new tag that lands in a deleted tag's slot (a full table) is never mistaken for it.
//  - Only when the end of the table is used up does a new tag take a hole (so a full table still works). The Online
//    download then notices the board's slot meant something else and does a full download instead of a bumpless one.
const slotSize = (t) => TYPE_SIZE[tagLayout(t)] || 1;
export function assignSlots(project) {
  const tags = project.tags;
  const legacy = !tags.some((t) => Number.isInteger(t.slot));
  const occ = [];
  const free = (s, n) => { for (let i = 0; i < n; i++) if (occ[s + i]) return false; return true; };
  const take = (s, n) => { for (let i = 0; i < n; i++) occ[s + i] = true; };
  let top = legacy ? 0 : Math.max(0, project.slotTop | 0);
  let seq = Math.max(0, project.slotSeq | 0);
  for (const t of tags) if (Number.isInteger(t.slotId)) seq = Math.max(seq, t.slotId);
  const todo = [];
  for (const t of tags) {
    const n = slotSize(t), ty = tagLayout(t);
    if (!legacy && Number.isInteger(t.slot) && t.slot >= 0 && t.slotType === ty && free(t.slot, n)) {
      take(t.slot, n); top = Math.max(top, t.slot + n);
      if (!Number.isInteger(t.slotId)) t.slotId = ++seq;
    } else todo.push(t);
  }
  for (const t of todo) {
    const n = slotSize(t);
    let s = top;
    if (s + n > DT_SIZE) { for (let a = 0; a + n <= DT_SIZE; a++) if (free(a, n)) { s = a; break; } }
    t.slot = s; t.slotType = tagLayout(t); t.slotId = ++seq;
    take(s, n); top = Math.max(top, s + n);
  }
  if (project.slotTop !== top) project.slotTop = top;
  if (project.slotSeq !== seq) project.slotSeq = seq;
}
// Renumber every tag in list order and forget the holes. The board's old values cannot be kept across this, so it is
// followed by a full download.
export function compactSlots(project) {
  for (const t of project.tags) { delete t.slot; delete t.slotType; delete t.slotId; }
  project.slotTop = 0;
  assignSlots(project);
}
// How full the data table is: top is what has been handed out, live what tags really use, holes what deleted tags left.
export function slotUsage(project) {
  slotMap(project);
  const live = project.tags.reduce((n, t) => n + slotSize(t), 0);
  const top = project.slotTop | 0;
  const holes = Math.max(0, top - live);
  return { size: DT_SIZE, top, live, holes, usedPct: Math.round((top / DT_SIZE) * 100), untilCompactPct: Math.max(0, Math.round(((DT_SIZE - top) / DT_SIZE) * 100)), compactSavesPct: Math.round((holes / DT_SIZE) * 100) };
}
// One entry per slot in use: what the board's data table means there. '' is a hole. Two layouts can swap values safely
// when every slot the board has that is still used means the same thing.
export function slotLayout(project) {
  const m = slotMap(project), out = new Array(m.total).fill('');
  project.tags.forEach((t, i) => { const ty = tagLayout(t), n = slotSize(t); for (let k = 0; k < n; k++) out[m.baseOfIndex[i] + k] = t.slotId + ':' + ty + k; });
  return out;
}
// May a download over the board's current layout keep the running values? Slots past the board's table are new and get
// their start values; a slot the board has must either be unused in the new layout or mean exactly what it meant.
export function bumplessOver(deviceLayout, project) {
  if (!deviceLayout) return false;
  const now = slotLayout(project);
  for (let i = 0; i < now.length; i++) {
    if (!now[i] || i >= deviceLayout.length) continue;
    if (deviceLayout[i] !== now[i]) return false;
  }
  return true;
}
// The numbers typed on timers and counters: preset and starting ACC, by the tag's slot id.
export function presetValues(project) {
  const m = new Map();
  for (const t of project.tags) if (t.type === 'TIMER' || t.type === 'COUNTER') m.set(t.slotId, { PRE: Math.trunc(+t.preset) || 0, ACC: Math.trunc(+t.acc) || 0 });
  return m;
}
// Which of those the board still has to be told, as [{ name, slot, value }]. known is presetValues() as the board was last
// told. A download that keeps the running values keeps the old preset too, so a changed one is written by itself. Only slots
// the board uses for the same tag are written, and only numbers a person changed: the program may have moved the others.
export function presetChanges(project, deviceLayout, known) {
  if (!deviceLayout || !known) return [];
  const now = slotLayout(project), out = [];
  for (const [id, v] of presetValues(project)) {
    const was = known.get(id), t = project.tags.find((x) => x.slotId === id);
    if (!was || !t) continue;
    for (const k of ['PRE', 'ACC']) {
      const slot = tagSlot(project, `${t.name}.${k}`);
      if (was[k] !== v[k] && slot >= 0 && deviceLayout[slot] === now[slot]) out.push({ name: `${t.name}.${k}`, slot, value: v[k] });
    }
  }
  return out;
}
const slotCache = new WeakMap();
export function slotMap(project) {
  const tags = project.tags;
  const sigOf = () => tags.map((t) => `${t.name}:${tagLayout(t)}:${t.slot}:${t.slotType}:${t.slotId}`).join('|');
  const c = slotCache.get(tags);
  if (c && c.sig === sigOf()) return c;
  assignSlots(project);
  const bases = new Map(), baseOfIndex = [];
  let n = 0;
  tags.forEach((t, i) => {
    baseOfIndex.push(t.slot);
    if (!bases.has(t.name)) bases.set(t.name, { base: t.slot, idx: i, type: tagLayout(t) });
    n = Math.max(n, t.slot + slotSize(t));
  });
  const m = { sig: sigOf(), bases, baseOfIndex, total: n };
  slotCache.set(tags, m);
  return m;
}
export const slotBase = (project, tagIdx) => slotMap(project).baseOfIndex[tagIdx];

// Data table slot of a tag reference ("Name" or "Name.MEMBER"), or -1.
export function tagSlot(project, ref) {
  const m = slotMap(project);
  const dot = ref.indexOf('.');
  if (dot < 0) { const b = m.bases.get(ref); return b ? b.base : -1; }
  const b = m.bases.get(ref.slice(0, dot));
  const off = b && MEMBERS[b.type] ? MEMBERS[b.type][ref.slice(dot + 1)] : undefined;
  return off === undefined ? -1 : b.base + off;
}

// What an operand text means: a number, a tag or a tag member. Returns
// { kind:'const', float, value } | { kind:'slot', slot, float, bool, tag, member } | { error }.
export function parseRef(project, text) {
  const t = String(text ?? '').trim();
  if (!t) return { error: 'is empty' };
  if (/^[+-]?\d+$/.test(t)) return { kind: 'const', float: false, value: parseInt(t, 10) };
  if (/^[+-]?(\d+\.\d*|\.\d+)([eE][+-]?\d+)?$/.test(t) || /^[+-]?\d+[eE][+-]?\d+$/.test(t)) return { kind: 'const', float: true, value: parseFloat(t) };
  const dot = t.indexOf('.');
  const name = dot < 0 ? t : t.slice(0, dot);
  const tag = tagByName(project, name);
  if (!tag) return { error: `uses unknown tag "${name}"` };
  const type = tagLayout(tag);
  if (dot < 0) {
    if (type === 'TIMER' || type === 'COUNTER') return { error: `"${name}" is a ${type.toLowerCase()}, pick a member such as ${name}.ACC` };
    return { kind: 'slot', slot: slotMap(project).bases.get(name).base, float: type === 'REAL', bool: type === 'BOOL', tag, member: null };
  }
  const member = t.slice(dot + 1);
  const off = MEMBERS[type]?.[member];
  if (off === undefined) return { error: `"${name}" has no member "${member}"` };
  return { kind: 'slot', slot: slotMap(project).bases.get(name).base + off, float: (REAL_MEMBERS[type] || []).includes(member), bool: (BOOL_MEMBERS[type] || []).includes(member), tag, member };
}

// Projects hold a list of programs (files). project.rungs always means the rungs of the program being
// edited. It is an accessor, so it is not saved; call adopt() after any JSON.parse of a project.
// A leg that holds nothing but another branch is the same as that branch's legs sitting next to it, so draw them lined up.
// Returns true when something was merged (element paths change then).
export function flattenBranches(project) {
  let hit = false;
  const walk = (seq) => {
    for (const el of seq) {
      if (el.t !== 'BR' || !Array.isArray(el.legs)) continue;
      el.legs.forEach(walk);
      const out = [];
      for (const leg of el.legs) {
        if (leg.length === 1 && leg[0].t === 'BR' && Array.isArray(leg[0].legs)) { out.push(...leg[0].legs); hit = true; } else out.push(leg);
      }
      el.legs = out;
    }
  };
  for (const pr of project.programs || []) for (const r of pr.rungs || []) walk(r.elements || []);
  return hit;
}
// The names of the tags that a TP instruction uses, in any program (RES needs to know them, see the compiler).
export function tpTagNames(project) {
  const names = new Set();
  const walk = (seq) => { for (const el of seq || []) { if (el.t === 'BR') (el.legs || []).forEach(walk); else if (el.t === 'TP' && el.tag) names.add(el.tag); } };
  for (const pr of project.programs || []) for (const r of pr.rungs || []) walk(r.elements);
  return names;
}
// True when this page was served by the controller itself (firmware 0.2.24+, GET /). The page then has no helper and
// no computer: the controller it talks to is the address it was loaded from, whatever a project file says.
export const BOARD = typeof window !== 'undefined' && !!window.ESPLADDER_BOARD;

export function adopt(project) {
  if (BOARD) project.deviceHost = location.host;
  if (!project.programs) {
    project.programs = [{ name: 'Main', mode: 'scan', intervalMs: 100, rungs: project.rungs || [{ comment: '', elements: [] }] }];
    project.version = Math.max(project.version || 0, 3);
  }
  if (!(project.active >= 0 && project.active < project.programs.length)) project.active = 0;
  if (!Array.isArray(project.libs)) project.libs = [];
  if (!project.manifests) project.manifests = {};
  // Forces (see editor/js/force.js): a list of {ref, value} plus the master switch. They are saved with the project.
  if (!Array.isArray(project.forces)) project.forces = [];
  if (project.forcesOn === undefined) project.forcesOn = true;
  if (!project.retainPeriod) project.retainPeriod = 30;
  Object.defineProperty(project, 'rungs', {
    configurable: true, enumerable: false,
    get() { return this.programs[this.active].rungs; },
    set(v) { this.programs[this.active].rungs = v; },
  });
  flattenBranches(project);
  return project;
}
export const currentProgram = (project) => project.programs[project.active];

export function newTag(project, kind, type = 'BOOL') {
  const base = type === 'TIMER' ? 'Timer' : type === 'COUNTER' ? 'Counter' : type === 'INT' ? 'Int' : type === 'REAL' ? 'Real' : kind === 'input' ? 'Input' : kind === 'output' ? 'Output' : 'Tag';
  let n = 1;
  while (tagByName(project, `${base}${n}`)) n++;
  const t = { name: `${base}${n}`, type, kind: type === 'BOOL' ? kind : 'memory', desc: '', pin: null, pull: type === 'BOOL' && kind === 'input' ? 'up' : 'none', invert: false };
  if (type === 'TIMER') t.preset = 1000;
  if (type === 'COUNTER') t.preset = 10;
  if (type === 'INT' || type === 'REAL') t.init = 0;
  return t;
}

// A one shot remembers its last state in a tag of its own. Gives every ONS in els (just placed or pasted, already in the
// project) a new Ons1, Ons2... tag when it has none, the tag does not exist, or another ONS uses it. Returns the new names.
export function ownOnsTags(project, els) {
  const all = [], mine = [], made = [];
  const walk = (list, to) => list.forEach((el) => { if (el.t === 'BR') el.legs.forEach((l) => walk(l, to)); else if (el.t === 'ONS') to.push(el); });
  for (const p of project.programs) for (const r of p.rungs) walk(r.elements, all);
  walk(els, mine);
  for (const el of mine) {
    if (el.tag && tagByName(project, el.tag) && !all.some((o) => o !== el && o.tag === el.tag)) continue;
    if (project.tags.length >= DT_SIZE) break;
    let n = 1;
    while (tagByName(project, `Ons${n}`)) n++;
    el.tag = `Ons${n}`;
    project.tags.push({ ...newTag(project, 'memory'), name: el.tag });
    made.push(el.tag);
  }
  return made;
}

// Paths: rung seq = "r0", element = "r0.2", leg seq of a branch element = "r0.2.1"
export function getSeq(project, seqPath) {
  const parts = seqPath.split('.');
  let seq = project.rungs[+parts[0].slice(1)].elements;
  for (let i = 1; i < parts.length; i += 2) seq = seq[+parts[i]].legs[+parts[i + 1]];
  return seq;
}
export function splitElPath(elPath) {
  const parts = elPath.split('.');
  const idx = +parts.pop();
  return { seqPath: parts.join('.'), idx };
}
export function getEl(project, elPath) {
  const { seqPath, idx } = splitElPath(elPath);
  return getSeq(project, seqPath)[idx];
}

// The start/stop example (tests and the stress tools use it): two inputs and an output on the first suitable pins of the board.
export function newProject(board) {
  const b = board || { id: '', pins: [] };
  const ins = (b.pins || []).filter((p) => p.caps !== 'o'), outs = (b.pins || []).filter((p) => p.caps !== 'i');
  const out = Number.isInteger(b.led) ? b.led : outs.find((p) => !ins.slice(0, 2).includes(p))?.pin ?? null;
  const pick = (i) => ins.filter((p) => p.pin !== out)[i]?.pin ?? null;
  const tag = (name, kind, pin, pull, invert, desc) => ({ name, type: 'BOOL', kind, desc, pin, pull, invert });
  return adopt({
    format: 'esp32-ladder',
    version: 3,
    name: 'New project',
    board: b.id,
    scanMs: 10,
    deviceHost: 'espladder.local',
    tags: [
      tag('Start', 'input', pick(0), 'up', true, 'Start button (pressed = on)'),
      tag('Stop', 'input', pick(1), 'up', true, 'Ground this pin to stop'),
      tag('Motor', 'output', out, 'none', false, 'Motor contactor'),
    ],
    programs: [{
      name: 'Main', mode: 'scan', intervalMs: 100,
      rungs: [
        {
          comment: 'Seal-in start/stop. Press Start to start, ground the Stop pin to stop.',
          elements: [
            { t: 'BR', legs: [[{ t: 'XIC', tag: 'Start' }], [{ t: 'XIC', tag: 'Motor' }]] },
            { t: 'XIO', tag: 'Stop' },
            { t: 'OTE', tag: 'Motor' },
          ],
        },
      ],
    }],
    active: 0,
    libs: [], // reserved for LIB blocks (milestone 3)
  });
}
// A new project, and what the editor opens on the very first start: nothing in it, no tags and one empty rung.
export function emptyProject(board) {
  const b = board || { id: '' };
  return adopt({
    format: 'esp32-ladder',
    version: 3,
    name: 'New project',
    board: b.id,
    scanMs: 10,
    deviceHost: 'espladder.local',
    tags: [],
    programs: [{ name: 'Main', mode: 'scan', intervalMs: 100, rungs: [{ comment: '', elements: [] }] }],
    active: 0,
    libs: [],
  });
}
export const BOARD_EDITOR_FW = '0.2.24';  // firmware that can store and serve the editor page (POST /api/editor, GET /)
export const EDITOR_FW = '0.5.0';  // firmware version this editor expects (firmware/src/main.cpp FW_VERSION)
export const MQTT_DEV_FW = '0.2.23';  // device sources 14 to 17 (MQTT status) need at least this firmware
export const CORE_LOAD_FW = '0.2.18';  // device source 13 (Library core busy) needs at least this firmware
export const TP_FW = '0.6.0';      // runs the TP pulse timer
export const PKG_FW = '0.5.0';     // reads LDR6 packages (every program the editor writes)
export const RETAIN_FW = '0.2.21';   // retained tag values (NVS save/restore across power cycles)
