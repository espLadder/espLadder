// The registry maintainer's tool. Not part of the app; it is what CI and the person publishing run.
//
//   node tools/registry.mjs check [--dir registry] [--against published/index.json]
//       Checks every entry. Exits 1 and lists the problems when there are any. With --against (the index that is
//       published now) it also refuses a changed entry that kept its version: a published version never changes.
//   node tools/registry.mjs build --out dist/registry [--dir registry] [--key key.pem] [--against index.json]
//       Runs check, then writes index.json (and index.json.sig when a key is given) and the entry files to --out.
//       Publish the contents of --out at the address in helper/registry.mjs (REGISTRY_BASE).
//   node tools/registry.mjs keygen --out ~/espladder-registry-key.pem
//       Makes the signing key. The private half is written to --out (outside this project, mode 600) and the
//       public half is printed for helper/registry.mjs (REGISTRY_PUBKEY). Keep the private file off GitHub and
//       out of CI: whoever holds it can publish to everyone's copy.
//
// Folder layout (one folder per entry, the folder name is the id):
//   registry/boards/<id>/board.json      a board definition, the JSON the "Add board" box takes
//   registry/boards/<id>/meta.json       { "version": "1.0.0", "description": "...", "author": "...", "tags": ["..."] }
//   registry/libraries/<id>/manifest.json   a library manifest, the JSON "Paste a manifest" takes
//   registry/libraries/<id>/meta.json       the same meta
//   registry/revoked.json                [ { "kind": "library", "id": "x", "version": "1.0.0", "reason": "..." } ]  (optional)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { checkBoard } from '../editor/js/boardcheck.js';
import { checkManifest, BUILTIN } from '../editor/js/libs.js';
import { lintManifest, tierOf } from '../editor/js/reglint.js';
import { versionAtLeast } from '../editor/js/requires.js';
import { INDEX_FORMAT, KINDS, RESERVED_LIBS, MAX_ENTRY, sha256, signIndex, verifySignature } from '../helper/registry.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const SEMVER = /^\d+\.\d+\.\d+$/;
const ID = /^[a-z][a-z0-9_]{1,39}$/;


function readJson(file, problems, what) {
  let bytes;
  try { bytes = fs.readFileSync(file); } catch { problems.push(`${what}: file is missing`); return null; }
  if (bytes.length > MAX_ENTRY) { problems.push(`${what}: bigger than ${MAX_ENTRY} bytes`); return null; }
  try { return { bytes, json: JSON.parse(bytes.toString('utf8')) }; } catch (e) { problems.push(`${what}: not valid JSON (${e.message})`); return null; }
}

function checkMeta(meta, p, w) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return p.push(`${w}: meta.json must be an object`);
  for (const k of Object.keys(meta)) if (!['version', 'description', 'author', 'tags'].includes(k)) p.push(`${w}: meta.json has an unknown field "${k}"`);
  if (typeof meta.version !== 'string' || !SEMVER.test(meta.version)) p.push(`${w}: meta.json "version" must look like 1.0.0`);
  if (typeof meta.description !== 'string' || meta.description.trim().length < 10 || meta.description.length > 200) p.push(`${w}: meta.json "description" must be 10 to 200 characters of plain words`);
  if (typeof meta.author !== 'string' || !meta.author.trim() || meta.author.length > 60) p.push(`${w}: meta.json "author" must be a name or handle, up to 60 characters`);
  if (meta.tags !== undefined && (!Array.isArray(meta.tags) || meta.tags.length > 8 || meta.tags.some((t) => typeof t !== 'string' || !/^[a-z0-9][a-z0-9 \-]{1,23}$/.test(t)))) p.push(`${w}: meta.json "tags" must be up to 8 short lowercase words`);
}

// Reads and checks the whole folder. Returns { problems: [text], entries: [{ kind, id, bytes, ...index fields }], revoked }.
export function loadRegistry(dir) {
  const problems = [], entries = [];
  const boardIds = new Set();
  const fnNames = new Map();
  const boardRequires = [];   // checked against the libraries once they are all read
  const libVersions = new Map();
  for (const m of Object.values(BUILTIN)) for (const f of m.functions) fnNames.set(f.name, `built in ${m.id}`);

  for (const [kind, spec] of Object.entries(KINDS)) {
    const base = path.join(dir, spec.dir);
    if (!fs.existsSync(base)) continue;
    for (const ent of fs.readdirSync(base, { withFileTypes: true })) {
      if (ent.name.startsWith('.')) continue;
      const w = `${spec.dir}/${ent.name}`;
      if (!ent.isDirectory()) { problems.push(`${w}: only folders belong here`); continue; }
      if (!ID.test(ent.name)) { problems.push(`${w}: the folder name (the id) needs 2 to 40 lowercase letters, digits or underscores, starting with a letter`); continue; }
      const extra = fs.readdirSync(path.join(base, ent.name)).filter((n) => n !== spec.file && n !== 'meta.json');
      if (extra.length) problems.push(`${w}: only ${spec.file} and meta.json are allowed, found ${extra.join(', ')}`);
      const main = readJson(path.join(base, ent.name, spec.file), problems, `${w}/${spec.file}`);
      const meta = readJson(path.join(base, ent.name, 'meta.json'), problems, `${w}/meta.json`);
      if (!main || !meta) continue;
      const before = problems.length;
      checkMeta(meta.json, problems, w);
      const def = main.json;
      let review = [];
      if (kind === 'board') {
        if (def && def.id !== ent.name) problems.push(`${w}: the board's id "${def && def.id}" must match the folder name`);
        for (const e of checkBoard(def).errors) problems.push(`${w}: ${e}`);
        boardIds.add(ent.name);
        boardRequires.push({ w, board: ent.name, list: (checkBoard(def).board || {}).requires || [] });
      } else {
        if (def && def.id !== ent.name) problems.push(`${w}: the library's id "${def && def.id}" must match the folder name`);
        if (RESERVED_LIBS.includes(ent.name)) problems.push(`${w}: ${ent.name} is a built in library`);
        for (const e of checkManifest(def)) problems.push(`${w}: ${e}`);
        const lint = lintManifest(def, { strict: true });
        for (const e of lint.errors) problems.push(`${w}: ${e}`);
        review = lint.review;
        for (const f of (def && def.functions) || []) {
          if (fnNames.has(f.name)) problems.push(`${w}: instruction ${f.name} is already used by ${fnNames.get(f.name)}`);
          else fnNames.set(f.name, ent.name);
        }
      }
      if (kind === 'library' && meta.json && typeof meta.json.version === 'string') libVersions.set(ent.name, meta.json.version);
      if (problems.length !== before) continue;
      const lint = kind === 'library' ? lintManifest(def, { strict: true }) : null;
      entries.push({
        kind, id: ent.name, name: String(def.name).trim(), version: meta.json.version, description: meta.json.description.trim(),
        author: meta.json.author.trim(), tags: meta.json.tags || [], tier: tierOf(kind, def, lint), review,
        path: `${spec.dir}/${ent.name}/${spec.file}`, sha256: sha256(main.bytes), size: main.bytes.length, bytes: main.bytes,
      });
    }
  }
  let revoked = [];
  const rf = path.join(dir, 'revoked.json');
  if (fs.existsSync(rf)) {
    const r = readJson(rf, problems, 'revoked.json');
    if (r) {
      if (!Array.isArray(r.json)) problems.push('revoked.json must be a list');
      else r.json.forEach((x, i) => {
        if (!x || !KINDS[x.kind] || !ID.test(x.id || '') || (x.version !== undefined && !SEMVER.test(x.version)) || typeof x.reason !== 'string' || !x.reason.trim() || x.reason.length > 200) problems.push(`revoked.json[${i}] needs kind, id, a plain reason and optionally a version`);
        else revoked.push({ kind: x.kind, id: x.id, ...(x.version ? { version: x.version } : {}), reason: x.reason.trim() });
      });
    }
  }
  // A board's "requires" only produces warnings. A board that works on its own must still be publishable when a library it
  // names is missing, withdrawn or older than asked; the app tells the user once and carries on.
  const warnings = [];
  for (const b of boardRequires) {
    for (const r of b.list) {
      const lib = entries.find((e) => e.kind === 'library' && e.id === r.id);
      if (RESERVED_LIBS.includes(r.id)) continue;
      if (!lib && !libVersions.has(r.id)) { warnings.push(`${b.w}: requires "${r.id}", which is not in this registry`); continue; }
      if (r.version && libVersions.has(r.id) && !versionAtLeast(libVersions.get(r.id), r.version)) warnings.push(`${b.w}: requires "${r.id}" ${r.version} or newer, the registry has ${libVersions.get(r.id)}`);
      if (revoked.some((x) => x.kind === 'library' && x.id === r.id && (!x.version || x.version === libVersions.get(r.id)))) warnings.push(`${b.w}: requires "${r.id}", which is revoked`);
      if (lib && r.settings) {
        const man = JSON.parse(lib.bytes.toString('utf8'));
        const declared = new Set((man.settings || []).map((x) => x.name));
        for (const k of Object.keys(r.settings)) if (!declared.has(k)) warnings.push(`${b.w}: requires "${r.id}" with setting "${k}", which that library does not declare`);
      }
    }
  }
  return { problems, entries, revoked, warnings };
}

// A published version never changes: the same id and version with different bytes is refused.
export function checkAgainst(entries, prevIndex) {
  const problems = [];
  for (const e of entries) {
    const p = (prevIndex.entries || []).find((x) => x.kind === e.kind && x.id === e.id);
    if (p && p.version === e.version && p.sha256 !== e.sha256) problems.push(`${e.kind} ${e.id}: ${e.version} is already published with different contents, change the version number instead of editing it`);
    if (p && p.version !== e.version && cmp(e.version, p.version) < 0) problems.push(`${e.kind} ${e.id}: version ${e.version} is older than the published ${p.version}`);
  }
  return problems;
}
const cmp = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };

export function buildIndex(entries, revoked, now = Date.now()) {
  const list = entries.map(({ bytes, ...e }) => e).sort((a, b) => (a.kind + a.id).localeCompare(b.kind + b.id));
  return { format: INDEX_FORMAT, version: 1, seq: Math.floor(now / 1000), generated: new Date(now).toISOString(), entries: list, revoked };
}

export function writeBuild(out, entries, revoked, privatePem) {
  const idx = buildIndex(entries, revoked);
  const bytes = Buffer.from(JSON.stringify(idx, null, 1) + '\n');
  fs.mkdirSync(out, { recursive: true });
  for (const e of entries) {
    const f = path.join(out, e.path);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, e.bytes);
  }
  fs.writeFileSync(path.join(out, 'index.json'), bytes);
  if (privatePem) fs.writeFileSync(path.join(out, 'index.json.sig'), signIndex(bytes, privatePem) + '\n');
  return idx;
}

export function keygen(outFile) {
  const out = path.resolve(outFile);
  if (out === ROOT || out.startsWith(ROOT + path.sep)) throw new Error('the private key must be kept outside this project folder, so it can never be committed');
  if (fs.existsSync(out)) throw new Error(`${out} already exists, it will not be overwritten`);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  fs.writeFileSync(out, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  return publicKey.export({ type: 'spki', format: 'pem' });
}

// ---------- command line ----------
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  const opt = (n, d) => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : d; };
  const dir = path.resolve(opt('dir', path.join(ROOT, 'registry')));
  const die = (lines) => { console.error(lines.join('\n')); process.exit(1); };
  try {
    if (cmd === 'keygen') {
      const o = opt('out');
      if (!o) die(['usage: node tools/registry.mjs keygen --out <file outside this project>']);
      const pub = keygen(o.replace(/^~(?=\/)/, os.homedir()));
      console.log(`Private key written to ${o} (keep it private, back it up, never commit it).\n\nPaste this into REGISTRY_PUBKEY in helper/registry.mjs:\n\n${pub}`);
    } else if (cmd === 'check' || cmd === 'build') {
      const r = loadRegistry(dir);
      const against = opt('against');
      if (against) r.problems.push(...checkAgainst(r.entries, JSON.parse(fs.readFileSync(against, 'utf8'))));
      if (r.problems.length) die([`${r.problems.length} problem${r.problems.length === 1 ? '' : 's'}:`, ...r.problems.map((p) => `  - ${p}`)]);
      for (const w of r.warnings) console.log(`WARN ${w}`);
      const flagged = r.entries.filter((e) => e.review.length);
      for (const e of flagged) console.log(`REVIEW ${e.kind} ${e.id}:\n${e.review.map((x) => `    ${x}`).join('\n')}`);
      console.log(`${r.entries.length} entr${r.entries.length === 1 ? 'y' : 'ies'} checked${flagged.length ? `, ${flagged.length} for a closer look` : ''}, ${r.revoked.length} revoked.`);
      if (cmd === 'build') {
        const out = opt('out');
        if (!out) die(['usage: node tools/registry.mjs build --out <folder> [--key key.pem]']);
        const keyFile = opt('key');
        const pem = keyFile ? fs.readFileSync(keyFile.replace(/^~(?=\/)/, os.homedir()), 'utf8') : null;
        const idx = writeBuild(path.resolve(out), r.entries, r.revoked, pem);
        if (pem) {
          const sig = fs.readFileSync(path.join(path.resolve(out), 'index.json.sig'), 'utf8');
          const pub = crypto.createPublicKey(crypto.createPrivateKey(pem)).export({ type: 'spki', format: 'pem' });
          if (!verifySignature(fs.readFileSync(path.join(path.resolve(out), 'index.json')), sig, pub)) die(['the signature did not verify, not publishing']);
        } else console.log('No --key given: wrote an UNSIGNED index. The app will refuse it.');
        console.log(`Wrote ${idx.entries.length} entries to ${out} (index number ${idx.seq}).`);
      }
    } else die(['usage: node tools/registry.mjs check | build | keygen']);
  } catch (e) { die([String(e.message || e)]); }
}
