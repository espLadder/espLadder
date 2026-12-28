// Forces: an override that holds a tag at a value whatever the program does.
// A force names a tag or a member, exactly as a rung does: "Motor", "T1.DN", "Count.ACC".
// It is applied twice in every scan: after the inputs are read (so the program sees the forced value)
// and again after the program has run (so a forced output reaches the pin). Same place in the
// simulator (editor/js/app.js), in the mock device and in the firmware scan task (firmware/src/main.cpp).
// The two force appliers are mirrors: applyForces in editor/js/vm.js and lvm_apply_forces in firmware/src/ladder_vm.cpp.
//
// Project data: project.forces = [{ ref, value }] and project.forcesOn (the master switch, a force
// stays in the list while it is off). Forces are saved in the project file and on the board, so they
// survive a reload of the editor and a power cycle of the controller.
//
// Wire format for POST /api/force (and what GET /api/force gives back), one line each:
//   on 1            master switch, 1 or 0
//   f <slot> <v>    one force, v is the raw int32 of the slot (a REAL force sends its float bits)
import { parseRef, tagByName, tagSlot, CONTACTS, COILS } from './model.js';

export const MAX_FORCES = 64;
// Firmware that answers /api/set (double-click toggles a bit Online).
export const SET_FW = '0.2.25';
// Firmware that answers /api/force. Older boards take the program but ignore forces.
export const FORCE_FW = '0.2.15';

const F32 = new Float32Array(1), I32 = new Int32Array(F32.buffer);
// The int32 actually written into the data table slot (a REAL force is stored as its float bits).
export const rawValue = (f) => { if (!f.float) return f.value | 0; F32[0] = f.value; return I32[0]; };

// Why this reference cannot be forced, or null when it can.
export function checkForce(project, ref) {
  const r = parseRef(project, ref);
  if (r.error) return `${ref} ${r.error}`;
  if (r.kind !== 'slot') return `${ref} is a number, not a tag`;
  // The board rewrites device tags after every scan, so a force on one would not hold.
  if (r.tag.kind === 'device') return `${r.tag.name} is a device tag: the board writes it every scan, so a force would not hold`;
  return null;
}
export const canForce = (project, ref) => checkForce(project, ref) === null;

// The value as it belongs in the force list: 0 or 1 for a bit, whole numbers for an INT slot.
export function normForce(project, ref, value) {
  const r = parseRef(project, ref);
  if (r.error || r.kind !== 'slot') return 0;
  const v = +value;
  if (r.bool) return value ? 1 : 0;
  if (r.float) return Number.isFinite(v) ? v : 0;
  return Number.isFinite(v) ? Math.trunc(v) : 0;
}

// What was typed into a value box. Returns { clear: true } for an empty box (that removes the force),
// { value } for something that can be forced, or { error } with the reason it cannot.
export function parseForceInput(project, ref, text) {
  const why = checkForce(project, ref);
  if (why) return { error: why.charAt(0).toUpperCase() + why.slice(1) };
  const s = String(text ?? '').trim();
  if (s === '') return { clear: true };
  const r = parseRef(project, ref);
  if (r.bool) {
    const w = s.toLowerCase();
    if (w === '1' || w === 'on' || w === 'true') return { value: 1 };
    if (w === '0' || w === 'off' || w === 'false') return { value: 0 };
    return { error: 'Type 1 or 0, or leave it empty to remove the force' };
  }
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s) || !Number.isFinite(+s)) return { error: 'Type a number, or leave it empty to remove the force' };
  if (!r.float && Math.abs(Math.trunc(+s)) > 2147483647) return { error: 'That whole number is too large (the limit is 2147483647)' };
  return { value: normForce(project, ref, +s) };
}

export const forces = (project) => (Array.isArray(project.forces) ? project.forces : []);
export const forcesOn = (project) => project.forcesOn !== false;
export const forceOf = (project, ref) => forces(project).find((f) => f.ref === ref) || null;
export const isForced = (project, ref) => !!forceOf(project, ref);
// Every reference that has a force in the list, whether or not the master switch is on (the rungs mark them either way).
export const forcedRefs = (project) => new Set(forces(project).map((f) => f.ref));

// Adds or changes a force. Returns null, or the reason it was refused.
export function setForce(project, ref, value) {
  const why = checkForce(project, ref);
  if (why) return why;
  if (!Array.isArray(project.forces)) project.forces = [];
  const v = normForce(project, ref, value);
  const cur = forceOf(project, ref);
  if (cur) { cur.value = v; return null; }
  if (project.forces.length >= MAX_FORCES) return `At most ${MAX_FORCES} forces can be installed`;
  project.forces.push({ ref, value: v });
  return null;
}
export function clearForce(project, ref) {
  if (!Array.isArray(project.forces)) return;
  project.forces = project.forces.filter((f) => f.ref !== ref);
}
export const clearAllForces = (project) => { project.forces = []; };
// Every force on a tag, or on one of its members (Timer1 finds Timer1.ACC and Timer1.DN).
export const forcesOnTag = (project, name) => forces(project).filter((f) => f.ref === name || String(f.ref).startsWith(`${name}.`)).map((f) => f.ref);
export function clearTagForces(project, name) {
  const gone = forcesOnTag(project, name);
  if (gone.length) project.forces = forces(project).filter((f) => !gone.includes(f.ref));
  return gone;
}

// Resolves the list against the current tags. Returns { forces: [{ref, slot, value, float, bool, tag, member}], problems: [] }.
// A force whose tag was deleted or renamed is reported as a problem and left out, never silently applied to another slot.
export function forceList(project) {
  const out = [], problems = [], seen = new Set();
  for (const f of forces(project)) {
    const why = checkForce(project, f.ref);
    if (why) { problems.push(`Force on ${why}`); continue; }
    if (seen.has(f.ref)) { problems.push(`${f.ref} is in the force list twice`); continue; }
    seen.add(f.ref);
    const r = parseRef(project, f.ref);
    out.push({ ref: f.ref, slot: r.slot, float: !!r.float, bool: !!r.bool, member: r.member, tag: r.tag, value: normForce(project, f.ref, f.value) });
  }
  if (out.length > MAX_FORCES) problems.push(`At most ${MAX_FORCES} forces can be installed, this project has ${out.length}`);
  return { forces: out.slice(0, MAX_FORCES), problems };
}

// What the VM and the mock device apply: [{slot, value}], empty while the master switch is off.
export const forceSlots = (project) => (forcesOn(project) ? forceList(project).forces.map((f) => ({ slot: f.slot, value: rawValue(f) })) : []);

// Double-click on a contact or coil in Simulate or Online flips its bit once, like a force that lets go straight away:
// the program (or an input pin) is free to change it again on the next scan. Returns null when the instruction has no
// bit to flip, { error } with why this one cannot be flipped, or { name, slot, value } with the value to write.
export const isBitEl = (el) => CONTACTS.includes(el.t) || COILS.includes(el.t);
export function toggleTarget(project, dt, el, mode) {
  if (!el || !isBitEl(el) || !el.tag) return null;
  const tg = tagByName(project, el.tag);
  if (!tg && el.tag.includes('.') && parseRef(project, el.tag).kind === 'slot') return { error: `${el.tag} is set by its timer or counter, so it cannot be toggled` };
  if (!tg || tg.type !== 'BOOL') return null;
  if (tg.kind === 'device') return { error: `${tg.name} is a device tag: the board writes it every scan, so a toggle would not last` };
  if (mode === 'live' && tg.kind === 'input') return { error: `${tg.name} is read from its pin on every scan of the board, so a toggle would not last. Hold it with a force instead (right-click, Force).` };
  if (forcesOn(project) && forceOf(project, tg.name)) return { error: `${tg.name} is forced, so a toggle would not change it. Remove the force first.` };
  const slot = tagSlot(project, tg.name);
  return { name: tg.name, slot, value: dt[slot] ? 0 : 1 };
}

// The text sent to the board. The master switch is always sent, so turning it off reaches the board too.
export function forceText(project) {
  const { forces: fs } = forceList(project);
  const lines = [`on ${forcesOn(project) ? 1 : 0}`, ...fs.map((f) => `f ${f.slot} ${rawValue(f)}`)];
  return lines.join('\n') + '\n';
}

// How a forced value reads in the tables and menus.
export function forceText1(f) {
  if (f.bool) return f.value ? 'On (1)' : 'Off (0)';
  return String(f.value);
}

// One line for the status bar and the tooltips.
export function forceSummary(project) {
  const n = forces(project).length;
  if (!n) return '';
  return forcesOn(project) ? `${n} force${n === 1 ? '' : 's'}` : `${n} force${n === 1 ? '' : 's'} (off)`;
}
