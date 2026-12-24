// Builds the stress test project: node tools/make_stress.mjs [out.ladder.json]
// Main steps a Level tag 0..6 every few seconds (hold PRG to pause). Each level adds one more
// call-only program (JSR), so the scan time you read at each level is cumulative.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { newProject } from '../editor/js/model.js';
import { compileProject } from '../editor/js/compiler.js';

const here = path.dirname(fileURLToPath(import.meta.url));
import { checkBoard } from '../editor/js/boardcheck.js';
const boards = JSON.parse(fs.readFileSync(path.join(here, '../test/fixtures/boards.json'), 'utf8')).boards.map((d) => checkBoard(d).board);  // test boards: espLadder has none built in
const v3 = boards.find((b) => b.id.endsWith('v3'));
const out = process.argv[2] || path.join(here, '../stress-test.ladder.json');

const p = newProject(v3);
p.name = 'Stress test';
p.scanMs = 20;
const bool = (name, desc) => ({ name, type: 'BOOL', kind: 'memory', desc: desc || '', pin: null, pull: 'none', invert: false });
const int = (name, init, desc) => ({ name, type: 'INT', kind: 'memory', desc: desc || '', pin: null, pull: 'none', invert: false, init });
const timer = (name, preset, desc) => ({ name, type: 'TIMER', kind: 'memory', desc: desc || '', pin: null, pull: 'none', invert: false, preset });
const counter = (name, preset, desc) => ({ name, type: 'COUNTER', kind: 'memory', desc: desc || '', pin: null, pull: 'none', invert: false, preset });
const rung = (comment, ...elements) => ({ comment, elements });
const X = (tag) => ({ t: 'XIC', tag }), N = (tag) => ({ t: 'XIO', tag });
const br = (...legs) => ({ t: 'BR', legs });
const E = (t, a, b) => ({ t, a: String(a), b: String(b) });
const M = (t, a, b, dest) => ({ t, a: String(a), b: String(b), dest });
const A = (n) => `A${n}`, B = (n) => `B${n}`, C = (n) => `C${n}`, Nn = (n) => `N${n}`;

const keep = p.tags.filter((t) => ['Start', 'Stop', 'Motor'].includes(t.name));
const tags = [...keep];
tags.push(bool('Zero', 'Never set; XIO Zero is always true'), int('Level', 0, 'Current load level 0..6'), int('Scans', 0), int('ScansPerSec', 0, 'Scans counted in the last second'),
  timer('Sec', 1000, 'One second tick'), timer('Step', 8000, 'Time at each level'), bool('Phase', 'Heartbeat state'), bool('Flag1'), bool('Flag2'));
for (let i = 0; i < 40; i++) tags.push(bool(A(i)));
for (let i = 0; i < 80; i++) tags.push(bool(B(i)));
for (let i = 0; i < 120; i++) tags.push(bool(C(i)));
for (let i = 0; i < 24; i++) tags.push(int(Nn(i), i + 2));
for (let i = 0; i < 20; i++) tags.push(timer(`T${i}`, 100 + i * 25));
for (let i = 0; i < 20; i++) tags.push(counter(`K${i}`, 1000));
p.tags = tags;

// L1 contacts: 120 rungs of contacts, a branch and a coil. A0..A5 flip every scan so values change.
const l1 = [];
for (let i = 0; i < 6; i++) l1.push(rung(i === 0 ? 'A0..A5 flip every scan' : '', N(A(i)), { t: 'OTE', tag: A(i) }));
for (let i = 6; i < 40; i++) l1.push(rung('', X(A(i - 1)), { t: 'OTE', tag: A(i) }));
for (let i = 0; i < 80; i++) l1.push(rung('', X(A(i % 40)), N(A((i + 3) % 40)), br([X(A((i + 7) % 40))], [N(A((i + 13) % 40))]), { t: 'OTE', tag: B(i) }));
// L2 compares: 120 rungs, two compares and a coil
const l2 = [];
for (let i = 0; i < 120; i++) l2.push(rung(i === 0 ? 'Compare pairs of integers' : '', E(['GRT', 'LES', 'GEQ', 'LEQ', 'NEQ', 'EQU'][i % 6], Nn(i % 24), Nn((i * 5 + 1) % 24)), X(A(i % 40)), { t: 'OTE', tag: C(i) }));
// L3 math: 120 rungs, integer add, subtract, multiply, divide (constant divisors only)
const l3 = [];
for (let i = 0; i < 120; i++) {
  const k = i % 4, a = Nn(i % 24), d = Nn((i + 5) % 24);
  l3.push(rung(i === 0 ? 'Integer math (values wrap, that is fine)' : '', N('Zero'), k === 0 ? M('ADD', a, 3, d) : k === 1 ? M('SUB', a, 2, d) : k === 2 ? M('MUL', a, 3, d) : M('DIV', a, 2, d)));
}
// L4 timers and counters: 20 timers, 20 counters that count the timers' finishes, auto reset
const l4 = [];
for (let i = 0; i < 20; i++) {
  l4.push(rung(i === 0 ? '20 repeating timers, 20 counters' : '', N('Zero'), { t: 'TON', tag: `T${i}` }));
  l4.push(rung('', X(`T${i}.DN`), { t: 'CTU', tag: `K${i}` }));
  l4.push(rung('', X(`T${i}.DN`), { t: 'RES', tag: `T${i}` }));
}
// L5 mixed: 200 rungs with 7 or 8 elements each
const l5 = [];
for (let i = 0; i < 200; i++) l5.push(rung(i === 0 ? 'Mixed: contacts, compare, branch, math' : '', X(A(i % 40)), E('GRT', Nn(i % 24), Nn((i + 9) % 24)), br([N(A((i + 2) % 40))], [X(C(i % 120))], [N(B((i * 3) % 80))]), N(B(i % 80)), M(['ADD', 'SUB', 'MUL'][i % 3], Nn((i + 1) % 24), 2, Nn((i + 11) % 24))));
// L6 heavy: calls L1 and L3 a second time plus 200 more rungs of math
const l6 = [rung('Runs L1 and L3 again', N('Zero'), { t: 'JSR', prog: 'L1_Contacts' }), rung('', N('Zero'), { t: 'JSR', prog: 'L3_Math' })];
for (let i = 0; i < 200; i++) l6.push(rung('', E('LES', Nn(i % 24), 1000000), M(['ADD', 'MUL', 'SUB', 'DIV'][i % 4], Nn((i + 3) % 24), i % 4 === 3 ? 2 : 3, Nn((i + 7) % 24))));

const levels = [['L1_Contacts', l1], ['L2_Compare', l2], ['L3_Math', l3], ['L4_Timers', l4], ['L5_Mixed', l5], ['L6_Heavy', l6]];

const main = [
  rung('Scan counter. Heartbeat on the LED. Read the scan time on the OLED or in Online mode.', N('Zero'), M('ADD', 'Scans', 1, 'Scans')),
  rung('One second tick', N('Zero'), N('Sec.DN'), { t: 'TON', tag: 'Sec' }),
  rung('Every second: save the scan count, restart it', X('Sec.DN'), { t: 'MOV', a: 'Scans', dest: 'ScansPerSec' }),
  rung('', X('Sec.DN'), { t: 'CLR', dest: 'Scans' }),
  rung('Heartbeat: Phase flips each second (LED follows)', X('Sec.DN'), N('Phase'), { t: 'OTL', tag: 'Flag1' }),
  rung('', X('Sec.DN'), X('Phase'), { t: 'OTL', tag: 'Flag2' }),
  rung('', X('Flag1'), { t: 'OTL', tag: 'Phase' }),
  rung('', X('Flag1'), { t: 'OTU', tag: 'Flag1' }),
  rung('', X('Flag2'), { t: 'OTU', tag: 'Phase' }),
  rung('', X('Flag2'), { t: 'OTU', tag: 'Flag2' }),
  rung('LED follows Phase', X('Phase'), { t: 'OTE', tag: 'Motor' }),
  rung('Step the Level every 8 s. Hold PRG to pause (the 8 s restarts when you let go).', N('Start'), N('Step.DN'), { t: 'TON', tag: 'Step' }),
  rung('', X('Step.DN'), M('ADD', 'Level', 1, 'Level')),
  rung('', X('Step.DN'), { t: 'RES', tag: 'Step' }),
  rung('Past level 6 go back to 0', E('GRT', 'Level', 6), { t: 'CLR', dest: 'Level' }),
];
levels.forEach(([name], i) => main.push(rung(i === 0 ? 'Each level adds one more program (cumulative)' : '', E('GEQ', 'Level', i + 1), { t: 'JSR', prog: name })));
main.push(rung('Zero is never set (the compiler wants every tag written once)', X('Zero'), { t: 'OTU', tag: 'Zero' }));

p.programs = [{ name: 'Main', mode: 'scan', intervalMs: 100, rungs: main }, ...levels.map(([name, rungs]) => ({ name, mode: 'call', intervalMs: 100, rungs }))];
p.active = 0;

const r = compileProject(p, v3);
console.log('ok:', r.ok, 'warnings:', r.warnings.map((w) => w.msg).join(' | ') || 'none');
if (!r.ok) { console.log(r.errors.slice(0, 15).map((e) => e.msg).join('\n')); process.exit(1); }
console.log('stats', JSON.stringify(r.stats));
fs.writeFileSync(out, JSON.stringify(p, null, 2));
console.log('wrote', out);
