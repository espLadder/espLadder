// Library source files that travel inside a manifest: { "MyLib/library.json": "...", "MyLib/src/MyLib.h": "..." }.
// The helper writes them into the firmware project's lib folder (firmware/lib/MyLib/...), which is where PlatformIO
// looks with no other setting. That folder is somewhere different on every machine (the installed app keeps the
// firmware project in the user's data folder), so nothing here or in the manifest ever names an absolute path.
//
// Everything in a manifest came from an AI and a copy and paste, so these files are checked twice: in the editor
// before the manifest is added, and again in the helper before anything is written. checkLibFiles is the only rule
// set, planLibFiles decides what to write, and helper/serve.js does the I/O.
//
// A folder espLadder created carries a marker file (MARKER). Inside a marked folder espLadder owns everything: files
// that are no longer in the manifest are removed. A folder it did not create is never touched unless the user says so
// (force), and even then only the listed files are written, nothing is removed and no marker is left.

export const MARKER = '.espladder-lib.json';
export const LIMITS = { files: 24, folders: 4, file: 128 * 1024, total: 512 * 1024, path: 120, depth: 4 };
const EXT = ['h', 'hpp', 'hh', 'c', 'cc', 'cpp', 'json', 'md', 'txt'];
const FOLDER_RE = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const SEG_RE = /^[A-Za-z0-9_][A-Za-z0-9_.\-]{0,63}$/;

export const topFolder = (rel) => String(rel).split('/')[0];
export const folderList = (files) => [...new Set(Object.keys(files || {}).map(topFolder))];

// Everything wrong with a files block, in plain words. Empty array means it is safe to write.
export function checkLibFiles(files) {
  const bad = [];
  if (files === undefined || files === null) return bad;
  if (typeof files !== 'object' || Array.isArray(files)) return ['files must be an object of path: text'];
  const keys = Object.keys(files);
  if (!keys.length) return bad;
  if (keys.length > LIMITS.files) bad.push(`files has ${keys.length} entries, the most allowed is ${LIMITS.files}`);
  let total = 0;
  for (const rel of keys) {
    const w = `file "${rel}"`;
    if (rel.length > LIMITS.path) { bad.push(`${w}: the path is longer than ${LIMITS.path} characters`); continue; }
    if (rel.includes('\\')) { bad.push(`${w}: use / between folders, not a backslash`); continue; }
    const seg = rel.split('/');
    if (seg.length < 2) { bad.push(`${w}: must be inside a library folder, like MyLib/src/MyLib.h`); continue; }
    if (seg.length > LIMITS.depth) { bad.push(`${w}: at most ${LIMITS.depth} folders deep`); continue; }
    if (!FOLDER_RE.test(seg[0])) { bad.push(`${w}: the library folder name must start with a letter and use letters, digits and underscores`); continue; }
    if (seg.slice(1).some((s) => !SEG_RE.test(s))) { bad.push(`${w}: a folder or file name is not plain (letters, digits, dot, dash, underscore)`); continue; }
    const ext = seg[seg.length - 1].split('.').pop().toLowerCase();
    if (!EXT.includes(ext) || !seg[seg.length - 1].includes('.')) { bad.push(`${w}: only ${EXT.join(', ')} files can be written`); continue; }
    const text = files[rel];
    if (typeof text !== 'string') { bad.push(`${w}: the contents must be text`); continue; }
    if (text.includes('\0')) { bad.push(`${w}: the contents hold a zero byte, so it is not source code`); continue; }
    const size = new TextEncoder().encode(text).length;
    if (size > LIMITS.file) { bad.push(`${w}: ${Math.round(size / 1024)} KB, the most allowed for one file is ${LIMITS.file / 1024} KB`); continue; }
    total += size;
  }
  if (total > LIMITS.total) bad.push(`the files add up to ${Math.round(total / 1024)} KB, the most allowed is ${LIMITS.total / 1024} KB`);
  const folders = folderList(files);
  if (folders.length > LIMITS.folders) bad.push(`${folders.length} library folders, the most allowed is ${LIMITS.folders}`);
  for (const f of folders) if (!keys.includes(`${f}/library.json`)) bad.push(`folder ${f} has no ${f}/library.json (PlatformIO needs it to know the library's name and version)`);
  for (const f of folders) if (f === 'src' || f === 'include' || f === 'lib') bad.push(`folder ${f} is a reserved name, give the library its own name`);
  for (const f of folders) if (typeof files[`${f}/library.json`] === 'string') bad.push(...checkLibraryJson(f, files[`${f}/library.json`]));
  return bad;
}

// PlatformIO reads library.json at build time and it can do more than name the library: "build.extraScript" runs a
// Python script on the computer doing the build, "build.srcFilter" can pull in files from outside the library, and
// "dependencies" downloads other code nobody looked at. None of those are needed here, so library.json is held to a
// short list of plain descriptive keys, and the only build settings allowed are -D defines and a few harmless ones.
const LIBJSON_KEYS = ['name', 'version', 'description', 'keywords', 'authors', 'author', 'repository', 'license', 'homepage', 'frameworks', 'platforms', 'headers', 'build'];
const BUILD_KEYS = ['flags', 'libLDFMode', 'libCompatMode', 'includeDir', 'srcDir'];
const SAFE_DEFINE = /^-D[A-Za-z0-9_]+(=[A-Za-z0-9_.\-]+)?$/;
export function checkLibraryJson(folder, text) {
  const bad = [];
  const w = `${folder}/library.json`;
  let j;
  try { j = JSON.parse(text); } catch { return [`${w} is not valid JSON`]; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return [`${w} must be a JSON object`];
  for (const k of Object.keys(j)) if (!LIBJSON_KEYS.includes(k)) bad.push(`${w}: "${k}" is not allowed (a library.json here only describes the library; "dependencies" go in the library definition's deps, and build scripts are never run)`);
  if (j.build !== undefined) {
    if (!j.build || typeof j.build !== 'object' || Array.isArray(j.build)) bad.push(`${w}: "build" must be an object`);
    else {
      for (const k of Object.keys(j.build)) if (!BUILD_KEYS.includes(k)) bad.push(`${w}: "build.${k}" is not allowed (only ${BUILD_KEYS.join(', ')})`);
      const fl = j.build.flags;
      if (fl !== undefined) {
        const list = Array.isArray(fl) ? fl : typeof fl === 'string' ? fl.split(/\s+/).filter(Boolean) : null;
        if (!list || list.some((x) => typeof x !== 'string' || !SAFE_DEFINE.test(x))) bad.push(`${w}: "build.flags" may only hold -DNAME or -DNAME=value`);
      }
      for (const k of ['includeDir', 'srcDir']) if (j.build[k] !== undefined && (typeof j.build[k] !== 'string' || !/^[A-Za-z0-9_][A-Za-z0-9_\-]*(\/[A-Za-z0-9_][A-Za-z0-9_\-]*)*$/.test(j.build[k]))) bad.push(`${w}: "build.${k}" must be a plain folder inside the library`);
      if (j.build.libLDFMode !== undefined && !['off', 'chain', 'deep', 'chain+', 'deep+'].includes(j.build.libLDFMode)) bad.push(`${w}: "build.libLDFMode" is not a PlatformIO mode`);
      if (j.build.libCompatMode !== undefined && !['off', 'soft', 'strict'].includes(j.build.libCompatMode)) bad.push(`${w}: "build.libCompatMode" is not a PlatformIO mode`);
    }
  }
  return bad;
}

// What writing these files would do, given what is on disk now.
//   state: { [folder]: { exists, ours, have: { rel: text } } }   have holds every file in that folder (not the marker)
// Returns { write: { rel: text }, remove: [rel], mark: [folder], conflicts: [folder], unchanged: n }.
// A conflict is a folder that already exists and was not created by espLadder; with force its listed files are
// written anyway, nothing is removed, and no marker is left, so the folder stays the user's.
export function planLibFiles(files, state = {}, force = false) {
  const write = {}, remove = [], mark = [], conflicts = [];
  let unchanged = 0;
  for (const f of folderList(files)) {
    const st = state[f] || { exists: false, ours: false, have: {} };
    const mine = Object.keys(files).filter((rel) => topFolder(rel) === f);
    const owned = !st.exists || st.ours;
    if (!owned) { conflicts.push(f); if (!force) continue; }
    for (const rel of mine) {
      if (st.have && st.have[rel] === files[rel]) unchanged++;   // same text: leave the file alone so PlatformIO does not rebuild it
      else write[rel] = files[rel];
    }
    if (owned) {
      for (const rel of Object.keys(st.have || {})) if (!mine.includes(rel)) remove.push(rel);
      mark.push(f);
    }
  }
  return { write, remove: remove.sort(), mark, conflicts, unchanged };
}

// One plain line for the UI: "3 files in MyLib".
export function libFilesSummary(files) {
  const n = Object.keys(files || {}).length;
  if (!n) return '';
  const f = folderList(files);
  return `${n} file${n === 1 ? '' : 's'} in ${f.join(', ')}`;
}
