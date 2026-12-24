// Client for the local helper (helper/serve.js). Only available when the page is served by it.
export async function helperEnv() {
  try {
    const r = await fetch('/api/env');
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

export async function helperPorts() {
  try {
    const r = await fetch('/api/ports');
    return r.ok ? await r.json() : [];
  } catch {
    return [];
  }
}

// Streams text output of a POST to onText. Resolves with the exit code.
export async function helperStream(url, onText) {
  const r = await fetch(url, { method: 'POST' });
  if (!r.ok || !r.body) {
    onText(`Helper refused: ${r.status} ${await r.text()}\n`);
    return -1;
  }
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let all = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    const s = dec.decode(value, { stream: true });
    all += s;
    onText(s);
  }
  const m = /\[exit code (-?\d+)\]\s*$/.exec(all);
  return m ? +m[1] : -1;
}

// The app sets this: it writes a custom board's firmware settings before anything is built.
let beforeBuild = null;
export const setBeforeBuild = (f) => { beforeBuild = f; };
export async function boardApply(def) {
  const r = await fetch('/api/board/apply', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(def) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 404) throw new Error('the running helper is older than this editor. Close it and start node helper/serve.js again');
  if (!r.ok) throw new Error(j.error || r.status);
}

// Background builds (helper/bgbuild.mjs, helper 14 and newer): start one for a signature, or ask how the last one went.
// The status is { state: 'idle' | 'running' | 'ok' | 'failed' | 'stopped', sig, code, log? }.
export async function bgBuildStart(env, sig) {
  if (beforeBuild) await beforeBuild();
  const r = await fetch(`/api/bgbuild?${new URLSearchParams({ env, sig })}`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.status);
  return j;
}
export async function bgBuildStatus(env, log = false) {
  const r = await fetch(`/api/bgbuild?${new URLSearchParams({ env, ...(log ? { log: '1' } : {}) })}`);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.status);
  return j;
}

// action: 'build' | 'upload'.
export async function helperRun(action, env, port, onText) {
  if (beforeBuild) await beforeBuild();
  const q = new URLSearchParams({ env });
  if (port) q.set('port', port);
  return helperStream(`/api/${action}?${q}`, onText);
}

const getJson = async (url) => { const r = await fetch(url); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || r.status); return j; };
// Writes the glue, the package list and any library source files the manifests carry. Returns what it did:
// { wrote, removed, unchanged }. A folder that is already there and was not made by espLadder is refused
// (the thrown error carries .conflicts); call again with force = true once the user has said to overwrite it.
export async function libApply(glue, force = false) {
  const body = { cpp: glue.cpp, header: glue.header, deps: glue.deps, files: glue.files || {} };
  if (force) body.force = true;
  const r = await fetch('/api/libs/apply', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 404) throw new Error('the running helper is older than this editor. Close it and start node helper/serve.js again');
  if (!r.ok) { const e = new Error(j.error || r.status); e.conflicts = j.conflicts || null; throw e; }
  // An older helper takes the glue and quietly ignores the files, which would only show up as a missing header
  // at the end of a build. It answers without a count, so say so here instead.
  if (Object.keys(body.files).length && j.wrote === undefined) throw new Error('the running helper is older than this editor and cannot write library source files. Close it and start node helper/serve.js again');
  return j;
}

// What libApply would do with these files, without doing it: { write, remove, mark, conflicts, unchanged }.
// Null when the helper cannot say (an older one), so the caller asks the user as before.
export async function libPreview(files) {
  try {
    const r = await fetch('/api/libs/preview', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ files }) });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}

// Opens the firmware lib folder in Explorer, Finder or the Linux file manager.
export async function libReveal() {
  const r = await fetch('/api/libs/reveal', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' });
  const j = await r.json().catch(() => ({}));
  if (r.status === 404) throw new Error('the running helper is older than this editor. Close it and start node helper/serve.js again');
  if (!r.ok) throw new Error(j.error || r.status);
}

// ---------- exports ----------
// Builds the firmware with files (under src/) in place, streams the log. Resolves with the exit code.
export async function exportBin(env, files, onText) {
  if (beforeBuild) await beforeBuild();
  const r = await fetch(`/api/export/bin?${new URLSearchParams({ env })}`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ files }) });
  if (!r.ok || !r.body) { onText(`Helper refused: ${r.status} ${await r.text()}\n`); return -1; }
  const reader = r.body.getReader(), dec = new TextDecoder();
  let all = '';
  for (;;) { const { value, done } = await reader.read(); if (done) break; const s = dec.decode(value, { stream: true }); all += s; onText(s); }
  const m = /\[exit code (-?\d+)\]\s*$/.exec(all);
  return m ? +m[1] : -1;
}
export async function exportBinFile(env) {
  const r = await fetch(`/api/export/bin/file?${new URLSearchParams({ env })}`);
  if (!r.ok) throw new Error('no binary');
  return r.blob();
}

// espLadder boards on the local network (the helper scans this computer's /24 networks)
export async function helperDiscover(extra) {
  try {
    const r = await fetch('/api/discover' + (extra ? '?extra=' + encodeURIComponent(extra) : ''));
    return r.ok ? await r.json() : [];
  } catch {
    return [];
  }
}

// The editor as one gzipped page, ready to send to a board that serves it (helper ver 9 and up).
export async function helperEditorBundle() {
  const r = await fetch('/api/editor/bundle');
  if (r.status === 404) throw new Error('the running helper is older than this editor. Close it and start node helper/serve.js again');
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || `helper answered ${r.status}`); }
  return new Uint8Array(await r.arrayBuffer());
}

// Libraries kept on this computer (helper/libstore.mjs, helper version 12 and up).
const storeGet = async (url) => { const r = await fetch(url); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || r.status); return j; };
export const libStoreList = async () => (await storeGet('/api/libstore/list')).libraries;
export const libStoreEntry = (id) => storeGet(`/api/libstore/entry?${new URLSearchParams({ id })}`);   // { data, tier, review }
export async function libStoreSave(man) {
  const r = await fetch('/api/libstore/save', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(man) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.status);
}
