// What a board asks for (its "requires" list, see boardcheck.js) against what a project already has.
// Pure logic, no screens: the editor (app.js) shows the popup and does the adding.

// "1.2.0" >= "1.0": compared as dotted numbers, a missing part counts as 0.
export function versionAtLeast(have, min) {
  const a = String(have || '0').split('.').map(Number), b = String(min || '0').split('.').map(Number);
  for (let i = 0; i < 3; i++) { const x = a[i] || 0, y = b[i] || 0; if (x !== y) return x > y; }
  return true;
}

// The requirements of a board, as a list of { id, version?, settings? }. A board without any gives [].
export const requiresOf = (board) => (board && Array.isArray(board.requires) ? board.requires : []);

// True when the project already has an instance of the library (any name, any settings: the user's own instances are never touched).
export const isSatisfied = (project, req) => !!(project.libs || []).some((l) => l.id === req.id);

// The requirements that still need adding.
export function unmetRequires(project, board) {
  return requiresOf(board).filter((r) => !isSatisfied(project, r));
}

// A copy saved on this computer (helper/libstore.mjs) can stand in for the registry when it is new enough. A saved copy that
// states no version cannot prove it meets a minimum, so it only counts when the board asks for no version.
export const savedSatisfies = (saved, req) => {
  const e = (saved || []).find((x) => x.id === req.id);
  return !!e && (!req.version || (!!e.version && versionAtLeast(e.version, req.version)));
};

// Splits the unmet list using what the registry lists: { list: [{id, version, tier}], revoked: [{id, version?}] }
// and what is saved on this computer: [{ id, version, tier }].
// -> { add: [{ req, source: 'saved'|'registry', tier? }], missing: [{ req, why }] }
// A withdrawn library is never added, even from a saved copy. Order: saved here, then the registry.
// A library whose registry version is older than the requested minimum is reported as missing: adding it would not give the board what it asked for.
export function planRequires(unmet, reg, saved = []) {
  const add = [], missing = [];
  const revoked = (reg && reg.revoked) || [];
  const listed = (reg && reg.list) || null;
  for (const req of unmet) {
    if (revoked.some((r) => r.id === req.id && (!r.version || !listed || r.version === (listed.find((e) => e.id === req.id) || {}).version))) { missing.push({ req, why: 'it was withdrawn from the shared library' }); continue; }
    if (savedSatisfies(saved, req)) { add.push({ req, source: 'saved', tier: saved.find((x) => x.id === req.id).tier }); continue; }
    if (!listed) { missing.push({ req, why: 'the shared library could not be reached' }); continue; }
    const e = listed.find((x) => x.id === req.id);
    if (!e) { missing.push({ req, why: 'it is not in the shared library' }); continue; }
    if (req.version && !versionAtLeast(e.version, req.version)) { missing.push({ req, why: `the shared library has ${e.version}, the board wants ${req.version} or newer` }); continue; }
    add.push({ req, source: 'registry', tier: e.tier });
  }
  return { add, missing };
}

// Default settings for a new instance: only keys the manifest declares, numbers only. The board's own I2C wires ("i2c") fill in
// the settings whose role is sda or scl, unless the entry gives them itself.
export function requiredSettings(man, req, board) {
  const out = {};
  if (board && board.i2c) for (const s of man.settings || []) {
    if (s.role === 'sda') out[s.name] = board.i2c.sda;
    if (s.role === 'scl') out[s.name] = board.i2c.scl;
  }
  const declared = new Set((man.settings || []).map((s) => s.name));
  for (const [k, v] of Object.entries(req.settings || {})) {
    if (typeof v !== 'number') continue;
    if (declared.has(k)) out[k] = v;
    else for (const s of man.settings || []) if (s.role === k) out[s.name] = v;   // a role name (address) works for any library that has that role
  }
  return out;
}
