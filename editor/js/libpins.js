// Pins that a library supplies (library definition field "pins", docs/library-design.md "Pins from a library").
// They are numbered by the user, 100 to 9999, above every ESP32 pin, so a tag on one survives a change of board.
// A library instance keeps them in inst.pins: [{ ch, number, name?, invert?, pull? }], ch counting up from 0 through the library's groups.
// A tag stores the number, so renaming or renumbering a pin only has to follow the tags (renumberPin). Pure logic, no screens.

export const PIN_MIN = 100, PIN_MAX = 9999;
export const PIN_NAME = /^[A-Za-z][A-Za-z0-9_.\-]{0,15}$/;   // the same rule as a board pin name (boardcheck.js)
export const hasPins = (man) => Array.isArray(man?.pins) && man.pins.length > 0;

// The channels of a library: [{ ch, kinds, pull }] in order, groups one after the other.
export function channels(man) {
  const out = [];
  (man?.pins || []).forEach((g, gi) => { for (let i = 0; i < g.count; i++) out.push({ ch: out.length, kinds: g.kinds || [], pull: g.pull || [], ranges: g.ranges || [], sharedFreq: !!g.sharedFreq, group: gi }); });
  return out;
}
// Analog values are the signal's own unit x 1000: 12.5 mA is 12500. The unit shown beside the number is the one a thousand times smaller.
const SUB_UNIT = { V: 'mV', A: 'mA', mA: '\u00b5A', mV: '\u00b5V', '\u00b5V': 'nV', '\u00b5A': 'nA', uV: 'nV', uA: 'nA' };
export const subUnit = (u) => SUB_UNIT[u] || `m${u}`;
export const rangeLabel = (r) => `${r.min} to ${r.max} ${r.unit}`;   // "0 to 10 V", "4 to 20 mA"
// What a range holds in a tag: [min, max] x 1000 as whole numbers.
export const rangeLimits = (r) => [Math.round(r.min * 1000), Math.round(r.max * 1000)];
// The limits a library hands the firmware with the program (the "range" byte of a pin entry picks one of the group's ranges):
// [number of groups, then for each group: its pin count, its number of ranges, and min and max (x 1000) of each range].
export function rangeTable(man) {
  const g = man?.pins || [];
  const out = [g.length];
  for (const x of g) { out.push(x.count, (x.ranges || []).length); for (const r of x.ranges || []) out.push(...rangeLimits(r)); }
  return out;
}
export const channelCount = (man) => channels(man).length;

// Every library pin of the project: [{ inst, instIndex, man, ch, number, name, kinds, pull, invert }].
export function libraryPins(project) {
  const out = [];
  (project.libs || []).forEach((inst, instIndex) => {
    const man = project.manifests?.[inst.id];
    if (!hasPins(man)) return;
    const chs = channels(man);
    for (const p of inst.pins || []) {
      const c = chs[p.ch];
      if (!c) continue;
      out.push({ inst, instIndex, man, ch: p.ch, number: p.number, name: p.name || '', kinds: c.kinds, pull: c.pull, ranges: c.ranges, sharedFreq: c.sharedFreq, invert: !!p.invert, defPull: p.pull });
    }
  });
  return out;
}
export const pinByNumber = (project, number) => libraryPins(project).find((p) => p.number === +number) || null;
// How a pin is shown: its name, or its number when it has none.
export const libPinLabel = (p) => p.name || String(p.number);

// Numbers and names in use, from the board's own pins and every library's pins. skip: an instance to leave out (the one being filled in).
export function usedNumbers(project, board, skip) {
  const s = new Set((board?.pins || []).map((p) => p.pin));
  for (const l of project.libs || []) if (l !== skip) for (const p of l.pins || []) s.add(p.number);
  return s;
}
export function usedNames(project, board, skip) {
  const s = new Set((board?.pins || []).filter((p) => p.name).map((p) => p.name.toLowerCase()));
  for (const l of project.libs || []) if (l !== skip) for (const p of l.pins || []) if (p.name) s.add(p.name.toLowerCase());
  return s;
}
// The first free block of `count` numbers from `from` up (101 by default).
export function suggestFirst(project, board, count, skip, from = 101) {
  const used = usedNumbers(project, board, skip);
  for (let n = from; n + count - 1 <= PIN_MAX; n++) {
    let free = true;
    for (let i = 0; i < count && free; i++) if (used.has(n + i)) free = false;
    if (free) return n;
  }
  return null;
}
// The pin list for a library from a first number: numbers first..first+n-1. Existing names are kept (a refill moves the numbers).
// Returns { pins } or { error }.
export function fillPins(project, board, inst, man, first) {
  const count = channelCount(man);
  const f = Math.trunc(+first);
  if (!Number.isFinite(+first) || f < PIN_MIN || f + count - 1 > PIN_MAX) return { error: `Pin numbers are ${PIN_MIN} to ${PIN_MAX}. ${count} pin${count === 1 ? '' : 's'} from ${Number.isFinite(f) ? f : '?'} do not fit.` };
  const used = usedNumbers(project, board, inst);
  for (let i = 0; i < count; i++) if (used.has(f + i)) return { error: `${f + i} is already used by another pin.` };
  const old = new Map((inst.pins || []).map((p) => [p.ch, p]));
  return { pins: Array.from({ length: count }, (_, i) => ({ ...(old.get(i) || {}), ch: i, number: f + i })) };
}
// Why a number or name cannot go on pin `ch` of `inst`, or null.
export function pinNumberProblem(project, board, inst, ch, number) {
  const n = Number(number);
  if (!Number.isInteger(n) || n < PIN_MIN || n > PIN_MAX) return `Pin numbers are ${PIN_MIN} to ${PIN_MAX}.`;
  if ((board?.pins || []).some((p) => p.pin === n)) return `${n} is a pin of the board.`;
  for (const l of project.libs || []) for (const p of l.pins || []) if (p.number === n && !(l === inst && p.ch === ch)) return `${n} is already used by another pin.`;
  return null;
}
export function pinNameProblem(project, board, inst, ch, name) {
  if (name === '' || name === undefined || name === null) return null;
  if (!PIN_NAME.test(name)) return 'A name has up to 16 letters, digits, _ . or - and starts with a letter.';
  const low = String(name).toLowerCase();
  if ((board?.pins || []).some((p) => p.name && p.name.toLowerCase() === low)) return `${name} is a pin of the board.`;
  for (const l of project.libs || []) for (const p of l.pins || []) if (p.name && p.name.toLowerCase() === low && !(l === inst && p.ch === ch)) return `${name} is already used by another pin.`;
  return null;
}
// Gives a pin a new number; the tags that were on it follow. Returns an error text or null.
export function renumberPin(project, board, inst, ch, number) {
  const p = (inst.pins || []).find((x) => x.ch === ch);
  if (!p) return 'No such pin.';
  const why = pinNumberProblem(project, board, inst, ch, number);
  if (why) return why;
  const old = p.number;
  p.number = +number;
  for (const t of project.tags) if (t.pin !== null && t.pin !== undefined && t.pin !== '' && +t.pin === old && t.kind !== 'device' && t.kind !== 'memory') t.pin = +number;
  return null;
}
// Every problem in the pins of the project, as plain text (the compiler reports these, the library page shows them).
export function checkLibraryPins(project, board) {
  const bad = [];
  const seenN = new Map(), seenName = new Map();
  for (const n of (board?.pins || [])) { seenN.set(n.pin, 'the board'); if (n.name) seenName.set(n.name.toLowerCase(), 'the board'); }
  for (const inst of project.libs || []) {
    const man = project.manifests?.[inst.id];
    if (!hasPins(man)) continue;
    const count = channelCount(man);
    const at = new Set();
    for (const p of inst.pins || []) {
      const who = `${inst.name} pin ${p.ch + 1}`;
      if (!Number.isInteger(p.ch) || p.ch < 0 || p.ch >= count || at.has(p.ch)) { bad.push(`${who}: no such pin on this library`); continue; }
      at.add(p.ch);
      if (!Number.isInteger(p.number) || p.number < PIN_MIN || p.number > PIN_MAX) bad.push(`${who}: the number must be ${PIN_MIN} to ${PIN_MAX}`);
      else if (seenN.has(p.number)) bad.push(`${who}: the number ${p.number} is also used by ${seenN.get(p.number)}`);
      else seenN.set(p.number, `${inst.name} pin ${p.ch + 1}`);
      if (p.name) {
        if (!PIN_NAME.test(p.name)) bad.push(`${who}: "${p.name}" is not a pin name (up to 16 letters, digits, _ . or -, starting with a letter)`);
        else if (seenName.has(p.name.toLowerCase())) bad.push(`${who}: the name ${p.name} is also used by ${seenName.get(p.name.toLowerCase())}`);
        else seenName.set(p.name.toLowerCase(), `${inst.name} pin ${p.ch + 1}`);
      }
    }
  }
  return bad;
}
// The pins a tag of this kind can pick from the libraries, for the pin picker: [{ number, label, inst, ... }].
export function pickablePins(project, kind) {
  const want = kind === 'input' ? 'input' : kind === 'output' ? 'output' : kind;
  return libraryPins(project).filter((p) => p.kinds.includes(want));
}
