// Libraries saved on this computer: every library that is added to a project (pasted, or from the shared registry) is also kept
// here, one JSON file per library id, so it can be added to another project later without pasting it again or needing the registry.
//
// This is deliberately not the firmware lib folder: that folder holds only a library's C++ files, PlatformIO scans it, and a library
// with no files of its own has no folder there at all. The saved copy is the whole manifest, including its files, so adding it again
// goes through the same checks (and the same custom code warning) as any manifest.
//
// Everything read back is checked again with the same rules as a pasted manifest, because a file on disk is only as good as
// whoever last wrote it.
import fs from 'node:fs';
import path from 'node:path';
import { checkManifest, BUILTIN } from '../editor/js/libs.js';
import { lintManifest, tierOf } from '../editor/js/reglint.js';

export const STORE_ID = /^[a-z][a-z0-9_]{0,63}$/i;
const MAX_BYTES = 1_000_000;

const fileOf = (dir, id) => path.join(dir, `${id}.json`);

// { id } or throws with a plain reason.
export function saveLibrary(dir, man) {
  if (!man || typeof man !== 'object' || Array.isArray(man)) throw new Error('not a manifest');
  if (typeof man.id !== 'string' || !STORE_ID.test(man.id)) throw new Error('the library id is not a plain name');
  if (BUILTIN[man.id]) throw new Error(`${man.id} is built in, there is nothing to save`);
  const bad = checkManifest(man);
  if (bad.length) throw new Error(bad.slice(0, 4).join('; '));
  const text = JSON.stringify(man, null, 1);
  if (text.length > MAX_BYTES) throw new Error('the manifest is too big to save');
  fs.mkdirSync(dir, { recursive: true });
  const tmp = fileOf(dir, `${man.id}.tmp`);
  fs.writeFileSync(tmp, text);                 // written whole, then moved into place, so a crash never leaves half a file
  fs.renameSync(tmp, fileOf(dir, man.id));
  return { id: man.id };
}

// One saved library, checked again. null when it is not there or no longer passes.
export function readLibrary(dir, id) {
  if (typeof id !== 'string' || !STORE_ID.test(id)) return null;
  let man;
  try {
    const f = fileOf(dir, id);
    if (fs.statSync(f).size > MAX_BYTES) return null;
    man = JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch { return null; }
  if (!man || man.id !== id || checkManifest(man).length) return null;
  const lint = lintManifest(man);
  return { data: man, tier: tierOf('library', man, lint), review: lint.review };
}

// What the Add library list and the board requires popup need to know, without the code.
export function listLibraries(dir) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const n of names) {
    const m = /^(.+)\.json$/.exec(n);
    if (!m) continue;
    const r = readLibrary(dir, m[1]);
    if (r) out.push({ id: r.data.id, name: String(r.data.name), version: typeof r.data.version === 'string' ? r.data.version : null, tier: r.tier, functions: (r.data.functions || []).length });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
