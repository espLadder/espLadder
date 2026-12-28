// SVG renderer for ladder rungs. Pure string output, click handling is delegated in app.js
// through data-act / data-path / data-seq / data-idx attributes.
import { CONTACTS, COILS, TIMERS, tagByName, parseRef, isBox, isOutputLike, CMP_SYM, MATH_SYM } from './model.js';
import { resolveLib } from './libs.js';

const RH = 70;     // row height
const EW = 100;    // element width
const BW = 150;    // width of a box instruction (timers, counters, compare, math)
const elW = (el) => (isBox(el.t) ? BW : EW);
const SW = 28;     // insertion slot width
const PAD = 16;    // branch side padding
const RL = 44;     // left rail x (rung numbers sit in the gutter before it)
const RR = 16;     // right rail distance from the right edge
const TOP = 26;    // room above each rung for its comment line
const BOT = 8;

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const trunc = (s, n) => (String(s).length > n ? String(s).slice(0, n - 1) + '\u2026' : String(s));

// A library instruction lists its device, every argument and its result tag, so it grows tall enough to edit them all in place.
const LIB_TOP = 31, LIB_ROW = 15;
const boxLineH = (n) => Math.max(RH, LIB_TOP + (n - 1) * LIB_ROW + 12);
export const libRows = (project, el) => {
  const r = project ? resolveLib(project, el) : null;
  return r && !r.error ? 1 + r.fn.args.length + (r.fn.ret ? 1 : 0) : 0;
};
export const libBoxH = (project, el) => { const n = libRows(project, el); return n ? boxLineH(n) : RH; };
const elBoxH = (project, el) => el.t === 'LIB' ? libBoxH(project, el) : el.t === 'SCL' ? boxLineH(6) : RH;

export function layoutSeq(els, project) {
  const items = [];
  let x = 0, h = RH;
  items.push({ kind: 'slot', x, w: SW, index: 0 });
  x += SW;
  els.forEach((el, i) => {
    let it;
    if (el.t === 'BR') {
      const legs = el.legs.map((l) => layoutSeq(l, project));
      const w = Math.max(...legs.map((l) => l.w), SW * 2) + 2 * PAD;
      it = { kind: 'br', el, i, x, w, h: legs.reduce((a, l) => a + l.h, 0), legs };
    } else it = { kind: 'el', el, i, x, w: elW(el), h: elBoxH(project, el) };
    items.push(it);
    x += it.w;
    h = Math.max(h, it.h);
    items.push({ kind: 'slot', x, w: SW, index: i + 1 });
    x += SW;
  });
  return { w: x, h, items };
}

const cls = (on) => (on === null || on === undefined ? 'neutral' : on ? 'on' : 'off');

// Width a rung needs; the editor renders every rung at the widest one so the rails line up.
export function rungNeed(project, ri) { return layoutSeq(project.rungs[ri].elements, project).w + RL + RR + 30; }

// ctx: { flow: Map|null, sel: {kind,path|seq,idx}|null, edit: bool, forced: Set of forced references, forcesOn: bool, minW }
export function renderRung(project, ri, ctx) {
  const rung = project.rungs[ri];
  const lay = layoutSeq(rung.elements, project);
  const W = Math.max(ctx.minW || 900, lay.w + RL + RR + 30);
  const H = lay.h;
  const out = [];
  const late = []; // drawn last so they sit above neighbouring slot hit areas
  const flow = ctx.flow;
  const sel = ctx.sel;

  const wire = (x1, x2, y, p) => { if (x2 > x1) out.push(`<line class="wire ${cls(p)}" x1="${x1}" y1="${y}" x2="${x2}" y2="${y}"/>`); };

  // Forces: an instruction whose tag (or one of its operands) is held by a force gets an F badge, like the
  // force marker on a controller. It shows whether or not the master switch is on; a force that is switched
  // off is drawn hollow, so an installed-but-inactive force is never mistaken for a live one.
  const forcedRefsOf = (el) => {
    const f = ctx.forced;
    if (!f || !f.size) return [];
    const hits = [];
    for (const v of [el.tag, el.a, el.b, el.inLo, el.inHi, el.outLo, el.outHi, el.dest, el.ret, ...(el.args || [])]) {
      if (typeof v !== 'string' || !v) continue;
      if (f.has(v)) hits.push(v);
      else if (el.tag === v) for (const r of f) if (r.startsWith(v + '.')) hits.push(r);
    }
    return hits;
  };
  const badge = (el, x, y) => {
    const hits = forcedRefsOf(el);
    if (!hits.length) return;
    late.push(`<g class="forcebadge ${ctx.forcesOn ? 'on' : 'off'}" pointer-events="none"><circle cx="${x}" cy="${y}" r="7"/><text x="${x}" y="${y + 3.5}" text-anchor="middle">F</text><title>Forced: ${esc(hits.join(', '))}${ctx.forcesOn ? '' : ' (forces are switched off)'}</title></g>`);
  };

  function drawEl(it, ox, oy, path) {
    const key = `${path}.${it.i}`;
    const f = flow ? flow.get(key) : null;
    const el = it.el;
    const x0 = ox + it.x, by = oy + RH / 2, cx = x0 + it.w / 2;
    if (isBox(el.t)) return drawBox(it, el, f, key, x0, by, oy);
    const isContact = CONTACTS.includes(el.t);
    const gap = isContact ? 10 : 15;
    wire(x0, cx - gap, by, f ? f.in : null);
    wire(cx + gap, x0 + it.w, by, f ? f.out : null);
    const symOn = !f ? null : isContact ? f.out : el.t === 'OTL' ? !!f.bit : f.in;
    const sc = `sym ${cls(symOn)}`;
    if (isContact) {
      out.push(`<line class="${sc}" x1="${cx - 8}" y1="${by - 13}" x2="${cx - 8}" y2="${by + 13}"/>`);
      out.push(`<line class="${sc}" x1="${cx + 8}" y1="${by - 13}" x2="${cx + 8}" y2="${by + 13}"/>`);
      if (el.t === 'XIO') out.push(`<line class="${sc}" x1="${cx - 6}" y1="${by + 10}" x2="${cx + 6}" y2="${by - 10}"/>`);
    } else {
      out.push(`<path class="${sc}" fill="none" d="M ${cx - 6} ${by - 13} Q ${cx - 16} ${by} ${cx - 6} ${by + 13}"/>`);
      out.push(`<path class="${sc}" fill="none" d="M ${cx + 6} ${by - 13} Q ${cx + 16} ${by} ${cx + 6} ${by + 13}"/>`);
      const letter = el.t === 'OTL' ? 'L' : el.t === 'OTU' ? 'U' : '';
      if (letter) out.push(`<text class="coilletter ${cls(symOn)}" x="${cx}" y="${by + 4}" text-anchor="middle">${letter}</text>`);
    }
    const t = el.tag ? tagByName(project, el.tag) : null;
    out.push(`<text class="tagname ${t || (el.tag && !parseRef(project, el.tag).error) ? '' : 'missing'}" x="${cx}" y="${oy + 16}" text-anchor="middle">${esc(el.tag || '?')}</text>`);
    const sub = t && t.pin !== null && t.pin !== undefined && t.pin !== '' ? `GPIO ${t.pin}` : '';
    if (sub) out.push(`<text class="addr" x="${cx}" y="${oy + RH - 7}" text-anchor="middle">${esc(sub)}</text>`);
    const selected = sel && sel.kind === 'el' && sel.path === key;
    out.push(`<rect class="elhit ${selected ? 'sel' : ''}" data-act="el" data-path="${key}" x="${x0 + 2}" y="${oy + 2}" width="${it.w - 4}" height="${RH - 4}" rx="6"/>`);
    badge(el, x0 + 11, oy + RH - 12);
    return f ? f.out : null;
  }

  // Box instructions: a title, one line per parameter, live values when running.
  function drawBox(it, el, f, key, x0, by, oy) {
    const bw = it.w, inset = 14;
    const fmt = (v) => (v === null || v === undefined ? '' : Number.isInteger(v) ? String(v) : String(+v.toFixed(3)));
    const L = []; // [label, text, live]
    const v = f && f.vals ? f.vals : {};
    let title = el.t, libLines = null;
    const op = (label, txt, live) => L.push([label, txt || '?', live === undefined || live === null ? '' : fmt(live), !txt]);
    if (CMP_SYM[el.t]) { title = `${el.t}  ${CMP_SYM[el.t]}`; op('A', el.a, v.a); op('B', el.b, v.b); }
    else if (MATH_SYM[el.t]) { title = `${el.t}  ${MATH_SYM[el.t]}`; op('A', el.a, v.a); op('B', el.b, v.b); op('Dest', el.dest, v.dest); }
    else if (el.t === 'SCL') { op('A', el.a, v.a); op('InLo', el.inLo, v.inLo); op('InHi', el.inHi, v.inHi); op('OutLo', el.outLo, v.outLo); op('OutHi', el.outHi, v.outHi); op('Dest', el.dest, v.dest); }
    else if (el.t === 'MOV') { op('Src', el.a, v.a); op('Dest', el.dest, v.dest); }
    else if (el.t === 'CLR') op('Dest', el.dest, v.dest);
    else if ([...TIMERS, 'CTU', 'CTD'].includes(el.t)) {
      const tg = el.tag ? tagByName(project, el.tag) : null;
      L.push([el.tag || '?', '', '', !el.tag]);
      L.push(['PRE', String(tg && tg.preset !== undefined ? tg.preset : '?'), v.pre !== undefined ? fmt(v.pre) : '', false]);
      L.push(['ACC', String(tg && tg.acc ? tg.acc : 0), v.acc !== undefined ? fmt(v.acc) : '', false]);
    }
    else if (el.t === 'LIB') {
      const r = resolveLib(project, el);
      if (r.error) { title = 'LIB'; L.push([el.lib || '?', '', '', true]); }
      else {
        title = trunc(r.fn.name, 21);
        libLines = [['Device', el.lib || '', !el.lib]];
        r.fn.args.forEach((a, i) => {
          const raw = String(el.args?.[i] ?? '');
          const ch = a.choices ? a.choices.find((c) => String(c.v) === raw) : null;
          libLines.push([a.label || a.name, ch ? ch.t : raw, raw === '' && (a.default === undefined || a.default === '')]);
        });
        if (r.fn.ret) libLines.push(['Result', el.ret || '', !el.ret]);
      }
    }
    else if (el.t === 'RES' || el.t === 'ONS') L.push([el.tag || '?', '', '', !el.tag]);
    else if (el.t === 'JSR') L.push([el.prog || '?', '', '', !el.prog]);
    const pw = ['EQU', 'NEQ', 'GRT', 'LES', 'GEQ', 'LEQ'].includes(el.t) ? f?.out : f?.in;
    const pc = cls(f ? pw : null);
    wire(x0, x0 + inset, by, f ? f.in : null);
    wire(x0 + bw - inset, x0 + bw, by, f ? f.out : null);
    out.push(`<rect class="boxrect ${pc}" x="${x0 + inset}" y="${oy + 4}" width="${bw - 2 * inset}" height="${it.h - 8}" rx="5"/>`);
    out.push(`<text class="boxtitle ${pc}" x="${x0 + bw / 2}" y="${oy + 17}" text-anchor="middle">${esc(title)}</text>`);
    const x1 = x0 + inset + 6, x2 = x0 + bw - inset - 6;
    if (libLines) libLines.forEach((ln, i) => {
      const y = oy + LIB_TOP + i * LIB_ROW;
      out.push(`<text class="boxlbl" x="${x1}" y="${y}">${esc(trunc(ln[0], 12))}</text>`);
      out.push(`<text class="boxarg ${ln[2] ? 'missing' : ''}" x="${x2}" y="${y}" text-anchor="end">${esc(ln[2] ? '?' : trunc(ln[1], 14))}</text>`);
    });
    L.forEach((ln, i) => {
      const y = oy + 31 + i * 15;
      const timerLine = ['PRE', 'ACC'].includes(ln[0]) && [...TIMERS, 'CTU', 'CTD'].includes(el.t);
      if (timerLine) {
        out.push(`<text class="boxlbl" x="${x1}" y="${y}">${ln[0]}</text>`);
        out.push(`<text class="boxval" x="${x2}" y="${y}" text-anchor="end">${esc(ln[2] || ln[1])}</text>`);
      } else if (ln[1] === '' && ln[2] === '' && !CMP_SYM[el.t] && !MATH_SYM[el.t] && el.t !== 'MOV' && el.t !== 'CLR') {
        out.push(`<text class="boxname ${ln[3] ? 'missing' : ''}" x="${x0 + bw / 2}" y="${y}" text-anchor="middle">${esc(trunc(ln[0], 18))}</text>`);
      } else {
        out.push(`<text class="boxlbl" x="${x1}" y="${y}">${esc(ln[0])}</text>`);
        out.push(`<text class="boxarg ${ln[3] ? 'missing' : ''}" x="${x1 + (['Dest', 'OutLo', 'OutHi', 'InLo', 'InHi'].includes(ln[0]) ? 30 : 16)}" y="${y}">${esc(trunc(ln[1], ln[2] ? 9 : 14))}</text>`);
        if (ln[2] !== '') out.push(`<text class="boxval" x="${x2}" y="${y}" text-anchor="end">${esc(trunc(ln[2], 8))}</text>`);
      }
    });
    const selected = sel && sel.kind === 'el' && sel.path === key;
    out.push(`<rect class="elhit ${selected ? 'sel' : ''}" data-act="el" data-path="${key}" x="${x0 + 2}" y="${oy + 2}" width="${bw - 4}" height="${it.h - 4}" rx="6"/>`);
    badge(el, x0 + inset + 8, oy + 14);
    return f ? f.out : null;
  }


  function drawBr(it, ox, oy, path) {
    const key = `${path}.${it.i}`;
    const f = flow ? flow.get(key) : null;
    const x = ox + it.x;
    const selected = sel && sel.kind === 'el' && sel.path === key;
    let yOff = 0, firstBy = oy + RH / 2, lastBy = firstBy;
    it.legs.forEach((leg, li) => {
      const ly = oy + yOff;
      const by = ly + RH / 2;
      lastBy = by;
      wire(x, x + PAD, by, f ? f.in : null);
      const lp = drawSeq(leg, x + PAD, ly, `${key}.${li}`, f ? f.in : null, { l: x + 14, r: x + it.w - 14 });
      wire(x + PAD + leg.w, x + it.w, by, lp);
      // Small junction box centered where horizontal leg wire meets the vertical upright.
      // Height = 3/8 of leg height so adjacent leg boxes never touch each other.
      if (ctx.edit) {
        const jh = Math.min(leg.h * 3 / 8, RH * 0.75);
        const jsel = sel && sel.kind === 'leg' && sel.path === key && sel.leg === li;
        for (const [gx, side] of [[x, 'L'], [x + it.w, 'R']])
          late.push(`<rect class="brgrab${jsel ? ' jsel' : ''}" data-side="${side}" data-act="leg" data-path="${key}" data-leg="${li}" x="${gx - 8}" y="${by - jh / 2}" width="16" height="${jh}" rx="3"/>`);
      }
      yOff += leg.h;
    });
    if (it.legs.length > 1) {
      out.push(`<line class="wire ${cls(f ? f.in : null)}" x1="${x}" y1="${firstBy}" x2="${x}" y2="${lastBy}"/>`);
      out.push(`<line class="wire ${cls(f ? f.out : null)}" x1="${x + it.w}" y1="${firstBy}" x2="${x + it.w}" y2="${lastBy}"/>`);
    }
    out.push(`<rect class="brbox" data-bpath="${key}" x="${x}" y="${oy}" width="${it.w}" height="${it.h}" fill="none" pointer-events="none"/>`);
    if (ctx.edit) {
      for (const [cx, side] of [[x, 'L'], [x + it.w, 'R']])
        out.push(`<circle class="brcorner ${selected ? 'sel' : ''}" data-act="brcorner" data-side="${side}" data-path="${key}" cx="${cx}" cy="${lastBy}" r="8"/>`);
    }
    return f ? f.out : null;
  }

  function drawSeq(sl, ox, oy, path, inP, bounds) {
    let p = inP;
    const by = oy + RH / 2;
    let end = 0;
    for (const it of sl.items) {
      if (it.x > end) wire(ox + end, ox + it.x, by, p);
      const prevEnd = end;
      end = it.x + it.w;
      if (it.kind === 'slot') {
        wire(ox + it.x, ox + it.x + it.w, by, p);
        if (ctx.edit) {
          const s = sel && sel.kind === 'slot' && sel.seq === path && sel.idx === it.index;
          if (s || sl.items.length === 1) out.push(`<circle class="slot ${s ? 'sel' : ''}" cx="${ox + it.x + it.w / 2}" cy="${by}" r="${s ? 6 : 3.5}"/>`);
          // the hit area spans the whole gap, a few pixels clear of the neighbouring instructions
          const M = 4;
          const first = it === sl.items[0];
          const last = it === sl.items[sl.items.length - 1];
          const hx = bounds && first ? bounds.l : ox + Math.min(prevEnd, it.x) + (prevEnd > 0 ? M : 0);
          const hr = last ? (bounds ? bounds.r : W - RR - M) : ox + it.x + it.w - M;
          out.push(`<rect class="slothit" data-act="slot" data-seq="${path}" data-idx="${it.index}" x="${hx}" y="${oy + 4}" width="${Math.max(hr - hx, 8)}" height="${RH - 8}"/>`);
        }
      } else if (it.kind === 'el') p = drawEl(it, ox, oy, path);
      else p = drawBr(it, ox, oy, path);
    }
    return p;
  }

  // trailing coils sit flush against the right rail
  let k = lay.items.length - 1;
  while (k > 0 && (lay.items[k].kind === 'slot' || (lay.items[k].kind === 'el' && isOutputLike(lay.items[k].el.t)))) k--;
  const firstCoil = lay.items.findIndex((it, n) => n > k && it.kind === 'el');
  if (firstCoil > 0) {
    const delta = W - RR - RL - lay.w;
    for (let n = firstCoil - 1; n < lay.items.length; n++) lay.items[n].x += delta; // includes the slot before the first coil
    lay.w += delta;
  }
  const rungIn = flow ? true : null;
  const end = drawSeq(lay, RL, 0, `r${ri}`, rungIn);
  wire(RL + lay.w, W - RR, RH / 2, end);
  const total = TOP + H + BOT;
  const rails = `<line class="rail" x1="${RL}" y1="0" x2="${RL}" y2="${total}"/><line class="rail" x1="${W - RR}" y1="0" x2="${W - RR}" y2="${total}"/>`;
  const rs = sel && sel.kind === 'rung' && ri >= Math.min(sel.a, sel.b) && ri <= Math.max(sel.a, sel.b);
  const num = `<text class="rungno ${rs ? 'sel' : ''}" x="${RL - 12}" y="${RH / 2 + 4}" text-anchor="end">${String(ri).padStart(4, '0')}</text>` +
    (ctx.edit ? `<rect class="rungsel" data-act="rungsel" data-ri="${ri}" x="0" y="${-TOP}" width="${RL - 6}" height="${TOP + H + BOT}"><title>Click to select the rung, shift-click to select several, or drag this strip to move them. Right-click for copy, cut, paste and delete.</title></rect>` : '');
  const band = rs ? `<rect class="rungband" x="0" y="0" width="${W}" height="${TOP + H + BOT}"/>` : '';
  return `<svg class="rungsvg" width="${W}" height="${total}" viewBox="0 0 ${W} ${total}" xmlns="http://www.w3.org/2000/svg">${band}${rails}<g transform="translate(0,${TOP})">${num}${out.join('')}${late.join('')}</g></svg>`;
}
