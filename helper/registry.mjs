// The shared registry of board definitions and libraries: finding out what is there, and fetching one entry.
//
// WHERE IT LIVES: one published folder with three kinds of file. index.json lists every entry with its SHA-256,
// index.json.sig is an Ed25519 signature over the exact bytes of index.json, and each entry is a small JSON file.
// REGISTRY_BASE is the only place the address is written, so moving the registry (a different GitHub account or
// organization, a domain in front of it) is a change to that one line. It is an https address, or a folder on this
// computer (used by the tests and by anyone running their own copy; ESPLADDER_REGISTRY_URL overrides it).
//
// WHAT IS TRUSTED: only the public key below. The address, the network, GitHub and everything between are not
// trusted: an index that does not verify against the key is refused, an entry whose bytes do not match the SHA-256 in
// the verified index is refused, and an entry that then fails the same checks a pasted one has to pass (checkBoard,
// checkManifest, the registry lint) is refused. So whoever controls the hosting can take the registry away
// but cannot put something into it. Only the holder of the private key can.
//
// WHAT HAPPENS WITH THE RESULT: nothing is installed here. The caller gets back checked data and hands it to the same
// "add board" and "add library" steps a pasted definition goes through, which check it a third time before writing.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { checkBoard } from '../editor/js/boardcheck.js';
import { checkManifest } from '../editor/js/libs.js';
import { lintManifest, tierOf } from '../editor/js/reglint.js';

// Where the published registry is (GitHub Pages for this repository, from the gh-pages branch). Until something is published
// there the app says the shared library is not open yet.
export const REGISTRY_BASE = 'https://espladder.github.io/espLadder';
// The public half of the key that signs the index (made with: node tools/registry.mjs keygen).
export const REGISTRY_PUBKEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAUAsGjBn7IlEnVO306tDDPwfMuwbmdOvYkgaGHfiWpcI=
-----END PUBLIC KEY-----
`;

export const INDEX_FORMAT = 'espladder-registry';
export const MAX_INDEX = 1_000_000;
export const MAX_ENTRY = 2_000_000;
export const KINDS = { board: { dir: 'boards', file: 'board.json' }, library: { dir: 'libraries', file: 'manifest.json' } };
export const RESERVED_LIBS = ['mqtt'];  // ids a library may not take: the firmware has that part itself

export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

export class RegistryError extends Error {}
const fail = (m) => { throw new RegistryError(m); };

// ---------- signing (also used by tools/registry.mjs) ----------

export function signIndex(bytes, privatePem) {
  return crypto.sign(null, bytes, crypto.createPrivateKey(privatePem)).toString('base64');
}
export function verifySignature(bytes, sigB64, publicPem) {
  try { return crypto.verify(null, bytes, crypto.createPublicKey(publicPem), Buffer.from(String(sigB64).trim(), 'base64')); } catch { return false; }
}

// ---------- reading the published files ----------

const baseOf = (o) => String(o.base ?? process.env.ESPLADDER_REGISTRY_URL ?? REGISTRY_BASE ?? '').trim();
const pubOf = (o) => String(o.pubkey ?? process.env.ESPLADDER_REGISTRY_PUBKEY ?? REGISTRY_PUBKEY ?? '').trim();

// One published file as bytes. The path is built from the index or is one of two fixed names, never from a request.
async function readPublished(base, rel, limit, o) {
  if (!/^[A-Za-z0-9_.\-]+(\/[A-Za-z0-9_.\-]+)*$/.test(rel)) fail('bad registry path');
  if (/^https:\/\//i.test(base)) {
    const f = o.fetchImpl || fetch;
    const res = await f(base.replace(/\/+$/, '') + '/' + rel, { redirect: 'follow', signal: AbortSignal.timeout(15000), headers: { 'Cache-Control': 'no-cache' } });
    if (!res.ok) fail(`the registry answered ${res.status} for ${rel}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > limit) fail(`${rel} is bigger than the allowed ${limit} bytes`);
    return buf;
  }
  if (path.isAbsolute(base) && fs.existsSync(base)) {
    const root = path.resolve(base), abs = path.resolve(root, rel);
    if (!abs.startsWith(root + path.sep)) fail('bad registry path');
    const buf = fs.readFileSync(abs);
    if (buf.length > limit) fail(`${rel} is bigger than the allowed ${limit} bytes`);
    return buf;
  }
  return fail(base ? 'the registry address is not an https address or a folder on this computer' : 'the shared registry is not set up in this copy of espLadder yet');
}

// What the highest index number seen so far is, so that an old signed index (one from before something was revoked)
// cannot be served again. state is { get(): number, set(n) }; a copy with no data folder keeps it in memory only.
const memory = { seq: 0 };
export const memoryState = { get: () => memory.seq, set: (n) => { memory.seq = n; } };

// The verified index, or an error saying why not.
export async function loadIndex(o = {}) {
  const base = baseOf(o), pub = pubOf(o);
  if (!pub) fail('the shared registry is not set up in this copy of espLadder yet (no signing key)');
  const bytes = await readPublished(base, 'index.json', MAX_INDEX, o);
  const sig = (await readPublished(base, 'index.json.sig', 4096, o)).toString('utf8');
  if (!verifySignature(bytes, sig, pub)) fail('the registry index is not signed by the espLadder registry key, so it was not used');
  let idx;
  try { idx = JSON.parse(bytes.toString('utf8')); } catch { fail('the registry index is not valid JSON'); }
  const bad = checkIndex(idx);
  if (bad.length) fail(`the registry index is malformed: ${bad.slice(0, 3).join('; ')}`);
  const state = o.state || memoryState;
  if (idx.seq < state.get()) fail('the registry index is older than one already seen, so it was not used');
  state.set(idx.seq);
  return idx;
}

export function checkIndex(idx) {
  const bad = [];
  if (!idx || typeof idx !== 'object' || idx.format !== INDEX_FORMAT || idx.version !== 1) return ['not a registry index'];
  if (!Number.isInteger(idx.seq) || idx.seq < 1) bad.push('seq');
  if (!Array.isArray(idx.entries)) return [...bad, 'entries'];
  const seen = new Set();
  for (const e of idx.entries) {
    const k = `${e && e.kind}:${e && e.id}`;
    if (!e || !KINDS[e.kind] || !/^[a-z][a-z0-9_]{1,39}$/.test(e.id || '')) { bad.push(`entry ${k}`); continue; }
    if (seen.has(k)) bad.push(`${k} twice`); seen.add(k);
    if (typeof e.path !== 'string' || e.path !== `${KINDS[e.kind].dir}/${e.id}/${KINDS[e.kind].file}`) bad.push(`${k} path`);
    if (!/^[0-9a-f]{64}$/.test(e.sha256 || '')) bad.push(`${k} sha256`);
    if (!Number.isInteger(e.size) || e.size < 1 || e.size > MAX_ENTRY) bad.push(`${k} size`);
    if (typeof e.version !== 'string' || typeof e.name !== 'string' || typeof e.description !== 'string') bad.push(`${k} text`);
    if (!['data', 'manifest', 'source'].includes(e.tier)) bad.push(`${k} tier`);
  }
  if (idx.revoked !== undefined && !Array.isArray(idx.revoked)) bad.push('revoked');
  return bad;
}

// Is this entry on the revoked list (a whole entry, or one version of it)?
export const revokedOf = (idx, kind, id, version) => (idx.revoked || []).find((r) => r.kind === kind && r.id === id && (r.version === undefined || r.version === version)) || null;

// What the app shows: every entry that is not revoked, plus the revoked ones named so an installed copy can warn.
export async function listRegistry(o = {}) {
  const idx = await loadIndex(o);
  return {
    seq: idx.seq, generated: idx.generated,
    entries: idx.entries.filter((e) => !revokedOf(idx, e.kind, e.id, e.version)).map(({ kind, id, name, version, description, author, tags, tier, review }) => ({ kind, id, name, version, description, author, tags, tier, review })),
    revoked: (idx.revoked || []).map(({ kind, id, version, reason }) => ({ kind, id, version, reason })),
  };
}

// One entry, fetched, matched to the index, and checked again. Returns { entry, data, lint } or throws.
export async function fetchEntry(kind, id, o = {}) {
  if (!KINDS[kind] || !/^[a-z][a-z0-9_]{1,39}$/.test(String(id))) fail('bad entry name');
  const idx = await loadIndex(o);
  const e = idx.entries.find((x) => x.kind === kind && x.id === id);
  if (!e) fail(`${id} is not in the registry`);
  const gone = revokedOf(idx, kind, id, e.version);
  if (gone) fail(`${id} was withdrawn from the registry${gone.reason ? `: ${gone.reason}` : ''}`);
  const bytes = await readPublished(baseOf(o), e.path, MAX_ENTRY, o);
  if (bytes.length !== e.size || sha256(bytes) !== e.sha256) fail(`${id} does not match the registry index (its bytes changed), so it was not used`);
  let data;
  try { data = JSON.parse(bytes.toString('utf8')); } catch { fail(`${id} is not valid JSON`); }
  let lint = { errors: [], review: [] };
  if (kind === 'board') {
    const r = checkBoard(data);
    if (r.errors.length) fail(`${id} is not a valid board definition: ${r.errors[0]}`);
    data = r.board;
  } else {
    const bad = checkManifest(data);
    if (bad.length) fail(`${id} is not a valid library manifest: ${bad[0]}`);
    lint = lintManifest(data, { strict: true });
    if (lint.errors.length) fail(`${id} failed the registry safety check: ${lint.errors[0]}`);
    if (data.id !== id) fail(`${id} names itself ${data.id}`);
  }
  return { entry: e, data, lint, tier: tierOf(kind, data, lint) };
}
