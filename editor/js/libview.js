// Library page (work area tab): the library's settings and its functions, written out the way they work in a rung.
// Everything comes from the manifest, so it reads the same for every library. (The source code viewer was removed on request:
// ask your AI what a library does, and have it write the manifest with the espladder-library-manifest skill.)
import { manName } from './libs.js';
import { folderList } from './libfiles.js';
import { hasPins, channelCount } from './libpins.js';

export function createLibView({ $, esc, getProject, getManifest, onSetting, onRename, getLibDir, pinOptions, onPins, suggestFirst }) {
  let ix = -1;
  const instance = () => (getProject().libs || [])[ix] || null;

  const argRow = (a) => {
    const unit = a.unit ? ` <span class="muted">${esc(a.unit)}</span>` : '';
    const pick = a.choices ? `<div class="muted small">${a.choices.map((c) => `<code>${esc(c.v)}</code> ${esc(c.t)}`).join(' &middot; ')}</div>` : '';
    const def = a.default !== undefined && a.default !== '' ? ` <span class="muted small">(starts as ${esc(a.default)})</span>` : '';
    return `<tr><td><b>${esc(a.label || a.name)}</b>${unit}${def}${a.help ? `<div class="muted small">${esc(a.help)}</div>` : ''}${pick}</td><td class="muted small">${esc(a.type)}</td></tr>`;
  };
  const fnCard = (f) => `<div class="lvfncard"><div><b>${esc(f.name)}</b> <span class="muted">${esc(f.label || '')}</span></div>
      ${(f.args || []).length ? `<table class="lvargs">${f.args.map(argRow).join('')}</table>` : '<div class="muted small">No arguments.</div>'}
      ${f.ret ? `<div class="small">Puts the result (${esc(f.ret)}) in a tag you choose.</div>` : ''}</div>`;

  // Libraries whose source travels in the manifest: say which files they are and where they are written, so the
  // folder is never something the user has to go looking for (it is in a different place on every machine).
  function filesCard(man) {
    const files = Object.keys(man.files || {}).sort();
    if (!files.length) return '';
    const dir = getLibDir ? getLibDir() : '';
    return `<h4>Source files</h4>
      <p class="muted small">This library brings its own C++. espLadder writes it into ${dir ? `<code>${esc(dir)}</code>` : 'the firmware lib folder'} when you build, so there is nothing to copy by hand. Editing a file there is undone by the next build: change the library definition instead.</p>
      <table class="lvargs">${files.map((f) => `<tr><td><code>${esc(f)}</code></td><td class="muted small">${(man.files[f].match(/\n/g) || []).length + 1} lines</td></tr>`).join('')}</table>
      <div class="muted small">Folder${folderList(man.files).length === 1 ? '' : 's'}: ${folderList(man.files).map((f) => `<code>${esc(f)}</code>`).join(', ')}</div>`;
  }

  // The pins a library supplies: a first number fills the list, then each pin can be renumbered, named or deleted.
  function pinsCard(inst, man) {
    const pins = [...(inst.pins || [])].sort((a, b) => a.ch - b.ch);
    const n = channelCount(man);
    const first = pins.length ? Math.min(...pins.map((p) => p.number)) : (suggestFirst ? suggestFirst(n, inst) : 101);
    const rows = pins.map((p) => `<tr><td class="muted small">${p.ch + 1}</td>
      <td><input data-lvpin="number" data-ch="${p.ch}" type="number" min="100" max="9999" value="${esc(p.number)}" aria-label="Number of pin ${p.ch + 1}"></td>
      <td><input data-lvpin="name" data-ch="${p.ch}" value="${esc(p.name || '')}" maxlength="16" spellcheck="false" autocomplete="off" aria-label="Name of pin ${p.ch + 1}"></td>
      <td><button class="mini" data-lvpin="delete" data-ch="${p.ch}" title="Delete this pin. A tag that uses it gets an error.">Delete</button></td></tr>`).join('');
    return `<h4>Pins</h4>
      <div class="lvfirst"><label for="lvFirst">First pin number</label> <input id="lvFirst" type="number" min="100" max="9999" value="${esc(first ?? '')}"> <button class="mini" data-lvpin="fill">${pins.length ? 'Renumber' : 'Number the pins'}</button> <span class="muted small">${n} pin${n === 1 ? '' : 's'}</span></div>
      <div id="lvpinerr" class="small" style="color:var(--bad)"></div>
      ${pins.length ? `<table class="lvset lvpins"><tr class="muted small"><td>Pin</td><td>Number</td><td>Name</td><td></td></tr>${rows}</table>` : ''}`;
  }

  function page(inst, man) {
    // Pins first, with the tag pin picker; an empty pin says so (Download stops until it is set).
    const ordered = [...(man.settings || []).filter((s) => s.type === 'pin'), ...(man.settings || []).filter((s) => s.type !== 'pin')];
    const settings = ordered.map((s) => {
      const v = inst.settings?.[s.name];
      const id = `lvs_${esc(s.name)}`;
      const ctl = s.type === 'pin' && pinOptions
        ? `<select id="${id}" data-lvset="${esc(s.name)}" data-lvtype="pin">${pinOptions(v ?? null, `${inst.name}.${s.name}`, s)}</select>${v === null || v === undefined || v === '' ? ' <span class="small" style="color:var(--bad)">not set: Download stops until it is</span>' : ''}`
        : s.type === 'bool' ? `<input id="${id}" data-lvset="${esc(s.name)}" data-lvtype="bool" type="checkbox" ${+(v ?? s.default ?? 0) ? 'checked' : ''}>`
          : `<input id="${id}" data-lvset="${esc(s.name)}" type="number" value="${esc(v ?? s.default ?? 0)}">`;
      return `<tr><td><label for="${id}">${esc(s.label || s.name)}</label></td><td>${ctl}</td></tr>`;
    }).join('');
    return `<div class="lvpage">
      <h3><input class="lvname" data-lvname value="${esc(inst.name)}" title="Click to rename this library. Instructions that use it follow." spellcheck="false" autocomplete="off"></h3>
      <div class="muted small">${esc(manName(man) || man.id)}${man.type ? ' &middot; class <code>' + esc(man.type) + '</code>' : ''}</div>
      ${(man.deps || []).length ? `<div class="small">Package: ${man.deps.map((d) => `<code>${esc(d)}</code>`).join(', ')}</div>` : ''}
      ${settings ? `<h4>Settings</h4><table class="lvset">${settings}</table>` : ''}
      ${hasPins(man) ? pinsCard(inst, man) : ''}
      ${(man.functions || []).length || !hasPins(man) ? `<h4>Instructions</h4>
      <div class="lvfns">${(man.functions || []).map(fnCard).join('') || '<span class="muted small">none</span>'}</div>` : ''}
      ${filesCard(man)}</div>`;
  }

  function render(i) {
    const host = $('#tab-libview'); if (!host) return;
    ix = i;
    const inst = instance(), man = inst ? getManifest(getProject(), inst.id) : null;
    // keep the cursor in a setting field while it is being typed in (the page is asked to redraw after every change)
    const focus = document.activeElement?.dataset?.lvset;
    host.innerHTML = inst && man ? page(inst, man) : '<div class="card"><p class="muted">Pick a library in the side menu.</p></div>';
    if (focus) host.querySelector(`[data-lvset="${focus}"]`)?.focus();
  }

  const host = $('#tab-libview');
  const pinErr = (t) => { const el = $('#tab-libview')?.querySelector('#lvpinerr'); if (el) el.textContent = t || ''; };
  if (host) host.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-lvpin]');
    if (!b || !onPins) return;
    const err = b.dataset.lvpin === 'fill' ? onPins(ix, 'fill', $('#lvFirst')?.value) : b.dataset.lvpin === 'delete' ? onPins(ix, 'delete', +b.dataset.ch) : null;
    if (err) pinErr(err);
  });
  if (host) host.addEventListener('change', (e) => {
    if (e.target.dataset.lvpin && onPins && (e.target.dataset.lvpin === 'number' || e.target.dataset.lvpin === 'name')) {
      const err = onPins(ix, e.target.dataset.lvpin, +e.target.dataset.ch, e.target.value.trim());
      if (err) { pinErr(err); render(ix); pinErr(err); }
      return;
    }
    if (e.target.dataset.lvname !== undefined && onRename) { if (!onRename(ix, e.target.value)) e.target.value = instance()?.name || ''; return; }
    if (e.target.dataset.lvset === undefined || !onSetting) return;
    const ty = e.target.dataset.lvtype;
    onSetting(ix, e.target.dataset.lvset, ty === 'pin' ? (e.target.value === '' ? null : +e.target.value) : ty === 'bool' ? (e.target.checked ? 1 : 0) : +e.target.value);
  });
  return { render };
}
