// JS mirror of firmware/src/ladder_vm.cpp. Used for offline simulation and tests.
// Data table: Int32Array of slots. REAL values share the slots through a Float32Array view.
// Semantics (keep identical to the C++ VM):
//  - scan(pkg, dt, rt, elapsedMs) runs one scan. rt = createRuntime(pkg). First scan runs "start" programs once.
//  - "scan" programs run every scan, "timer" programs run when their interval has elapsed, "call" programs only via JSR.
//  - Timers and counters get dtMs = time since the program last ran (a JSR callee gets its caller's value).
import { OPS } from './model.js';

const INT_MAX = 2147483647, INT_MIN = -2147483648;
export const MAX_CALL = 8;

export function createRuntime(pkg) {
  return { started: false, acc: pkg.progs.map(() => 0) };
}

const toInt = (f) => (f !== f ? 0 : f >= 2147483648 ? INT_MAX : f <= -2147483648 ? INT_MIN : Math.trunc(f));

// hooks.libCall(inst, fnIndex, args) is called for LIB instructions (args are numbers, floats already converted, or strings).
// It may return a number (the result). Without hooks library calls do nothing.
export function scan(pkg, dt, rt, elapsedMs, hooks) {
  const fv = new Float32Array(dt.buffer, dt.byteOffset, dt.length);
  const progs = pkg.progs;

  const rd = (code, pc) => {
    const k = code[pc];
    const raw = code[pc + 1] | (code[pc + 2] << 8) | (code[pc + 3] << 16) | (code[pc + 4] << 24);
    if (k === 0) return { v: dt[raw & 0xffff], f: false };
    if (k === 1) return { v: raw, f: false };
    if (k === 2) return { v: fv[raw & 0xffff], f: true };
    const b = new DataView(new ArrayBuffer(4)); b.setInt32(0, raw, true);
    return { v: b.getFloat32(0, true), f: true };
  };
  const wr = (code, pc, v, isF) => {
    const k = code[pc];
    const slot = (code[pc + 1] | (code[pc + 2] << 8)) & 0xffff;
    if (k === 2) fv[slot] = isF ? v : v; // float destination (Float32Array rounds)
    else dt[slot] = isF ? toInt(v) : v | 0;
  };

  const run = (idx, dtMs, depth) => {
    const code = progs[idx].code;
    let acc = 1;
    const st = [];
    for (let pc = 0; pc < code.length; ) {
      const op = code[pc++];
      switch (op) {
        case OPS.SOR: acc = 1; break;
        case OPS.EOR: break;
        case OPS.XIC: acc &= dt[code[pc] | (code[pc + 1] << 8)] !== 0 ? 1 : 0; pc += 2; break;
        case OPS.XIO: acc &= dt[code[pc] | (code[pc + 1] << 8)] !== 0 ? 0 : 1; pc += 2; break;
        case OPS.OTE: dt[code[pc] | (code[pc + 1] << 8)] = acc; pc += 2; break;
        case OPS.OTL: if (acc) dt[code[pc] | (code[pc + 1] << 8)] = 1; pc += 2; break;
        case OPS.OTU: if (acc) dt[code[pc] | (code[pc + 1] << 8)] = 0; pc += 2; break;
        case OPS.BRS: st.push(acc, 0); break;
        case OPS.BRN: { const r = st[st.length - 1] | acc; st[st.length - 1] = r; acc = st[st.length - 2]; break; }
        case OPS.BRE: { const r = st.pop() | acc; st.pop(); acc = r; break; }
        case OPS.EQU: case OPS.NEQ: case OPS.GRT: case OPS.LES: case OPS.GEQ: case OPS.LEQ: {
          const a = rd(code, pc), b = rd(code, pc + 5); pc += 10;
          const x = a.f || b.f ? Math.fround(a.v) : a.v, y = a.f || b.f ? Math.fround(b.v) : b.v;
          const r = op === OPS.EQU ? x === y : op === OPS.NEQ ? x !== y : op === OPS.GRT ? x > y : op === OPS.LES ? x < y : op === OPS.GEQ ? x >= y : x <= y;
          acc &= r ? 1 : 0;
          break;
        }
        case OPS.ADD: case OPS.SUB: case OPS.MUL: case OPS.DIV: {
          const a = rd(code, pc), b = rd(code, pc + 5); const dpc = pc + 10; pc += 15;
          if (!acc) break;
          if (a.f || b.f) {
            const x = Math.fround(a.v), y = Math.fround(b.v);
            let r = op === OPS.ADD ? x + y : op === OPS.SUB ? x - y : op === OPS.MUL ? x * y : (y === 0 ? 0 : x / y);
            r = Math.fround(r);
            if (!Number.isFinite(r)) r = 0;
            wr(code, dpc, r, true);
          } else {
            let r;
            if (op === OPS.ADD) r = (a.v + b.v) | 0;
            else if (op === OPS.SUB) r = (a.v - b.v) | 0;
            else if (op === OPS.MUL) r = Math.imul(a.v, b.v);
            else r = b.v === 0 ? 0 : b.v === -1 ? (-a.v) | 0 : (a.v / b.v) | 0;
            wr(code, dpc, r, false);
          }
          break;
        }
        case OPS.SCL: {
          const a = rd(code, pc), iLo = rd(code, pc + 5), iHi = rd(code, pc + 10), oLo = rd(code, pc + 15), oHi = rd(code, pc + 20); const dpc = pc + 25; pc += 30;
          if (!acc) break;
          const av = Math.fround(a.v), ilo = Math.fround(iLo.v), ihi = Math.fround(iHi.v), olo = Math.fround(oLo.v), ohi = Math.fround(oHi.v);
          const span = ihi - ilo;
          let r = span === 0 ? olo : Math.fround(Math.fround((av - ilo) / span) * Math.fround(ohi - olo) + olo);
          if (!Number.isFinite(r)) r = olo;
          wr(code, dpc, r, true);
          break;
        }
        case OPS.MOV: {
          const a = rd(code, pc); const dpc = pc + 5; pc += 10;
          if (acc) { if (code[dpc] === 2) wr(code, dpc, a.v, true); else wr(code, dpc, a.v, a.f); }
          break;
        }
        case OPS.CLR: { if (acc) wr(code, pc, 0, false); pc += 5; break; }
        case OPS.TON: case OPS.TOF: case OPS.RTO: case OPS.TP: {
          const b = code[pc] | (code[pc + 1] << 8); pc += 2;
          const PRE = b, ACC = b + 1, EN = b + 2, TT = b + 3, DN = b + 4;
          if (op === OPS.TON) {
            if (acc) {
              dt[EN] = 1;
              if (dt[ACC] < dt[PRE]) { dt[ACC] = Math.min(dt[PRE], dt[ACC] + dtMs); }
              dt[TT] = dt[ACC] < dt[PRE] ? 1 : 0; dt[DN] = dt[ACC] >= dt[PRE] ? 1 : 0;
            } else { dt[EN] = 0; dt[TT] = 0; dt[DN] = 0; dt[ACC] = 0; }
          } else if (op === OPS.TOF) {
            if (acc) { dt[EN] = 1; dt[DN] = 1; dt[TT] = 0; dt[ACC] = 0; }
            else {
              dt[EN] = 0;
              if (dt[DN]) {
                dt[ACC] = Math.min(dt[PRE], dt[ACC] + dtMs);
                if (dt[ACC] >= dt[PRE]) { dt[DN] = 0; dt[TT] = 0; } else dt[TT] = 1;
              } else dt[TT] = 0;
            }
          } else if (op === OPS.RTO) {
            if (acc) {
              dt[EN] = 1;
              if (dt[ACC] < dt[PRE]) dt[ACC] = Math.min(dt[PRE], dt[ACC] + dtMs);
              dt[TT] = dt[ACC] < dt[PRE] ? 1 : 0; dt[DN] = dt[ACC] >= dt[PRE] ? 1 : 0;
            } else { dt[EN] = 0; dt[TT] = 0; }
          } else {
            // TP: .TT is the pulse, .EN the rung of the last scan (a new edge is EN 0 then rung true)
            const prev = dt[EN]; dt[EN] = acc ? 1 : 0;
            if (dt[TT]) { if (dt[ACC] >= dt[PRE]) dt[TT] = 0; else dt[ACC] = Math.min(dt[PRE], dt[ACC] + dtMs); }
            if (!dt[TT] && acc && !prev && dt[PRE] > 0) { dt[TT] = 1; dt[ACC] = Math.min(dt[PRE], dtMs); }
            if (dt[TT]) dt[DN] = 0;
            else { dt[DN] = acc && dt[PRE] > 0 ? 1 : 0; dt[ACC] = dt[DN] ? dt[PRE] : 0; }
          }
          break;
        }
        case OPS.CTU: case OPS.CTD: {
          const b = code[pc] | (code[pc + 1] << 8); pc += 2;
          const PRE = b, ACC = b + 1, CU = b + 2, CD = b + 3, DN = b + 4, OV = b + 5, UN = b + 6;
          if (op === OPS.CTU) {
            if (acc && !dt[CU]) { if (dt[ACC] === INT_MAX) { dt[ACC] = INT_MIN; dt[OV] = 1; } else dt[ACC]++; }
            dt[CU] = acc; dt[DN] = dt[ACC] >= dt[PRE] ? 1 : 0;
          } else {
            if (acc && !dt[CD]) { if (dt[ACC] === INT_MIN) { dt[ACC] = INT_MAX; dt[UN] = 1; } else dt[ACC]--; }
            dt[CD] = acc; dt[DN] = dt[ACC] <= dt[PRE] ? 1 : 0;
          }
          break;
        }
        case OPS.RES: {
          const b = code[pc] | (code[pc + 1] << 8), kind = code[pc + 2]; pc += 3;
          if (acc) {
            dt[b + 1] = 0;
            if (kind === 0) { dt[b + 2] = 0; dt[b + 3] = 0; dt[b + 4] = 0; }
            else if (kind === 2) { dt[b + 3] = 0; dt[b + 4] = 0; }   // a TP tag: .EN stays, so a held rung is not a new edge
            else { dt[b + 2] = 0; dt[b + 3] = 0; dt[b + 4] = 0; dt[b + 5] = 0; dt[b + 6] = 0; }
          }
          break;
        }
        case OPS.ONS: {
          const s = code[pc] | (code[pc + 1] << 8); pc += 2;
          const out = acc && !dt[s] ? 1 : 0;
          dt[s] = acc; acc = out;
          break;
        }
        case OPS.LIB: {
          const inst = code[pc], fnIx = code[pc + 1], n = code[pc + 2], rtype = code[pc + 3];
          pc += 4;
          const args = [];
          for (let i = 0; i < n; i++, pc += 6) {
            const type = code[pc];
            if (code[pc + 1] === 4) {
              const off = code[pc + 2] | (code[pc + 3] << 8) | (code[pc + 4] << 16) | (code[pc + 5] << 24);
              let e = off; while (pkg.strings[e]) e++;
              args.push(new TextDecoder().decode(pkg.strings.subarray(off, e)));
            } else {
              const a = rd(code, pc + 1);
              args.push(type === 1 ? Math.fround(a.v) : a.f ? toInt(a.v) : a.v);
            }
          }
          const retPc = pc; pc += 5;
          if (acc && hooks?.libCall) {
            const r = hooks.libCall(inst, fnIx, args);
            if (r !== undefined && code[retPc] !== 0xff) { if (rtype === 1) wr(code, retPc, Math.fround(r), true); else wr(code, retPc, r | 0, false); }
          }
          break;
        }
        case OPS.JSR: { const t = code[pc++]; if (acc && depth < MAX_CALL) run(t, dtMs, depth + 1); break; }
        case OPS.RET: if (acc) return; break;
        default: throw new Error('bad opcode ' + op);
      }
    }
  };

  if (!rt.started) {
    rt.started = true;
    progs.forEach((p, i) => { if (p.mode === 'start') run(i, elapsedMs, 1); });
  }
  progs.forEach((p, i) => {
    if (p.mode === 'scan') run(i, elapsedMs, 1);
    else if (p.mode === 'timer') {
      rt.acc[i] += elapsedMs;
      if (rt.acc[i] >= p.intervalMs) { const d = rt.acc[i]; rt.acc[i] = 0; run(i, d, 1); }
    }
  });
}

// Forces hold slots at a value whatever the program does. lvm_apply_forces in firmware/src/ladder_vm.cpp is the same code.
// Call it twice per scan: after the inputs are read (so the program sees the forced value) and again after scan(),
// before the outputs are written (so a forced output reaches the pin). forces = [{slot, value}] with value as the raw int32.
export function applyForces(dt, forces) {
  if (!forces) return;
  for (let i = 0; i < forces.length; i++) {
    const s = forces[i].slot;
    if (s >= 0 && s < dt.length) dt[s] = forces[i].value | 0;
  }
}

// Clears the data table and applies the package's initial values (call when a program is loaded or restarted).
export function initTable(pkg, dt) {
  dt.fill(0);
  for (const i of pkg.inits) dt[i.slot] = i.value | 0;
}
