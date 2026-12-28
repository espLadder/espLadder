// "Browse shared boards / libraries": the in-app side of the shared registry (helper/registry.mjs, registry/README.md).
// Nobody here pastes JSON or needs a GitHub account. The helper fetches the registry, checks its signature and each
// entry's hash, and hands back data that has passed the same checks a pasted definition does. Installing one
// goes through the same "add board" and "add library" steps as a paste, which check it again before anything is written.
//
// openBrowse(kind, h): kind is 'board' or 'library'. h supplies what only the app knows:
//   m        the modal element to draw in          esc, toast, ask     the app's helpers (ask(title, text, ok) -> Promise<boolean>)
//   have     () => { board: Set of ids, library: Set of ids }  what is already here (the button says Update or Add another)
//   install  (kind, data) => Promise<boolean>      adds it the way a paste would; true when it was added
//   hasHelper () => boolean                        browsing needs the helper (the installed app has one)
//   back     () => void                            optional, the dialog to return to on Close
import { registryList, registryEntry } from './regclient.js';

const TIER = {
  data: { label: 'Board definition', hint: 'Plain data: pins and build settings. No code.' },
  manifest: { label: 'Verified', hint: 'Signed by the registry owner. Short snippets of C++ plus pinned libraries.' },
  source: { label: 'Includes custom code', hint: 'Signed by the registry owner. Carries its own C++ source files, a git dependency, or something that was flagged for a closer look.' },
};

// Words for an error, so a person who has never heard of a signature knows what to do.
export function friendlyError(e) {
  const t = String((e && e.message) || e || '');
  if (/not set up|answered 404 for index/i.test(t)) return { title: 'The shared library is not open yet', body: 'Nothing has been published for this copy of espLadder to browse. You can still add your own with the paste box.' };
  if (/not signed|older than one already seen|does not match|malformed|not valid/i.test(t)) return { title: 'The shared library could not be trusted', body: 'What came back did not pass the safety checks, so none of it was used. Try again later. If it keeps happening, tell whoever runs the registry.' };
  if (/404|older than this editor/i.test(t)) return { title: 'This helper is too old to browse', body: 'Update espLadder (Help > Check for updates) and try again.' };
  return { title: 'Could not reach the shared library', body: `Check your internet connection and try again. (${t})` };
}

export function openBrowse(kind, h) {
  const m = h.m, esc = h.esc;
  const noun = kind === 'board' ? 'board' : 'library';
  let all = [], revoked = [], q = '';
  const close = (back) => { m.classList.add('hidden'); m.innerHTML = ''; m.onmousedown = null; m.onclick = null; document.removeEventListener('keydown', key, true); if (back && h.back) h.back(); };
  const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(true); } };
  const shell = (inner) => {
    m.innerHTML = `<div class="dlbox" style="max-width:760px;width:94vw"><h3>Shared ${kind === 'board' ? 'boards' : 'libraries'}</h3>${inner}<div class="row"><button id="brClose">Close</button></div></div>`;
    m.classList.remove('hidden');
    m.onmousedown = (e) => { if (e.target === m) close(true); };
    $c('#brClose').onclick = () => close(true);
  };
  const $c = (s) => m.querySelector(s);
  document.addEventListener('keydown', key, true);

  const say = (title, body, retry) => {
    shell(`<div style="padding:10px 0"><p><b>${esc(title)}</b></p><p class="muted small">${esc(body)}</p>${retry ? '<div class="row"><button id="brRetry">Try again</button></div>' : ''}</div>`);
    const r = $c('#brRetry'); if (r) r.onclick = load;
  };

  const draw = () => {
    const k = q.trim().toLowerCase();
    const mine = all.filter((e) => e.kind === kind);
    const list = mine.filter((e) => !k || `${e.name} ${e.id} ${e.description} ${e.author || ''} ${(e.tags || []).join(' ')}`.toLowerCase().includes(k));
    const have = h.have()[kind];
    const gone = revoked.filter((r) => h.have()[r.kind] && h.have()[r.kind].has(r.id));
    const banner = gone.length ? `<div class="small" style="border:1px solid var(--bad);color:var(--bad);border-radius:6px;padding:8px 10px;margin-bottom:8px"><b>Withdrawn from the shared library:</b> ${gone.map((r) => `${esc(r.id)}${r.reason ? ` (${esc(r.reason)})` : ''}`).join('; ')}. You have ${gone.length === 1 ? 'it' : 'these'} installed. Remove ${gone.length === 1 ? 'it' : 'them'} unless you know why you need ${gone.length === 1 ? 'it' : 'them'}.</div>` : '';
    const rows = list.map((e) => {
      const t = TIER[e.tier] || TIER.source;
      const have1 = have && have.has(e.id);
      const btn = kind === 'board' ? (have1 ? 'Update' : 'Add') : (have1 ? 'Add another' : 'Add');
      const flags = e.tier === 'source' ? '<div class="small" style="color:var(--warn)">Includes custom code. You will be asked before it is added.</div>' : '';
      return `<tr><td style="min-width:170px"><b>${esc(e.name)}</b> <span class="muted small">v${esc(e.version)}</span><div class="small"><span class="regtag${e.tier === 'source' ? ' warn' : ''}" title="${esc(t.hint)}">${esc(t.label)}</span>${e.author ? `<span class="regby muted">by ${esc(e.author)}</span>` : ''}</div></td>
        <td class="small">${esc(e.description)}${(e.tags || []).length ? `<div class="muted">${e.tags.map(esc).join(' · ')}</div>` : ''}${flags}</td>
        <td class="r"><button class="primary" data-br="${esc(e.id)}">${btn}</button></td></tr>`;
    }).join('');
    shell(`${banner}<div class="row"><input id="brSearch" placeholder="Search shared ${kind === 'board' ? 'boards' : 'libraries'}" spellcheck="false" autocomplete="off" style="width:100%" value="${esc(q)}"></div>
      <div style="max-height:52vh;overflow:auto">${list.length ? `<table class="libtab" style="width:100%"><tr><th>${kind === 'board' ? 'Board' : 'Library'}</th><th>What it is</th><th></th></tr>${rows}</table>`
        : `<p class="muted" style="padding:10px 0">${mine.length ? 'Nothing matches that search.' : `No shared ${kind === 'board' ? 'boards' : 'libraries'} yet.`}</p>`}</div>
      <p class="muted small">Everything here is checked by espLadder before it is added: it must be signed by the registry owner and match what was published. It is still worth reading what a library does before you run it on a machine.</p>`);
    const s = $c('#brSearch');
    s.focus(); s.setSelectionRange(q.length, q.length);
    s.addEventListener('input', (ev) => { q = ev.target.value; const pos = q.length; draw(); const s2 = $c('#brSearch'); s2.focus(); s2.setSelectionRange(pos, pos); });
    s.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); $c('button[data-br]')?.click(); } });
    m.onclick = async (ev) => {
      const b = ev.target.closest('[data-br]'); if (!b || b.disabled) return;
      const id = b.dataset.br, e = mine.find((x) => x.id === id); if (!e) return;
      b.disabled = true; const was = b.textContent; b.textContent = 'Checking...';
      try {
        const r = await registryEntry(kind, id);
        if (r.tier === 'source' || (r.review && r.review.length)) {
          const why = (r.review || []).slice(0, 5).map((x) => '- ' + x).join('\n');
          const ok = await h.ask(`${e.name} includes custom code`, `This ${noun} carries C++ that will be built into your firmware and run on your board.\n\nIt is signed by the registry owner and matches what was published, but read what it does before you rely on it.${why ? `\n\nFlagged for a closer look:\n${why}` : ''}`, 'Add anyway');
          if (!ok) { b.disabled = false; b.textContent = was; return; }
        }
        const added = await h.install(kind, r.data, r.entry);
        if (added && kind === 'board') return close(false);
        draw();
      } catch (err) { b.disabled = false; b.textContent = was; const f = friendlyError(err); h.toast(`${f.title}. ${f.body}`); }
    };
  };

  async function load() {
    if (!h.hasHelper()) return say('Browsing needs the espLadder helper', 'Open espLadder from the installed app (or start the helper). You can still paste a definition from the previous window.');
    shell('<p class="muted" style="padding:10px 0">Looking for shared ' + (kind === 'board' ? 'boards' : 'libraries') + '...</p>');
    try {
      const r = await registryList();
      all = r.entries; revoked = r.revoked || [];
      draw();
    } catch (e) { const f = friendlyError(e); say(f.title, f.body, !/not open yet/.test(f.title)); }
  }
  load();
}
