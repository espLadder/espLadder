// Power flow evaluation for live highlighting. Works on the element tree and the
// current data table, so it mirrors what the VM computed during the scan.
import { tagSlot, parseRef, tagByName, TIMERS } from './model.js';

// Current value of an operand text (number, tag or Tag.MEMBER), or null when it does not resolve.
export function valueOf(project, dt, text) {
  const r = parseRef(project, text);
  if (r.error) return null;
  if (r.kind === 'const') return r.value;
  if (r.float) return new Float32Array(dt.buffer, dt.byteOffset, dt.length)[r.slot];
  return dt[r.slot];
}

export function bitOf(project, dt, name) {
  const s = tagSlot(project, name);
  return s >= 0 ? !!dt[s] : false;
}

const CMP = { EQU: (a, b) => a === b, NEQ: (a, b) => a !== b, GRT: (a, b) => a > b, LES: (a, b) => a < b, GEQ: (a, b) => a >= b, LEQ: (a, b) => a <= b };

// Returns { map: Map(path -> {in, out, bit, vals}), out } for the rung.
export function flowRung(project, rung, rungIdx, dt) {
  const map = new Map();
  const seq = (els, input, path) => {
    let p = input;
    els.forEach((el, i) => { p = elem(el, p, `${path}.${i}`); });
    return p;
  };
  const elem = (el, inp, key) => {
    if (el.t === 'XIC' || el.t === 'XIO') {
      const bit = bitOf(project, dt, el.tag);
      const out = inp && (el.t === 'XIC' ? bit : !bit);
      map.set(key, { in: inp, out, bit });
      return out;
    }
    if (el.t === 'BR') {
      let res = false;
      el.legs.forEach((leg, li) => {
        const r = seq(leg, inp, `${key}.${li}`);
        res = res || r;
      });
      map.set(key, { in: inp, out: res });
      return res;
    }
    if (CMP[el.t]) {
      const a = valueOf(project, dt, el.a), b = valueOf(project, dt, el.b);
      const out = inp && a !== null && b !== null && CMP[el.t](a, b);
      map.set(key, { in: inp, out, vals: { a, b } });
      return out;
    }
    if (['ADD', 'SUB', 'MUL', 'DIV', 'MOV', 'CLR'].includes(el.t)) {
      map.set(key, { in: inp, out: inp, vals: { a: el.a !== undefined ? valueOf(project, dt, el.a) : null, b: el.b !== undefined ? valueOf(project, dt, el.b) : null, dest: valueOf(project, dt, el.dest) } });
      return inp;
    }
    if (el.t === 'SCL') {
      map.set(key, { in: inp, out: inp, vals: { a: valueOf(project, dt, el.a), inLo: valueOf(project, dt, el.inLo), inHi: valueOf(project, dt, el.inHi), outLo: valueOf(project, dt, el.outLo), outHi: valueOf(project, dt, el.outHi), dest: valueOf(project, dt, el.dest) } });
      return inp;
    }
    if ([...TIMERS, 'CTU', 'CTD', 'RES'].includes(el.t)) {
      const base = el.tag ? tagSlot(project, el.tag) : -1;
      const ok = base >= 0 && ['TIMER', 'COUNTER'].includes(tagByName(project, el.tag)?.type);
      map.set(key, { in: inp, out: inp, bit: ok ? !!dt[base + 4] : false, vals: ok ? { pre: dt[base], acc: dt[base + 1] } : null });
      return inp;
    }
    if (el.t === 'ONS') {
      // On for one scan only. The table is read after the scan, when the tag already holds the input, so the wire after it
      // is dark while the rung stays on: what follows ran once and is not running now.
      const bit = el.tag ? bitOf(project, dt, el.tag) : false, out = inp && !bit;
      map.set(key, { in: inp, out, bit });
      return out;
    }
    // coils, JSR, RET: power shows the input, the tag state shows what a latch holds
    map.set(key, { in: inp, out: inp, bit: el.tag ? bitOf(project, dt, el.tag) : false });
    return inp;
  };
  const rail = seq(rung.elements, true, `r${rungIdx}`);
  return { map, out: rail };
}
