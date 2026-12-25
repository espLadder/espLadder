// Builds the MAX stress test: node tools/make_stress_max.mjs [out.ladder.json]
// The biggest program the current firmware (LDR3) can hold:
//   code 65,535 bytes (u16 codeLen), package <= 66,000 bytes (PB_MAX in main.cpp), 1024 data slots,
//   16 programs (Main + L1..L15), 44 init values (kept low so code can reach the u16 ceiling).
// PRG (Start) steps Level 0..15 (wraps), Stop resets to 0. Level n runs programs L1..Ln via JSR (cumulative).
// The LED blinks the Level number. At Level 15 every rung of the program runs each scan.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { newProject, slotMap, tagSlot, DT_SIZE } from '../editor/js/model.js';
import { compileProject } from '../editor/js/compiler.js';
import { parsePackage, toHex } from '../editor/js/package.js';
import { scan, createRuntime, initTable } from '../editor/js/vm.js';

const here = path.dirname(fileURLToPath(import.meta.url));
import { checkBoard } from '../editor/js/boardcheck.js';
const boards = JSON.parse(fs.readFileSync(path.join(here, '../test/fixtures/boards.json'), 'utf8')).boards.map((d) => checkBoard(d).board);  // test boards: espLadder has none built in
const v3 = boards.find((b) => b.id.endsWith('v3'));
const out = process.argv[2] || path.join(here, '../stress-test-max.ladder.json');
const CODE_MAX = 65535, PKG_MAX = 66000;

let seed = 424242;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };

const p = newProject(v3);
p.name = 'Stress test MAX';
p.scanMs = 20;
const mk = (name, type, extra) => ({ name, type, kind: 'memory', desc: '', pin: null, pull: 'none', invert: false, ...extra });
const bool = (n, d) => ({ ...mk(n, 'BOOL'), desc: d || '' });
const int = (n, d) => ({ ...mk(n, 'INT'), desc: d || '' });
const real = (n) => mk(n, 'REAL');
const timer = (n, preset, d) => ({ ...mk(n, 'TIMER', { preset }), desc: d || '' });
const counter = (n, preset) => mk(n, 'COUNTER', { preset });
const rung = (comment, ...elements) => ({ comment, elements });
const X = (tag) => ({ t: 'XIC', tag }), N = (tag) => ({ t: 'XIO', tag });
const br = (...legs) => ({ t: 'BR', legs });
const E = (t, a, b) => ({ t, a: String(a), b: String(b) });
const M = (t, a, b, dest) => ({ t, a: String(a), b: String(b), dest });
const OTE = (tag) => ({ t: 'OTE', tag }), OTL = (tag) => ({ t: 'OTL', tag }), OTU = (tag) => ({ t: 'OTU', tag });
const JSR = (prog) => ({ t: 'JSR', prog });

const NLEV = 15, NINT = 70, NREAL = 24, NFLIP = 8, NTMR = 24, NCTR = 20;
const tags = p.tags.filter((t) => ['Start', 'Stop', 'Motor'].includes(t.name));
tags.push(bool('Zero', 'Never set; XIO Zero is always true'), int('Level', 'Current load level, PRG steps it'), int('LvlX2'), int('Pulses'), int('Scans'), int('ScansPerSec', 'Scans counted in the last second'),
  timer('Sec', 1000, 'One second tick'), timer('Blink', 250, 'Level blink tick'), bool('Par'), bool('F1'), bool('F2'), bool('PrgOnce', 'ONS memory for the PRG button'));
for (let i = 0; i < NFLIP; i++) tags.push(bool(`A${i}`, 'flips every scan'));
for (let i = 0; i < NINT; i++) tags.push(int(`N${i}`));
for (let i = 0; i < NREAL; i++) tags.push(real(`R${i}`));
for (let i = 0; i < NTMR; i++) tags.push(timer(`T${i}`, 100 + i * 25));
for (let i = 0; i < NCTR; i++) tags.push(counter(`K${i}`, 1000));
const slotsNow = () => { p.tags = tags; return slotMap(p).total; };
const RESERVE = 40;                       // slots kept for the top-off rungs
const pool = Array.from({ length: NFLIP }, (_, i) => `A${i}`);
let nb = 0;
const newBool = (force) => {
  if (!force && slotsNow() >= DT_SIZE - RESERVE) return pool[rnd(pool.length)];
  if (slotsNow() >= DT_SIZE) return pool[rnd(pool.length)];
  const n = `B${nb++}`; tags.push(bool(n)); pool.push(n); return n;
};
// a new coil: OTE on a fresh bool, or OTL on an existing one once the data table budget is used up
const newCoil = () => { const before = nb; const t = newBool(); return nb > before ? OTE(t) : OTL(t); };
const src = () => pool[rnd(pool.length)];
const Ni = () => `N${rnd(NINT)}`, Ri = () => `R${rnd(NREAL)}`;
const cmp = () => ['GRT', 'LES', 'GEQ', 'LEQ', 'NEQ', 'EQU'][rnd(6)];
const mathI = (i, k = 4) => M(['ADD', 'MUL', 'SUB', 'DIV'][i % k], Ni(), (i % 4) === 3 ? 2 : 3, Ni());

const L = {};
const SCALE = +(process.env.SCALE || 0.55);
const rep = (n, f) => Array.from({ length: Math.max(1, Math.round(n * SCALE)) }, (_, i) => f(i));
L.L1_Contacts = [...Array.from({ length: NFLIP }, (_, i) => rung(i === 0 ? 'A0..A7 flip every scan' : '', N(`A${i}`), OTE(`A${i}`))),
  ...rep(200, () => rung('', X(src()), N(src()), br([X(src())], [N(src())], [X(src()), N(src())]), newCoil()))];
L.L2_Compare = rep(200, (i) => rung(i === 0 ? 'Compare pairs of integers' : '', E(cmp(), Ni(), Ni()), X(src()), E(cmp(), Ni(), rnd(50)), newCoil()));
L.L3_IntMath = rep(260, (i) => rung(i === 0 ? 'Integer math (wraps)' : '', N('Zero'), M(['ADD', 'SUB', 'MUL', 'DIV'][i % 4], Ni(), [3, 2, 3, 2][i % 4], Ni())));
L.L4_RealMath = rep(150, (i) => { const k = i % 4; return rung(i === 0 ? 'Floating point math' : '', E('LES', Ri(), 100000), M(['ADD', 'MUL', 'DIV', 'SUB'][k], Ri(), ['1.5', '1.01', '1.5', '0.5'][k], Ri())); });
L.L5_Timers = [];
for (let i = 0; i < NTMR; i++) {
  L.L5_Timers.push(rung(i === 0 ? `${NTMR} repeating timers, ${NCTR} counters` : '', N('Zero'), { t: 'TON', tag: `T${i}` }));
  L.L5_Timers.push(rung('', X(`T${i}.DN`), i < NCTR ? { t: 'CTU', tag: `K${i}` } : OTL(newBool())));
  L.L5_Timers.push(rung('', X(`T${i}.DN`), { t: 'RES', tag: `T${i}` }));
}
L.L6_Mixed = rep(300, (i) => rung(i === 0 ? 'Mixed: contacts, compare, branch, math' : '', X(src()), E('GRT', Ni(), Ni()), br([N(src())], [X(src())], [N(src())]), N(src()), i % 3 === 0 ? newCoil() : M(['ADD', 'SUB', 'MUL'][i % 3], Ni(), 2, Ni())));
L.L7_Heavy = rep(300, (i) => rung(i === 0 ? 'Two compares then math' : '', E('LES', Ni(), 1000000), E('GRT', Ni(), -1000000), mathI(i)));
L.L8_Branchy = rep(250, (i) => rung(i === 0 ? 'Wide branches' : '', br([X(src()), N(src())], [N(src()), X(src())], [X(src())], [N(src()), N(src())]), E(cmp(), Ni(), Ni()), i % 2 === 0 ? newCoil() : M('ADD', Ni(), 1, Ni())));
// L9: other instructions: MOV, CLR, ONS, OTL, OTU, TOF, RTO, CTD, RES, RET
L.L9_Misc = [];
for (let i = 0; i < 10; i++) {
  const nm = (j) => `N${(i * 3 + j) % NINT}`;
  L.L9_Misc.push(rung(i === 0 ? 'MOV, CLR, ONS, OTL, OTU, RET' : '', X(src()), { t: 'MOV', a: nm(0), dest: nm(1) }));
  L.L9_Misc.push(rung('', E('GRT', nm(1), 100000), { t: 'CLR', dest: nm(1) }));
  L.L9_Misc.push(rung('', X(src()), OTL(newBool()), OTU(newBool())));
}
L.L9_Misc.push(rung('Early return when level is exactly 9', E('EQU', 'Level', 9), { t: 'RET' }));
for (let i = 0; i < Math.round(120 * SCALE); i++) L.L9_Misc.push(rung('', X(src()), { t: 'MOV', a: Ni(), dest: Ni() }, i % 2 ? OTL(newBool()) : OTU(newBool())));
L.L9_Misc.push(rung('Off-delay, retentive timer, count down', N('Zero'), { t: 'TOF', tag: 'T20' }), rung('', N('Zero'), { t: 'RTO', tag: 'T21' }), rung('', X('T21.DN'), { t: 'CTD', tag: 'K18' }), rung('', X('K18.DN'), { t: 'RES', tag: 'K18' }), rung('', X('T21.DN'), { t: 'RES', tag: 'T21' }));
// L10: deep branch nesting (8 levels is the limit)
const nest = (d) => d === 0 ? [X(src())] : [br([X(src()), ...nest(d - 1)], [N(src())])];
L.L10_Nested = rep(120, (i) => rung(i === 0 ? 'Branches nested 8 deep' : '', ...nest(8), newCoil()));
L.L11_Compare2 = rep(220, (i) => rung(i === 0 ? 'Compare real values and ints' : '', E(cmp(), Ri(), Ri()), E(cmp(), Ni(), rnd(1000)), X(src()), newCoil()));
L.L12_MixMath = rep(200, (i) => rung(i === 0 ? 'Real and int math with a guard' : '', E('LES', Ri(), 100000), E('GRT', Ni(), -1000000), mathI(i), i % 2 ? M('MUL', Ri(), '1.001', Ri()) : M('ADD', Ri(), '0.25', Ri())));
L.L13_Repeat = [rung('Runs L2, L4, L8 again', N('Zero'), JSR('L2_Compare')), rung('', N('Zero'), JSR('L4_RealMath')), rung('', N('Zero'), JSR('L8_Branchy')), ...rep(150, (i) => rung('', E('LES', Ni(), 1000000), mathI(i)))];
L.L14_Branchy2 = rep(200, (i) => rung(i === 0 ? 'Branches then math' : '', br([X(src())], [N(src()), X(src())], [X(src())]), br([N(src())], [X(src())]), mathI(i)));
L.L15_TopOff = [];   // filled below to land exactly on the ceiling
const names = Object.keys(L);

const main = [
  rung('Scan counter', N('Zero'), M('ADD', 'Scans', 1, 'Scans')),
  rung('One second tick', N('Zero'), N('Sec.DN'), { t: 'TON', tag: 'Sec' }),
  rung('Every second: save the scan count, restart it', X('Sec.DN'), { t: 'MOV', a: 'Scans', dest: 'ScansPerSec' }),
  rung('', X('Sec.DN'), { t: 'CLR', dest: 'Scans' }),
  rung('Press PRG to step the Level up one. Past the last level it goes back to 0.', X('Start'), { t: 'ONS', tag: 'PrgOnce' }, M('ADD', 'Level', 1, 'Level')),
  rung('', E('GRT', 'Level', NLEV), { t: 'CLR', dest: 'Level' }),
  rung('Stop button (ground its pin) goes back to level 0', X('Stop'), { t: 'CLR', dest: 'Level' }),
  rung('LED blinks the Level: Level 3 = three blinks, then a pause (20 ticks of 250 ms)', N('Zero'), N('Blink.DN'), { t: 'TON', tag: 'Blink' }),
  rung('', X('Blink.DN'), M('ADD', 'Pulses', 1, 'Pulses')),
  rung('', E('GEQ', 'Pulses', 2 * NLEV + 4), { t: 'CLR', dest: 'Pulses' }),
  rung('', X('Blink.DN'), N('Par'), OTL('F1')),
  rung('', X('Blink.DN'), X('Par'), OTL('F2')),
  rung('', X('F1'), OTL('Par')), rung('', X('F1'), OTU('F1')), rung('', X('F2'), OTU('Par')), rung('', X('F2'), OTU('F2')),
  rung('', N('Zero'), M('MUL', 'Level', 2, 'LvlX2')),
  rung('LED on during the odd ticks while Pulses < 2 x Level', E('LES', 'Pulses', 'LvlX2'), X('Par'), OTE('Motor')),
];
names.forEach((n, i) => main.push(rung(i === 0 ? 'Each level adds one more program (cumulative)' : '', E('GEQ', 'Level', i + 1), JSR(n))));
main.push(rung('Zero is never set (the compiler wants every tag written once)', X('Zero'), OTU('Zero')));

const build = () => {
  p.tags = tags;
  p.programs = [{ name: 'Main', mode: 'scan', intervalMs: 100, rungs: main }, ...names.map((n) => ({ name: n, mode: 'call', intervalMs: 100, rungs: L[n] }))];
  p.active = 0;
  return compileProject(p, v3);
};

// Top-off: add rungs to L15 until the total code is exactly CODE_MAX.
let r = build();
if (!r.ok) { console.log(r.errors.slice(0, 15).map((e) => e.msg).join('\n')); process.exit(1); }
let code = r.stats.codeBytes;
if (code > CODE_MAX) { console.log('base program is already over the ceiling:', code); process.exit(1); }
const top = L.L15_TopOff;
const nextPad = (rem) => {
  // bytes: 21 = N(Zero)+math ; 8 = XIO+OTL ; 5 = OTL only. Leave a tail the 5/8 rungs can finish exactly.
  if (rem >= 60) return [rung(top.length ? '' : 'Top-off to the 65,535 byte ceiling', N('Zero'), mathI(top.length)), 21];
  if (rem === 0) return null;
  if (rem >= 13 || rem === 5 || rem === 8 || rem === 10) {
    if (rem % 5 === 0 && rem !== 15 + 0 && false) return null;
  }
  return [rung('', N('Zero'), OTL(newBool(true))), 8];
};
let rem = CODE_MAX - code;
while (rem > 0) {
  if (rem >= 60) { const [rg, sz] = nextPad(rem); top.push(rg); rem -= sz; continue; }
  // finish with 5 and 8 byte rungs: choose combination exactly
  let done = false;
  for (let a = 0; a * 5 <= rem && !done; a++) { const b = (rem - a * 5) / 8; if (Number.isInteger(b)) {
    for (let i = 0; i < b; i++) top.push(rung('', N('Zero'), OTL(newBool(true))));
    for (let i = 0; i < a; i++) top.push(rung('', OTL(newBool(true))));
    rem = 0; done = true; } }
  if (!done) { top.push(rung('', N('Zero'), mathI(top.length))); rem -= 21; }
}
// leftover data slots become spare tags so the table is full
while (slotsNow() < DT_SIZE) tags.push(bool(`Spare${tags.length}`, 'unused, fills the data table'));
r = build();
if (!r.ok) { console.log(r.errors.slice(0, 15).map((e) => e.msg).join('\n')); process.exit(1); }
console.log('ok:', r.ok, 'warnings:', r.warnings.length, r.warnings.slice(0, 3).map((w) => w.msg).join(' | '));
console.log('stats', JSON.stringify(r.stats), 'package bytes', r.bytes.length);
if (r.stats.codeBytes > CODE_MAX || r.bytes.length > PKG_MAX) { console.log('OVER THE LIMIT'); process.exit(1); }
fs.writeFileSync(out, JSON.stringify(p, null, 2));
console.log('wrote', out);

// ---- self check: JS VM vs firmware C++ VM at Level 15 ----
const pkg = parsePackage(r.bytes);
const dt = new Int32Array(DT_SIZE); initTable(pkg, dt); const rt = createRuntime(pkg);
const lv = tagSlot(p, 'Level');
dt[lv] = NLEV;
for (let i = 0; i < 400; i++) scan(pkg, dt, rt, 20);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'max-'));
fs.writeFileSync(path.join(tmp, 'p.hex'), toHex(r.bytes));
fs.writeFileSync(path.join(tmp, 'p.vec'), `400 20 ${lv}=${NLEV}\n`);
const exe = path.join(tmp, 'vm_host');
const b = spawnSync('g++', ['-O2', '-o', exe, path.join(here, '../test/vm_host.cpp'), path.join(here, '../firmware/src/ladder_vm.cpp')], { encoding: 'utf8' });
if (b.status !== 0) { console.log('g++ failed, C++ cross-check skipped:', b.stderr.slice(0, 300)); process.exit(0); }
const run = spawnSync(exe, [path.join(tmp, 'p.hex'), path.join(tmp, 'p.vec')], { encoding: 'utf8' });
const cpp = run.stdout.trim().split(/\s+/).map(Number);
if (/PARSE_ERR/.test(run.stdout)) { console.log('FIRMWARE PARSE REJECTED:', run.stdout.trim()); process.exit(1); }
let bad = 0; for (let i = 0; i < cpp.length; i++) if (cpp[i] !== dt[i]) bad++;
console.log(`C++ parse OK, ${cpp.length} slots compared after 400 scans at Level ${NLEV}: ${bad} differences`);
if (bad) process.exit(1);
