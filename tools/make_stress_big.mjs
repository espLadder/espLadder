// Builds the BIG stress test: node tools/make_stress_big.mjs [out.ladder.json]
// Press PRG to step the Level 0..9 (Stop resets to 0). Each level adds one more call-only program (JSR),
// so the scan time at each level is cumulative. The LED blinks the Level number (Level 3 = three blinks, then a pause).
// About 1500 rungs, ~50 KB of code, ~950 data slots: roughly twice the first stress test. The package limit is 64 KB of code and 1024 slots; the board needs spare RAM to receive it (watch Free heap in Properties).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { newProject } from '../editor/js/model.js';
import { compileProject } from '../editor/js/compiler.js';

const here = path.dirname(fileURLToPath(import.meta.url));
import { checkBoard } from '../editor/js/boardcheck.js';
const boards = JSON.parse(fs.readFileSync(path.join(here, '../test/fixtures/boards.json'), 'utf8')).boards.map((d) => checkBoard(d).board);  // test boards: espLadder has none built in
const v3 = boards.find((b) => b.id.endsWith('v3'));
const out = process.argv[2] || path.join(here, '../stress-test-big.ladder.json');

let seed = 12345;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };

const p = newProject(v3);
p.name = 'Stress test BIG';
p.scanMs = 20;
const mk = (name, type, extra) => ({ name, type, kind: 'memory', desc: '', pin: null, pull: 'none', invert: false, ...extra });
const bool = (n, d) => ({ ...mk(n, 'BOOL'), desc: d || '' });
const int = (n, init, d) => ({ ...mk(n, 'INT', { init }), desc: d || '' });
const real = (n, init) => mk(n, 'REAL', { init });
const timer = (n, preset, d) => ({ ...mk(n, 'TIMER', { preset }), desc: d || '' });
const counter = (n, preset) => mk(n, 'COUNTER', { preset });
const rung = (comment, ...elements) => ({ comment, elements });
const X = (tag) => ({ t: 'XIC', tag }), N = (tag) => ({ t: 'XIO', tag });
const br = (...legs) => ({ t: 'BR', legs });
const E = (t, a, b) => ({ t, a: String(a), b: String(b) });
const M = (t, a, b, dest) => ({ t, a: String(a), b: String(b), dest });
const OTE = (tag) => ({ t: 'OTE', tag });

const NLEV = 9, NINT = 60, NREAL = 24, NFLIP = 8, NTMR = 30;
const tags = p.tags.filter((t) => ['Start', 'Stop', 'Motor'].includes(t.name));
tags.push(bool('Zero', 'Never set; XIO Zero is always true'), int('Level', 0, 'Current load level, PRG steps it'), int('LvlX2', 0), int('Pulses', 0), int('Scans', 0), int('ScansPerSec', 0, 'Scans counted in the last second'),
  timer('Sec', 1000, 'One second tick'), timer('Blink', 250, 'Level blink tick'), bool('Par'), bool('F1'), bool('F2'), bool('PrgOnce', 'ONS memory for the PRG button'));
for (let i = 0; i < NFLIP; i++) tags.push(bool(`A${i}`, 'flips every scan'));
for (let i = 0; i < NINT; i++) tags.push(int(`N${i}`, i + 2));
for (let i = 0; i < NREAL; i++) tags.push(real(`R${i}`, (i + 1) * 1.5));
for (let i = 0; i < NTMR; i++) tags.push(timer(`T${i}`, 100 + i * 25));
for (let i = 0; i < NTMR; i++) tags.push(counter(`K${i}`, 1000));
const pool = Array.from({ length: NFLIP }, (_, i) => `A${i}`);   // bool tags that can be read
const newBool = () => { const n = `B${tags.length}`; tags.push(bool(n)); pool.push(n); return n; };
const src = () => pool[rnd(pool.length)];
const Ni = () => `N${rnd(NINT)}`, Ri = () => `R${rnd(NREAL)}`;
const cmp = () => ['GRT', 'LES', 'GEQ', 'LEQ', 'NEQ', 'EQU'][rnd(6)];

const L = {};
// L1 contacts: 160 new bools from contact chains and 3-leg branches
L.L1_Contacts = [];
for (let i = 0; i < NFLIP; i++) L.L1_Contacts.push(rung(i === 0 ? 'A0..A7 flip every scan' : '', N(`A${i}`), OTE(`A${i}`)));
for (let i = 0; i < 160; i++) L.L1_Contacts.push(rung('', X(src()), N(src()), br([X(src())], [N(src())], [X(src()), N(src())]), OTE(newBool())));
// L2 compares: 160 new bools
L.L2_Compare = [];
for (let i = 0; i < 160; i++) L.L2_Compare.push(rung(i === 0 ? 'Compare pairs of integers' : '', E(cmp(), Ni(), Ni()), X(src()), E(cmp(), Ni(), rnd(50)), OTE(newBool())));
// L3 integer math: 240 rungs (constant divisors only)
L.L3_IntMath = [];
for (let i = 0; i < 200; i++) { const k = i % 4; L.L3_IntMath.push(rung(i === 0 ? 'Integer math (values wrap, that is fine)' : '', N('Zero'), k === 0 ? M('ADD', Ni(), 3, Ni()) : k === 1 ? M('SUB', Ni(), 2, Ni()) : k === 2 ? M('MUL', Ni(), 3, Ni()) : M('DIV', Ni(), 2, Ni()))); }
// L4 real math: 160 rungs of float add, multiply, divide with float constants (kept bounded)
L.L4_RealMath = [];
for (let i = 0; i < 120; i++) { const k = i % 4; L.L4_RealMath.push(rung(i === 0 ? 'Floating point math' : '', E('LES', Ri(), 100000), k === 0 ? M('ADD', Ri(), '1.5', Ri()) : k === 1 ? M('MUL', Ri(), '1.01', Ri()) : k === 2 ? M('DIV', Ri(), '1.5', Ri()) : M('SUB', Ri(), '0.5', Ri()))); }
// L5 timers and counters: 30 repeating timers, each with a counter and a reset
L.L5_Timers = [];
for (let i = 0; i < NTMR; i++) {
  L.L5_Timers.push(rung(i === 0 ? '30 repeating timers, 30 counters' : '', N('Zero'), { t: 'TON', tag: `T${i}` }));
  L.L5_Timers.push(rung('', X(`T${i}.DN`), { t: 'CTU', tag: `K${i}` }));
  L.L5_Timers.push(rung('', X(`T${i}.DN`), { t: 'RES', tag: `T${i}` }));
}
// L6 mixed: 300 rungs, 100 of them make a new bool, the rest do integer math
L.L6_Mixed = [];
for (let i = 0; i < 240; i++) {
  const body = [X(src()), E('GRT', Ni(), Ni()), br([N(src())], [X(src())], [N(src())]), N(src())];
  L.L6_Mixed.push(rung(i === 0 ? 'Mixed: contacts, compare, branch, math' : '', ...body, i % 3 === 0 ? OTE(newBool()) : M(['ADD', 'SUB', 'MUL'][i % 3], Ni(), 2, Ni())));
}
// L7 heavy math: 300 rungs, two compares then math
L.L7_Heavy = [];
for (let i = 0; i < 240; i++) L.L7_Heavy.push(rung(i === 0 ? 'Two compares then math' : '', E('LES', Ni(), 1000000), E('GRT', Ni(), -1000000), M(['ADD', 'MUL', 'SUB', 'DIV'][i % 4], Ni(), i % 4 === 3 ? 2 : 3, Ni())));
// L8 branchy: 240 rungs with four leg branches, 100 make a new bool
L.L8_Branchy = [];
for (let i = 0; i < 200; i++) L.L8_Branchy.push(rung(i === 0 ? 'Wide branches' : '', br([X(src()), N(src())], [N(src()), X(src())], [X(src())], [N(src()), N(src())]), E(cmp(), Ni(), Ni()), i % 2 === 0 && i < 160 ? OTE(newBool()) : M('ADD', Ni(), 1, Ni())));
// L9 repeat: calls L1, L3 and L6 a second time, then 160 more rungs of math
L.L9_Repeat = [rung('Runs L1, L3 and L6 again', N('Zero'), { t: 'JSR', prog: 'L1_Contacts' }), rung('', N('Zero'), { t: 'JSR', prog: 'L3_IntMath' }), rung('', N('Zero'), { t: 'JSR', prog: 'L6_Mixed' })];
for (let i = 0; i < 120; i++) L.L9_Repeat.push(rung('', E('LES', Ni(), 1000000), M(['ADD', 'MUL', 'SUB', 'DIV'][i % 4], Ni(), i % 4 === 3 ? 2 : 3, Ni())));
const names = Object.keys(L);

const main = [
  rung('Scan counter', N('Zero'), M('ADD', 'Scans', 1, 'Scans')),
  rung('One second tick', N('Zero'), N('Sec.DN'), { t: 'TON', tag: 'Sec' }),
  rung('Every second: save the scan count, restart it', X('Sec.DN'), { t: 'MOV', a: 'Scans', dest: 'ScansPerSec' }),
  rung('', X('Sec.DN'), { t: 'CLR', dest: 'Scans' }),
  rung('Press PRG to step the Level up one. Past the last level it goes back to 0.', X('Start'), { t: 'ONS', tag: 'PrgOnce' }, M('ADD', 'Level', 1, 'Level')),
  rung('', E('GRT', 'Level', NLEV), { t: 'CLR', dest: 'Level' }),
  rung('Stop button (ground its pin) goes back to level 0', X('Stop'), { t: 'CLR', dest: 'Level' }),
  rung('LED blinks the Level: Level 3 = three blinks, then a pause (16 ticks of 250 ms)', N('Zero'), N('Blink.DN'), { t: 'TON', tag: 'Blink' }),
  rung('', X('Blink.DN'), M('ADD', 'Pulses', 1, 'Pulses')),
  rung('', E('GEQ', 'Pulses', 16), { t: 'CLR', dest: 'Pulses' }),
  rung('', X('Blink.DN'), N('Par'), { t: 'OTL', tag: 'F1' }),
  rung('', X('Blink.DN'), X('Par'), { t: 'OTL', tag: 'F2' }),
  rung('', X('F1'), { t: 'OTL', tag: 'Par' }),
  rung('', X('F1'), { t: 'OTU', tag: 'F1' }),
  rung('', X('F2'), { t: 'OTU', tag: 'Par' }),
  rung('', X('F2'), { t: 'OTU', tag: 'F2' }),
  rung('', N('Zero'), M('MUL', 'Level', 2, 'LvlX2')),
  rung('LED on during the odd ticks while Pulses < 2 x Level', E('LES', 'Pulses', 'LvlX2'), X('Par'), OTE('Motor')),
];
names.forEach((n, i) => main.push(rung(i === 0 ? 'Each level adds one more program (cumulative)' : '', E('GEQ', 'Level', i + 1), { t: 'JSR', prog: n })));
main.push(rung('Zero is never set (the compiler wants every tag written once)', X('Zero'), { t: 'OTU', tag: 'Zero' }));

p.tags = tags;
p.programs = [{ name: 'Main', mode: 'scan', intervalMs: 100, rungs: main }, ...names.map((n) => ({ name: n, mode: 'call', intervalMs: 100, rungs: L[n] }))];
p.active = 0;

const r = compileProject(p, v3);
console.log('ok:', r.ok, 'warnings:', r.warnings.map((w) => w.msg).join(' | ') || 'none');
if (!r.ok) { console.log(r.errors.slice(0, 15).map((e) => e.msg).join('\n')); process.exit(1); }
console.log('stats', JSON.stringify(r.stats), 'package bytes', r.bytes.length);
fs.writeFileSync(out, JSON.stringify(p, null, 2));
console.log('wrote', out);
