// Run with: node test/run.js
// Tests the compiler and JS VM, then cross-checks the firmware C++ VM (needs g++).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { newProject, emptyProject, tagSlot, DT_SIZE, adopt, flattenBranches, slotMap, slotUsage, slotLayout, presetValues, presetChanges, ownOnsTags, bumplessOver, compactSlots, newTag, parseRef, kindsFor, tpTagNames, TIMERS, TP_FW } from '../editor/js/model.js';
import { espotaSend } from '../helper/espota.js';
import { startMockOta } from './mock_arduinoota.js';
import { checkBoard, boardHeader, boardIni, boardSource } from '../editor/js/boardcheck.js';
import { compileProject } from '../editor/js/compiler.js';
import { buildPackage, parsePackage, toHex, crc32 } from '../editor/js/package.js';
import { scan, createRuntime, initTable } from '../editor/js/vm.js';

import { buildMqttMap, validTopic, strayBraces, expandWords, topicFull, mqttConnStatus } from '../editor/js/mqtt.js';
import { embedHeader, EMPTY_EMBED_HEADER } from '../editor/js/exportcpp.js';
import { checkNet, netText, addrText, wifiText } from '../editor/js/netcfg.js';
const here = path.dirname(fileURLToPath(import.meta.url));
// espLadder has no built in boards; these test boards stand in for real ones (checked like a pasted definition)
const boards = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/boards.json'), 'utf8')).boards.map((d) => checkBoard(d).board);
let fails = 0, passes = 0;
const ok = (c, msg) => { if (c) passes++; else { fails++; console.log('FAIL', msg); } };

const v3 = boards.find((b) => b.id.endsWith('v3'));
const v2 = boards.find((b) => b.id.endsWith('v2'));

// 1. Sample project compiles for both boards
for (const b of [v3, v2]) {
  const r = compileProject(newProject(b), b);
  ok(r.ok, `sample compiles for ${b.id}: ${JSON.stringify(r.errors)}`);
}

// 2. Seal-in behaviour on the JS VM
const mk = (p) => { const r = compileProject(p, v3); if (!r.ok) throw new Error(JSON.stringify(r.errors)); const pkg = parsePackage(r.bytes); const dt = new Int32Array(DT_SIZE); initTable(pkg, dt); const rt = createRuntime(pkg); return { pkg, dt, rt, run: (ms = 10) => scan(pkg, dt, rt, ms), S: (n) => tagSlot(p, n) }; };
{
  const p = newProject(v3);
  const { pkg, dt, run, S } = mk(p);
  run(); ok(!dt[S('Motor')], 'motor off at start');
  dt[S('Start')] = 1; run(); ok(dt[S('Motor')] === 1, 'start turns motor on');
  dt[S('Start')] = 0; run(); ok(dt[S('Motor')] === 1, 'motor seals in');
  dt[S('Stop')] = 1; run(); ok(dt[S('Motor')] === 0, 'stop drops motor');
  dt[S('Stop')] = 0; run(); ok(dt[S('Motor')] === 0, 'stays off');
  ok(pkg.inputs.length === 2 && pkg.outputs.length === 1, 'io map has 2 inputs and 1 output');
  ok(pkg.inputs[0].bit === S('Start') && pkg.inputs[0].invert === 1 && pkg.inputs[0].mode === 1, 'Start maps to slot with pullup and invert');
}

// 2a. A one shot gets its own tag when it is placed or pasted
{
  const p = newProject(v3), a = { t: 'ONS', tag: '' }, b = { t: 'ONS', tag: '' };
  p.programs[0].rungs = [{ comment: '', elements: [a, { t: 'BR', legs: [[b], []] }] }];
  ok(ownOnsTags(p, p.programs[0].rungs[0].elements).join() === 'Ons1,Ons2' && a.tag === 'Ons1' && b.tag === 'Ons2', 'ONS: each one placed gets its own tag, also in a branch');
  ok(p.tags.filter((t) => /^Ons/.test(t.name)).every((t) => t.kind === 'memory' && t.type === 'BOOL'), 'ONS: the tag is a BOOL memory tag');
  const copy = { t: 'ONS', tag: 'Ons1' }; p.programs[0].rungs.push({ comment: '', elements: [copy] }); ownOnsTags(p, [copy]);
  ok(copy.tag === 'Ons3' && a.tag === 'Ons1', 'ONS: a pasted copy gets a new tag, the first one keeps its own');
  p.programs[0].rungs[0].elements.shift(); const back = { t: 'ONS', tag: 'Ons1' }; p.programs[0].rungs.push({ comment: '', elements: [back] });
  ok(!ownOnsTags(p, [back]).length && back.tag === 'Ons1', 'ONS: cut and paste keeps the tag');
}

// 2b. New instructions on the JS VM
{
  const p = newProject(v3);
  p.tags = [
    { name: 'En', type: 'BOOL', kind: 'memory' }, { name: 'Pulse', type: 'BOOL', kind: 'memory' }, { name: 'Rst', type: 'BOOL', kind: 'memory' },
    { name: 'T1', type: 'TIMER', kind: 'memory', preset: 100 }, { name: 'T2', type: 'TIMER', kind: 'memory', preset: 50 }, { name: 'T3', type: 'TIMER', kind: 'memory', preset: 100 },
    { name: 'C1', type: 'COUNTER', kind: 'memory', preset: 3 }, { name: 'C2', type: 'COUNTER', kind: 'memory', preset: 0 },
    { name: 'A', type: 'INT', kind: 'memory', init: 7 }, { name: 'B', type: 'INT', kind: 'memory', init: 0 }, { name: 'R', type: 'REAL', kind: 'memory', init: 1.5 },
    { name: 'Big', type: 'BOOL', kind: 'memory' }, { name: 'One', type: 'BOOL', kind: 'memory' }, { name: 'Sub', type: 'BOOL', kind: 'memory' }, { name: 'Gt', type: 'BOOL', kind: 'memory' },
  ];
  const rung = (...elements) => ({ comment: '', elements });
  p.programs = [
    { name: 'Main', mode: 'scan', intervalMs: 100, rungs: [
      rung({ t: 'XIC', tag: 'En' }, { t: 'TON', tag: 'T1' }),
      rung({ t: 'XIC', tag: 'En' }, { t: 'TOF', tag: 'T2' }),
      rung({ t: 'XIC', tag: 'En' }, { t: 'RTO', tag: 'T3' }),
      rung({ t: 'XIC', tag: 'Pulse' }, { t: 'CTU', tag: 'C1' }),
      rung({ t: 'XIC', tag: 'Pulse' }, { t: 'CTD', tag: 'C2' }),
      rung({ t: 'XIC', tag: 'Rst' }, { t: 'RES', tag: 'C1' }),
      rung({ t: 'XIC', tag: 'Rst' }, { t: 'RES', tag: 'T3' }),
      rung({ t: 'GRT', a: 'A', b: '5' }, { t: 'OTE', tag: 'Big' }),
      rung({ t: 'XIC', tag: 'En' }, { t: 'ONS', tag: 'One' }, { t: 'ADD', a: 'B', b: '1', dest: 'B' }),
      rung({ t: 'XIC', tag: 'En' }, { t: 'JSR', prog: 'Helper' }),
      rung({ t: 'XIC', tag: 'En' }, { t: 'MUL', a: 'R', b: '2', dest: 'R' }),
    ] },
    { name: 'Helper', mode: 'call', intervalMs: 100, rungs: [
      rung({ t: 'XIC', tag: 'En' }, { t: 'OTE', tag: 'Sub' }),
      rung({ t: 'XIC', tag: 'En' }, { t: 'RET' }),
      rung({ t: 'MOV', a: '99', dest: 'A' }),
    ] },
  ];
  p.active = 0;
  const { dt, run, S } = mk(p);
  const T1 = (m) => dt[S('T1') + { PRE: 0, ACC: 1, EN: 2, TT: 3, DN: 4 }[m]];
  const T2 = (m) => dt[S('T2') + { PRE: 0, ACC: 1, EN: 2, TT: 3, DN: 4 }[m]];
  const T3 = (m) => dt[S('T3') + { PRE: 0, ACC: 1, EN: 2, TT: 3, DN: 4 }[m]];
  const C1 = (m) => dt[S('C1') + { PRE: 0, ACC: 1, CU: 2, CD: 3, DN: 4, OV: 5, UN: 6 }[m]];
  const fv = new Float32Array(dt.buffer);
  ok(T1('PRE') === 100 && dt[S('A')] === 7 && fv[S('R')] === 1.5, 'init values applied');
  run(); ok(dt[S('Big')] === 1, 'GRT 7 > 5');
  dt[S('En')] = 1;
  run(40); ok(T1('ACC') === 40 && T1('TT') === 1 && T1('DN') === 0 && T1('EN') === 1, 'TON timing');
  run(40); run(40); ok(T1('DN') === 1 && T1('ACC') === 100 && T1('TT') === 0, 'TON done and clamped');
  ok(T2('DN') === 1 && T2('TT') === 0, 'TOF done while enabled');
  ok(T3('ACC') === 100 && T3('DN') === 1, 'RTO done');
  dt[S('En')] = 0;
  run(20); ok(T1('DN') === 0 && T1('ACC') === 0, 'TON resets when disabled');
  ok(T2('DN') === 1 && T2('TT') === 1 && T2('ACC') === 20, 'TOF times off');
  run(40); ok(T2('DN') === 0 && T2('TT') === 0, 'TOF done after delay');
  ok(T3('ACC') === 100 && T3('DN') === 1, 'RTO retains when disabled');
  dt[S('Rst')] = 1; run(); dt[S('Rst')] = 0;
  ok(T3('ACC') === 0 && T3('DN') === 0, 'RES clears RTO');
  for (let i = 0; i < 3; i++) { dt[S('Pulse')] = 1; run(); dt[S('Pulse')] = 0; run(); }
  ok(C1('ACC') === 3 && C1('DN') === 1, 'CTU counts rising edges to preset');
  dt[S('Pulse')] = 1; run(); run(); ok(C1('ACC') === 4, 'CTU needs a new edge');
  dt[S('Rst')] = 1; run(); dt[S('Rst')] = 0;
  ok(C1('ACC') === 0 && C1('DN') === 0, 'RES clears counter');
  ok(dt[S('C2') + 1] <= -3, 'CTD counts down');
  // ONS, JSR, RET, REAL math
  const b0 = dt[S('B')];
  dt[S('En')] = 1; run(); run(); run();
  ok(dt[S('B')] === b0 + 1, 'ONS runs once');
  {
    const { flowRung } = await import('../editor/js/flow.js');
    const r = p.programs[0].rungs[8], f = () => flowRung(p, r, 8, dt).map;
    let m = f();
    ok(m.get('r8.1').in === true && m.get('r8.1').out === false && m.get('r8.2').in === false, 'ONS on screen: after its one scan the rest of the rung is dark, though the rung stays on');
    dt[S('En')] = 0; run(); dt[S('En')] = 1; m = f();
    ok(m.get('r8.1').out === true, 'ONS on screen: lit when it is about to fire'); dt[S('En')] = 0; run(); dt[S('En')] = 1; run();
  }
  ok(dt[S('Sub')] === 1, 'JSR runs the program');
  ok(dt[S('A')] === 7, 'RET stops the called program');
  ok(Math.abs(fv[S('R')] - 1.5 * 8) < 1e-5 || fv[S('R')] > 1.5, 'REAL multiply runs');
}

// 2c. TP, the pulse timer: .TT is the pulse, it lasts exactly the preset, a new edge needs the rung to go false first
{
  const p = newProject(v3);
  p.tags = [
    { name: 'En', type: 'BOOL', kind: 'memory' }, { name: 'Rst', type: 'BOOL', kind: 'memory' },
    { name: 'P', type: 'TIMER', kind: 'memory', preset: 200 }, { name: 'Z', type: 'TIMER', kind: 'memory', preset: 0 },
  ];
  const rung = (...elements) => ({ comment: '', elements });
  p.programs = [{ name: 'Main', mode: 'scan', intervalMs: 10, rungs: [
    rung({ t: 'XIC', tag: 'En' }, { t: 'TP', tag: 'P' }),
    rung({ t: 'XIC', tag: 'Rst' }, { t: 'RES', tag: 'P' }),
    rung({ t: 'XIC', tag: 'En' }, { t: 'TP', tag: 'Z' }),
  ] }];
  p.active = 0;
  const { dt, run, S } = mk(p);
  const M = { PRE: 0, ACC: 1, EN: 2, TT: 3, DN: 4 };
  const P = (m) => dt[S('P') + M[m]], Z = (m) => dt[S('Z') + M[m]];
  const on = () => P('TT');
  // counts the scans .TT is on, scan by scan, with En held to the given values
  const pulseScans = (n, en) => { let c = 0; for (let i = 0; i < n; i++) { dt[S('En')] = en(i); run(10); c += on(); } return c; };
  run(); ok(!on() && P('DN') === 0 && P('ACC') === 0 && P('EN') === 0, 'TP idle at start');
  // held rung: 200 ms at a 10 ms scan is 20 scans, then .DN, and no new pulse while it stays true
  ok(pulseScans(60, () => 1) === 20, 'TP held rung pulses for exactly the preset (20 scans)');
  ok(!on() && P('DN') === 1 && P('ACC') === 200 && P('EN') === 1, 'TP held: .DN on, .ACC stays at the preset, .TT off');
  // rung drops: back to idle, .ACC 0, .DN 0
  dt[S('En')] = 0; run(10); ok(!on() && P('DN') === 0 && P('ACC') === 0 && P('EN') === 0, 'TP rung false after the pulse resets .ACC and .DN');
  // short press: the pulse still lasts the whole preset
  ok(pulseScans(40, (i) => (i < 2 ? 1 : 0)) === 20, 'TP short press still pulses for the whole preset');
  ok(P('DN') === 0 && P('ACC') === 0, 'TP short press: nothing left after the pulse');
  // .ACC counts up during the pulse
  dt[S('En')] = 1; run(10); ok(on() && P('ACC') === 10, 'TP .ACC starts counting on the first scan');
  run(10); ok(P('ACC') === 20, 'TP .ACC counts up');
  // a new edge during the pulse is ignored, the pulse is not stretched or restarted
  dt[S('En')] = 0; run(10); dt[S('En')] = 1; run(10);
  ok(on() && P('ACC') === 40, 'TP edge during the pulse does not restart it');
  let more = 0; for (let i = 0; i < 40; i++) { run(10); more += on(); }
  ok(more === 16 && !on(), 'TP edge during the pulse is ignored: the pulse ends on time (20 scans in all)');
  ok(P('DN') === 1, 'TP rung true again at the end: .DN on, and no second pulse');
  // the rung dropped and rose again after the pulse over: a new pulse
  dt[S('En')] = 0; run(10); dt[S('En')] = 1; run(10); ok(on(), 'TP a new edge after the pulse starts a new one');
  // RES during the pulse with the rung held: the pulse ends and does not start again
  dt[S('Rst')] = 1; run(10); dt[S('Rst')] = 0;
  ok(!on() && P('DN') === 0 && P('ACC') === 0, 'TP RES ends the pulse');
  run(10); run(10); ok(!on(), 'TP RES with the rung still true does not start a new pulse');
  ok(P('DN') === 1, 'TP after RES with the rung held: pulse over and rung true, .DN on');
  dt[S('En')] = 0; run(10); dt[S('En')] = 1; run(10); ok(on(), 'TP after RES the next edge pulses again');
  // RES with the rung false ends the pulse as well, and a following edge is new
  dt[S('En')] = 0; run(10); dt[S('Rst')] = 1; run(10); dt[S('Rst')] = 0; run(10);
  ok(!on() && P('ACC') === 0, 'TP RES with the rung false ends the pulse');
  // preset 0 never pulses
  dt[S('En')] = 1; run(10); run(10);
  ok(Z('PRE') === 0 && Z('TT') === 0 && Z('DN') === 0 && Z('ACC') === 0 && Z('EN') === 1, 'TP preset 0: no pulse, .DN off, .EN follows the rung');
  // a rung that is true on the very first scan starts a pulse
  const q = mk(p);
  q.dt[q.S('En')] = 1; q.run(10);
  ok(q.dt[q.S('P') + M.TT] === 1 && q.dt[q.S('P') + M.ACC] === 10, 'TP rung true on the first scan starts a pulse');
  // RES leaves .EN alone for a TP tag only
  const r = compileProject(p, v3); ok(r.ok, 'TP project compiles');
  ok(tpTagNames(p).has('P') && !tpTagNames(p).has('Rst'), 'tpTagNames finds the TP tags');
  ok(TIMERS.includes('TP') && TP_FW === '0.6.0', 'TP is a timer and needs firmware 0.6.0');
}

// 3. Compile errors
{
  const p = newProject(v3);
  p.rungs[0].elements.push({ t: 'XIC', tag: 'Nope' });
  const r = compileProject(p, v3);
  ok(!r.ok && r.errors.some((e) => /unknown tag/i.test(e.msg)), 'unknown tag is an error');
  const p2 = newProject(v3);
  p2.tags[1].pin = 8; // LoRa pin on V3
  ok(compileProject(p2, v3).errors.some((e) => /reserved/.test(e.msg)), 'reserved pin rejected');
  const p3 = newProject(v3);
  p3.tags[1].pin = 0; // duplicate with Start
  ok(compileProject(p3, v3).errors.some((e) => /used by both/.test(e.msg)), 'duplicate pin rejected');
  const p4 = newProject(v3);
  p4.rungs.push({ comment: '', elements: [{ t: 'OTE', tag: 'Start' }] });
  ok(compileProject(p4, v3).errors.some((e) => /writes to input/.test(e.msg)), 'writing to an input rejected');
  const p5 = newProject(v3);
  p5.tags.push({ name: 'Mem', type: 'BOOL', kind: 'memory', pin: 4, pull: 'none', invert: false });
  ok(compileProject(p5, v3).errors.some((e) => /cannot have a pin/.test(e.msg)), 'memory tag with pin rejected');
  const p6 = newProject(v3);
  p6.tags.push({ name: 'Start', type: 'BOOL', kind: 'memory', pin: null, pull: 'none', invert: false });
  ok(compileProject(p6, v3).errors.some((e) => /Duplicate tag/.test(e.msg)), 'duplicate tag name rejected');
}

// 4. Random programs. A: bit logic vs a direct tree evaluator. B: all instructions, C++ VM vs JS VM.
function rnd(n) { return Math.floor(Math.random() * n); }
function randSeq(depth, tags) {
  const len = 1 + rnd(3);
  const els = [];
  for (let i = 0; i < len; i++) {
    if (depth < 3 && rnd(4) === 0) {
      const legs = [];
      const nl = 1 + rnd(3);
      for (let l = 0; l < nl; l++) legs.push(rnd(5) === 0 ? [] : randSeq(depth + 1, tags));
      els.push({ t: 'BR', legs });
    } else els.push({ t: rnd(2) ? 'XIC' : 'XIO', tag: tags[rnd(tags.length)] });
  }
  return els;
}
function evalSeq(els, inp, get) {
  let p = inp;
  for (const el of els) {
    if (el.t === 'XIC') p = p && get(el.tag);
    else if (el.t === 'XIO') p = p && !get(el.tag);
    else if (el.t === 'BR') { let r = false; for (const leg of el.legs) r = evalSeq(leg, p, get) || r; p = r; }
  }
  return p;
}
const gpp = spawnSync('g++', ['--version']);
let exe = null, tmp = null;
if (gpp.status === 0) {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ldr-'));
  exe = path.join(tmp, 'vm_host');
  const build = spawnSync('g++', ['-O2', '-Wall', '-Wextra', '-o', exe, path.join(here, 'vm_host.cpp'), path.join(here, '../firmware/src/ladder_vm.cpp')], { encoding: 'utf8' });
  ok(build.status === 0, 'g++ builds the firmware VM: ' + build.stderr);
  if (build.status !== 0) exe = null;
} else console.log('g++ not found, skipping C++ cross-check');

function crossCheck(name, proj, vectors, hooks) {
  // vectors: [{ scans, ms, sets:[[slot,value]] }]. Runs JS VM, then the C++ VM, compares every slot after every vector.
  const rc = compileProject(proj, v3);
  ok(rc.ok, `${name} compiles: ` + JSON.stringify(rc.errors));
  if (!rc.ok) return null;
  const pkg = parsePackage(rc.bytes);
  const dt = new Int32Array(DT_SIZE); initTable(pkg, dt);
  const rt = createRuntime(pkg);
  const lines = [];
  for (const v of vectors) {
    for (const [a, val] of v.sets) dt[a] = val | 0;
    for (let i = 0; i < v.scans; i++) scan(pkg, dt, rt, v.ms, hooks);
    lines.push(Array.from(dt.subarray(0, pkg.nSlots)).join(' '));
  }
  if (exe) {
    fs.writeFileSync(path.join(tmp, name + '.hex'), toHex(rc.bytes));
    fs.writeFileSync(path.join(tmp, name + '.vec'), vectors.map((v) => `${v.scans} ${v.ms} ` + v.sets.map(([a, b]) => `${a}=${b | 0}`).join(' ')).join('\n') + '\n');
    const run = spawnSync(exe, [path.join(tmp, name + '.hex'), path.join(tmp, name + '.vec')], { encoding: 'utf8' });
    const out = run.stdout.trim().split('\n');
    ok(out.length === vectors.length, `${name}: C++ VM produced ${out.length} lines (${run.stdout.slice(0, 80)})`);
    let bad = -1;
    for (let i = 0; i < vectors.length; i++) if (out[i] !== lines[i]) { bad = i; break; }
    ok(bad < 0, `${name}: C++ VM matches JS VM on ${vectors.length} vectors (first mismatch ${bad}${bad >= 0 ? ': ' + out[bad]?.slice(0, 200) + ' vs ' + lines[bad].slice(0, 200) : ''})`);
  }
  return { rc, pkg };
}

// A. bit logic
{
  const proj = newProject(v3);
  proj.tags = [];
  const inTags = [];
  for (let i = 0; i < 8; i++) { proj.tags.push({ name: `In${i}`, type: 'BOOL', kind: 'input', pin: null, pull: 'none', invert: false }); inTags.push(`In${i}`); }
  for (let i = 0; i < 12; i++) proj.tags.push({ name: `Out${i}`, type: 'BOOL', kind: i % 2 ? 'output' : 'memory', pin: null, pull: 'none', invert: false });
  proj.rungs = [];
  for (let i = 0; i < 12; i++) {
    const els = randSeq(0, inTags);
    proj.rungs.push({ comment: '', elements: [...els, { t: ['OTE', 'OTL', 'OTU'][i % 3], tag: `Out${i}` }] });
  }
  const refDt = new Uint8Array(DT_SIZE);
  const get = (name) => !!refDt[tagSlot(proj, name)];
  const vectors = [], expect = [];
  for (let step = 0; step < 300; step++) {
    const sets = [];
    for (let i = 0; i < 8; i++) if (rnd(3) === 0) sets.push([tagSlot(proj, `In${i}`), rnd(2)]);
    for (const [a, v] of sets) refDt[a] = v;
    for (const r of proj.rungs) {
      const els = r.elements.slice(0, -1), coil = r.elements[r.elements.length - 1];
      const pw = evalSeq(els, true, get), a = tagSlot(proj, coil.tag);
      if (coil.t === 'OTE') refDt[a] = pw ? 1 : 0; else if (coil.t === 'OTL') { if (pw) refDt[a] = 1; } else if (pw) refDt[a] = 0;
    }
    vectors.push({ scans: 1, ms: 10, sets });
    expect.push(Array.from(refDt.subarray(0, 20)).join(' '));
  }
  const res = crossCheck('bits', proj, vectors);
  if (res) {
    const dt = new Int32Array(DT_SIZE), rt = createRuntime(res.pkg);
    let bad = -1;
    for (let i = 0; i < vectors.length && bad < 0; i++) {
      for (const [a, v] of vectors[i].sets) dt[a] = v;
      scan(res.pkg, dt, rt, 10);
      if (Array.from(dt.subarray(0, 20)).join(' ') !== expect[i]) bad = i;
    }
    ok(bad < 0, `tree evaluator vs JS VM (first mismatch ${bad})`);
  }
}

// B. every instruction, random inputs and elapsed times
{
  const proj = newProject(v3);
  const names = ['I0', 'I1', 'I2', 'I3'];
  proj.tags = [
    ...names.map((n) => ({ name: n, type: 'BOOL', kind: 'memory' })),
    { name: 'N0', type: 'INT', kind: 'memory', init: 3 }, { name: 'N1', type: 'INT', kind: 'memory', init: -4 }, { name: 'N2', type: 'INT', kind: 'memory', init: 0 },
    { name: 'F0', type: 'REAL', kind: 'memory', init: 2.5 }, { name: 'F1', type: 'REAL', kind: 'memory', init: -0.75 }, { name: 'F2', type: 'REAL', kind: 'memory', init: 0 },
    { name: 'T1', type: 'TIMER', kind: 'memory', preset: 120 }, { name: 'T2', type: 'TIMER', kind: 'memory', preset: 60 }, { name: 'T3', type: 'TIMER', kind: 'memory', preset: 200 },
    { name: 'T4', type: 'TIMER', kind: 'memory', preset: 90 }, { name: 'T5', type: 'TIMER', kind: 'memory', preset: 0 },
    { name: 'C1', type: 'COUNTER', kind: 'memory', preset: 5 }, { name: 'C2', type: 'COUNTER', kind: 'memory', preset: -2 },
    { name: 'O0', type: 'BOOL', kind: 'memory' }, { name: 'O1', type: 'BOOL', kind: 'memory' }, { name: 'O2', type: 'BOOL', kind: 'memory' }, { name: 'S1', type: 'BOOL', kind: 'memory' }, { name: 'S2', type: 'BOOL', kind: 'memory' },
  ];
  const nums = ['N0', 'N1', 'N2', '0', '1', '-1', '7', '1000000', 'F0', 'F1', '0.5', '-3.25', 'T1.ACC', 'C1.ACC'];
  const dests = ['N0', 'N1', 'N2', 'F0', 'F1', 'F2'];
  const pick = (a) => a[rnd(a.length)];
  const cond = () => [{ t: pick(['XIC', 'XIO']), tag: pick(names) }];
  const rungs = [];
  for (let i = 0; i < 30; i++) {
    const r = rnd(10);
    const c = cond();
    if (r === 0) { const t = pick(['TON', 'TOF', 'RTO', 'TP', 'TP']); rungs.push({ elements: [...c, { t, tag: t === 'TP' ? pick(['T4', 'T5', 'T1']) : pick(['T1', 'T2', 'T3']) }] }); }
    else if (r === 1) rungs.push({ elements: [...c, { t: pick(['CTU', 'CTD']), tag: pick(['C1', 'C2']) }] });
    else if (r === 2) rungs.push({ elements: [...c, { t: 'RES', tag: pick(['T1', 'T2', 'T3', 'T4', 'T5', 'C1', 'C2']) }] });
    else if (r === 3) rungs.push({ elements: [{ t: pick(['EQU', 'NEQ', 'GRT', 'LES', 'GEQ', 'LEQ']), a: pick(nums), b: pick(nums) }, { t: 'OTE', tag: pick(['O0', 'O1', 'O2']) }] });
    else if (r === 4 || r === 5) rungs.push({ elements: [...c, { t: pick(['ADD', 'SUB', 'MUL', 'DIV']), a: pick(nums), b: pick(nums), dest: pick(dests) }] });
    else if (r === 6) rungs.push({ elements: [...c, { t: 'MOV', a: pick(nums), dest: pick(dests) }] });
    else if (r === 7) rungs.push({ elements: [...c, { t: 'ONS', tag: 'S1' }, { t: 'ADD', a: 'N2', b: '1', dest: 'N2' }] });
    else if (r === 8) rungs.push({ elements: [...c, { t: pick(['OTE', 'OTL', 'OTU']), tag: pick(['O0', 'O1', 'O2']) }] });
    else rungs.push({ elements: [...c, { t: 'CLR', dest: pick(dests) }] });
  }
  proj.programs = [
    { name: 'Main', mode: 'scan', intervalMs: 100, rungs: [...rungs.slice(0, 12), { elements: [...cond(), { t: 'JSR', prog: 'Sub' }] }, ...rungs.slice(12, 20), { elements: [...cond(), { t: 'RET' }] }, ...rungs.slice(20)] },
    { name: 'Slow', mode: 'timer', intervalMs: 50, rungs: rungs.slice(0, 8).map((x) => JSON.parse(JSON.stringify(x))) },
    { name: 'Sub', mode: 'call', intervalMs: 100, rungs: [{ elements: [...cond(), { t: 'JSR', prog: 'Deep' }] }, ...rungs.slice(8, 16)] },
    { name: 'Deep', mode: 'call', intervalMs: 100, rungs: rungs.slice(16, 22) },
    { name: 'Boot', mode: 'start', intervalMs: 100, rungs: [{ elements: [{ t: 'MOV', a: '42', dest: 'N0' }] }] },
    { name: 'Dead', mode: 'off', intervalMs: 100, rungs: [{ elements: [{ t: 'MOV', a: '5', dest: 'N0' }] }] },
  ];
  proj.programs.forEach((pg) => pg.rungs.forEach((r) => { r.comment = ''; }));
  proj.active = 0;
  const slots = names.map((n) => tagSlot(proj, n));
  const vectors = [];
  for (let step = 0; step < 400; step++) {
    const sets = [];
    for (const s of slots) if (rnd(2)) sets.push([s, rnd(2)]);
    if (rnd(10) === 0) sets.push([tagSlot(proj, 'N1'), rnd(20) - 10]);
    vectors.push({ scans: 1 + rnd(3), ms: 5 + rnd(40), sets });
  }
  crossCheck('all', proj, vectors);
  // timer based programs only run at their interval
  const q = newProject(v3);
  q.tags = [{ name: 'Count', type: 'INT', kind: 'memory', init: 0 }, { name: 'Boots', type: 'INT', kind: 'memory', init: 0 }];
  q.programs = [
    { name: 'Main', mode: 'scan', intervalMs: 100, rungs: [{ comment: '', elements: [] }] },
    { name: 'Tick', mode: 'timer', intervalMs: 100, rungs: [{ comment: '', elements: [{ t: 'ADD', a: 'Count', b: '1', dest: 'Count' }] }] },
    { name: 'Boot', mode: 'start', intervalMs: 100, rungs: [{ comment: '', elements: [{ t: 'ADD', a: 'Boots', b: '1', dest: 'Boots' }] }] },
  ];
  q.active = 0;
  const m = mk(q);
  for (let i = 0; i < 100; i++) m.run(10);
  ok(m.dt[m.S('Count')] === 10, `timer program ran ${m.dt[m.S('Count')]} times in 1 s at 100 ms (expected 10)`);
  ok(m.dt[m.S('Boots')] === 1, 'start program ran once');
}

// 5. Compile checks for the new instructions
{
  const base = () => { const p = newProject(v3); p.tags.push({ name: 'N', type: 'INT', kind: 'memory', init: 0 }, { name: 'T', type: 'TIMER', kind: 'memory', preset: 10 }); return p; };
  let p = base(); p.rungs.push({ comment: '', elements: [{ t: 'TON', tag: 'N' }] });
  ok(compileProject(p, v3).errors.some((e) => /needs a TIMER/.test(e.msg)), 'TON on an INT rejected');
  p = base(); p.rungs.push({ comment: '', elements: [{ t: 'ADD', a: 'N', b: '1', dest: '5' }] });
  ok(compileProject(p, v3).errors.some((e) => /must be a tag/.test(e.msg)), 'math into a constant rejected');
  p = base(); p.rungs.push({ comment: '', elements: [{ t: 'EQU', a: 'T', b: '1' }, { t: 'OTE', tag: 'Motor' }] });
  ok(compileProject(p, v3).errors.some((e) => /pick a member/.test(e.msg)), 'bare timer in compare rejected');
  p = base(); p.rungs.push({ comment: '', elements: [{ t: 'JSR', prog: 'Nope' }] });
  ok(compileProject(p, v3).errors.some((e) => /unknown program/.test(e.msg)), 'JSR to unknown program rejected');
  p = base(); p.programs.push({ name: 'B', mode: 'call', intervalMs: 100, rungs: [{ comment: '', elements: [{ t: 'JSR', prog: 'Main' }] }] });
  p.rungs.push({ comment: '', elements: [{ t: 'JSR', prog: 'B' }] });
  ok(compileProject(p, v3).errors.some((e) => /in a loop/.test(e.msg)), 'JSR loop rejected');
  p = base(); p.rungs.push({ comment: '', elements: [{ t: 'XIC', tag: 'T.DN' }, { t: 'OTE', tag: 'Motor' }] });
  ok(compileProject(p, v3).ok === false ? false : true, 'XIC on a timer member compiles');
}

// 5b. SCL instruction: compile and VM correctness
{
  const mkScl = (a, inLo, inHi, outLo, outHi) => {
    const p = newProject(v3);
    p.tags.push({ name: 'R', type: 'REAL', kind: 'memory', init: 0 });
    // new rung with no contacts = always powered
    p.rungs.push({ comment: '', elements: [{ t: 'SCL', a: String(a), inLo: String(inLo), inHi: String(inHi), outLo: String(outLo), outHi: String(outHi), dest: 'R' }] });
    return p;
  };
  const runScl = (a, inLo, inHi, outLo, outHi) => {
    const p = mkScl(a, inLo, inHi, outLo, outHi);
    const r = compileProject(p, v3); if (!r.ok) throw new Error(JSON.stringify(r.errors));
    const pkg = parsePackage(r.bytes); const dt = new Int32Array(DT_SIZE); initTable(pkg, dt); const rt = createRuntime(pkg);
    scan(pkg, dt, rt, 10);
    return new Float32Array(dt.buffer)[tagSlot(p, 'R')];
  };
  // midpoint
  const mid = runScl(50, 0, 100, 0, 1000);
  ok(Math.abs(mid - 500) < 0.01, `SCL midpoint: expected 500, got ${mid}`);
  // full scale
  const hi = runScl(100, 0, 100, 0, 1000);
  ok(Math.abs(hi - 1000) < 0.01, `SCL full scale: expected 1000, got ${hi}`);
  // zero input
  const lo = runScl(0, 0, 100, 0, 1000);
  ok(Math.abs(lo - 0) < 0.01, `SCL zero: expected 0, got ${lo}`);
  // reversed output range
  const rev = runScl(25, 0, 100, 100, 0);
  ok(Math.abs(rev - 75) < 0.01, `SCL reversed output: expected 75, got ${rev}`);
  // div by zero guard: inLo == inHi -> returns outLo
  const divz = runScl(50, 5, 5, 42, 100);
  ok(Math.abs(divz - 42) < 0.01, `SCL div-by-zero: expected 42 (outLo), got ${divz}`);
  // SCL dest must be a tag, not a constant
  const p2 = newProject(v3);
  p2.rungs.push({ comment: '', elements: [{ t: 'SCL', a: '0', inLo: '0', inHi: '100', outLo: '0', outHi: '1000', dest: '5' }] });
  ok(compileProject(p2, v3).errors.some((e) => /must be a tag/.test(e.msg)), 'SCL into a constant rejected');
}

// 6. Library calls: compile, JS VM and C++ VM agree, arguments of every type
{
  const fake = { id: 'fake', name: 'Fake', include: [], deps: [], settings: [{ name: 'pin', type: 'int', default: 4 }], functions: [
    { id: 'add', name: 'ADD2', args: [{ name: 'a', type: 'int' }, { name: 'b', type: 'int' }], ret: 'int', expr: 'a + b' },
    { id: 'dbl', name: 'DBL', args: [{ name: 'v', type: 'float' }], ret: 'float', expr: 'v * 2' },
    { id: 'len', name: 'LEN', args: [{ name: 's', type: 'string' }, { name: 'n', type: 'int' }], ret: 'int', expr: 'strlen(s) + n' },
    { id: 'nop', name: 'NOP', args: [], ret: null, code: '' },
  ] };
  const hooks = { libCall: (inst, fn, a) => (fn === 0 ? a[0] + a[1] : fn === 1 ? Math.fround(a[0] * 2) : fn === 2 ? new TextEncoder().encode(a[0]).length + a[1] : undefined) };
  const p = newProject(v3);
  p.manifests = { fake };
  p.libs = [{ name: 'F', id: 'fake', settings: { pin: 7 } }];
  p.tags = [{ name: 'On', type: 'BOOL', kind: 'memory' }, { name: 'A', type: 'INT', kind: 'memory', init: 5 }, { name: 'B', type: 'INT', kind: 'memory' }, { name: 'X', type: 'REAL', kind: 'memory', init: 1.25 }, { name: 'Y', type: 'REAL', kind: 'memory' }, { name: 'L', type: 'INT', kind: 'memory' }, { name: 'Z', type: 'INT', kind: 'memory' }];
  const R = (...elements) => ({ comment: '', elements });
  p.programs = [{ name: 'Main', mode: 'scan', intervalMs: 100, rungs: [
    R({ t: 'XIC', tag: 'On' }, { t: 'LIB', lib: 'F', fn: 'add', args: ['A', '10'], ret: 'B' }),
    R({ t: 'XIC', tag: 'On' }, { t: 'LIB', lib: 'F', fn: 'dbl', args: ['X'], ret: 'Y' }),
    R({ t: 'XIC', tag: 'On' }, { t: 'LIB', lib: 'F', fn: 'len', args: ['"hello"', 'A'], ret: 'L' }),
    R({ t: 'XIC', tag: 'On' }, { t: 'LIB', lib: 'F', fn: 'dbl', args: ['A'], ret: 'Z' }),
    R({ t: 'XIC', tag: 'On' }, { t: 'LIB', lib: 'F', fn: 'nop', args: [], ret: '' }),
  ] }];
  p.active = 0;
  const res = crossCheck('lib', p, [{ scans: 1, ms: 10, sets: [] }, { scans: 2, ms: 10, sets: [[tagSlot(p, 'On'), 1]] }, { scans: 1, ms: 10, sets: [[tagSlot(p, 'A'), 21]] }], hooks);
  if (res) {
    const dt = new Int32Array(DT_SIZE); initTable(res.pkg, dt);
    scan(res.pkg, dt, createRuntime(res.pkg), 10, hooks);
    ok(res.pkg.libs.length === 1 && res.pkg.libs[0].name === 'fake' && res.pkg.libs[0].args[0] === 7, 'package carries the library instance and its setting');
    const rt2 = createRuntime(res.pkg); dt[tagSlot(p, 'On')] = 1; scan(res.pkg, dt, rt2, 10, hooks);
    const fv = new Float32Array(dt.buffer);
    ok(dt[tagSlot(p, 'B')] === 15 && fv[tagSlot(p, 'Y')] === 2.5 && dt[tagSlot(p, 'L')] === 10 && dt[tagSlot(p, 'Z')] === 10, `library call results B=${dt[tagSlot(p, 'B')]} Y=${fv[tagSlot(p, 'Y')]} L=${dt[tagSlot(p, 'L')]} Z=${dt[tagSlot(p, 'Z')]}`);
  }
  const bad = JSON.parse(JSON.stringify(p)); adopt(bad);
  bad.programs[0].rungs[0].elements[1].args = ['A'];
  ok(!compileProject(bad, v3).ok, 'a missing argument is a compile error');
}

// 7. Generated glue for an OLED library and a scanned DHT header: compile it against stubs and run a program
{
  const { generateGlue } = await import('../editor/js/libgen.js');
  const { newLibInstance, newLibElement } = await import('../editor/js/libs.js');
  const { OLED_MANIFEST } = await import('./fixtures/oled_manifest.mjs');
  // a manifest as the espladder-library-manifest skill writes it (checked by checkManifest)
  const dht = { id: 'dht', name: 'DHT temperature and humidity', include: ['DHT.h'], deps: ['adafruit/DHT sensor library'], type: 'DHT',
    settings: [{ name: 'pin', type: 'int', label: 'Data pin', default: 4 }, { name: 'type', type: 'int', label: 'Sensor type', default: 22 }, { name: 'count', type: 'int', label: 'Count', default: 6 }],
    new: 'new DHT(pin, type, count)', init: '{obj}.begin(55);',
    functions: [
      { id: 'readTemperature', name: 'DHT_TEMP', label: 'Result is the temperature', args: [{ name: 'S', type: 'bool', label: 'Units', default: '0', choices: [{ v: '0', t: 'Celsius' }, { v: '1', t: 'Fahrenheit' }] }, { name: 'force', type: 'bool', default: '0' }], ret: 'float', expr: '{obj}.readTemperature(S, force)' },
      { id: 'readHumidity', name: 'DHT_HUMIDITY', label: 'Result is relative humidity in percent', args: [{ name: 'force', type: 'bool', default: '0' }], ret: 'float', expr: '{obj}.readHumidity(force)' },
    ] };
  const { checkManifest } = await import('../editor/js/libs.js');
  ok(checkManifest(dht).length === 0, 'the DHT manifest passes checkManifest: ' + checkManifest(dht).join('; '));
  ok(checkManifest({ ...dht, functions: [{ ...dht.functions[0], name: 'bad name' }] }).length === 1 && checkManifest({ id: 'x', name: 'x', functions: [{ id: 'a', name: 'AA', label: 'l', args: [{ name: 'q', type: 'int', choices: [{ v: '1', t: 'one' }] }], ret: 'int', expr: '1' }] }).length === 1, 'checkManifest reports bad names and one-entry choices');
  const p = newProject(v3);
  p.manifests = { dht, oled: OLED_MANIFEST };
  p.libs = [newLibInstance(p, OLED_MANIFEST)];
  p.libs.push({ name: 'Room', id: 'dht', settings: { pin: 4, type: 22, count: 6 } });
  p.tags = [{ name: 'T', type: 'REAL', kind: 'memory' }, { name: 'H', type: 'REAL', kind: 'memory' }];
  const fn = (man, id) => man.functions.find((f) => f.id === id);
  const el = (inst, man, id, args, ret = '') => ({ ...newLibElement(inst, fn(man, id)), args, ret });
  const oled = p.libs[0], room = p.libs[1];
  p.programs = [{ name: 'Main', mode: 'scan', intervalMs: 100, rungs: [
    { comment: '', elements: [el(oled, OLED_MANIFEST, 'clear', [])] },
    { comment: '', elements: [el(room, dht, 'readTemperature', ['0', '0'], 'T')] },
    { comment: '', elements: [el(room, dht, 'readHumidity', ['0'], 'H')] },
    { comment: '', elements: [el(oled, OLED_MANIFEST, 'text', ['0', '10', '"Temp"'])] },
    { comment: '', elements: [el(oled, OLED_MANIFEST, 'value', ['40', '10', 'T', '1'])] },
    { comment: '', elements: [el(oled, OLED_MANIFEST, 'bar', ['0', '20', '100', '8', 'H', '0', '100'])] },
  ] }];
  p.active = 0;
  const rc = compileProject(p, v3);
  ok(rc.ok, 'OLED and DHT program compiles: ' + JSON.stringify(rc.errors));
  const g = generateGlue(p);
  ok(g.deps.includes('adafruit/DHT sensor library') && g.ids.join() === 'oled,dht', 'glue lists dependencies and libraries');
  if (gpp.status === 0 && rc.ok) {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'glue-'));
    fs.writeFileSync(path.join(d, 'lib_glue.cpp'), g.cpp);
    fs.writeFileSync(path.join(d, 'prog.hex'), toHex(rc.bytes));
    const exe2 = path.join(d, 'glue_host');
    const b = spawnSync('g++', ['-O1', '-Wall', '-Wextra', '-I', path.join(here, 'stubs'), '-I', path.join(here, '../firmware/src'), '-o', exe2, path.join(here, 'glue_host.cpp'), path.join(d, 'lib_glue.cpp'), path.join(here, '../firmware/src/ladder_vm.cpp')], { encoding: 'utf8' });
    ok(b.status === 0, 'generated glue compiles: ' + b.stderr.slice(0, 600));
    if (b.status === 0) {
      const r = spawnSync(exe2, [path.join(d, 'prog.hex')], { encoding: 'utf8' }).stdout.trim().split('\n');
      const want = ['dht new pin=4 type=22', 'dht begin 55', 'clear', 'dht temp pin=4', 'text 0 10 Temp', 'text 40 10 21.5', 'frame 0 20 100 8', 'box 2 22 38 4', 'send'];
      ok(JSON.stringify(r.slice(0, want.length)) === JSON.stringify(want), 'glue drives the stub libraries as expected: ' + JSON.stringify(r));
      // a program built for a different manifest is refused
      const q = JSON.parse(JSON.stringify(p)); adopt(q);
      q.manifests.dht = { ...dht, functions: [...dht.functions, { id: 'extra', name: 'extra', args: [], ret: null, code: '' }] };
      const rq = compileProject(q, v3);
      fs.writeFileSync(path.join(d, 'old.hex'), toHex(rq.bytes));
      ok(/ATTACH_ERR 10/.test(spawnSync(exe2, [path.join(d, 'old.hex')], { encoding: 'utf8' }).stdout), 'firmware refuses a program whose library definition differs');
    }
  }
}

// ---- a library function's "off": runs once when the rung that called it goes false ----
{
  const { generateGlue } = await import('../editor/js/libgen.js');
  const { manifestHash, checkManifest } = await import('../editor/js/libs.js');
  const led = { id: 'led', name: 'Test LED', include: [], deps: [], type: 'int', settings: [], functions: [
    { id: 'set', name: 'LED_SET', label: 'Set the level, 0 to 100. It goes to 0 when the rung is false', args: [{ name: 'percent', type: 'float', default: '' }], ret: null, code: 'printf("set %g\\n", percent);', off: 'printf("off\\n");' },
    { id: 'ping', name: 'LED_PING', label: 'Ping, with nothing to undo', args: [], ret: null, code: 'printf("ping\\n");' },
  ] };
  ok(checkManifest(led).length === 0 && checkManifest({ ...led, functions: [{ ...led.functions[0], off: '' }] }).length === 1 && checkManifest({ ...led, functions: [{ ...led.functions[0], off: 5 }] }).length === 1, 'manifest: off is C++ text, and an empty or non-text off is refused');
  const noOff = { ...led, functions: led.functions.map(({ off, ...f }) => f) };
  ok(manifestHash(led) !== manifestHash(noOff), 'manifest: adding an off changes the hash, so a board built without it asks for a new firmware');
  const p = newProject(v3);
  p.manifests = { led };
  p.libs = [{ name: 'L', id: 'led', settings: {} }];
  const g = generateGlue(p);
  ok(/g_called\[lg_inst\] \|= 1u << 0;/.test(g.cpp) && !/1u << 1;/.test(g.cpp.split('lvm_lib_post')[0]) && /lg_gone & \(1u << 0\)/.test(g.cpp), 'glue: only a function with an off is tracked');
  const plain = generateGlue({ ...p, manifests: { led: noOff } });
  ok(!/g_called|g_was|lg_gone/.test(plain.cpp), 'glue: a library with no off gets none of the tracking code');
  if (gpp.status === 0) {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'off-'));
    fs.writeFileSync(path.join(d, 'lib_glue.cpp'), g.cpp);
    const exe = path.join(d, 'off_host');
    const b = spawnSync('g++', ['-O1', '-Wall', '-Wextra', '-I', path.join(here, 'stubs'), '-I', path.join(here, '../firmware/src'), '-o', exe, path.join(here, 'off_host.cpp'), path.join(d, 'lib_glue.cpp')], { encoding: 'utf8' });
    ok(b.status === 0, 'glue with an off compiles: ' + b.stderr.slice(0, 600));
    if (b.status === 0) {
      const run = (seq) => spawnSync(exe, [String(manifestHash(led)), seq], { encoding: 'utf8' }).stdout.trim().split('\n').filter((l) => !l.startsWith('scan')).join(',');
      ok(run('1100') === 'set 50,set 50,off', 'off: runs once when the rung goes false, and not again while it stays false: ' + run('1100'));
      ok(run('0000') === '', 'off: never runs for a function that was never on');
      ok(run('10101') === 'set 50,off,set 50,off,set 50', 'off: runs at each falling edge');
      ok(run('2222') === 'ping,ping,ping,ping', 'off: a function with no off is left alone');
      ok(run('122') === 'set 50,ping,off,ping', 'off: only the function that lost power is turned off: ' + run('122'));
    }
  }
}

// MQTT: tag map and bumpless layout rule
{
  const p = newProject(v3);
  p.tags = [{ name: 'Run', type: 'BOOL', kind: 'memory', mqtt: 'pub' }, { name: 'Temp', type: 'REAL', kind: 'memory', mqtt: 'both', topic: 'room/temp' }, { name: 'Cnt', type: 'INT', kind: 'memory', mqtt: 'sub', topic: '/abs/count' },
    { name: 'T1', type: 'TIMER', kind: 'memory', mqtt: 'pub' }, { name: 'Plain', type: 'BOOL', kind: 'memory' }];
  const m = buildMqttMap(p);
  ok(m.text === '0 b 1 Run\n1 f 3 room/temp\n2 i 2 /abs/count\n' && m.count === 3, 'MQTT map text: ' + JSON.stringify(m.text));
  ok(m.problems.length === 1 && /TIMER|BOOL, INT and REAL/.test(m.problems[0]), 'MQTT on a timer is reported');
  const rc = compileProject(p, v3);
  ok(rc.warnings.some((w) => /MQTT works/.test(w.msg)), 'compile warns about MQTT on a timer');
  p.tags[0].topic = 'bad topic!';
  ok(buildMqttMap(p).problems.length === 2, 'bad topic characters are reported');
}

// ---- Sparkplug B: editor rules, firmware core (C++ on the PC), settings through the mock board ----
{
  const sp = await import('../editor/js/sparkplug.js');
  ok(sp.spCheck({}).length === 0 && sp.spCheck({ group: 'Plant 1', node: 'n-1', device: 'pump', ntp: 'pool.ntp.org' }).length === 0, 'Sparkplug settings: normal values pass');
  ok(sp.spCheck({ group: 'a/b' }).length === 1 && sp.spCheck({ node: 'a+b' }).length === 1 && sp.spCheck({ device: 'a#' }).length === 1, 'Sparkplug ids refuse / + #');
  ok(sp.spCheck({ group: 'a"b' }).length === 1 && sp.spCheck({ group: 'a\\b' }).length === 1 && sp.spCheck({ group: 'a\tb' }).length === 1, 'Sparkplug ids refuse quote, backslash and control characters');
  ok(sp.spCheck({ group: 'x'.repeat(39) }).length === 0 && sp.spCheck({ group: 'x'.repeat(40) }).length === 1, 'Sparkplug ids: 39 bytes at most');
  ok(sp.spCheck({ group: 'é'.repeat(19) }).length === 0 && sp.spCheck({ group: 'é'.repeat(20) }).length === 1, 'Sparkplug id limit counts UTF-8 bytes like the firmware');
  ok(sp.spCheck({ ntp: '' }).length === 0 && sp.spCheck({ ntp: 'a b' }).length === 1 && sp.spCheck({ ntp: 'x'.repeat(48) }).length === 1 && sp.spCheck({ ntp: 'a_b' }).length === 1, 'Sparkplug time server rules');
  ok(sp.spTopic('NBIRTH', 'g', 'n') === 'spBv1.0/g/NBIRTH/n' && sp.spTopic('DDATA', 'Plant 1', 'n', 'dev') === 'spBv1.0/Plant 1/DDATA/n/dev', 'Sparkplug topic builder');
  ok(sp.spMetricName('/a/b') === 'a/b' && sp.spMetricName('a/b') === 'a/b', 'Sparkplug metric name drops a leading slash');
  ok(sp.spMetricName('{base}/pump/run') === 'pump/run' && sp.spMetricName('/{base}/pump') === 'pump' && sp.spMetricName('{base}') === '{base}' && sp.spMetricName('a/{base}/b') === 'a/{base}/b' && sp.spMetricName('{x}/y') === '{x}/y', 'Sparkplug metric name drops a leading {base}/ only');
  ok(sp.spText({ on: true, group: ' G ', node: '', device: 'd', ntp: 'x' }) === 'sp=1\nspgroup=G\nspnode=\nspdevice=d\nspntp=x\n', 'Sparkplug settings text for POST /api/mqtt');
  ok(sp.spSummary({ device: 'pump' }, { group: 'G', node: 'N' }).includes('device "pump" under edge node "N" in group "G"') && sp.spSummary({}, { group: 'G', node: 'N' }).includes('edge node "N" in group "G"'), 'Sparkplug summary line');
  ok(sp.spMetricName('{base}/{name}/x', { base: 'B', name: 'P Q', client: 'c' }) === 'P_Q/x' && sp.spMetricName('/{client}/x', { client: 'c' }) === 'c/x' && sp.spMetricName('{name}/x') === '{name}/x', 'Sparkplug metric names: {name} and {client} replaced when the values are known');
  ok(sp.spSummary({ group: '{name}', node: '{client}', device: '{base}' }, {}, { base: 'a/b', name: 'My Prog', client: 'c1' }).includes('device "a_b" under edge node "c1" in group "My_Prog"'), 'Sparkplug summary fills in the words (a / in the base becomes _)');
  ok(sp.spStatus({ sp: true, sponline: true, spbdseq: 3 }).includes('online (bdSeq 3)') && sp.spStatus({ sp: false }) === '', 'Sparkplug status line');
  ok(mqttConnStatus({ enabled: false }) === 'Disabled.', 'MQTT status: disabled');
  ok(mqttConnStatus({ enabled: true, connected: true }) === 'Connected to the broker.', 'MQTT status: connected');
  ok(mqttConnStatus({ enabled: true, connected: false, wifi: false }).includes('join WiFi'), 'MQTT status: no WiFi yet');
  ok(mqttConnStatus({ enabled: true, connected: false, wifi: true, err: -2 }).includes('could not open a connection'), 'MQTT status: connect failed (-2)');
  ok(mqttConnStatus({ enabled: true, connected: false, wifi: true, err: 4 }).includes('rejected the user name or password'), 'MQTT status: bad credentials (4)');
  ok(mqttConnStatus({ enabled: true, connected: false, wifi: true, err: -99 }) === 'Not connected yet (retrying every 5 s).', 'MQTT status: nothing tried yet, generic wording');
  ok(mqttConnStatus({ enabled: true, connected: false }) === 'Not connected yet (retrying every 5 s).', 'MQTT status: older firmware with no wifi/err fields falls back to the old wording');
  // no vendor or product names and no em dashes in the new editor module and firmware core
  for (const f of ['editor/js/sparkplug.js', 'firmware/src/sparkplug_core.h', 'test/sparkplug_host.cpp']) {
    const txt = fs.readFileSync(path.join(here, '..', f), 'utf8');
    ok(!/ignition|home ?assistant|homehub|\u2014/i.test(txt), `${f} has no vendor name and no em dash`);
  }
  if (gpp.status === 0) {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-'));
    const exe = path.join(d, 'sparkplug_host');
    const t = spawnSync('g++', ['-Wall', '-Wextra', '-I', path.join(here, '../firmware/src'), '-o', exe, path.join(here, 'sparkplug_host.cpp')], { encoding: 'utf8' });
    ok(t.status === 0 && !t.stderr, 'sparkplug core compiles without warnings: ' + t.stderr.slice(0, 400));
    if (t.status === 0) {
      const r = spawnSync(exe, [], { encoding: 'utf8' });
      ok(r.status === 0 && /sparkplug ok/.test(r.stdout), 'sparkplug core passes: ' + r.stdout);
      // Independent decode in Node: a schema free protobuf wire reader (written separately from the C++ decoder) reads what the C++ encoder wrote.
      const wire = (hex) => {
        const parse = (buf) => {
          const o = []; let q = 0;
          const rv = () => { let v = 0n, s = 0n; for (;;) { const c = buf[q++]; v |= BigInt(c & 127) << s; s += 7n; if (!(c & 128)) return v; } };
          while (q < buf.length) {
            const tag = Number(rv()), f = tag >> 3, w = tag & 7;
            if (w === 0) o.push([f, rv()]);
            else if (w === 2) { const l = Number(rv()); o.push([f, buf.subarray(q, q + l)]); q += l; }
            else if (w === 5) { o.push([f, buf.subarray(q, q + 4)]); q += 4; }
            else throw new Error('wire type ' + w);
          }
          return o;
        };
        return parse(Buffer.from(hex, 'hex'));
      };
      const decodePayload = (hex) => {
        const top = wire(hex), res = { metrics: [] };
        for (const [f, v] of top) { if (f === 1) res.ts = v; else if (f === 3) res.seq = Number(v); else if (f === 2) { const m = {}; for (const [mf, mv] of wire(Buffer.from(v).toString('hex'))) { if (mf === 1) m.name = Buffer.from(mv).toString('utf8'); else if (mf === 3) m.ts = mv; else if (mf === 4) m.dt = Number(mv); else if (mf === 10) m.value = Number(BigInt.asIntN(32, mv)); else if (mf === 11) m.value = Number(mv); else if (mf === 12) m.value = Buffer.from(mv).readFloatLE(0); else if (mf === 14) m.value = mv === 1n; } res.metrics.push(m); } }
        return res;
      };
      const dump = Object.fromEntries(spawnSync(exe, ['--dump'], { encoding: 'utf8' }).stdout.trim().split('\n').map((l) => l.split(' ')));
      const nb = decodePayload(dump.NBIRTH);
      ok(nb.seq === 0 && nb.ts === 1700000000123n && nb.metrics.map((m) => m.name).join(',') === 'bdSeq,Node Control/Rebirth,Run,Temp,Cnt,WriteOnly', 'Node decode: NBIRTH names, seq and timestamp');
      ok(nb.metrics[0].dt === 8 && nb.metrics[0].value === 7 && nb.metrics[1].dt === 11 && nb.metrics[1].value === false && nb.metrics[2].dt === 11 && nb.metrics[2].value === true, 'Node decode: bdSeq UInt64, Rebirth Boolean false, Run Boolean true');
      ok(nb.metrics[3].dt === 9 && nb.metrics[3].value === -12.5 && nb.metrics[4].dt === 3 && nb.metrics[4].value === -42 && nb.metrics[5].dt === 3 && nb.metrics[5].value === 9, 'Node decode: Float, negative Int32, and subscribe-only Int32 in birth');
      const nd = decodePayload(dump.NDATA);
      ok(nd.seq === 255 && nd.metrics.map((m) => m.name).join(',') === 'Temp,Cnt' && nd.metrics.every((m) => m.dt === undefined && m.ts === 1700000000128n), 'Node decode: NDATA has changed metrics only, no datatype, seq 255');
      const db = decodePayload(dump.DBIRTH);
      ok(db.seq === 1 && db.metrics.map((m) => m.name).join(',') === 'Run,Temp,Cnt,WriteOnly', 'Node decode: DBIRTH metrics');
      const d0 = decodePayload(dump.NDEATH0), d200 = decodePayload(dump.NDEATH200);
      ok(d0.seq === undefined && d0.ts === undefined && d0.metrics.length === 1 && d0.metrics[0].name === 'bdSeq' && d0.metrics[0].value === 0 && d200.metrics[0].value === 200, 'Node decode: NDEATH has only bdSeq, no seq');
      ok(Buffer.from(dump.NDEATH200, 'hex').indexOf(0) < 0, 'NDEATH for bdSeq 200 has no zero byte');
      ok(Buffer.from(dump.NDEATH0, 'hex').filter((x) => x === 0).length === 1, 'NDEATH for bdSeq 0 has exactly one zero byte (its last)');
      // the editor and firmware validators agree on the same strings
      const samples = ['', 'Plant 1', 'a/b', 'a+b', 'a#', 'a"b', 'a\\b', 'tab\there', 'x'.repeat(39), 'x'.repeat(40), 'é'.repeat(19), 'é'.repeat(20), 'pool.ntp.org', '10.0.0.1', 'a b', 'a_b', 'x'.repeat(47), 'x'.repeat(48), '日本'];
      const lines = samples.map((s) => Buffer.from(s, 'utf8').toString('hex')).join('\n') + '\n';
      const ans = spawnSync(exe, ['--valid'], { input: lines, encoding: 'utf8' }).stdout.trim().split('\n').map((l) => l.split(' ').map(Number));
      samples.forEach((s, i) => ok((sp.spCheckId(s, 'x') === '') === !!ans[i][0] && (sp.spCheckHost(s) === '') === !!ans[i][1], `editor and firmware agree on ${JSON.stringify(s).slice(0, 30)}: id ${ans[i][0]} host ${ans[i][1]}`));
    }
  }
  // the mock board keeps and returns the settings and refuses bad ones like the firmware
  {
    const mk = spawn(process.execPath, [path.join(here, 'mock_device.js'), '9097'], { stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 600));
    try {
      const post = (body) => fetch('http://127.0.0.1:9097/api/mqtt', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body }).then(async (r) => ({ status: r.status, j: await r.json() }));
      const a = await post('enabled=1\nhost=broker\n' + sp.spText({ on: true, group: 'Plant 1', node: 'n1', device: 'pump', ntp: 'time.example.org' }));
      ok(a.status === 200 && a.j.sp === true && a.j.spgroup === 'Plant 1' && a.j.spnode === 'n1' && a.j.spdevice === 'pump' && a.j.plain === true && a.j.spntp === 'time.example.org' && a.j.spdefgroup && a.j.sponline === true, 'mock board returns the Sparkplug settings');
      const b2 = await post('plain=0\n'); ok(b2.j.plain === false && b2.j.sp === true, 'simple topics is its own setting: off while Sparkplug B stays on');
      const bad = await post(sp.spText({ on: true, group: 'a/b' }));
      ok(bad.status === 400 && bad.j.ok === false, 'mock board refuses a bad group id');
      const again = await fetch('http://127.0.0.1:9097/api/mqtt').then((r) => r.json());
      ok(again.spgroup === 'Plant 1', 'a refused request changes nothing');
      const old = await post('retain=1\n');
      ok(old.j.spgroup === 'Plant 1' && old.j.sp === true, 'a request without the new keys keeps them');
    } finally { mk.kill(); }
  }
}


// ---- pulse, analog and PWM/DAC libraries ----
{
  const { PulseSim, ioxMvDuty, ioxMvDac, ioxPctDuty, ioxPwmBits } = await import('../editor/js/ioext.js');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'iox-'));
  const exe = path.join(d, 'ioext_host');
  const b = gpp.status === 0 ? spawnSync('g++', ['-Wall', '-Wextra', '-I', path.join(here, '../firmware/src'), '-o', exe, path.join(here, 'ioext_host.cpp')], { encoding: 'utf8' }) : { status: -1, stderr: '' };
  if (gpp.status === 0) ok(b.status === 0, 'ioext core compiles: ' + b.stderr.slice(0, 400));
  if (b.status === 0) {
    const out = spawnSync(exe, [], { encoding: 'utf8' }).stdout.trim().split('\n');
    const cfg = [[0, 0], [1, 0], [2, 0], [0, 500], [2, 300]];
    const ev = [[1, 1000], [0, 1300], [1, 2000], [0, 2300], [1, 3000], [0, 3300], [1, 3100000], [0, 3100200], [1, 3100300], [0, 3100400], [1, 3100900], [0, 4294967200], [1, 4294967290], [0, 100]];
    const js = cfg.map(([e, f]) => { const p = new PulseSim(e, f); for (const [l, t] of ev) p.onEdge(!!l, t); return `pulse e${e} f${f}: count ${p.count} rises ${p.rises} high ${p.highUs} low ${p.lowUs} period ${p.periodUs}`; });
    out.slice(0, 5).forEach((l, i) => ok(l === js[i], `pulse core matches JS (${cfg[i]}): C++ "${l}" vs JS "${js[i]}"`));
    const q = new PulseSim(0, 0), hz = [];
    for (let ms = 0; ms <= 12000; ms += 50) { if (ms < 1500) { q.onEdge(true, ms * 1000); q.onEdge(false, ms * 1000 + 10000); } if (ms % 250 === 0) hz.push(q.hz(ms * 1000 + 20000).toFixed(3)); }
    ok(out[5] === 'hz: ' + hz.join(' '), 'pulse frequency matches JS: ' + out[5] + ' vs ' + hz.join(' '));
    ok(hz[1] === '20.000' && hz[hz.length - 1] === '0.000' && +hz[12] < 20 && +hz[12] > 0, 'pulse frequency: 20 Hz while pulsing, falls off when the pulses stop, 0 after 10 s');
    const mv = `mv: ${ioxMvDuty(0, 12)} ${ioxMvDuty(1650, 12)} ${ioxMvDuty(3300, 12)} ${ioxMvDuty(5000, 12)} ${ioxMvDuty(-3, 12)} dac ${ioxMvDac(1650)} ${ioxMvDac(3300)}`;
    ok(out[6] === mv, 'millivolts to duty matches JS: ' + out[6] + ' vs ' + mv);
    const pct = `pct: ${ioxPctDuty(0, 13)} ${ioxPctDuty(25, 13)} ${ioxPctDuty(100, 13)} ${ioxPctDuty(150, 8)} ${ioxPctDuty(-1, 8)}`;
    ok(out[7] === pct, 'percent to duty matches JS: ' + out[7] + ' vs ' + pct);
    const bits = `bits: ${ioxPwmBits(1)} ${ioxPwmBits(1000)} ${ioxPwmBits(20000)} ${ioxPwmBits(1000000)} ${ioxPwmBits(40000000)}`;
    ok(out[8] === bits && bits === 'bits: 13 13 11 6 1', 'PWM resolution for a frequency matches JS: ' + out[8] + ' vs ' + bits);
  }
  // 100 pulses at 1 kHz are counted at their real rate whatever the scan time
  const p = new PulseSim(0, 0); for (let i = 0; i < 100; i++) { p.onEdge(true, i * 1000); p.onEdge(false, i * 1000 + 500); }
  ok(p.count === 100 && p.periodUs === 1000 && p.highUs === 500 && p.lowUs === 500, 'pulse train timing');
  if (gpp.status === 0) {
    const c2 = spawnSync('g++', ['-fsyntax-only', '-Wall', '-Wextra', '-I', path.join(here, 'stubs'), '-I', path.join(here, '../firmware/src'), path.join(here, '../firmware/src/ioext.cpp')], { encoding: 'utf8' });
    ok(c2.status === 0, 'ioext.cpp compiles against stubs (Arduino core 2): ' + c2.stderr.slice(0, 800));
    const c3 = spawnSync('g++', ['-fsyntax-only', '-Wall', '-Wextra', '-DESP_ARDUINO_VERSION_MAJOR=3', '-DCONFIG_IDF_TARGET_ESP32', '-I', path.join(here, 'stubs'), '-I', path.join(here, '../firmware/src'), path.join(here, '../firmware/src/ioext.cpp')], { encoding: 'utf8' });
    ok(c3.status === 0, 'ioext.cpp compiles against stubs (Arduino core 3, ESP32 with a DAC): ' + c3.stderr.slice(0, 800));
  }
}

// ---- background builds (helper/bgbuild.mjs) ----
{
  const { createBgBuilder } = await import('../helper/bgbuild.mjs');
  const { EventEmitter } = await import('node:events');
  const spawned = [];
  const fake = (cmd, args) => {
    const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.pid = 100 + spawned.length; c.exitCode = null;
    c.kill = () => { if (c.exitCode === null) { c.exitCode = 143; setImmediate(() => c.emit('close', 143)); } return true; };
    c.done = (code) => { c.exitCode = code; c.stdout.emit('data', 'Building...\n'); c.emit('close', code); };
    spawned.push({ cmd, args, c });
    return c;
  };
  const tick = () => new Promise((r) => setImmediate(r));
  const b = createBgBuilder({ spawnFn: fake, pioCmd: () => 'pio', cwd: () => '/fw', platform: 'linux' });
  ok(b.status('e1').state === 'idle', 'background build: idle before anything ran');
  b.start('e1', 'aaa');
  ok(spawned[0].cmd === 'nice' && spawned[0].args.join(' ') === '-n 15 pio run -e e1', 'background build runs pio under nice (low priority)');
  ok(b.status('e1').state === 'running' && b.status('e1').sig === 'aaa', 'background build: running, with its signature');
  b.start('e1', 'bbb'); await tick(); await tick();
  ok(spawned.length === 2 && spawned[0].c.exitCode === 143, 'a new request stops the running build and starts again');
  ok(b.status('e1').sig === 'bbb' && b.status('e1').state === 'running', 'the restarted build carries the new signature');
  spawned[1].c.done(0);
  ok(b.status('e1').state === 'ok' && b.status('e1').sig === 'bbb', 'a finished build is remembered with the libraries it was for');
  ok(/Building/.test(b.status('e1', true).log) && /\[exit code 0\]/.test(b.status('e1', true).log), 'the log is kept for Show the log');
  b.start('e1', 'ccc');
  const st = b.stop(); await tick(); await tick();
  ok(await st === true && b.status('e1').state === 'idle', 'a foreground build stops the background one; a stopped build matches nothing');
  b.start('e1', 'ddd'); spawned[3].c.done(1);
  ok(b.status('e1').state === 'failed', 'a failed build is reported as failed');
  const w = createBgBuilder({ spawnFn: fake, pioCmd: () => 'pio.exe', cwd: () => '/fw', platform: 'win32', setPriority: (pid, pr) => { w.pr = [pid, pr]; } });
  w.start('e2', 'x');
  ok(spawned[4].cmd === 'pio.exe' && w.pr && w.pr[1] > 0, 'on Windows the build gets a below-normal priority instead of nice');
  const srv = fs.readFileSync(path.join(here, '..', 'helper/serve.js'), 'utf8');
  ok((srv.match(/if \(!busy\) await bg\.stop\(\);/g) || []).length === 2, 'the helper stops a background build before a foreground build or export');
  const appSrc = fs.readFileSync(path.join(here, '..', 'editor/js/app.js'), 'utf8');
  ok(/const BG_WAIT_MS = \d{4}/.test(appSrc) && /clearTimeout\(bg\.timer\);\s*bg\.timer = setTimeout\(bgKick, BG_WAIT_MS\)/.test(appSrc), 'the editor waits a few seconds after the last library change');
  ok(/cons\('warn', `The background firmware build for \$\{board\(\)\.name\} failed[^`]*`, false, \{ label: 'Show the log'/.test(appSrc), 'a failed background build: a Console line with Show the log, the Console does not open');
}

// ---- library versions, change notes and updates ----
{
  const { checkManifest, cmpVersion, notesSince, manifestDiff } = await import('../editor/js/libs.js');
  const v1 = { id: 'dht', name: 'DHT', description: 'Reads a DHT sensor.', version: '1.0.0', changes: [{ version: '1.0.0', notes: 'First version.' }],
    settings: [{ name: 'pin', type: 'pin' }],
    functions: [{ id: 'tc', name: 'DHT_TEMP_C', label: 'Temperature.', args: [], ret: 'float', expr: '1' }, { id: 'h', name: 'DHT_HUM', label: 'Humidity.', args: [], ret: 'float', expr: '2' }] };
  const v2 = { ...v1, version: '1.2.0', changes: [{ version: '1.2.0', notes: 'Added dew point.' }, { version: '1.1.0', notes: 'Fixed DHT11.' }, ...v1.changes],
    settings: [{ name: 'pin', type: 'pin' }, { name: 'model', type: 'int', default: 22 }],
    functions: [v1.functions[0], { id: 'dp', name: 'DHT_DEW', label: 'Dew point.', args: [], ret: 'float', expr: '3' }] };
  ok(checkManifest(v1).length === 0 && checkManifest(v2).length === 0, 'description, version and change notes pass the check');
  ok(checkManifest({ ...v1, version: 'one' }).some((e) => /version must look like/.test(e)), 'a version that is not x.y.z is refused');
  ok(checkManifest({ ...v1, changes: [{ version: '1.0.0', notes: '' }] }).some((e) => /notes must be text/.test(e)), 'a change entry without notes is refused');
  ok(checkManifest({ ...v1, description: 'x'.repeat(301) }).some((e) => /description must be text/.test(e)), 'a description over 300 characters is refused');
  ok(cmpVersion('1.2.0', '1.10.0') < 0 && cmpVersion('2.0', '1.9.9') > 0 && cmpVersion('1.0.0', '1') === 0 && cmpVersion('1.0.0', undefined) > 0, 'versions compare by number, a missing one is the oldest');
  ok(notesSince(v2, '1.0.0').map((c) => c.version).join(',') === '1.2.0,1.1.0', 'an update shows the notes newer than the version in the project, newest first');
  const d = manifestDiff(v1, v2);
  ok(d.added.some((x) => /^DHT_DEW\(\) -> float/.test(x)) && d.added.some((x) => /^setting model: int/.test(x)) && d.removed.some((x) => /^DHT_HUM/.test(x)) && d.added.length === 2 && d.removed.length === 1, 'the +/- list shows instructions and settings added and removed');
  const appSrc = fs.readFileSync(path.join(here, '..', 'editor/js/app.js'), 'utf8');
  ok(/<details class="updiff"><summary/.test(appSrc) && !/<details class="updiff" open/.test(appSrc), 'the +/- list is closed by default');
  ok(/data-lact="update"/.test(appSrc) && /Update to \$\{esc\(up\.version\)\}/.test(appSrc), 'the Libraries page marks a library with a newer version');
}

// ---- library pins (type "pin") ----
{
  const { checkManifest, libPins, settingValue, manifestHash, newLibInstance } = await import('../editor/js/libs.js');
  const dk = boards.find((x) => x.id === 'esp32_devkit_v1');
  const man = { id: 'sens', name: 'Sensor', include: [], deps: [], new: 'new Sens(pin, sda)',
    settings: [{ name: 'pin', type: 'pin', label: 'Data pin' }, { name: 'sda', type: 'pin', label: 'SDA', default: 21 }, { name: 'rate', type: 'int', default: 9 }],
    functions: [{ id: 'read', name: 'SENS_READ', label: 'Reads it.', args: [], ret: 'int', expr: '{obj}.read()' }] };
  ok(checkManifest(man).length === 0, 'a library definition with pin settings passes the check');
  ok(checkManifest({ ...man, settings: [{ name: 'pin', type: 'gpio' }] }).some((e) => /type must be int, bool or pin/.test(e)), 'an unknown setting type is refused');
  ok(checkManifest({ ...man, settings: [{ name: 'pin', type: 'pin', default: 99 }] }).some((e) => /pin default must be a GPIO/.test(e)), 'a pin default that is not a GPIO is refused');
  ok(checkManifest({ ...man, settings: [{ name: 'a b', type: 'int' }] }).some((e) => /not a C\+\+ name/.test(e)), 'a setting name that is not a C++ name is refused');
  ok(manifestHash(man) === manifestHash({ ...man, settings: man.settings.map((x) => ({ ...x, type: x.type === 'pin' ? 'int' : x.type })) }), 'marking a setting as a pin does not change the firmware hash');
  const q0 = emptyProject(dk); q0.manifests = { sens: man };
  const inst0 = newLibInstance(q0, man);
  ok(inst0.settings.pin === null && inst0.settings.sda === 21 && inst0.settings.rate === 9, 'a new instance: a pin without a default is empty, one with a default keeps it');
  ok(settingValue(inst0, man.settings[0]) === -1 && settingValue(inst0, man.settings[1]) === 21, 'an empty pin reaches the board as -1');
  ok(libPins(inst0, man).map((x) => x.pin).join(',') === ',21', 'libPins lists each pin setting, empty as null');
  const mk = (pin, tagPin, needBy) => {
    const q = emptyProject(dk); q.manifests = { sens: man };
    q.libs = [{ name: 'S1', id: 'sens', settings: { pin, sda: 21, rate: 9 }, ...(needBy ? { needBy } : {}) }];
    q.tags = [{ name: 'Btn', type: 'BOOL', kind: 'input', pin: tagPin, pull: 'none', invert: false }, { name: 'V', type: 'INT', kind: 'memory' }];
    q.programs[0].rungs = [{ comment: '', elements: [{ t: 'XIC', tag: 'Btn' }, { t: 'LIB', lib: 'S1', fn: 'read', args: [], ret: 'V' }] }];
    return compileProject(q, dk);
  };
  const empty = mk(null, 4);
  ok(empty.ok && empty.stats.emptyLibPins.length === 1 && empty.stats.emptyLibPins[0].lib === 'S1', 'an empty library pin still compiles (editing and Simulate work) and is listed for Download');
  ok(empty.warnings.some((w) => /S1: the pin "Data pin" is not set. Download stops/.test(w.msg)), 'an empty library pin gives a Console warning');
  const clash = mk(4, 4);
  ok(!clash.ok && clash.errors.some((e) => /used by both "Btn" and "S1.pin"/.test(e.msg)), 'a library pin also used by a tag is an error');
  const good = mk(5, 4);
  ok(good.ok && good.stats.emptyLibPins.length === 0, 'a library with its pins set compiles');
  const pk = parsePackage(good.bytes);
  ok(pk.libs && pk.libs[0].args.join(',') === '5,21,9', 'the package carries the pin numbers as the library settings');
  const rsv = mk(6, 4);
  ok(!rsv.ok && rsv.errors.some((e) => /S1\.pin\) is reserved|S1\.pin\) is not in the pin list/.test(e.msg)), 'a library pin on a reserved pin is an error');
  ok(mk(6, 4, 'esp32_devkit_v1').errors.every((e) => !/S1\.pin/.test(e.msg)), 'a library the board itself needs may use a pin the board reserves');
  const appSrc = fs.readFileSync(path.join(here, '..', 'editor/js/app.js'), 'utf8');
  ok(/Download stopped: \$\{e\.map/.test(appSrc) && /label: `Open \$\{e\[0\]\.lib\}`/.test(appSrc), 'Download stops on an empty library pin with a fix that opens the library page');
  ok(/Copy errors/.test(appSrc) && /e\.errors = bad/.test(appSrc), 'a pasted library definition that fails the check lists its errors with Copy errors');
  ok(/if \(!opt\.needBy && \(m\.settings\.length \|\| hasPins\(m\)\)\)/.test(appSrc), 'a library a board needs is added without the form');
}

// ---- analog and pulse tag kinds ----
{
  const dk = boards.find((x) => x.id === 'esp32_devkit_v1');
  const mk = () => {
    const q = emptyProject(dk);
    q.tags = [
      { name: 'Level', type: 'INT', kind: 'analogIn', pin: 34, pull: 'none', invert: false },
      { name: 'Valve', type: 'INT', kind: 'analogOut', pin: 25, pull: 'none', invert: false, init: 500 },
      { name: 'Dim', type: 'INT', kind: 'analogOut', pin: 26, pull: 'none', invert: false },
      { name: 'Flow', type: 'INT', kind: 'pulseIn', pin: 4, pull: 'up', invert: true, edge: 'falling', filterUs: 200 },
      { name: 'Buzz', type: 'INT', kind: 'pulseOut', pin: 5, pull: 'none', invert: false, freq: 2500 },
      { name: 'Hz', type: 'REAL', kind: 'memory' }, { name: 'W', type: 'INT', kind: 'memory' }, { name: 'Pct', type: 'REAL', kind: 'memory' },
      { name: 'Zero', type: 'BOOL', kind: 'memory' },
    ];
    q.programs[0].rungs = [
      { comment: '', elements: [{ t: 'SCL', a: 'Level', inLo: '0', inHi: '3300', outLo: '0', outHi: '100', dest: 'Pct' }] },
      { comment: '', elements: [{ t: 'MOV', a: 'Flow.FREQ', dest: 'Hz' }] },
      { comment: '', elements: [{ t: 'MOV', a: 'Flow.WIDTH', dest: 'W' }] },
      { comment: '', elements: [{ t: 'XIC', tag: 'Zero' }, { t: 'MOV', a: '0', dest: 'Flow' }] },
      { comment: '', elements: [{ t: 'MOV', a: '440', dest: 'Buzz.FREQ' }] },
      { comment: '', elements: [{ t: 'MOV', a: '50', dest: 'Buzz' }] },
      { comment: '', elements: [{ t: 'MOV', a: 'Level', dest: 'Valve' }] },
    ];
    return q;
  };
  const q = mk();
  const r = compileProject(q, dk);
  ok(r.ok, 'analog and pulse tags compile: ' + JSON.stringify(r.errors));
  const pkg = parsePackage(r.bytes);
  const at = (n) => slotMap(q).bases.get(n).base;
  const ai = (n) => pkg.aios.find((x) => x.slot === at(n));
  ok(String.fromCharCode(...r.bytes.subarray(0, 4)) === 'LDR6' && pkg.aios.length === 5 && pkg.aios.every((x) => x.source === 0 && x.index === 0), 'a program with analog or pulse pins is an LDR6 package with one entry per pin');
  ok(ai('Level').kind === 1 && ai('Valve').kind === 2 && ai('Flow').kind === 3 && ai('Buzz').kind === 4, 'each kind gets its code');
  ok(ai('Flow').flags === (1 | (1 << 2) | 16) && ai('Flow').param === 200 && ai('Flow').number === 4, 'pulse in: pull up, falling edge, invert and the filter are sent');
  ok(ai('Buzz').param === 2500 && pkg.inits.some((x) => x.slot === at('Buzz') + 1 && x.value === 2500), 'pulse out: the frequency starts in Buzz.FREQ');
  ok(pkg.inits.some((x) => x.slot === at('Valve') && x.value === 500), 'analog out: the start value is an initial value');
  ok(slotMap(q).total >= at('Flow') + 3 && at('Buzz') !== at('Flow') + 1 && at('Buzz') !== at('Flow') + 2, 'pulse in takes three slots, pulse out two');
  ok(parseRef(q, 'Flow.FREQ').float && !parseRef(q, 'Flow.WIDTH').float && !parseRef(q, 'Flow').float && parseRef(q, 'Buzz.FREQ').slot === at('Buzz') + 1, 'Flow.FREQ is REAL, WIDTH and the count are INT');
  ok(parseRef(q, 'Level.FREQ').error && parseRef(q, 'Flow.ACC').error, 'only the pulse kinds have members');
  const warns = r.warnings.map((w) => w.msg).join(' | ');
  ok(!/Valve|Dim/.test(warns), 'no PWM note on the ESP32 DAC pins 25 and 26: ' + warns);
  // writes the board does not allow
  const bad = (rung) => { const x = mk(); x.programs[0].rungs.push({ comment: '', elements: [rung] }); return compileProject(x, dk).errors.map((e) => e.msg).join(' | '); };
  ok(/analog in tag/.test(bad({ t: 'MOV', a: '1', dest: 'Level' })), 'writing an analog in tag is an error');
  ok(/read only/.test(bad({ t: 'MOV', a: '1', dest: 'Flow.FREQ' })) && /read only/.test(bad({ t: 'MOV', a: '1', dest: 'Flow.WIDTH' })), 'writing Flow.FREQ or Flow.WIDTH is an error');
  // pins
  const pin = (name, v, kind) => { const x = mk(); const t = x.tags.find((y) => y.name === name); t.pin = v; if (kind) t.kind = kind; return compileProject(x, dk); };
  const pw = pin('Dim', 27);
  ok(pw.ok && pw.warnings.some((w) => /no real analog output.*PWM/.test(w.msg)), 'analog out on a pin without a DAC compiles with a PWM note');
  ok(pin('Level', 13).warnings.some((w) => /second ADC.*WiFi/.test(w.msg)), 'analog in on an ADC2 pin of a WiFi ESP32 gets a note');
  ok(pin('Level', 23).warnings.some((w) => /cannot read a voltage/.test(w.msg)), 'analog in on a pin with no ADC gets a note');
  ok(pin('Valve', 34).errors.some((e) => /input only/.test(e.msg)), 'analog out on an input-only pin is an error');
  ok(pin('Flow', 5).errors.some((e) => /used by both/.test(e.msg)), 'two tags on one pin is an error');
  ok(pin('Flow', 3).errors.some((e) => /not in the pin list|reserved/.test(e.msg)), 'a pin the board does not list is an error');
  const real = mk(); real.tags[0].type = 'REAL';
  ok(compileProject(real, dk).errors.some((e) => /needs data type INT/.test(e.msg)), 'the analog and pulse kinds need INT');
  const none = mk(); none.tags[0].pin = null;
  const rn = compileProject(none, dk);
  ok(rn.ok && rn.warnings.some((w) => /Level.*no pin, it stays 0/.test(w.msg)), 'analog in with no pin compiles and says it stays 0');
  const f0 = mk(); f0.tags[4].freq = 0;
  ok(compileProject(f0, dk).errors.some((e) => /frequency must be/.test(e.msg)), 'a pulse out frequency of 0 is an error');
  // C++ VM reads the LDR5 package
  if (exe) {
    fs.writeFileSync(path.join(tmp, 'aio.hex'), toHex(r.bytes));
    fs.writeFileSync(path.join(tmp, 'aio.vec'), `1 10 ${at('Zero')}=1\n`);
    const run = spawnSync(exe, [path.join(tmp, 'aio.hex'), path.join(tmp, 'aio.vec')], { encoding: 'utf8' });
    const v = run.stdout.trim().split(' ').map(Number);
    ok(run.status === 0 && v[at('Buzz') + 1] === 440 && v[at('Buzz')] === 50, 'the C++ VM loads an LDR5 package and runs it: ' + run.stdout.slice(0, 120));
  }
  // model: the kinds and their labels
  ok(kindsFor('INT').includes('pulseIn') && !kindsFor('REAL').includes('analogIn') && !kindsFor('BOOL').includes('analogOut'), 'the analog and pulse kinds are offered for INT tags only');
}

// ---- trend recorder: C++ core vs JS mirror ----
{
  const { TrendCore, TM } = await import('../editor/js/trend.js');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'trd-'));
  const exe = path.join(d, 'trend_host');
  const b = gpp.status === 0 ? spawnSync('g++', ['-Wall', '-Wextra', '-I', path.join(here, '../firmware/src'), '-o', exe, path.join(here, 'trend_host.cpp')], { encoding: 'utf8' }) : { status: -1, stderr: '' };
  if (gpp.status === 0) ok(b.status === 0, 'trend core compiles: ' + b.stderr.slice(0, 400));
  if (b.status === 0) {
    const out = spawnSync(exe, [], { encoding: 'utf8' }).stdout.trim().split('\n');
    const sc = [[TM.NONE, 1, 0, 4, -1], [TM.RISE, 1, 5, 6, -1], [TM.FALL, 1, 3, 3, -1], [TM.CHANGE, 2, 2, 4, -1], [TM.TRUE, 1, 4, 2, -1], [TM.FALSE, 1, 2, 2, -1], [TM.RISE, 1, 30, 30, -1], [TM.RISE, 1, 5, 20, 30], [TM.RISE, 1, 5, 20, 10]];
    sc.forEach(([mode, every, pre, post, stopAt], i) => {
      const t = new TrendCore(); const dt = new Int32Array(8);
      t.arm([1, 2, 3], every, pre, post, 0, mode);
      for (let k = 0; k < 60; k++) {
        dt[0] = (k >= 20 && k < 30) || k >= 45 ? 1 : 0; dt[1] = k; dt[2] = -k * 3; dt[3] = k % 2;
        t.sample(dt, (1000 * k + 4294960000) >>> 0);
        if (k === stopAt) t.stop();
      }
      const line = `m${mode} e${every} p${pre} q${post}: state ${t.state} n ${t.count()} trig ${t.trigPos()} |` + t.samples().map((r) => ` ${r[0]}:${r[1]}:${r[2]}:${r[3]}`).join('');
      ok(line === out[i], `trend scenario ${i} matches C++` + (line === out[i] ? '' : `\n js : ${line.slice(0, 160)}\n c++: ${String(out[i]).slice(0, 160)}`));
    });
    // running trend: no trigger, never ends, read with a cursor
    const fr = [[1, 10, 6, 0], [1, 10, 25, 0], [1, 10, 25, 20], [2, 8, 30, 10], [1, 10, 25, 99]];
    fr.forEach(([every, cap, scans, from], i) => {
      const t = new TrendCore(); const dt = new Int32Array(8);
      t.armRun([1, 2, 3], every, cap);
      for (let k = 0; k < scans; k++) {
        dt[0] = (k >= 20 && k < 30) ? 1 : 0; dt[1] = k; dt[2] = -k * 3; dt[3] = k % 2;
        t.sample(dt, (1000 * k + 4294960000) >>> 0);
      }
      const got = t.rowsFrom(from);
      const line = `run e${every} c${cap} s${scans} f${from}: state ${t.state} free ${t.freeRun ? 1 : 0} n ${t.count()} first ${t.firstAbs()} written ${t.written} |`
        + got.rows.map((r) => ` ${r[0]}:${r[1]}:${r[2]}:${r[3]}`).join('');
      const want = out[sc.length + i];
      ok(line === want, `running trend scenario ${i} matches C++` + (line === want ? '' : `\n js : ${line.slice(0, 170)}\n c++: ${String(want).slice(0, 170)}`));
    });
  }
}

// ---- device tags and per-program timing ----
{
  const base = () => {
    const p = newProject(v3);
    const tg = (name, type, src) => ({ name, type, kind: 'device', desc: '', pin: null, pull: 'none', invert: false, src });
    p.tags.push(tg('Dev_ScanUs', 'INT', 0), tg('Dev_Over', 'BOOL', 3), tg('Dev_Temp', 'REAL', 11));
    p.tags.push({ name: 'Out1', type: 'BOOL', kind: 'memory', desc: '', pin: null, pull: 'none', invert: false }, { name: 'Out2', type: 'BOOL', kind: 'memory', desc: '', pin: null, pull: 'none', invert: false });
    p.programs = [
      { name: 'Main', mode: 'scan', intervalMs: 100, rungs: [{ comment: '', elements: [{ t: 'XIO', tag: 'Start' }, { t: 'JSR', prog: 'Sub' }] }, { comment: '', elements: [{ t: 'XIC', tag: 'Dev_Over' }, { t: 'OTE', tag: 'Out1' }] }] },
      { name: 'Sub', mode: 'call', intervalMs: 100, rungs: [{ comment: '', elements: [{ t: 'XIO', tag: 'Start' }, { t: 'OTE', tag: 'Out2' }] }] },
    ];
    return p;
  };
  const p = base();
  const r = compileProject(p, v3);
  ok(r.ok, 'project with device tags compiles: ' + JSON.stringify(r.errors));
  if (r.ok) {
    const pkg = parsePackage(r.bytes);
    const devs = pkg.inputs.filter((i) => i.source === 2);
    ok(devs.length === 3 && devs.map((i) => i.number).join() === '0,3,11', 'device tags are sent as source 2 with the source id as the number');
    ok(r.stats.inputs === pkg.inputs.length - 3, 'stats count only real inputs');
    if (exe) {
      const f = path.join(tmp, 'dev.hex'); fs.writeFileSync(f, toHex(r.bytes));
      const dh = path.join(tmp, 'devtimes_host');
      const b = spawnSync('g++', ['-Wall', '-Wextra', '-o', dh, path.join(here, 'devtimes_host.cpp'), path.join(here, '../firmware/src/ladder_vm.cpp')], { encoding: 'utf8' });
      ok(b.status === 0, 'devtimes host compiles: ' + b.stderr.slice(0, 400));
      if (b.status === 0) {
        const o = spawnSync(dh, [f], { encoding: 'utf8' }).stdout.trim().split('\n');
        ok(o[0] === `in ${pkg.inputs.length - 3} dev 3`, 'firmware splits device entries from GPIO inputs: ' + o[0]);
        ok(o[1] === `dev ${devs[0].bit} 0` && o[3] === `dev ${devs[2].bit} 11`, 'firmware reads slot and source of each device tag: ' + o.slice(1, 4).join(' | '));
        // fake clock +10 per read: Sub 10 us own, Main 30 - 10 = 20 us own (it called Sub)
        ok(o[4] === 'us 20 10', 'own run time per program, callee not counted twice: ' + o[4]);
        ok(o[5] === 'max 20 10', 'longest run time kept: ' + o[5]);
      }
    }
  }
  const w = base(); w.programs[1].rungs.push({ comment: '', elements: [{ t: 'XIO', tag: 'Start' }, { t: 'OTE', tag: 'Dev_Over' }] });
  const rw = compileProject(w, v3);
  ok(!rw.ok && rw.errors.some((e) => /device tag Dev_Over/.test(e.msg)), 'ladder cannot write a device tag');
  const m = base(); m.tags.find((t) => t.name === 'Dev_ScanUs').type = 'REAL';
  ok(!compileProject(m, v3).ok, 'device tag type must match its source');
  const n = base(); delete n.tags.find((t) => t.name === 'Dev_Temp').src;
  ok(!compileProject(n, v3).ok, 'device tag needs a source');
}

// ---- core 0 load (device source 13): see firmware/src/load_core.h ----
{
  const { DEVICE_SOURCES, CORE_LOAD_FW } = await import('../editor/js/model.js');
  const s13 = DEVICE_SOURCES.find((s) => s.id === 13);
  ok(!!s13 && s13.type === 'INT', 'library core busy is device source 13, an INT');
  const p = newProject(v3);
  p.tags.push({ name: 'CoreBusy', type: 'INT', kind: 'device', desc: '', pin: null, pull: 'none', invert: false, src: 13 });
  const r = compileProject(p, v3);
  ok(r.ok, 'a project using library core busy compiles: ' + JSON.stringify(r.errors));
  if (r.ok) {
    const got = parsePackage(r.bytes).inputs.filter((i) => i.source === 2 && i.number === 13);
    ok(got.length === 1, 'library core busy is sent as device source 13');
  }
  // The firmware pieces. main.cpp is never compiled here, so check the source says what it must say.
  const main = fs.readFileSync(new URL('../firmware/src/main.cpp', import.meta.url), 'utf8');
  const fw = main.match(/#define FW_VERSION "([\d.]+)"/)?.[1] || '';
  const num = (v) => v.split('.').reduce((a, x) => a * 1000 + (+x || 0), 0);
  ok(num(fw) >= num(CORE_LOAD_FW), `firmware ${fw} is at least CORE_LOAD_FW ${CORE_LOAD_FW} from model.js`);
  ok(/esp_register_freertos_idle_hook_for_cpu\(core0IdleHook, 0\)/.test(main), 'the idle hook is registered on core 0');
  // The one that bit us: returning true means the idle task calls back once per tick, every gap is a tick long,
  // and the tag reads 100% busy on a board that is doing nothing. It has to ask for the fast repeat.
  ok(/core0IdleHook\(\)\s*\{[^}]*return false;/.test(main), 'the idle hook asks to be called as fast as the idle loop goes');
  ok(/core0\.init\(/.test(main), 'the load counter is set up before the hook is registered');
  ok(/src < 18/.test(main) && /v\[13\] = core0\.read\(/.test(main), 'the slow device tag pass covers sources 5 to 17');
  // MQTT status (sources 14 to 17)
  const { MQTT_DEV_FW } = await import('../editor/js/model.js');
  ok([14, 15, 16, 17].every((id) => DEVICE_SOURCES.some((s) => s.id === id)) && DEVICE_SOURCES.find((s) => s.id === 16).type === 'INT' && DEVICE_SOURCES.find((s) => s.id === 15).type === 'BOOL', 'MQTT status device sources 14 to 17 exist with the right types');
  const pm = newProject(v3);
  pm.tags.push({ name: 'MqConn', type: 'BOOL', kind: 'device', desc: '', pin: null, pull: 'none', invert: false, src: 15 }, { name: 'MqErr', type: 'INT', kind: 'device', desc: '', pin: null, pull: 'none', invert: false, src: 16 });
  const rm = compileProject(pm, v3);
  ok(rm.ok && parsePackage(rm.bytes).inputs.filter((i) => i.source === 2 && (i.number === 15 || i.number === 16)).length === 2, 'MQTT status device tags compile and are sent as device sources 15 and 16');
  ok(num(fw) >= num(MQTT_DEV_FW), `firmware ${fw} is at least MQTT_DEV_FW ${MQTT_DEV_FW}`);
  ok(/v\[15\] = mqtt_connected\(\)/.test(main) && /v\[16\] = mqtt_last_error\(\)/.test(main) && /v\[14\] = mqtt_ready\(\)/.test(main) && /v\[17\] = mqtt_sp_online\(\)/.test(main), 'the firmware fills MQTT sources 14 to 17');
  // The accounting itself. load_host.cpp checks itself and prints ok or FAIL per case.
  if (gpp.status === 0) {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'load-'));
    const lexe = path.join(d, 'load_host');
    const b = spawnSync('g++', ['-Wall', '-Wextra', '-I', path.join(here, '../firmware/src'), '-o', lexe, path.join(here, 'load_host.cpp')], { encoding: 'utf8' });
    ok(b.status === 0, 'load core compiles: ' + b.stderr.slice(0, 400));
    if (b.status === 0) {
      const out = spawnSync(lexe, [], { encoding: 'utf8' }).stdout.trim().split('\n');
      out.forEach((ln) => ok(ln.startsWith('ok'), 'core load: ' + ln));
      ok(out.length >= 11, 'every core load case ran');
    }
  } else console.log('g++ not found, skipping the core load arithmetic');
}

{
  const p = adopt(newProject());
  p.programs[0].rungs = [{ comment: '', elements: [{ t: 'BR', legs: [[{ t: 'OTE', tag: 'Motor' }], [{ t: 'BR', legs: [[{ t: 'OTL', tag: 'Motor' }], [{ t: 'BR', legs: [[{ t: 'OTU', tag: 'Motor' }], []] }]] }]] }] }];
  ok(flattenBranches(p) && p.programs[0].rungs[0].elements[0].legs.length === 4, 'nested branches line up as parallel legs');
  ok(!flattenBranches(p), 'flattening twice changes nothing');
}
{
  const bl = boards;
  ok(bl.length >= 6, 'all boards are listed');
  for (const bd of bl) {
    const pj = newProject(bd);
    const r = compileProject(pj, bd);
    ok(r.ok, `example project compiles on ${bd.id}${r.ok ? '' : ': ' + JSON.stringify(r.errors)}`);
    ok(bd.pins.some((p) => p.pin === bd.led), `${bd.id} LED pin is in its pin list`);
  }
  const nb = bl.find((x) => x.id === 'esp32_devkit_v1');
  const po = newProject(nb); po.libs = [{ name: 'oled', id: 'oled', settings: {} }];
  ok(compileProject(po, nb).errors.some((e) => /oled has no library definition/.test(e.msg)), 'the OLED is not built in: a project naming it without its definition is an error');
}
{
  const bl = boards;
  const def = { format: 'espladder-board', id: 'my_s3_board', name: 'My S3 board', chip: 'ESP32-S3', led: 2, network: ['wifi'],
    oled: { sda: 8, scl: 9, rst: 10, power: 11 }, pins: [{ pin: 0, caps: 'io', warn: 'BOOT' }, { pin: 2, caps: 'io' }, { pin: 4, caps: 'io' }, { pin: 5, caps: 'io' }, { pin: 6, caps: 'io' }, { pin: 7, caps: 'io' }],
    reserved: [{ pin: 26, why: 'Flash' }], pio: { board: 'esp32-s3-devkitc-1', flags: ['-DARDUINO_USB_CDC_ON_BOOT=1'], extra: ['board_build.partitions = default_8MB.csv'] } };
  const good = checkBoard(def);
  ok(good.errors.length === 0 && good.board.pioEnv === 'my_s3_board', 'a good pasted board is accepted, its env is its id: ' + good.errors);
  const hdr = boardHeader(good.board), ini = boardIni(good.board);
  ok(!/OLED/.test(hdr) && !/U8g2/.test(ini) && !('oled' in good.board) && /LED_PIN 2/.test(hdr) && /BOARD_NET_WIFI 1/.test(hdr) && /BOARD_NET_ETH 0/.test(hdr), 'board header has the pins and the network');
  ok(/\[env:my_s3_board\]/.test(ini) && /-DARDUINO_USB_CDC_ON_BOOT=1/.test(ini) && /default_8MB/.test(ini) && !/BOARD_CUSTOM/.test(ini), 'ini section has env, flag and extra line');
  const bad = (m) => checkBoard(m(JSON.parse(JSON.stringify(def)))).errors.length > 0;
  ok(!bad((d) => { d.id = 'heltec_wifi_kit_32_v3'; return d; }), 'no id is taken by a built in board (there are none)');
  ok(bad((d) => { d.pio.flags = ['-DX; rm -rf /']; return d; }), 'unsafe flag is refused');
  ok(bad((d) => { d.pio.extra = ['lib_deps = evil']; return d; }), 'unsafe ini key is refused');
  ok(bad((d) => { delete d.pio; return d; }), 'a board without build settings is refused');
  ok(bad((d) => { d.pio.platform = 'https://evil.example/p.zip'; return d; }) && !bad((d) => { d.pio.platform = 'espressif32@6.9.0'; return d; }), 'pio.platform: only espressif32 or a pioarduino release');
  ok(bad((d) => { d.led = 30; return d; }), 'LED pin must be in the pin list');
  ok(bad((d) => { d.format = 'x'; return d; }), 'wrong format is refused');
  ok(checkBoard(good.board).errors.length === 0, 'a cleaned board passes the check again (the build hook sends it to the helper)');
  const cb = good.board, pj = newProject(cb);
  ok(compileProject(pj, cb).ok, 'example project compiles on a pasted board');
  // no plain LED: "led" can be left out, and the header then has no LED_PIN
  const noLed = JSON.parse(JSON.stringify(def)); delete noLed.led; delete noLed.stopPin;
  const nl = checkBoard(noLed);
  ok(nl.errors.length === 0 && !('led' in nl.board), 'a board with no LED is accepted and keeps no led');
  ok(!/LED_PIN/.test(boardHeader(nl.board)), 'a board with no LED has no LED_PIN in its header');
  ok(checkBoard(nl.board).errors.length === 0, 'a cleaned board with no LED passes the check again');
  ok(checkBoard({ ...noLed, led: 99 }).errors.length > 0, 'a bad led value is still refused');
  const ep = emptyProject(nl.board);
  ok(ep.tags.length === 0 && ep.programs[0].rungs.length === 1 && ep.programs[0].rungs[0].elements.length === 0 && ep.board === nl.board.id, 'a new project is blank, even on a board with no LED');
  ok(compileProject(ep, nl.board).ok, 'a blank project compiles on a board with no LED');
}
// ---- generic board features: every one optional, nothing on by default, nothing guessed ----
{
  const { pinLabel, hasWifi, hasEthernet, boardSource } = await import('../editor/js/boardcheck.js');
  const base = { format: 'espladder-board', id: 'feat_board', name: 'Feature board', chip: 'ESP32-S3', pins: [{ pin: 4, caps: 'i', name: 'DI1', invert: true, pull: 'up' }, { pin: 5, caps: 'o', name: 'DO1' }, { pin: 6, caps: 'io' }], reserved: [], pio: { board: 'esp32-s3-devkitc-1' } };
  const ck = (extra) => checkBoard({ ...JSON.parse(JSON.stringify(base)), ...extra });
  const plain = ck({});
  ok(plain.errors.length === 0 && plain.board.network.length === 0 && !hasWifi(plain.board), 'no "network" means no network: nothing is guessed from the chip');
  ok(/BOARD_NET_WIFI 0/.test(boardHeader(plain.board)) && /BOARD_NET_ETH 0/.test(boardHeader(plain.board)) && !/LED_PIN|STATUS_RGB|BATTERY/.test(boardHeader(plain.board)), 'a plain board has none of the optional features in its header');
  ok(plain.board.pins[0].invert === true && plain.board.pins[0].pull === 'up' && plain.board.pins[0].name === 'DI1' && plain.board.pins[1].caps === 'o', 'pins keep name, invert, pull and output only');
  ok(ck({ network: ['wifi'] }).board.network.join() === 'wifi' && ck({ network: ['ethernet', 'wifi'], ethernet: { chip: 'w5500', cs: 10, sck: 11, miso: 12, mosi: 13 } }).board.network.join() === 'wifi,ethernet', 'network lists wifi and ethernet');
  ok(ck({ network: ['lora'] }).errors.length > 0 && ck({ network: 'wifi' }).errors.length > 0, 'network: unknown or not a list is refused');
  ok(ck({ chip: 'ESP32-H2', network: ['wifi'] }).errors.some((e) => /no WiFi radio/.test(e)), 'wifi on a chip with no WiFi radio is refused');
  ok(ck({ network: ['ethernet'] }).errors.length > 0, 'ethernet needs its chip and pins');
  ok(ck({ network: ['ethernet'], ethernet: { chip: 'w5500', cs: 4, sck: 11, miso: 12, mosi: 13 } }).errors.some((e) => /also in "pins"/.test(e)), 'an Ethernet pin cannot also be offered for tags');
  ok(ck({ network: ['ethernet'], ethernet: { chip: 'lan8720', mdc: 23, mdio: 18, clock: 'gpio17_out' } }).errors.some((e) => /ESP32 chip/.test(e)), 'lan8720 only on the ESP32');
  const lan = checkBoard({ ...base, chip: 'ESP32', network: ['ethernet'], ethernet: { chip: 'lan8720', mdc: 23, mdio: 18, power: 12, clock: 'gpio17_out' } });
  ok(lan.errors.length === 0 && /ETH_LAN8720 1/.test(boardHeader(lan.board)) && /ETH_CLK ETH_CLOCK_GPIO17_OUT/.test(boardHeader(lan.board)) && /ETH_POWER 12/.test(boardHeader(lan.board)), 'lan8720 header');
  const w = ck({ network: ['ethernet'], ethernet: { chip: 'w5500', cs: 10, sck: 11, miso: 12, mosi: 13, int: 14 } });
  ok(w.errors.length === 0 && hasEthernet(w.board) && /ETH_W5500 1/.test(boardHeader(w.board)) && /ETH_INT 14/.test(boardHeader(w.board)) && /ETH_RST -1/.test(boardHeader(w.board)), 'w5500 header, optional pins -1');
  ok(ck({ ethernet: { chip: 'w5500', cs: 10, sck: 11, miso: 12, mosi: 13 } }).errors.some((e) => /does not list ethernet/.test(e)), 'ethernet pins without ethernet in network is refused');
  const rgb = ck({ led: { pin: 38, type: 'rgb' } });
  ok(rgb.errors.length === 0 && /STATUS_RGB_PIN 38/.test(boardHeader(rgb.board)) && !/LED_PIN/.test(boardHeader(rgb.board)), 'an RGB status LED');
  ok(ck({ led: 6 }).errors.length === 0 && ck({ led: { pin: 6, type: 'plain' } }).board.led === 6 && ck({ led: { pin: 6, type: 'x' } }).errors.length > 0, 'a plain status LED, two ways');
  const bat = ck({ battery: { pin: 1, ratio: 2, enable: 37, enableLevel: 0 } });
  ok(bat.errors.length === 0 && /BATTERY_PIN 1/.test(boardHeader(bat.board)) && /BATTERY_RATIO 2\.0f/.test(boardHeader(bat.board)) && /BATTERY_EN_PIN 37/.test(boardHeader(bat.board)) && /BATTERY_EN_LEVEL 0/.test(boardHeader(bat.board)), 'battery sense header (a whole number ratio is still a float)');
  ok(/BATTERY_RATIO 4\.9f/.test(boardHeader(ck({ battery: { pin: 1, ratio: 4.9 } }).board)) && !/BATTERY_EN/.test(boardHeader(ck({ battery: { pin: 1, ratio: 4.9 } }).board)), 'battery with no enable pin');
  ok(ck({ battery: { pin: 1, ratio: 100 } }).errors.length > 0 && ck({ battery: { pin: 1 } }).errors.length > 0, 'battery ratio is checked');
  const oled = ck({ oled: { sda: 17, scl: 18 } });
  ok(oled.errors.length === 0 && !/OLED/.test(boardHeader(oled.board)) && !/U8g2/.test(boardIni(oled.board)) && !('oled' in oled.board), 'a board definition has no OLED any more: an old "oled" field is ignored');
  // expander chips are libraries now: the old field is refused, not converted
  const oldExp = { i2c: { sda: 42, scl: 41 }, expanders: [{ chip: 'tca9554', address: 32, pins: [{ pin: 0, caps: 'o', name: 'RELAY1' }] }] };
  ok(ck(oldExp).errors.includes('Expander chips are libraries now. Add the library and list it under requires.'), 'a board with "expanders" fails with the message that says what to do');
  ok(!ck(oldExp).board, 'a board with "expanders" is not converted');
  ok(pinLabel(plain.board, 6) === 'GPIO 6' && pinLabel(plain.board, 4) === 'DI1', 'pins are shown by name, else GPIO n');
  ok(!('pioEnv' in boardSource(plain.board)), 'the Edit box shows the definition as written');
  ok(ck({ i2c: { sda: 4, scl: 41 } }).errors.some((e) => /also in "pins"/.test(e)), 'the i2c pins cannot be tag pins');
  ok(ck({ i2c: { sda: 42, scl: 41 } }).errors.length === 0, 'i2c on its own is fine: it fills in SDA and SCL of the libraries a board requires'); ok(ck({ i2c: { sda: 42 } }).errors.some((e) => /"sda" and "scl"/.test(e)), 'i2c needs both wires');
  ok(!/BOARD_EXP|BOARD_I2C/.test(boardHeader(ck({ i2c: { sda: 42, scl: 41 } }).board)), 'the board header has no I2C lines');

  // battery device tag on a board with no battery sense
  const pj5 = emptyProject(plain.board); pj5.tags = [{ name: 'Bat', type: 'REAL', kind: 'device', src: 12 }];
  ok(compileProject(pj5, plain.board).warnings.some((w) => /no battery sense/.test(w.msg)) && !compileProject(pj5, bat.board).warnings.some((w) => /no battery sense/.test(w.msg)), 'the battery device tag warns on a board with no battery sense');
  // no board picked: editing and simulating still work
  const none = { id: '', name: 'No board yet', none: true, chip: '', network: [], pins: [], reserved: [], pio: { board: '', flags: [], extra: [] } };
  const np = newProject(none);
  ok(np.board === '' && np.tags.every((t) => t.pin === null) && compileProject(np, none).ok, 'with no board the example has no pins and still compiles (Simulate works)');
}
{
  const hb = new Uint8Array(32);
  ok(/EMBED_NAME\[\] = "Motor start stop";/.test(embedHeader(hb, '', 'Motor start stop')), 'embedded header carries the project name');
  ok(/EMBED_NAME\[\] = "a b";/.test(embedHeader(hb, '', 'a"b')), 'embedded name drops quotes');
  ok(/EMBED_AP\[\] = "";/.test(embedHeader(hb)), 'embedded header has an empty AP setting by default');
  ok(/EMBED_AP\[\] = "mode=1\\nssid=Pump1\\nip=\\nhost=pump1\\npass=secret99\\n";/.test(embedHeader(hb, '', 'x', netText({ mode: 1, ssid: 'Pump1', host: 'pump1', pass: 'secret99' }))), 'embedded header carries the own network settings');
  ok(/EMBED_AP/.test(EMPTY_EMBED_HEADER) && /EMBED_AP/.test(fs.readFileSync(path.join(here, '../firmware/src/embedded_program.h'), 'utf8')), 'default embedded header defines EMBED_AP');
  ok(checkNet({}).length === 0 && checkNet({ mode: 1, ssid: 'Pump 1', pass: 'abcdefgh', ip: '10.1.2.1', host: 'pump-1' }).length === 0, 'own network: good settings pass');
  ok(checkNet({ mode: 3 }).length === 1, 'own network: bad mode');
  ok(checkNet({ pass: 'short' }).length === 1, 'own network: password under 8 characters is refused');
  ok(checkNet({ ssid: 'a"b' }).length === 1 && checkNet({ ssid: 'x'.repeat(33) }).length === 1, 'own network: bad names are refused');
  ok(['300.1.1.1', '192.168.4', '192.168.4.0', '192.168.4.255', '127.0.0.1', '0.1.2.3', '1.2.3.4.5', 'abc'].every((ip) => checkNet({ ip }).length === 1), 'own network: bad addresses are refused');
  ok(checkNet({ fixed: true, fip: '192.168.1.50', fgw: '192.168.1.1' }).length === 0, 'fixed address: good settings pass');
  ok(checkNet({ fixed: true, fip: '192.168.1.50' }).length === 1, 'fixed address: gateway is required');
  ok(checkNet({ fixed: true, fip: '192.168.2.50', fgw: '192.168.1.1' }).length === 1, 'fixed address: other network is refused');
  ok(checkNet({ fixed: true, fip: '192.168.2.50', fgw: '192.168.1.1', fmask: '255.255.0.0' }).length === 0, 'fixed address: wider mask allows it');
  ok(['255.0.255.0', '0.0.0.0', '255.255.255.1', 'x'].every((fmask) => checkNet({ fmask }).length === 1) && checkNet({ fmask: '255.255.254.0' }).length === 0, 'fixed address: mask rules');
  ok(checkNet({ fixed: true, fip: '192.168.1.1', fgw: '192.168.1.1' }).length === 1, 'fixed address: cannot equal the gateway');
  ok(checkNet({ fixed: false, fip: '', fgw: '' }).length === 0, 'fixed address: off needs nothing');
  ok(addrText({ host: 'pump', fixed: true, fip: '1.2.3.4', fgw: '1.2.3.1' }) === 'host=pump\nfixed=1\nfip=1.2.3.4\nfgw=1.2.3.1\nfmask=\nfdns=\n' && !addrText({ pass: 'abcdefgh' }).includes('pass'), 'fixed address: addrText lines, never a password');
  // one list of words everywhere: {base}, {name}, {client}
  ok(['{name}/x', '{client}', 'a/{client}/{name}', '/{name}/x'].every((t) => validTopic(t)) && !validTopic('{count}/x') && !validTopic('{id}'), 'mqtt topics: {name} and {client} are valid anywhere too, template-only words are not');
  ok(strayBraces('{name}/{client}/{base}').length === 0 && strayBraces('{count}').join() === '{count}' && strayBraces('{base}/{name}', false).join() === '{base}' && strayBraces('{name}/{client}', false).length === 0, 'mqtt topics: the Base topic box allows {name} and {client} but not {base}');
  { const w = { base: 'site/a', name: 'Lanes Scraper', client: 'espLadder-1' };
    ok(expandWords('{base}/{name}/{client}', w) === 'site/a/Lanes_Scraper/espLadder-1' && expandWords('{name}', {}) === '{name}' && expandWords('{base}/{name}', w, true) === 'site_a/Lanes_Scraper', 'expandWords: words replaced, name made safe, flat turns / into _');
    ok(topicFull('B', 'run', w) === 'B/run' && topicFull('B', '{base}/run', w) === 'B/run' && topicFull('B', '/run', w) === 'run' && topicFull('B', '{name}/run', w) === 'Lanes_Scraper/run' && topicFull('B', '/{client}/x', w) === 'espLadder-1/x', 'topicFull: automatic base only without words or a leading /'); }
  { const pj = { tags: [{ name: 'A', type: 'BOOL', kind: 'memory', mqtt: 'pub', topic: '{name}/pump/run' }, { name: 'B', type: 'INT', kind: 'memory', mqtt: 'both', topic: '{client}/n' }] }; const m = buildMqttMap(pj); ok(m.count === 2 && m.problems.length === 0 && /\{name\}\/pump\/run/.test(m.text), 'mqtt map: {name} and {client} topics pass'); }
  ok(['{base}/x', 'a/{base}', '{base}', '/{base}/x', 'x{base}y/{base}'].every((t) => validTopic(t)) && !validTopic('{Base}/x') && !validTopic('{base') && !validTopic('a b'), 'mqtt topics: {base} is valid anywhere, other braces are not');
  ok(strayBraces('{base}/x').length === 0 && strayBraces('{Base}/x').join() === '{Base}' && strayBraces('a/{x}/{y}/{x}').join() === '{x},{y}' && strayBraces('{base').length === 1 && strayBraces('a}').length === 1, 'mqtt topics: stray brace words are found');
  { const pj = { tags: [{ name: 'A', type: 'BOOL', kind: 'memory', mqtt: 'pub', topic: '{base}/pump/run' }, { name: 'B', type: 'BOOL', kind: 'memory', mqtt: 'pub', topic: '{nope}/x' }] }; const m = buildMqttMap(pj); ok(m.count === 1 && m.problems.length === 1 && /only \{base\}, \{name\} and \{client\} are understood/.test(m.problems[0]) && /\{base\}\/pump\/run/.test(m.text), 'mqtt map: {base} topic passes, other brace words become a problem'); }
  { const pj = { tags: [{ name: 'In1', type: 'BOOL', kind: 'input', mqtt: 'both', topic: 'in/one' }, { name: 'In2', type: 'BOOL', kind: 'input', mqtt: 'sub' }, { name: 'Dv', type: 'INT', kind: 'device', mqtt: 'both' }, { name: 'Out', type: 'BOOL', kind: 'output', mqtt: 'both' }, { name: 'Mem', type: 'REAL', kind: 'memory', mqtt: 'sub' }, { name: 'Pub', type: 'BOOL', kind: 'input', mqtt: 'pub' }] };
    const m = buildMqttMap(pj), ls = m.text.trim().split('\n');
    ok(ls.length === 5 && m.count === 5, 'input rule: sub-only input is left out, others stay: ' + JSON.stringify(m.text));
    ok(/ 1 in\/one$/.test(ls[0]) && / 1 Dv$/.test(ls[1]), 'input rule: both on an input or device tag becomes publish only');
    ok(/ 3 Out$/.test(ls[2]) && / 2 Mem$/.test(ls[3]) && !/Pub/.test(m.problems.join()), 'input rule: output and memory tags keep subscribe, publish only input raises nothing');
    ok(m.problems.length === 3 && m.problems.every((x) => /cannot be written from MQTT/.test(x)) && /nothing is sent/.test(m.problems[1]), 'input rule: one non-blocking warning per affected tag');
    ok(pj.tags[0].mqtt === 'both' && pj.tags[1].mqtt === 'sub', 'input rule: tag data is not changed'); }
  ok(wifiText({}) === '' && wifiText({ wssid: 'Shop', wpass: 'abcdefgh' }) === 'wssid=Shop\nwpass=abcdefgh\n', 'wifi setup: login lines, empty ssid sends nothing');
  ok(checkNet({ wssid: 'Shop', wpass: 'abc' }).length === 1 && checkNet({ wssid: 'Shop', wpass: '' }).length === 0 && checkNet({ wssid: 'a"b' }).length === 1 && checkNet({ wpass: 'abc' }).length === 0, 'wifi setup: ssid and password rules');
  ok(['Pump', '-a', 'a-', 'a_b', 'a.b'].every((host) => checkNet({ host }).length === 1) && checkNet({ host: 'a' }).length === 0, 'own network: web name rules');
  ok(netText({ mode: 2 }) === 'mode=2\nssid=\nip=\nhost=\n', 'own network text without a password has no pass line');

  // WiFi login over USB (editor/js/usbwifi.js, firmware serialWifiLine)
  {
    const uw = await import('../editor/js/usbwifi.js');
    const unhex = (h) => Buffer.from(h, 'hex').toString('utf8');
    const parts = (l) => l.trimEnd().split(' ');
    let p = parts(uw.wifiUsbLine('Shop WiFi', 'p@ss word"1'));
    ok(p[0] === 'ESPLADDER-WIFI' && unhex(p[1]) === 'Shop WiFi' && unhex(p[2]) === 'p@ss word"1' && uw.wifiUsbLine('a', 'bbbbbbbb').endsWith('\n'), 'usb wifi: the line carries a name with spaces and a password with quotes unchanged');
    p = parts(uw.wifiUsbLine('Café', ''));
    ok(unhex(p[1]) === 'Café' && p[2] === '-' && p.length === 3, 'usb wifi: non-ASCII goes as UTF-8 bytes, an empty password is a dash');
    ok(uw.checkWifiUsb('', 'abcdefgh') && uw.checkWifiUsb('x'.repeat(33), '') && uw.checkWifiUsb('Shop', 'abc') && uw.checkWifiUsb('Shop', 'x'.repeat(64)), 'usb wifi: empty or long names and short or long passwords are refused');
    ok(uw.checkWifiUsb('Shop', '') === null && uw.checkWifiUsb('Shop', 'abcdefgh') === null && uw.checkWifiUsb('x'.repeat(32), 'y'.repeat(63)) === null, 'usb wifi: an open network and the limits themselves are fine');
    ok(uw.checkWifiUsb('é'.repeat(17), '') !== null, 'usb wifi: the name limit is bytes, not characters');
    ok(uw.parseWifiReply('boot...\nIP 0.0.0.0, board x\n') === null && uw.parseWifiReply('x\nESPLADDER-WIFI OK\r\n').ok === true && uw.parseWifiReply('ESPLADDER-WIFI ERR ssid\n').err === 'ssid', 'usb wifi: board replies are found among its other output');
    // a fake Web Serial port that ignores the first line (still booting) then answers
    const fakePort = (answer) => {
      const q = []; let wake = null, writes = 0, signals = null;
      return {
        writes: () => writes, signals: () => signals,
        open: async () => {}, close: async () => {},
        setSignals: async (s) => { signals = s; },
        readable: { getReader: () => ({ read: () => new Promise((res) => { const go = () => (q.length ? res({ value: q.shift(), done: false }) : (wake = go)); go(); }), cancel: async () => { if (wake) { const w = wake; wake = null; q.push(new Uint8Array(0)); w(); } }, releaseLock() {} }) },
        writable: { getWriter: () => ({ write: async (b) => { writes++; if (writes >= 2 && Buffer.from(b).toString().startsWith('ESPLADDER-WIFI ')) { q.push(new TextEncoder().encode(answer)); if (wake) { const w = wake; wake = null; w(); } } }, releaseLock() {} }) },
      };
    };
    const withPort = async (port, fn) => {
      Object.defineProperty(globalThis, 'navigator', { value: { serial: { requestPort: async () => port } }, configurable: true });
      try { return await fn(); } finally { delete globalThis.navigator; }
    };
    let port = fakePort('boot\nESPLADDER-WIFI OK\n');
    let r = await withPort(port, () => uw.sendWifiOverUsb('Shop', 'abcdefgh', () => {}, 5000));
    ok(r.ok === true && port.writes() >= 2 && port.signals() && port.signals().dataTerminalReady === false && port.signals().requestToSend === false, 'usb wifi: the line is repeated until the board answers, and the cable lines are let go');
    port = fakePort('ESPLADDER-WIFI ERR password\n');
    r = await withPort(port, () => uw.sendWifiOverUsb('Shop', 'abcdefgh', () => {}, 5000));
    ok(r.err === 'password' && /password/.test(r.text), 'usb wifi: a refusal from the board is reported with its reason');
    r = await uw.sendWifiOverUsb('', 'abcdefgh');
    ok(r.err === 'input', 'usb wifi: a bad login is refused before any port is asked for');
    r = await uw.sendWifiOverUsb('Shop', 'abcdefgh');
    ok(r.err === 'unsupported', 'usb wifi: a page with no Web Serial says so');
    const fwUsb = fs.readFileSync(path.join(here, '../firmware/src/main.cpp'), 'utf8');
    const usbFn = fwUsb.slice(fwUsb.indexOf('static bool hexDecode'), fwUsb.indexOf('static void handleWifi()'));
    ok(/startsWith\(TAG\)/.test(usbFn) && /ssid\.length\(\) > 32/.test(usbFn) && /pass\.length\(\) < 8 \|\| pass\.length\(\) > 63/.test(usbFn) && /np\.begin\("net", false\)/.test(usbFn) && /ESPLADDER-WIFI ERR store/.test(usbFn) && !/prefs\./.test(usbFn.slice(usbFn.indexOf("static void serialWifiLine"))) && /ESP\.restart\(\)/.test(usbFn) && /ESPLADDER-WIFI OK/.test(usbFn) && /ESPLADDER-WIFI ERR/.test(usbFn),
      'firmware: the USB line is checked with the same limits, saved with the HTTP route\'s store, and answered');
    ok(/mqtt_loop\(\);\s*serialPoll\(\);/.test(fwUsb), 'firmware: the main loop reads the serial port');
    ok(!/Serial\.print[^;]*\bpass\b/.test(usbFn.replace(/"[^"]*"/g, '""')), 'firmware: the password is never printed');
    const fwv = (fwUsb.match(/#define FW_VERSION "([\d.]+)"/)?.[1] || '0').split('.').reduce((a, x) => a * 1000 + (+x || 0), 0);
    ok(fwv >= uw.WIFI_USB_FW.split('.').reduce((a, x) => a * 1000 + (+x || 0), 0), 'firmware version is at least the one that reads the USB line');
  }
  // Boards that need BOOT, and the silent board (editor/js/boothelp.js)
  {
    const bh = await import('../editor/js/boothelp.js');
    const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };
    // real esptool wording: 4.8.6 (read from its loader.py) and 5.0.0
    const tail = '\nFor troubleshooting steps visit: https://docs.espressif.com/projects/esptool/en/latest/troubleshooting.html\n*** [upload] Error 2\n';
    const yes = [
      'Connecting......____....._____\nA fatal error occurred: Failed to connect to ESP32: No serial data received.' + tail,
      'Chip is ESP32-S3\nA fatal error occurred: Failed to connect to ESP32-S3: Wrong boot mode detected (0x8)! The chip needs to be in download mode.' + tail,
      'A fatal error occurred: Failed to connect to ESP32: Invalid head of packet (0x36): Possible serial noise or corruption.' + tail,
      'Failed to connect to ESP32-C3: No serial data received.',
      '\x1b[31mA fatal error occurred: Failed to connect to ESP32: No serial data received.\x1b[0m' + tail,
      'esptool.py v4.8.6\nSerial port /dev/cu.usbmodem1101\nConnecting....\nTraceback...\nesptool.util.FatalError: Wrong boot mode detected (0x13)! The chip needs to be in download mode.',
    ];
    ok(yes.every((t) => bh.needsBoot(t)), 'boot help: esptool failing to connect is read as a board that is not in upload mode');
    const no = [
      '',
      'Writing at 0x00010000... (100 %)\nHash of data verified.\nHard resetting via RTS pin...\n[SUCCESS]',
      'src/main.cpp:12:5: error: \'foo\' was not declared in this scope\ncompilation terminated.\n*** [.pio/build/x/src/main.cpp.o] Error 1',
      'A fatal error occurred: Could not open /dev/cu.usbmodem1101, the port is busy or doesn\'t exist.\n(Resource busy)\n*** [upload] Error 2',
      'Error: Please specify `upload_port` for environment',
      'serial.serialutil.SerialException: [Errno 2] could not open port /dev/cu.usbmodem9: [Errno 2] No such file or directory: \'/dev/cu.usbmodem9\'',
      'PermissionError: [Errno 13] Permission denied: \'/dev/ttyUSB0\'',
      'A fatal error occurred: The chip stopped responding.',
      'Helper refused: 400 bad port',
    ];
    ok(no.every((t) => !bh.needsBoot(t)), 'boot help: a build error, a port in use, a missing port and a good upload are not read as BOOT: ' + no.map((t) => bh.needsBoot(t)).join());
    ok(bh.needsBoot(undefined) === false && bh.needsBoot(null) === false, 'boot help: no text is not a failure to connect');
    ok(bh.BOOT_TITLE === 'Hold the BOOT button' && bh.BOOT_STEPS === '1. Unplug the board.\n2. Hold BOOT while you plug it back in.\n3. Let go of BOOT.\n4. Press Try again.\n\nIf it has a RESET button, you can hold BOOT and tap RESET instead.' && bh.SILENT_TEXT === 'Unplug the board and plug it back in, or press RESET if it has one.', 'boot help: the words are the decided ones');
    const L = [{ port: '/dev/cu.A', desc: 'USB JTAG' }, { port: '/dev/cu.Bluetooth', desc: 'n/a' }];
    ok(bh.portAfterReplug(L, '/dev/cu.A') === '/dev/cu.A' && bh.portAfterReplug(L, '/dev/cu.OLD') === '/dev/cu.A' && bh.portAfterReplug(L, '') === '/dev/cu.A', 'boot help: the port stays, or the only board is used when the name changed');
    ok(bh.portAfterReplug([...L, { port: '/dev/cu.B', desc: 'CP210x' }], '/dev/cu.OLD') === '' && bh.portAfterReplug([], 'x') === '' && bh.portAfterReplug(null, 'x') === '', 'boot help: with two boards or none there is no guess');
    // remembered boards
    const st = mem();
    ok(!bh.needsBootBoard('b1', st) && (bh.rememberBoot('b1', st), bh.rememberBoot('b1', st), bh.rememberBoot('b2', st), bh.bootBoards(st).join() === 'b1,b2'), 'boot help: a board is remembered once');
    bh.forgetBoot('b1', st); bh.forgetBoot('zz', st);
    ok(bh.bootBoards(st).join() === 'b2' && bh.needsBootBoard('b2', st), 'boot help: forgetting removes only that board');
    ok(bh.bootBoards({ getItem: () => 'not json', setItem() {} }).length === 0 && bh.bootBoards({ getItem: () => '{"a":1}', setItem() {} }).length === 0, 'boot help: a damaged store is an empty one');
    // the upload loop
    const run = async (o) => {
      const calls = { ports: [], asks: [] };
      const outs = [...o.outs];
      const r = await bh.uploadWithBoot({ boardId: 'bd', route: o.route ?? '/dev/cu.A', storage: o.st, ports: async () => o.ports ?? L,
        ask: async (x) => { calls.asks.push(x); return o.answers.shift() || 'go'; },
        upload: async (port, onText) => { calls.ports.push(port); const [code, text] = outs.shift(); onText(text); return code; } });
      return { r, calls };
    };
    const BAD = yes[0], GOOD = 'Hard resetting via RTS pin...';
    let s1 = mem(), x = await run({ st: s1, outs: [[0, GOOD]], answers: [] });
    ok(x.r.code === 0 && x.calls.asks.length === 0 && !bh.needsBootBoard('bd', s1), 'boot help: a good upload asks nothing and remembers nothing');
    s1 = mem(); x = await run({ st: s1, outs: [[1, BAD], [0, GOOD]], answers: ['go'] });
    ok(x.r.code === 0 && x.calls.asks.length === 1 && x.calls.asks[0].ok === 'Try again' && !x.calls.asks[0].skip && x.calls.ports.length === 2 && bh.needsBootBoard('bd', s1), 'boot help: a failed connect shows the steps with Try again, uploads again and remembers the board');
    s1 = mem(); x = await run({ st: s1, outs: [[1, BAD]], answers: ['cancel'] });
    ok(x.r.cancelled === true && x.r.code === bh.BOOT_CANCELLED, 'boot help: Cancel on the steps stops the upload');
    s1 = mem(); x = await run({ st: s1, outs: [[2, 'error: x\ncompilation terminated.']], answers: [] });
    ok(x.r.code === 2 && x.calls.asks.length === 0 && !bh.needsBootBoard('bd', s1), 'boot help: a build error shows no steps and is not remembered');
    s1 = mem(); x = await run({ st: s1, outs: [[1, BAD], [1, BAD], [1, BAD], [0, GOOD]], answers: ['go', 'go', 'go'] });
    ok(x.r.code === 0 && x.calls.asks.length === 3, 'boot help: Try again goes on as long as the person tries');
    bh.rememberBoot('bd', (s1 = mem()));
    x = await run({ st: s1, outs: [[0, GOOD]], answers: ['go'] });
    ok(x.r.code === 0 && x.calls.asks.length === 1 && x.calls.asks[0].ok === 'Upload' && x.calls.asks[0].skip === true && bh.needsBootBoard('bd', s1), 'boot help: a remembered board shows the steps first with Upload, and a good upload keeps it remembered');
    bh.rememberBoot('bd', (s1 = mem()));
    x = await run({ st: s1, outs: [[0, GOOD]], answers: ['skip'] });
    ok(x.r.code === 0 && x.calls.asks.length === 1 && !bh.needsBootBoard('bd', s1), 'boot help: "This board does not need it" and a good upload forgets the board');
    bh.rememberBoot('bd', (s1 = mem()));
    x = await run({ st: s1, outs: [[1, BAD], [0, GOOD]], answers: ['skip', 'go'] });
    ok(x.r.code === 0 && x.calls.asks.length === 2 && x.calls.asks[1].ok === 'Try again' && bh.needsBootBoard('bd', s1), 'boot help: skipping the steps and failing to connect keeps the board remembered and asks again');
    bh.rememberBoot('bd', (s1 = mem()));
    x = await run({ st: s1, outs: [], answers: ['cancel'] });
    ok(x.r.cancelled && x.calls.ports.length === 0, 'boot help: Cancel on the first steps uploads nothing');
    s1 = mem(); x = await run({ st: s1, route: '/dev/cu.OLD', outs: [[1, BAD], [0, GOOD]], answers: ['go'] });
    ok(x.calls.ports.join() === '/dev/cu.A,/dev/cu.A', 'boot help: the port that has a new name after a replug is used: ' + x.calls.ports.join());
    s1 = mem(); x = await run({ st: s1, route: '', outs: [[0, GOOD]], answers: [] });
    ok(x.calls.ports.join() === '', 'boot help: no port picked stays the tool\'s own choice');
    s1 = mem(); x = await run({ st: s1, route: 'wifi:10.0.0.5', outs: [[0, GOOD]], answers: [] });
    ok(x.calls.ports.join() === 'wifi:10.0.0.5', 'boot help: a WiFi route is left alone');
    ok(bh.waitText('Waiting for the board', 9999) === 'Waiting for the board' && bh.waitText('Waiting for the board', 10000) === bh.SILENT_TEXT, 'boot help: the waiting text changes after 10 seconds');
    const nst = { cancelled: false }; setTimeout(() => { nst.cancelled = true; }, 150);
    const t0 = Date.now(); await bh.nap(5000, nst);
    ok(Date.now() - t0 < 1000, 'boot help: a cancelled wait ends at once');
  }
  // Program over USB (editor/js/usbprog.js, firmware serialProgLine)
  {
    const up = await import('../editor/js/usbprog.js');
    const prog = Uint8Array.from({ length: 300 }, (_, i) => (i * 7 + 3) & 255);   // 5 chunks, the last one short
    // a fake board that follows the protocol: ignores BEGIN while "booting", can drop one ACK, can refuse the end
    const fakeBoard = ({ bootLines = 0, dropAckAt = -1, endErr = null, beginErr = null } = {}) => {
      const q = []; let wake = null, closed = false, boot = bootLines;
      let buf = null, len = 0, got = 0, name = '', dropped = false, loaded = null, begins = 0, dataLines = 0;
      const say = (t) => { q.push(new TextEncoder().encode(t + '\n')); if (wake) { const w = wake; wake = null; w(); } };
      const onLine = (l) => {
        const [, verb, a, b] = /^ESPLADDER-PROG (\w+)(?: (\S+))?(?: (\S+))?/.exec(l) || [];
        if (verb === 'BEGIN') {
          begins++;
          if (boot > 0) { boot--; return; }
          if (beginErr) return say(`ESPLADDER-PROG ERR ${beginErr}`);
          len = +a; buf = new Uint8Array(len); got = 0; name = b === '-' ? '' : Buffer.from(b, 'hex').toString();
          say('ESPLADDER-PROG READY');
        } else if (verb === 'DATA') {
          dataLines++;
          const off = +a, chunk = Buffer.from(b, 'hex');
          if (off + chunk.length === got) return say(`ESPLADDER-PROG ACK ${got}`);   // a repeated chunk
          if (off !== got) return say('ESPLADDER-PROG ERR order');
          buf.set(chunk, got); got += chunk.length;
          if (dropAckAt === off && !dropped) { dropped = true; return; }
          say(`ESPLADDER-PROG ACK ${got}`);
        } else if (verb === 'END') {
          if (got !== len) return say('ESPLADDER-PROG ERR short');
          if (endErr) return say(`ESPLADDER-PROG ERR ${endErr}`);
          loaded = { bytes: buf, name }; say('ESPLADDER-PROG OK 12345');
        }
      };
      return {
        state: () => ({ loaded, begins, dataLines }),
        open: async () => {}, close: async () => {}, setSignals: async () => {},
        readable: { getReader: () => ({ read: () => new Promise((res) => { const go = () => (q.length ? res({ value: q.shift(), done: false }) : closed ? res({ done: true }) : (wake = go)); go(); }), cancel: async () => { closed = true; if (wake) { const w = wake; wake = null; w(); } }, releaseLock() {} }) },
        writable: { getWriter: () => ({ write: async (b) => { for (const l of Buffer.from(b).toString().split('\n')) if (l.trim()) onLine(l.trim()); }, releaseLock() {} }) },
      };
    };
    ok(up.progUsbBegin(300, 'Pump 1') === `ESPLADDER-PROG BEGIN 300 ${Buffer.from('Pump 1').toString('hex')}\n` && up.progUsbBegin(300, '') === 'ESPLADDER-PROG BEGIN 300 -\n', 'usb program: BEGIN carries the length and the name as hex, or a dash');
    ok(up.progUsbData(64, Uint8Array.from([0, 1, 254, 255])) === 'ESPLADDER-PROG DATA 64 0001feff\n' && up.progUsbData(0, new Uint8Array(up.CHUNK_BYTES)).length < 200, 'usb program: a chunk line is hex with its offset and stays short enough for the board\'s serial buffer');
    ok(up.parseProgLine('ESPLADDER-PROG READY').kind === 'READY' && up.parseProgLine('ESPLADDER-PROG ACK 64').n === 64 && up.parseProgLine('ESPLADDER-PROG OK 99').crc === 99 && up.parseProgLine('ESPLADDER-PROG ERR 9').code === 9 && up.parseProgLine('ESPLADDER-PROG ERR order').code === 'order' && up.parseProgLine('IP 0.0.0.0, board x') === null && up.parseProgLine('ESPLADDER-WIFI OK') === null, 'usb program: board replies are read, numbers stay numbers, other output is ignored');
    let board = fakeBoard();
    let r = await up.sendProgramOverUsb(board, prog, 'Pump 1', () => {}, 5000);
    let st = board.state();
    ok(r.ok === true && r.crc === 12345 && st.loaded && Buffer.from(st.loaded.bytes).equals(Buffer.from(prog)) && st.loaded.name === 'Pump 1' && st.dataLines === 5, 'usb program: every byte and the name arrive, in 5 chunks');
    board = fakeBoard({ bootLines: 2 });
    r = await up.sendProgramOverUsb(board, prog, 'x', () => {}, 8000);
    ok(r.ok === true && board.state().begins === 3, 'usb program: BEGIN is repeated while the board is still starting up');
    board = fakeBoard({ dropAckAt: 128 });
    r = await up.sendProgramOverUsb(board, prog, 'x', () => {}, 8000);
    st = board.state();
    ok(r.ok === true && st.dataLines === 6 && Buffer.from(st.loaded.bytes).equals(Buffer.from(prog)), 'usb program: a lost ACK repeats the chunk and the board does not add it twice');
    r = await up.sendProgramOverUsb(fakeBoard({ endErr: 9 }), prog, 'x', () => {}, 5000);
    ok(r.err === 9, 'usb program: a library error number from the board comes back as a number');
    r = await up.sendProgramOverUsb(fakeBoard({ beginErr: 'memory' }), prog, 'x', () => {}, 5000);
    ok(r.err === 'memory' && /memory/.test(r.text), 'usb program: a refusal word from the board comes back with words');
    r = await up.sendProgramOverUsb(null, prog, 'x');
    ok(r.err === 'cancelled', 'usb program: no port picked is reported');
    r = await up.sendProgramOverUsb(fakeBoard({ bootLines: 1000 }), prog, 'x', () => {}, 1500);
    ok(r.err === 'silent' && /0\.2\.27/.test(r.text), 'usb program: a board that never answers is called out with the firmware it needs');
    const fwProg = fs.readFileSync(path.join(here, '../firmware/src/main.cpp'), 'utf8');
    const progFn = fwProg.slice(fwProg.indexOf('static uint8_t* spBuf'), fwProg.indexOf('static void handleWifi()'));
    ok(/loadProgram\(spBuf, spWant, true, false\)/.test(progFn) && /ESPLADDER-PROG /.test(progFn) && /"ERR size"/.test(progFn) && /"READY"/.test(progFn) && /millis\(\) - spLast > 10000\) spDrop\(\)/.test(progFn) && /serialProgLine\(l\.substring\(15\)\)/.test(progFn), 'firmware: the USB program lines are answered, the program is saved like a WiFi download, and a stalled transfer is dropped');
    ok(/delay\(spBuf \|\| millis\(\) - prLast < 3000 \|\| uh\.st != UH_IDLE \? 1 : 20\)/.test(fwProg), 'firmware: the main loop polls the serial port quickly while a program is arriving');
    const fwv2 = (fwProg.match(/#define FW_VERSION "([\d.]+)"/)?.[1] || '0').split('.').reduce((a, x) => a * 1000 + (+x || 0), 0);
    ok(fwv2 >= up.PROG_USB_FW.split('.').reduce((a, x) => a * 1000 + (+x || 0), 0), 'firmware version is at least the one that reads the USB program');
    const appSrc = fs.readFileSync(path.join(here, '../editor/js/app.js'), 'utf8');
    ok(/const usb = !route\.startsWith\('wifi:'\) && !route\.startsWith\('aota:'\)/.test(appSrc) && /pushProgramUsb\(usbPort\)/.test(appSrc), 'editor: Download goes through the cable when a USB port is the route beside it');
    ok(appSrc.indexOf('await pickUsbPort()') < appSrc.indexOf('await ensureLibFirmware()', appSrc.indexOf('await pickUsbPort()')) && appSrc.indexOf('await pickUsbPort()') < appSrc.indexOf('await confirmDownload(', appSrc.indexOf('await pickUsbPort()')), 'editor: the USB port picker opens before anything is awaited, because it only opens from a click');
  }
  // Board facts and run/stop over USB (editor/js/usbinfo.js, firmware serialLine ESPLADDER-INFO / ESPLADDER-RUN)
  {
    const ui = await import('../editor/js/usbinfo.js');
    const fake = ({ boot = 0, silent = false } = {}) => {
      const q = []; let wake = null, closed = false, left = boot, run = false;
      const say = (t) => { q.push(new TextEncoder().encode(t + '\n')); if (wake) { const w = wake; wake = null; w(); } };
      const onLine = (l) => {
        if (silent) return say('ets Jun  8 2016 00:22:57 rst:0x1 (POWERON_RESET)');   // something else on the port
        if (left > 0) { left--; return; }
        if (l === 'ESPLADDER-INFO') return say(`ESPLADDER-INFO {"app":"espLadder","fw":"0.3.0","board":"relay_s3","run":${run},"wifiset":false,"libs":{"dht":"abc"}}`);
        const m = /^ESPLADDER-RUN ([01])$/.exec(l);
        if (m) { run = m[1] === '1'; return say(`ESPLADDER-RUN OK ${run ? 1 : 0}`); }
      };
      return {
        open: async () => { closed = false; }, close: async () => {}, setSignals: async () => {},
        readable: { getReader: () => ({ read: () => new Promise((res) => { const go = () => (q.length ? res({ value: q.shift(), done: false }) : closed ? res({ done: true }) : (wake = go)); go(); }), cancel: async () => { closed = true; if (wake) { const w = wake; wake = null; w(); } }, releaseLock() {} }) },
        writable: { getWriter: () => ({ write: async (b) => { for (const l of Buffer.from(b).toString().split('\n')) if (l.trim()) onLine(l.trim()); }, releaseLock() {} }) },
      };
    };
    ok(ui.usbInfoLine() === 'ESPLADDER-INFO\n' && ui.usbRunLine(true) === 'ESPLADDER-RUN 1\n' && ui.usbRunLine(false) === 'ESPLADDER-RUN 0\n', 'usb info: the request lines');
    ok(ui.parseInfoLine('ESPLADDER-INFO {"run":true}').info.run === true && ui.parseInfoLine('ESPLADDER-RUN OK 0').run === false && ui.parseInfoLine('ESPLADDER-INFO {bad') === null && ui.parseInfoLine('hello') === null, 'usb info: answers are parsed, anything else is ignored');
    let r = await ui.usbInfo(fake({ boot: 2 }), 4000);
    ok(r.ok && r.info.board === 'relay_s3' && r.info.wifiset === false && r.info.libs.dht === 'abc', 'usb info: the board answers after it has booted');
    r = await ui.usbInfo(fake({ silent: true }), 1200);
    ok(!r.ok && r.silent === true, 'usb info: a board with no espLadder on it is reported as silent (Download offers to install it)');
    const fb = fake();
    r = await ui.usbSetRun(fb, true, 3000);
    ok(r.ok && r.run === true && (await ui.usbInfo(fb, 3000)).info.run === true, 'usb run: run and the state read back');
    r = await ui.usbSetRun(fake({ silent: true }), false, 1200);
    ok(!r.ok && /0\.3\.0/.test(r.text), 'usb run: a board that does not answer names the firmware it needs');
    const fw = fs.readFileSync(path.join(here, '../firmware/src/main.cpp'), 'utf8');
    ok(/l == "ESPLADDER-INFO"/.test(fw) && /Serial\.println\(infoJson\(\)\)/.test(fw) && /ESPLADDER-RUN OK/.test(fw) && /static void handleInfo\(\) \{ sendJson\(200, infoJson\(\)\); \}/.test(fw), 'firmware: USB and WiFi give the same board facts, and USB can run and stop');
    ok(/"wifiset/.test(fw) && /"joined/.test(fw), 'firmware: the board says whether it has a WiFi login');
    const fwv = (fw.match(/#define FW_VERSION "([\d.]+)"/)?.[1] || '0').split('.').reduce((a, x) => a * 1000 + (+x || 0), 0);
    ok(fwv >= ui.USB_INFO_FW.split('.').reduce((a, x) => a * 1000 + (+x || 0), 0), 'firmware version is at least the one that answers USB info');
    const app = fs.readFileSync(path.join(here, '../editor/js/app.js'), 'utf8');
    const menu = app.slice(app.indexOf('function openControllerMenu()'), app.indexOf('function openHelpMenu()'));
    ok(!/label: 'Download'|label: 'Run'|label: 'Stop'|Check connection|Compact the data table/.test(menu) && /Restart controller\.\.\./.test(menu) && /Read program from controller\.\.\./.test(menu) && /Forces\.\.\./.test(menu) && /Controller Properties\.\.\./.test(menu), 'Controller menu: no Download, Run, Stop, Check connection or Compact; keeps restart, read back, forces and Controller Properties');
    ok(!/id="fwPort"/.test(app) && /function routeLabel/.test(app), 'one picker: the Firmware card has no Upload via of its own');
    ok(!/wifiDevs\.length === 1 \? wifiDevs\[0\]/.test(app), 'discovery never switches to another board on its own');
    const dl = app.slice(app.indexOf('async function downloadNow()'), app.indexOf('// On entering Online mode'));
    ok(/usbPort = await usbPrepare\(usbPort\)/.test(dl) && dl.indexOf('await pickUsbPort(') < dl.indexOf('usbPrepare('), 'Download over USB checks what is missing (firmware, WiFi, libraries) after the port is picked');
    const prep = app.slice(app.indexOf('async function usbPrepare('), app.indexOf('// On entering Online mode'));
    ok(prep.indexOf('Install espLadder') < prep.indexOf('askWifiUsb()') && prep.indexOf('askWifiUsb()') < prep.indexOf('confirmLibFirmware('), 'Download over USB: firmware, then WiFi, then library firmware');
    ok(/hasWifi\(b\) && !info\.wifiset/.test(prep), 'WiFi is only asked for when the board definition lists it');
    ok(!/dismissedRequires/.test(app) && (app.match(/'Not now'/g) || []).length === 1 && /usbLiveReady/.test(app.slice(app.indexOf("cancel: 'Not now'") - 1500, app.indexOf("cancel: 'Not now'"))), 'a board\'s libraries are added without a "Not now" popup (the one "Not now" left is the update question for Online over USB)');
    const html = fs.readFileSync(path.join(here, '../editor/index.html'), 'utf8');
    ok(html.indexOf('id="btnRunStop"') > 0 && html.indexOf('id="btnRunStop"') < html.indexOf('id="btnDownload"'), 'top bar: Run/Stop sits beside Download');
  }
  // Read the project copy over USB (editor/js/usbproj.js, firmware serialProjLine)
  {
    const upj = await import('../editor/js/usbproj.js');
    const stored = Uint8Array.from({ length: 450 }, (_, i) => (i * 11 + 5) & 255);   // 3 pieces: 192, 192, 66
    // a fake board that follows the protocol: ignores INFO while "booting", can drop one answer
    const fakeBoard = ({ bootLines = 0, dropGetAt = -1, proj = stored, rangeErr = false } = {}) => {
      const q = []; let wake = null, closed = false, boot = bootLines, dropped = false, gets = 0;
      const say = (t) => { q.push(new TextEncoder().encode(t + '\n')); if (wake) { const w = wake; wake = null; w(); } };
      const onLine = (l) => {
        if (l === 'ESPLADDER-PROJ INFO') { if (boot > 0) { boot--; return; } return say(`ESPLADDER-PROJ INFO 1 3122065334 ${proj ? proj.length : 0} 0.2.28`); }
        const m = /^ESPLADDER-PROJ GET (\d+) (\d+)$/.exec(l);
        if (!m) return say('ESPLADDER-PROJ ERR format');
        gets++;
        const off = +m[1], n = Math.min(+m[2], proj.length - off);
        if (rangeErr) return say('ESPLADDER-PROJ ERR range');
        if (dropGetAt === off && !dropped) { dropped = true; return; }
        say(`ESPLADDER-PROJ DATA ${off} ${Buffer.from(proj.subarray(off, off + n)).toString('hex')}`);
      };
      return {
        gets: () => gets,
        open: async () => {}, close: async () => {}, setSignals: async () => {},
        readable: { getReader: () => ({ read: () => new Promise((res) => { const go = () => (q.length ? res({ value: q.shift(), done: false }) : closed ? res({ done: true }) : (wake = go)); go(); }), cancel: async () => { closed = true; if (wake) { const w = wake; wake = null; w(); } }, releaseLock() {} }) },
        writable: { getWriter: () => ({ write: async (b) => { for (const l of Buffer.from(b).toString().split('\n')) if (l.trim()) onLine(l.trim()); }, releaseLock() {} }) },
      };
    };
    ok(upj.projUsbInfo() === 'ESPLADDER-PROJ INFO\n' && upj.projUsbGet(192, 192) === 'ESPLADDER-PROJ GET 192 192\n', 'usb read: the request lines');
    const pi = upj.parseProjLine('ESPLADDER-PROJ INFO 1 3122065334 450 0.2.28');
    ok(pi.kind === 'INFO' && pi.hasProgram === true && pi.crc === 3122065334 && pi.proj === 450 && pi.fw === '0.2.28', 'usb read: the INFO answer is read');
    const pd = upj.parseProjLine('ESPLADDER-PROJ DATA 192 00ff10');
    ok(pd.kind === 'DATA' && pd.off === 192 && Buffer.from(pd.bytes).equals(Buffer.from([0, 255, 16])) && upj.parseProjLine('ESPLADDER-PROJ ERR range').code === 'range' && upj.parseProjLine('ESPLADDER-PROG READY') === null && upj.parseProjLine('IP 0.0.0.0') === null, 'usb read: data, errors and other board output');
    let r = await upj.readProjectOverUsb(fakeBoard(), () => {}, 5000);
    ok(r.ok === true && Buffer.from(r.bytes).equals(Buffer.from(stored)) && r.info.crc === 3122065334 && r.info.proj === 450 && r.info.fw === '0.2.28', 'usb read: every byte of the stored copy arrives in 3 pieces, with the info a WiFi read gives');
    let b = fakeBoard({ bootLines: 2 });
    r = await upj.readProjectOverUsb(b, () => {}, 8000);
    ok(r.ok === true, 'usb read: INFO is repeated while the board is still starting up');
    b = fakeBoard({ dropGetAt: 192 });
    r = await upj.readProjectOverUsb(b, () => {}, 8000);
    ok(r.ok === true && Buffer.from(r.bytes).equals(Buffer.from(stored)) && b.gets() === 4, 'usb read: a lost answer asks for that piece again');
    r = await upj.readProjectOverUsb(fakeBoard({ proj: null }), () => {}, 5000);
    ok(r.ok === true && r.bytes === null && r.info.proj === 0, 'usb read: a board with no stored copy says so');
    r = await upj.readProjectOverUsb(fakeBoard({ rangeErr: true }), () => {}, 5000);
    ok(r.err === 'range' && /changed/.test(r.text), 'usb read: a refusal from the board comes back with words');
    r = await upj.readProjectOverUsb(fakeBoard({ bootLines: 1000 }), () => {}, 1500);
    ok(r.err === 'silent' && /0\.2\.28/.test(r.text), 'usb read: a board that never answers is called out with the firmware it needs');
    r = await upj.readProjectOverUsb(null);
    ok(r.err === 'cancelled', 'usb read: no port picked is reported');
    const fwR = fs.readFileSync(path.join(here, '../firmware/src/main.cpp'), 'utf8');
    const projFn = fwR.slice(fwR.indexOf('static void serialProjLine'), fwR.indexOf('static void serialLine'));
    ok(/rest == "INFO"/.test(projFn) && /projectSize\(\)/.test(projFn) && /LittleFS\.open\(PROJECT_PATH, "r"\)/.test(projFn) && /"ESPLADDER-PROJ DATA "/.test(projFn) && /n > \(long\)PR_CHUNK/.test(projFn) && /prReply\("ERR range"\)/.test(projFn), 'firmware: the USB project read answers INFO and bounded GET pieces from the stored copy');
    ok(/startsWith\("ESPLADDER-PROJ "\)\) serialProjLine/.test(fwR) && /millis\(\) - prLast < 3000 \|\| uh\.st != UH_IDLE \? 1 : 20/.test(fwR) && /PR_CHUNK = (\d+)/.exec(fwR)[1] == upj.PROJ_CHUNK, 'firmware: PROJ lines are routed, the serial port is polled quickly while one is read, and the piece size matches the editor');
    const fwv3 = (fwR.match(/#define FW_VERSION "([\d.]+)"/)?.[1] || '0').split('.').reduce((a, x) => a * 1000 + (+x || 0), 0);
    ok(fwv3 >= upj.PROJ_USB_FW.split('.').reduce((a, x) => a * 1000 + (+x || 0), 0), 'firmware version is at least the one that answers the USB project read');
    const appS = fs.readFileSync(path.join(here, '../editor/js/app.js'), 'utf8');
    ok(/id="rdVia"/.test(appS) && /readProjectOverUsb\(port/.test(appS), 'editor: Read program from controller can read over USB');
  }
  // USB through the helper's serial bridge (editor/js/helperserial.js, helper/serialbridge.py): any browser, not only Web Serial
  {
    const hs = await import('../editor/js/helperserial.js');
    const up = await import('../editor/js/usbprog.js');
    const ports = [{ port: '/dev/cu.Bluetooth-Incoming-Port', desc: 'n/a' }, { port: '/dev/cu.usbserial-0001', desc: 'CP2102 USB to UART' }];
    ok(hs.chooseHelperPort(ports, '').port === '/dev/cu.usbserial-0001', 'helper serial: with no choice, the one real USB port is used and the Bluetooth port is ignored');
    ok(hs.chooseHelperPort(ports, '/dev/cu.usbserial-0001').port === '/dev/cu.usbserial-0001' && hs.chooseHelperPort(ports, '/dev/cu.gone').error, 'helper serial: a port picked beside Download is used, a missing one is reported');
    ok(hs.chooseHelperPort([], '').error && hs.chooseHelperPort([...ports, { port: '/dev/cu.usbmodem1', desc: 'ESP32-S3' }], '').error, 'helper serial: no board, or more than one, asks the person to pick');
    ok(hs.helperSerialSupported({ serial: true, pio: '6.2.0' }) && !hs.helperSerialSupported({ serial: true, pio: null }) && !hs.helperSerialSupported({ ver: 9, pio: '6' }) && !hs.helperSerialSupported(null), 'helper serial: needs a helper that has the bridge and PlatformIO to run it');
    // a pretend helper in front of a pretend board: the whole program goes through HelperPort and base64
    const b64 = (u8) => Buffer.from(u8).toString('base64');
    const q = []; let wake = null, buf = '', got = 0, len = 0, closedByEditor = false, loaded = null;
    const bsay = (t) => { q.push(Buffer.from(t + '\n')); if (wake) { const w = wake; wake = null; w(); } };
    const onLine = (l) => {
      const [, verb, a, b] = /^ESPLADDER-PROG (\w+)(?: (\S+))?(?: (\S+))?/.exec(l) || [];
      if (verb === 'BEGIN') { len = +a; loaded = new Uint8Array(len); got = 0; bsay('ESPLADDER-PROG READY'); }
      else if (verb === 'DATA') { const c = Buffer.from(b, 'hex'); if (+a === got) { loaded.set(c, got); got += c.length; } bsay(`ESPLADDER-PROG ACK ${got}`); }
      else if (verb === 'END') bsay('ESPLADDER-PROG OK 777');
    };
    const realFetch = globalThis.fetch;
    const reply = (o, status = 200) => ({ ok: status < 400, status, json: async () => o });
    globalThis.fetch = async (u, init = {}) => {
      if (u === '/api/serial/open') return reply({ id: 'abc' });
      if (u.startsWith('/api/serial/write')) { buf += Buffer.from(init.body, 'base64').toString(); let i; while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); } return reply({ ok: true }); }
      if (u.startsWith('/api/serial/read')) {
        if (!q.length) await new Promise((r) => { wake = r; setTimeout(r, 60); });
        return reply({ data: q.length ? b64(Buffer.concat(q.splice(0))) : '', closed: false });
      }
      if (u.startsWith('/api/serial/close')) { closedByEditor = true; return reply({ ok: true }); }
      throw new Error('unexpected ' + u);
    };
    try {
      const prog = Uint8Array.from({ length: 200 }, (_, i) => (i * 5 + 1) & 255);
      const port = new hs.HelperPort('/dev/cu.usbserial-0001');
      const r = await up.sendProgramOverUsb(port, prog, 'Pump', () => {}, 5000);
      ok(r.ok === true && r.crc === 777 && Buffer.from(loaded).equals(Buffer.from(prog)), 'helper serial: a program goes through the helper bridge byte for byte');
      ok(closedByEditor, 'helper serial: the port is closed on the helper when the transfer ends');
    } finally { globalThis.fetch = realFetch; }
    // the helper itself: unknown ports and sessions are refused, and POSTs need the right origin
    const srv = spawn(process.execPath, [path.join(here, '../helper/serve.js')], { env: { ...process.env, PORT: '9197', ESPLADDER_NO_OPEN: '1' }, stdio: 'ignore' });
    try {
      for (let i = 0; i < 60; i++) { try { if ((await fetch('http://localhost:9197/api/env')).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 100)); }
      const env = await (await fetch('http://localhost:9197/api/env')).json();
      ok(env.serial === true && env.ver >= 10, 'the helper says it has the serial bridge');
      const post = (p, body, origin = 'http://localhost:9197') => fetch(`http://localhost:9197${p}`, { method: 'POST', headers: { ...(origin ? { Origin: origin } : {}), 'Content-Type': 'text/plain' }, body });
      let r = await post('/api/serial/open', JSON.stringify({ port: '/etc/passwd', baud: 115200 }));
      ok(r.status === 409 && (await r.json()).error, 'the helper refuses to open anything that is not a serial port');
      r = await post('/api/serial/read?id=nope&wait=0', '');
      ok(r.status === 404, 'the helper refuses a port session it does not know');
      r = await post('/api/serial/open', JSON.stringify({ port: '/dev/cu.x' }), 'http://evil.example');
      ok(r.status === 403, 'the serial bridge only takes requests from the editor page');
    } finally { srv.kill(); }
    // Windows-specific: Bluetooth serial ports (hwid starts with BTHENUM\) are filtered out of the port list
    const serveSrc = fs.readFileSync(path.join(here, '../helper/serve.js'), 'utf8');
    ok(/win32.*BTHENUM|BTHENUM.*win32/s.test(serveSrc), 'helper serial: Windows Bluetooth ports (BTHENUM hwid) are filtered from the port list');
    // Windows-specific: Python beside pio may be in the parent of Scripts\ (e.g. Python39\python.exe when pio is in Python39\Scripts\pio.exe)
    ok(/\.\..*python\.exe|python\.exe.*\.\./s.test(serveSrc), 'helper serial: bridgePython looks one directory up from Scripts for python.exe on Windows');
  }
  {
    const fwSrc = fs.readFileSync(path.join(here, '../firmware/src/main.cpp'), 'utf8');
    ok(/dnsServer\.start\(53, "\*", apIp\)/.test(fwSrc) && /dnsServer\.processNextRequest\(\)/.test(fwSrc), 'firmware answers every name with its own address on its own network');
    ok(['/generate_204', '/gen_204', '/hotspot-detect.html', '/ncsi.txt', '/connecttest.txt'].every((u) => fwSrc.includes(`server.on("${u}"`)), 'firmware answers the phone internet checks');
    ok(/uri\(\)\.startsWith\("\/api\/"\)\) server\.send\(404/.test(fwSrc), 'unknown /api paths still return 404 (older firmware detection)');
  }
  ok(/EMBED_NAME\[\] = "";/.test(EMPTY_EMBED_HEADER), 'empty embedded header has an empty name');
}
{
  const img = Buffer.alloc(50000); for (let i = 0; i < img.length; i++) img[i] = (i * 31 + 7) & 255; img[0] = 0xe9;
  const f = path.join(os.tmpdir(), 'espota-test.bin'); fs.writeFileSync(f, img);
  for (const pw of ['', 'secret']) {
    const dev = startMockOta({ password: pw, port: 3232 });
    await new Promise((r) => setTimeout(r, 100));
    let err = null; try { await espotaSend({ host: '127.0.0.1', password: pw, file: f }); } catch (e) { err = e; }
    ok(!err && dev.ok && dev.received.equals(img), `Arduino OTA sends the image${pw ? ' with a password' : ''}${err ? ': ' + err.message : ''}`);
    dev.close(); await new Promise((r) => setTimeout(r, 100));
  }
  const dev2 = startMockOta({ password: 'secret', port: 3232 });
  await new Promise((r) => setTimeout(r, 100));
  let bad = null; try { await espotaSend({ host: '127.0.0.1', password: 'wrong', file: f }); } catch (e) { bad = e; }
  ok(bad && /password/i.test(bad.message), 'Arduino OTA reports a wrong password');
  dev2.close();
}

// ---- everything over USB (editor/js/usblink.js, editor/js/device.js), against the fake port test/mock_usb.js ----
{
  const ul = await import('../editor/js/usblink.js');
  const dv = await import('../editor/js/device.js');
  const { createMockUsb } = await import('./mock_usb.js');
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const crcHex = (u8) => crc32(u8).toString(16).padStart(8, '0');
  // the lines
  ok(ul.beginLine(7, 'POST', '/api/run', 1, 'text/plain') === 'ESPLADDER-HTTP BEGIN 7 POST /api/run 1 text/plain\n' && ul.beginLine(7, 'GET', '/api/info', 0, '') === 'ESPLADDER-HTTP BEGIN 7 GET /api/info 0 -\n', 'usb http: BEGIN lines');
  ok(ul.dataLine(7, 192, new Uint8Array([1, 2, 3])) === 'ESPLADDER-HTTP DATA 7 192 AQID\n', 'usb http: DATA lines carry offset and standard base64 with padding');
  ok(ul.parseLine('ESPLADDER-HTTP READY 9').kind === 'READY' && ul.parseLine('ESPLADDER-HTTP ACK 9 192').n === 192 && ul.parseLine('ESPLADDER-HTTP RES 9 200 application/json').status === 200 && ul.parseLine('ESPLADDER-HTTP RES 9 404 -').type === ''
    && ul.parseLine('ESPLADDER-HTTP PART 9 384 AQID').off === 384 && ul.parseLine('ESPLADDER-HTTP DONE 9 3 55bc801d').crc === 0x55bc801d && ul.parseLine('ESPLADDER-HTTP ERR 9 busy\r').word === 'busy', 'usb http: board lines are read');
  ok(!ul.parseLine('I (123) wifi: connected') && !ul.parseLine('ESPLADDER-HTTP ACK x 1') && !ul.parseLine('ESPLADDER-HTTP DONE 9 3 XYZ') && !ul.parseLine('ESPLADDER-HTTP READY 0') && !ul.parseLine('ESPLADDER-HTTP READY 70000') && !ul.parseLine('ESPLADDER-HTTP PART 9 0 not base64!'), 'usb http: log lines and damaged lines are ignored');
  { const fd = new FormData(); fd.append('program', new Blob([new Uint8Array([1, 2, 3])]), 'p.ldr');
    const b = await ul.bodyBytes(fd);
    ok(/^multipart\/form-data;\s*boundary=/.test(b.type) && b.bytes.length > 3 && !(await ul.bodyBytes('', {})).bytes.length && (await ul.bodyBytes('x', { 'Content-Type': 'text/plain' })).type === 'text/plain', 'usb http: a FormData body becomes bytes and a multipart type'); }

  const mk = spawn(process.execPath, [path.join(here, 'mock_device.js'), '9241'], { stdio: 'ignore' });
  const wifi = spawn(process.execPath, [path.join(here, 'mock_device.js'), '9242'], { stdio: 'ignore' });   // the WiFi address that must stay untouched
  await new Promise((r) => setTimeout(r, 700));
  const B = 'http://127.0.0.1:9241', WIFI = '127.0.0.1:9242';
  const seen = []; const realFetch = globalThis.fetch;
  globalThis.fetch = (u, o) => { seen.push(String(u)); return realFetch(u, o); };
  const port = createMockUsb({ base: B });
  ul.setResolver(async (name) => (name === '/dev/cu.gone' ? null : port));
  ul.setIdleMs(150); ul.setBootMs(300);
  const H = 'usb:/dev/cu.mock';
  const jj = (u) => realFetch(B + u).then((r) => r.json());
  try {
    await jj('/mock/fw?v=0.6.0');
    port.noise = true;
    // every function of device.js, once, with log lines in between
    const prog = compileProject(newProject(v3), v3).bytes;
    let r = await dv.getInfo(H);
    ok(r.app === 'espLadder' && r.usbhttp === true && r.fw === '0.6.0', 'usb: getInfo');
    r = await dv.sendProgram(H, prog, false, 'My project');
    ok(r.ok === true && port.requests.some((q) => q.path.startsWith('/api/programbin?name=My%20project') && /^multipart\/form-data;boundary=/.test(q.type)), 'usb: sendProgram goes up as multipart over several 192 byte pieces, with the name percent-encoded');
    ok(port.lines.some((l) => /^ESPLADDER-HTTP BEGIN \d+ POST \/api\/programbin\?name=My%20project \d+ multipart\/form-data;boundary=\S+$/.test(l)) && port.lines.filter((l) => / DATA /.test(l)).every((l) => Buffer.from(l.split(' ')[4], 'base64').length <= 192), 'usb: the BEGIN line has no spaces in its fields and no DATA piece is over 192 bytes');
    r = await dv.sendProgram(H, prog, true, 'My project');
    ok(r.ok === true && r.keep === true, 'usb: a bumpless download');
    ok((await dv.getState(H)).n > 0 && (await dv.setRun(H, true)).run === true && (await dv.getState(H)).run === true, 'usb: getState and setRun');
    ok((await dv.setRun(H, false)).run === false, 'usb: setRun stops');
    r = await dv.setMqtt(H, 'enabled=0\nhost=broker.local\nport=1883\n');
    ok(r.host === 'broker.local' && (await dv.getMqtt(H)).host === 'broker.local', 'usb: setMqtt and getMqtt');
    ok((await dv.setMqttTpl(H, 'a/{name}')).ok && await dv.getMqttTpl(H) === 'a/{name}', 'usb: the MQTT template, as text');
    ok((await dv.setMqttMap(H, 'Motor\nStart\n')).tags === 2, 'usb: setMqttMap');
    ok((await dv.setForces(H, 'on 1\nf 5 1\n')).ok && (await dv.getForces(H)).includes('f 5 1'), 'usb: setForces and getForces');
    await dv.setForces(H, 'on 1\n');
    await jj('/mock/fw?v=0.6.0');
    const mdev = prog && (await dv.setValue(H, 900, 7));
    ok(mdev && mdev.ok === true && (await jj('/mock/get?slot=900')).v === 7, 'usb: setValue');
    ok((await dv.getAp(H)).defaultSsid === 'espLadder-mock' && (await dv.setAp(H, 'mode=0\nssid=Shop\n')).ok, 'usb: getAp and setAp');
    ok((await dv.setOtaPass(H, '', 'secret')).ok && (await dv.getInfo(H)).otaPass === true && (await dv.setOtaPass(H, 'secret', '')).ok, 'usb: setOtaPass');
    await dv.setWifi(H, 'Shop Net', 'pa&ss word');
    ok(port.lines.some((l) => / POST \/api\/wifi\?ssid=Shop%20Net&pass=pa%26ss%20word 0 text\/plain$/.test(l)), 'usb: setWifi (the login is percent-encoded in the path, an empty body gets a type)');
    ok((await dv.trendStart(H, { every: 1, cap: 300, run: true, slots: [5] })).ok && (await dv.trendGet(H, 0)).nch === 1 && (await dv.trendStop(H)).ok, 'usb: the trend calls');
    const pj = new Uint8Array(1000).map((_, i) => (i * 7) & 255);
    ok((await dv.sendProject(H, pj)).ok && Buffer.from(await dv.getProject(H)).equals(Buffer.from(pj)), 'usb: sendProject and getProject give the same bytes back (1000 bytes, 6 pieces out)');
    await dv.sendProgram(H, prog, false, 'x');
    ok(await dv.getProject(H) === null, 'usb: a 404 reads as no project copy');
    const gz = new Uint8Array(3000); gz[0] = 0x1f; gz[1] = 0x8b;
    ok((await dv.sendEditor(H, gz)).ok && (await dv.removeEditor(H)).ok, 'usb: sendEditor and removeEditor');
    ok((await dv.restart(H)).rebooting === true, 'usb: restart answers before the board goes');
    let e0 = null; try { await dv.sendFirmware(H, new Blob([new Uint8Array([0xe9])]), ''); } catch (e) { e0 = e; }
    ok(e0 && /USB/.test(e0.message), 'usb: the OTA upload says it is not for the cable');
    // ids: new for every request, in 1 to 65535
    const ids = port.lines.filter((l) => / BEGIN /.test(l)).map((l) => +l.split(' ')[2]);
    ok(ids.length > 20 && new Set(ids).size === ids.length && ids.every((i) => i >= 1 && i <= 65535), 'usb: every request has its own id');

    // a lost ACK: the same piece goes again and the board does not add it twice
    port.requests.length = 0; port.dropAcks = 2;
    const big = new Uint8Array(1000).map((_, i) => (i * 13 + 5) & 255);
    ok((await dv.sendProject(H, big)).ok && Buffer.from(await dv.getProject(H)).equals(Buffer.from(big)), 'usb: a lost ACK is sent again and nothing is added twice');
    ok(port.dropAcks === 0 && port.lines.filter((l) => / DATA /.test(l)).length > Math.ceil(big.length / 192) + 4, 'usb: the piece was really sent again');
    // a bad crc on a read: asked again, the answer is right
    port.badCrcOnce = true; const n0 = port.requests.length;
    ok((await dv.getInfo(H)).fw === '0.6.0' && port.requests.length === n0 + 2, 'usb: a bad crc on a GET is asked for again, once');
    port.dropPartOnce = true;
    ok((await dv.getInfo(H)).fw === '0.6.0', 'usb: a lost piece of an answer is asked for again');
    // a POST that may have run is never sent twice
    await dv.setRun(H, false); port.requests.length = 0; port.badCrcOnce = true;
    let e1 = null; try { await dv.setRun(H, true); } catch (e) { e1 = e; }
    ok(e1 && e1.ran === true && port.requests.filter((q) => q.path === '/api/run').length === 1, 'usb: a POST whose answer was damaged is reported and not repeated');
    ok((await dv.getInfo(H)).run === true, 'usb: and it did run, once');
    // a board with older firmware says nothing to these lines, so the call ends in words
    port.oldFirmware = true; let e2 = null; const t0 = Date.now();
    try { await ul.request(port, 'GET', '/api/info', { timeout: 300 }); } catch (e) { e2 = e; }
    ok(e2 && /did not answer/.test(e2.message) && Date.now() - t0 < 4000, 'usb: a board without the lines ends the request in "did not answer"');
    const ui = await import('../editor/js/usbinfo.js');
    await ul.release();
    ok((await ui.usbInfo(port, 3000)).info.usbhttp === undefined, 'usb: the older info line still works (no usbhttp from old firmware)');
    port.oldFirmware = false;
    ok((await ui.usbInfo(port, 3000)).info.usbhttp === true, 'usb: the info line of a 0.6.0 board says usbhttp');

    // a board that is still starting (opening the port can restart it): the request waits longer than its own timeout, on one
    // open port, and a POST with no body still runs once
    for (const [what, go, hit] of [['GET', () => ul.request(port, 'GET', '/api/info', { timeout: 300 }), '/api/info'], ['POST', () => ul.request(port, 'POST', '/api/restart', { timeout: 300 }), '/api/restart']]) {
      await ul.release(); ul.setBootMs(6000); port.oldFirmware = true; port.requests.length = 0;
      const oB = port.opens; setTimeout(() => { port.oldFirmware = false; }, 1500);
      const a = await go().catch((e) => e);
      ok(a.status === 200 && port.opens === oB + 1 && (what === 'GET' || port.requests.filter((q) => q.path === hit).length === 1), `usb: a ${what} waits for a board that is still starting, without opening the port again`);
    }
    ul.setBootMs(300);

    // unplugged, and plugged in again
    await dv.getInfo(H);
    port.unplug();
    let e3 = null; try { await dv.getInfo(H); } catch (e) { e3 = e; }
    ok(e3 && !(await sleep(10)), 'usb: an unplugged port fails the request');
    const o0 = port.opens;
    port.plug(); await sleep(1200);
    ok((await dv.getInfo(H)).fw === '0.6.0' && port.opens === o0 + 1, 'usb: the port comes back and the next request opens it again');
    let e4 = null; try { await dv.getInfo('usb:/dev/cu.gone'); } catch (e) { e4 = e; }
    ok(e4 && /No USB port/.test(e4.message), 'usb: a port that is not there says so');

    // the port: held while Online, let go after a few idle seconds otherwise, and let go for anything else that opens it
    await sleep(1300); ul.hold(true);
    await dv.getInfo(H); await sleep(400);
    ok(port.isOpen && ul.holding(), 'usb: Online keeps the port open');
    ul.hold(false); await sleep(400);
    ok(!port.isOpen, 'usb: it is let go a moment after nothing holds it');
    await dv.getInfo(H); await ul.release();
    ok(!port.isOpen, 'usb: release() lets the port go at once');
    const back = await ul.pause(); const o1 = port.opens;
    let done = false; const pend = dv.getInfo(H).then((x) => { done = true; return x; });
    await sleep(300);
    ok(!done && !port.isOpen && port.opens === o1, 'usb: while paused a request waits and the port stays shut');
    back();
    ok((await pend).fw === '0.6.0' && done, 'usb: and goes through when the pause ends');
    await sleep(400);

    // nothing went to the WiFi address, and the WiFi mock never got a request
    ok(!seen.some((u) => u.includes(WIFI)), 'usb: no request went to the WiFi address while USB was picked');
    ok((await realFetch('http://' + WIFI + '/api/info').then((x) => x.json())).hasProgram === false, 'usb: the WiFi board was not touched');
  } finally { globalThis.fetch = realFetch; await ul.release(); mk.kill(); wifi.kill(); }
  // the editor: every call to the board goes through the one function that says where it goes
  const appT = fs.readFileSync(path.join(here, '../editor/js/app.js'), 'utf8'), trT = fs.readFileSync(path.join(here, '../editor/js/trendui.js'), 'utf8');
  ok(!/dev\.\w+\(project\.deviceHost/.test(appT) && !/dev\.\w+\([a-z]*\.?deviceHost/.test(trT), 'app: no call to the board uses the WiFi address directly');
  ok((appT.match(/dev\.\w+\(curHost\(\)/g) || []).length > 15 && /host: \(\) => curHost\(\)/.test(appT), 'app: the calls use curHost(), which is usb:<port> when USB is picked');
  ok(/const usb = !route\.startsWith\('wifi:'\) && !route\.startsWith\('aota:'\);/.test(appT) && !/dev\.setRun\(project\.deviceHost/.test(appT), 'app: Online mode no longer goes to WiFi when USB is picked');
  ok(/Online over USB needs a newer espLadder\. The program stops during the update\./.test(appT) && /cancel: 'Not now'/.test(appT) && /The board on USB is not answering/.test(appT), 'app: the words for older firmware and for a board that stops answering');
  ok(!/need a Download over WiFi/.test(appT), 'app: the Console no longer says the copy, forces and MQTT map need WiFi');
}

// ---- forces (editor/js/force.js, editor/js/vm.js applyForces, firmware lvm_apply_forces) ----
{
  const { forceList, forceSlots, forceText, setForce, clearForce, clearAllForces, forceOf, checkForce, canForce,
    normForce, forcedRefs, forceSummary, rawValue, MAX_FORCES } = await import('../editor/js/force.js');
  const { applyForces } = await import('../editor/js/vm.js');

  // what may be forced
  {
    const p = adopt(newProject(v3));
    p.tags.push({ name: 'Count', type: 'COUNTER', kind: 'memory', preset: 5 });
    p.tags.push({ name: 'Level', type: 'REAL', kind: 'memory', init: 0 });
    p.tags.push({ name: 'Heap', type: 'INT', kind: 'device', src: 5 });
    ok(canForce(p, 'Start') && canForce(p, 'Motor') && canForce(p, 'Level') && canForce(p, 'Count.DN') && canForce(p, 'Count.ACC'),
      'force: inputs, outputs, numbers and members can all be forced');
    ok(/device tag/.test(checkForce(p, 'Heap') || ''), 'force: a device tag is refused, the board rewrites it every scan');
    ok(/unknown tag/.test(checkForce(p, 'Nope') || ''), 'force: an unknown tag is refused');
    ok(/pick a member/.test(checkForce(p, 'Count') || ''), 'force: a whole counter is refused, pick a member');
    ok(/not a tag/.test(checkForce(p, '17') || ''), 'force: a number is not a tag');

    ok(setForce(p, 'Start', 1) === null && forceOf(p, 'Start').value === 1, 'force: adding one');
    ok(setForce(p, 'Start', 0) === null && p.forces.length === 1 && forceOf(p, 'Start').value === 0, 'force: forcing the same tag again changes it, it is not listed twice');
    ok(setForce(p, 'Motor', 'yes') === null && forceOf(p, 'Motor').value === 1, 'force: a bit takes 0 or 1 only');
    ok(setForce(p, 'Count.ACC', 3.7) === null && forceOf(p, 'Count.ACC').value === 3, 'force: an int slot truncates');
    ok(setForce(p, 'Level', 1.5) === null && forceOf(p, 'Level').value === 1.5, 'force: a REAL keeps its fraction');
    ok(!!setForce(p, 'Heap', 1) && !forceOf(p, 'Heap'), 'force: a refused reference is not added');
    ok(normForce(p, 'Count.ACC', 'abc') === 0 && normForce(p, 'Level', 'abc') === 0, 'force: text becomes 0');

    ok(forceSummary(p) === '4 forces', 'force: summary counts them');
    p.forcesOn = false;
    ok(forceSummary(p) === '4 forces (off)' && forceSlots(p).length === 0, 'force: the master switch stops them being applied but keeps the list');
    p.forcesOn = true;
    ok(forcedRefs(p).has('Count.ACC') && forcedRefs(p).size === 4, 'force: the rung marker set lists every reference');
    clearForce(p, 'Motor');
    ok(p.forces.length === 3 && !forceOf(p, 'Motor'), 'force: removing one');
    clearAllForces(p);
    ok(p.forces.length === 0 && forceText(p) === 'on 1\n', 'force: removing all leaves only the master switch line');
  }

  // wire format and slots
  {
    const p = adopt(newProject(v3));
    p.tags.push({ name: 'Level', type: 'REAL', kind: 'memory', init: 0 });
    setForce(p, 'Motor', 1);
    setForce(p, 'Level', 1.5);
    const lines = forceText(p).trim().split('\n');
    ok(lines[0] === 'on 1' && lines.length === 3, 'force text: the master switch then one line per force: ' + JSON.stringify(lines));
    ok(lines[1] === `f ${tagSlot(p, 'Motor')} 1`, 'force text: a bit sends its slot and 1: ' + lines[1]);
    const bits = new Int32Array(1); new Float32Array(bits.buffer)[0] = 1.5;
    ok(lines[2] === `f ${tagSlot(p, 'Level')} ${bits[0]}`, 'force text: a REAL sends its float bits: ' + lines[2]);
    p.forcesOn = false;
    ok(forceText(p).startsWith('on 0'), 'force text: the switch is always sent, so turning it off reaches the board');
    p.forcesOn = true;
    // a force whose tag is gone is reported, never applied to whatever slot moved into its place
    p.forces.push({ ref: 'Ghost', value: 1 });
    const fl = forceList(p);
    ok(fl.forces.length === 2 && fl.problems.length === 1 && /Ghost/.test(fl.problems[0]), 'force: a force on a deleted tag is a problem, not a stray slot write');
    ok(!forceText(p).includes('Ghost'), 'force text: a broken force is left out');
    // the limit
    const q = adopt(newProject(v3));
    q.tags = [];
    for (let i = 0; i < MAX_FORCES + 2; i++) q.tags.push({ name: `B${i}`, type: 'BOOL', kind: 'memory' });
    let filled = 0;
    for (let i = 0; i < MAX_FORCES; i++) if (setForce(q, `B${i}`, 1) === null) filled++;
    ok(filled === MAX_FORCES && !!setForce(q, `B${MAX_FORCES}`, 1) && q.forces.length === MAX_FORCES, `force: at most ${MAX_FORCES} forces, the next one is refused`);
  }

  // double-click on an instruction flips its bit once (Simulate and Online)
  {
    const { toggleTarget } = await import('../editor/js/force.js');
    const p = adopt(newProject(v3));
    p.tags.push({ name: 'Heap', type: 'INT', kind: 'device', src: 5 });
    p.tags.push({ name: 'Flag', type: 'BOOL', kind: 'memory' });
    p.tags.push({ name: 'Steps', type: 'INT', kind: 'memory', init: 0 });
    const dt = new Int32Array(DT_SIZE), S = (n) => tagSlot(p, n);
    const t = (el, mode) => toggleTarget(p, dt, el, mode);
    let r = t({ t: 'XIC', tag: 'Start' }, 'sim');
    ok(r && r.slot === S('Start') && r.value === 1, 'toggle: a contact on an input flips it on in Simulate');
    dt[S('Start')] = 1;
    ok(t({ t: 'XIC', tag: 'Start' }, 'sim').value === 0, 'toggle: and off again');
    ok(t({ t: 'XIO', tag: 'Flag' }, 'sim').value === 1 && t({ t: 'OTE', tag: 'Motor' }, 'sim').value === 1, 'toggle: a contact on a memory bit and a coil both toggle');
    ok(/read from its pin/.test(t({ t: 'XIC', tag: 'Start' }, 'live').error || ''), 'toggle: an input Online is refused, the pin overwrites it every scan');
    ok(t({ t: 'XIC', tag: 'Flag' }, 'live').value === 1, 'toggle: a memory bit Online is allowed');
    p.tags.push({ name: 'Wifi', type: 'BOOL', kind: 'device', src: 9 });
    ok(/device tag/.test(t({ t: 'XIC', tag: 'Wifi' }, 'sim').error || ''), 'toggle: a device tag is refused');
    ok(t({ t: 'TON', tag: 'Steps' }, 'sim') === null && t({ t: 'ADD', dest: 'Steps' }, 'sim') === null && t({ t: 'BR', legs: [] }, 'sim') === null && t(null, 'sim') === null, 'toggle: instructions with no bit do nothing');
    ok(t({ t: 'XIC', tag: 'Steps' }, 'sim') === null && t({ t: 'XIC', tag: 'Ghost' }, 'sim') === null, 'toggle: a number tag or an unknown tag does nothing');
    p.tags.push({ name: 'Tm', type: 'TIMER', kind: 'memory', preset: 100 });
    ok(/set by its timer/.test(t({ t: 'XIC', tag: 'Tm.TT' }, 'live').error || ''), 'toggle: a timer bit says why it cannot be toggled');
    {
      const src = fs.readFileSync(path.join(here, '..', 'editor/js/app.js'), 'utf8');
      ok(/if \(mode !== 'edit' && pressToggle\(e\)\) return;/.test(src), 'toggle: works Online too, where the rungs can be edited');
      ok(/tab !== 'program' \|\| pressed\) return;/.test(src), 'toggle: the rungs are not redrawn while a button is down, a redraw would lose the click');
      ok(/isBitEl\(el\) && elY\(e, t\) >= NAME_H/.test(src), 'toggle: only on the symbol, a double-click on the tag name edits it');
    }
    setForce(p, 'Flag', 0);
    ok(/is forced/.test(t({ t: 'XIC', tag: 'Flag' }, 'sim').error || ''), 'toggle: a forced tag says so instead of silently not changing');
    p.forcesOn = false;
    ok(t({ t: 'XIC', tag: 'Flag' }, 'sim').value === 1, 'toggle: a force that is switched off does not block it');
  }

  // typing in the Value column of Controller Tags: what a typed value means
  {
    const { parseForceInput, forcesOnTag, clearTagForces } = await import('../editor/js/force.js');
    const p = adopt(newProject(v3));
    p.tags.push({ name: 'Count', type: 'COUNTER', kind: 'memory', preset: 5 });
    p.tags.push({ name: 'Level', type: 'REAL', kind: 'memory', init: 0 });
    p.tags.push({ name: 'Steps', type: 'INT', kind: 'memory', init: 0 });
    p.tags.push({ name: 'Heap', type: 'INT', kind: 'device', src: 5 });
    ok(parseForceInput(p, 'Steps', '42').value === 42, 'value box: a whole number forces an INT');
    ok(parseForceInput(p, 'Steps', ' -7 ').value === -7, 'value box: spaces are ignored and a negative number is fine');
    ok(parseForceInput(p, 'Steps', '3.9').value === 3, 'value box: an INT drops the fraction, as the force list does');
    ok(parseForceInput(p, 'Level', '2.5').value === 2.5 && parseForceInput(p, 'Level', '1e3').value === 1000, 'value box: a REAL keeps its fraction and takes an exponent');
    ok(parseForceInput(p, 'Count.ACC', '12').value === 12, 'value box: a timer or counter member takes a number');
    ok(parseForceInput(p, 'Steps', '').clear === true && parseForceInput(p, 'Steps', '   ').clear === true, 'value box: an empty box removes the force');
    ok(/number/.test(parseForceInput(p, 'Steps', 'abc').error) && /number/.test(parseForceInput(p, 'Level', '1,5').error) && /number/.test(parseForceInput(p, 'Steps', '0x10').error),
      'value box: text is refused, not turned into 0');
    ok(/too large/.test(parseForceInput(p, 'Steps', '99999999999').error) && !parseForceInput(p, 'Steps', '-2147483647').error, 'value box: an INT outside 32 bits is refused');
    ok(/number/.test(parseForceInput(p, 'Level', '1e999').error), 'value box: infinity is refused');
    ok(parseForceInput(p, 'Start', 'on').value === 1 && parseForceInput(p, 'Start', 'Off').value === 0 && parseForceInput(p, 'Start', '1').value === 1 && parseForceInput(p, 'Count.DN', 'true').value === 1,
      'value box: a bit takes 1, 0, on, off, true or false');
    ok(/Type 1 or 0/.test(parseForceInput(p, 'Start', '7').error), 'value box: a bit refuses other numbers');
    ok(/device tag/.test(parseForceInput(p, 'Heap', '5').error) && /^Heap/.test(parseForceInput(p, 'Heap', '5').error), 'value box: a device tag is refused with the reason, capitalised');
    ok(/unknown tag/.test(parseForceInput(p, 'Nope', '1').error) && /pick a member/.test(parseForceInput(p, 'Count', '1').error), 'value box: an unknown tag and a whole counter are refused');
    setForce(p, 'Count.ACC', 4); setForce(p, 'Count.DN', 1); setForce(p, 'Steps', 9);
    ok(JSON.stringify(forcesOnTag(p, 'Count')) === '["Count.ACC","Count.DN"]' && forcesOnTag(p, 'Steps').length === 1 && forcesOnTag(p, 'Level').length === 0, 'value box: forcesOnTag finds a tag and its members');
    ok(forcesOnTag(p, 'Coun').length === 0, 'value box: forcesOnTag matches whole names only');
    ok(clearTagForces(p, 'Count').length === 2 && p.forces.length === 1 && forceOf(p, 'Steps'), 'value box: clearTagForces removes the members and leaves other tags alone');
  }

  // the Controller Tags page wires the Value column to forces (checked in a browser too, see CLAUDE.md)
  {
    const app = fs.readFileSync(path.join(here, '../editor/js/app.js'), 'utf8');
    const cell = app.slice(app.indexOf('function valueCell('), app.indexOf('function markForce('));
    ok(/data-act="togval"/.test(cell) && /data-f="val"/.test(cell) && /data-f="acc"/.test(cell) && /data-act="unforce"/.test(cell) && !/mode === 'sim'/.test(cell),
      'value column: a bit, a number and an accumulator each force in Simulate and Online, and a forced one has a remove button');
    ok(/parseForceInput\(project, ref, el\.value\)/.test(app) && /doForce\(ref, r\.value, \{ inPlace: true \}\)/.test(app), 'value column: typing goes through parseForceInput and doForce');
    ok(!/forceCell|data-act="forcetag"/.test(app), 'value column: the old Force column is gone');
  }

  // applyForces in a real scan: a forced input drives the logic, a forced output beats the coil
  {
    const p = adopt(newProject(v3));           // Start/Stop seal-in driving Motor
    const r = compileProject(p, v3);
    ok(r.ok, 'force scan: sample project compiles');
    const pkg = parsePackage(r.bytes), dtb = new Int32Array(DT_SIZE), rt = createRuntime(pkg);
    initTable(pkg, dtb);
    const step = () => { const f = forceSlots(p); applyForces(dtb, f); scan(pkg, dtb, rt, 10); applyForces(dtb, f); };
    step();
    ok(!dtb[tagSlot(p, 'Motor')], 'force scan: motor off to start with');
    setForce(p, 'Start', 1);
    step();
    ok(dtb[tagSlot(p, 'Motor')] === 1 && dtb[tagSlot(p, 'Start')] === 1, 'force scan: a forced input runs the logic');
    clearForce(p, 'Start');
    dtb[tagSlot(p, 'Start')] = 0;
    setForce(p, 'Stop', 1);                     // Stop is XIO, so the motor drops
    step();
    ok(dtb[tagSlot(p, 'Motor')] === 0, 'force scan: forcing Stop drops the seal-in');
    clearAllForces(p);
    setForce(p, 'Motor', 1);                    // the program says off, the force says on
    step();
    ok(dtb[tagSlot(p, 'Motor')] === 1, 'force scan: a forced output beats the coil, so the pin follows the force');
    p.forcesOn = false;
    step();
    ok(dtb[tagSlot(p, 'Motor')] === 0, 'force scan: with forces switched off the program wins again');
    p.forcesOn = true;
    // a force outside the table is ignored instead of writing past the end
    applyForces(dtb, [{ slot: DT_SIZE + 5, value: 1 }, { slot: -1, value: 1 }]);
    ok(true, 'force scan: a slot outside the data table is skipped');
  }

  // the firmware does it in the same two places, and keeps the list through a power cycle
  {
    const fw = fs.readFileSync(path.join(here, '../firmware/src/main.cpp'), 'utf8');
    const scanTask = fw.slice(fw.indexOf('static void ladderTask'), fw.indexOf('// ---------- web API'));
    const before = scanTask.indexOf('lvm_apply_forces'), run = scanTask.indexOf('lvm_scan(&prog');
    const after = scanTask.indexOf('lvm_apply_forces', run);
    ok(before >= 0 && before < run && after > run && after < scanTask.indexOf('ioWrite(prog.out[i]'),
      'firmware: forces are applied after the inputs are read and again before the outputs are written');
    ok(/server\.on\("\/api\/force", HTTP_GET/.test(fw) && /server\.on\("\/api\/force", HTTP_POST/.test(fw), 'firmware: /api/force is served');
    ok(/loadStoredForces\(\);/.test(fw) && /LittleFS\.open\(FORCE_PATH, "w"\)/.test(fw), 'firmware: the force list is stored and read back, so it survives a power cycle');
    ok(/"forces\\":" \+ String\(nForces\)/.test(fw), 'firmware: /api/info reports how many forces are installed');
    ok(/\(forcesOn && nForces\) \? 3/.test(fw) && !/u8g2|OLED/.test(fw), 'firmware: the status LED shows forces (there is no status screen any more)');
    ok(/aio_read_only\(&prog, \(int\)slot\)/.test(fw), 'firmware: a write to an analog in or a pulse measurement is refused');
    const setFn = fw.slice(fw.indexOf('static void handleSet()'), fw.indexOf('static void handleMqttMap()'));
    ok(/server\.on\("\/api\/set", HTTP_POST, handleSet\)/.test(fw) && /prog\.in\[i\]\.slot == slot/.test(setFn) && /prog\.dev\[i\]\.slot == slot/.test(setFn) && /xSemaphoreTake\(progLock/.test(setFn),
      'firmware: /api/set is served, takes the program lock and refuses input and device slots');
    const { SET_FW } = await import('../editor/js/force.js');
    const fwVer = (fw.match(/#define FW_VERSION "([\d.]+)"/)?.[1] || '0').split('.').reduce((a, x) => a * 1000 + (+x || 0), 0);
    ok(fwVer >= SET_FW.split('.').reduce((a, x) => a * 1000 + (+x || 0), 0), 'firmware version is at least the one that serves /api/set');
  }

  // C++ lvm_apply_forces against the JS mirror
  if (gpp.status === 0) {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'frc-'));
    const fexe = path.join(d, 'force_host');
    const b = spawnSync('g++', ['-Wall', '-Wextra', '-o', fexe, path.join(here, 'force_host.cpp'), path.join(here, '../firmware/src/ladder_vm.cpp')], { encoding: 'utf8' });
    ok(b.status === 0, 'force core compiles: ' + b.stderr.slice(0, 400));
    if (b.status === 0) {
      const out = spawnSync(fexe, [], { encoding: 'utf8' }).stdout.trim().split('\n');
      const two = [{ slot: 1, value: 1 }, { slot: 3, value: -7 }];
      const big = [{ slot: 900, value: 5 }];
      const edge = [{ slot: 0, value: 0 }, { slot: 7, value: 2147483647 }];
      const js = (name, list, nSlots) => {
        const t = new Int32Array(DT_SIZE);
        for (let i = 0; i < 8; i++) t[i] = 100 + i;
        applyForces(t, (list || []).filter((f) => f.slot < nSlots));
        return `${name}: ` + [...t.slice(0, 8)].join(' ');
      };
      const want = [js('two', two, 8), js('none', [], 8), js('null', [], 8), js('past', big, 8), js('edge', edge, 8), js('zeroslots', two, 0), js('negslots', two, 0)];
      want.forEach((w, i) => ok(out[i] === w, `force core matches JS (${w.split(':')[0]}): C++ "${out[i]}" vs JS "${w}"`));
      ok(/force ok/.test(out[out.length - 1]), 'force core host test finished');
    }
  }
}


// ---- running trend (free run ring + cursor), the part that needs no compiler ----
{
  const { TrendCore, TR } = await import('../editor/js/trend.js');
  const feed = (t, n, from = 0) => { const dt = new Int32Array(8); for (let k = from; k < from + n; k++) { dt[1] = k; dt[2] = -k; t.sample(dt, (1000 * k) >>> 0); } };

  const t = new TrendCore();
  t.armRun([1, 2], 1, 10);
  ok(t.state === TR.RUN && t.freeRun === true && t.cap === 10, 'running trend: armRun sets the free run state');
  feed(t, 4);
  ok(t.written === 4 && t.count() === 4 && t.firstAbs() === 0, 'running trend: fills up without dropping anything yet');
  ok(t.state === TR.RUN, 'running trend: never finishes on its own');

  let got = t.rowsFrom(0);
  ok(got.rows.length === 4 && got.first === 0 && got.written === 4 && got.rows[0][1] === 0, 'running trend: a cursor at 0 reads everything');
  got = t.rowsFrom(4);
  ok(got.rows.length === 0, 'running trend: a cursor at the end reads nothing new');

  feed(t, 21, 4);  // 25 written into a ring of 10
  ok(t.written === 25 && t.count() === 10 && t.firstAbs() === 15, 'running trend: the ring keeps only the newest cap samples');
  got = t.rowsFrom(0);
  ok(got.first === 15 && got.rows.length === 10 && got.rows[0][1] === 15, 'running trend: a cursor left behind is clamped to the oldest kept, and first says so');
  got = t.rowsFrom(20);
  ok(got.rows.length === 5 && got.rows[0][1] === 20 && got.rows[4][1] === 24, 'running trend: a cursor in range reads only what is new');
  ok(t.rowsFrom(99).rows.length === 0, 'running trend: a cursor past the end reads nothing');

  // "every" applies the same way it does to a triggered capture
  const t2 = new TrendCore();
  t2.armRun([1], 3, 10);
  feed(t2, 9);
  ok(t2.written === 3, 'running trend: sample every 3 scans records a third of them');

  // stop ends it, and a triggered capture is unaffected by any of this
  t2.stop();
  ok(t2.state === TR.DONE && t2.rowsFrom(0).rows.length === 3, 'running trend: stop ends it and leaves the samples readable');
  const t3 = new TrendCore();
  t3.arm([1], 1, 2, 2, 0, 0);
  ok(t3.freeRun === false && t3.state === TR.ARMED, 'triggered capture is still not a free run');

  // the time base the editor builds: microseconds wrap, milliseconds must not go backwards
  const t4 = new TrendCore();
  t4.armRun([1], 1, 8);
  const dt4 = new Int32Array(4);
  [4294966000, 4294967000, 296, 1296].forEach((us, i) => { dt4[1] = i; t4.sample(dt4, us >>> 0); });
  const rows = t4.rowsFrom(0).rows;
  let acc = 0, last = null;
  const ms = rows.map((r) => { const us = r[0] | 0; if (last === null) acc = 0; else acc += (us - last) | 0; last = us; return acc / 1000; });
  // 4294966000 -> 4294967000 is 1000 us; 4294967000 -> 296 crosses the wrap, so 296 + 296 = 592 us; then 1000 us
  ok(ms.length === 4 && ms[0] === 0 && ms[1] === 1 && ms[2] === 1.592 && ms[3] === 2.592, 'running trend: the editor time base steps through a microsecond wrap: ' + ms.join(','));
  ok(ms.every((v, i) => i === 0 || v > ms[i - 1]), 'running trend: time only ever goes up');
}

// ---- the project copy a board keeps (editor/js/projstore.js, firmware /api/project) ----
{
  const ps = await import('../editor/js/projstore.js');
  const dv = await import('../editor/js/device.js');
  const { wifiText: wt, netText: nt } = await import('../editor/js/netcfg.js');
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const bytesEq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

  // a project with everything that is not in the bytecode: names, comments, descriptions, a second program, MQTT mapping
  const p = adopt(JSON.parse(JSON.stringify(newProject(v3))));
  p.name = 'Garage door'; p.tags[0].desc = 'Start button'; p.rungs[0].comment = 'Seal in the motor';
  p.programs.push({ name: 'Lights', mode: 'timer', intervalMs: 250, rungs: [{ comment: 'second program', elements: [] }] });
  p.tags[0].mqtt = 'both'; p.tags[0].topic = 'start';
  p.forces = [{ ref: p.tags[0].name, value: 1 }]; p.forcesOn = true;
  p.net = { mode: 1, ssid: 'garage-ap', pass: 'hotspot-pw-1', ip: '', host: 'garage', wssid: 'HomeNet', wpass: 'router-secret', fixed: false };
  p.recovered = { host: 'x' };
  const c1 = compileProject(p, v3);
  ok(c1.ok, 'copy test: project compiles');

  // round trip: pack, unpack, compile again, and the program is byte for byte the same
  const packed = await ps.packProject(p, crc32(c1.bytes.subarray(0, c1.bytes.length - 4)));
  const u = await ps.unpackProject(packed);
  const back = adopt(u.project);
  ok(back.name === 'Garage door' && back.tags[0].desc === 'Start button' && back.programs[0].rungs[0].comment === 'Seal in the motor', 'copy keeps names, descriptions and rung comments');
  ok(back.programs.length === 2 && back.programs[1].name === 'Lights' && back.programs[1].mode === 'timer' && back.programs[1].intervalMs === 250, 'copy keeps program names and run modes');
  ok(back.tags[0].mqtt === 'both' && back.tags[0].topic === 'start' && back.forces.length === 1 && back.forcesOn === true, 'copy keeps the MQTT mapping and the force list');
  const c2 = compileProject(back, v3);
  ok(c2.ok && bytesEq(c1.bytes, c2.bytes), 'recovered project compiles to exactly the same program bytes');
  ok(u.crc === (crc32(c1.bytes.subarray(0, c1.bytes.length - 4)) >>> 0), 'copy carries the CRC of the program it belongs to');
  ok(packed[0] === 0x1f && packed[1] === 0x8b, 'copy is gzip compressed');

  // passwords never go on the board, and nothing has to be retyped
  const text = new TextDecoder('latin1').decode(await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer().then((b) => new Uint8Array(b)));
  ok(!text.includes('hotspot-pw-1') && !text.includes('router-secret'), 'stored copy contains no password');
  ok(back.net.pass === '' && back.net.wpass === '' && back.net.passKept === true && back.net.wpassFor === 'HomeNet' && back.net.ssid === 'garage-ap' && back.net.wssid === 'HomeNet', 'copy blanks the passwords and remembers that they exist');
  ok(!('recovered' in back), 'the recovered mark is never stored on the board');
  ok(p.net.pass === 'hotspot-pw-1' && p.net.wpass === 'router-secret' && p.recovered, 'making the copy does not touch the open project');
  ok(wt(back.net) === '', 'recovered project, same WiFi name and nothing typed: no router login is sent, so the board keeps its password');
  ok(wt({ ...back.net, wpass: 'newpassword' }) === 'wssid=HomeNet\nwpass=newpassword\n', 'typing a new WiFi password sends it');
  ok(wt({ ...back.net, wssid: 'OtherNet' }).startsWith('wssid=OtherNet\n'), 'changing the WiFi name sends the login (the old password does not carry over)');
  ok(wt(p.net) === 'wssid=HomeNet\nwpass=router-secret\n', 'an ordinary project still sends its WiFi login');
  ok(!nt(back.net).includes('pass='), 'a blank hotspot password is not sent, the board keeps its own');
  const again = await ps.unpackProject(await ps.packProject(back, 1));
  ok(again.project.net.wpassFor === 'HomeNet' && again.project.net.passKept === true, 'copying a recovered project again keeps the "password is on the board" marks');

  // damaged and foreign data is refused in plain words
  for (const [what, bytes] of [['garbage', new Uint8Array([1, 2, 3, 4])], ['json that is not a project', new TextEncoder().encode('{"a":1}')], ['truncated gzip', packed.subarray(0, 30)]]) {
    let err = ''; try { await ps.unpackProject(bytes); } catch (e) { err = e.message; }
    ok(err.length > 10, 'unpack refuses ' + what);
  }

  // size: the big stress projects are far larger than a board's storage as plain text, and fit once compressed
  for (const f of ['stress-test-big.ladder.json', 'stress-test-max.ladder.json']) {
    const fp = path.join(here, '..', f);
    if (!fs.existsSync(fp)) continue;
    const raw = fs.readFileSync(fp, 'utf8');
    const big = adopt(JSON.parse(raw));
    const pk = await ps.packProject(big, 0);
    console.log(`  copy size: ${f} ${raw.length} bytes as text, ${pk.length} bytes stored`);
    ok(pk.length < 300000, `${f} fits the board's 300000 byte limit once compressed (${pk.length})`);
    const ub = await ps.unpackProject(pk);
    ok(same(adopt(ub.project).programs, big.programs), `${f} survives the round trip`);
  }

  // what the dialog tells the owner for each kind of board
  ok(ps.storedState({ fw: '0.2.19' }).state === 'old' && /0\.2\.20/.test(ps.storedState({ fw: '0.2.19' }).text), 'old firmware: says to update');
  ok(ps.storedState({ fw: '0.2.20', proj: 0 }).state === 'none', 'new firmware, nothing stored: says to Download once');
  ok(ps.storedState({ fw: '0.2.20', proj: 1234 }).state === 'ok', 'a stored copy is offered');

  // end to end against the mock board: download, copy, read back, a new download drops the copy, no room, old firmware
  {
    const mk = spawn(process.execPath, [path.join(here, 'mock_device.js'), '9187'], { stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 600));
    const H = '127.0.0.1:9187';
    try {
      const j = (u) => fetch('http://' + H + u).then((r) => r.json());
      let info = await dv.getInfo(H);
      ok(info.proj === undefined, 'a board on older firmware reports no proj, so the editor knows it cannot keep a copy');
      await j('/mock/fw?v=0.2.20');
      info = await dv.getInfo(H);
      ok(info.proj === 0, 'new firmware with no copy reports proj 0');
      ok(await dv.getProject(H) === null, 'reading a board with no copy gives null, not an error');
      const sent = await dv.sendProgram(H, c1.bytes, false, p.name);
      ok(sent.ok, 'mock accepts the program');
      const r1 = await dv.sendProject(H, packed);
      ok(r1.ok === true && r1.bytes === packed.length, 'board stores the copy');
      info = await dv.getInfo(H);
      ok(info.proj === packed.length && info.crc === (u.crc >>> 0), 'info shows the copy size, and the program CRC matches the one inside the copy');
      const got = await dv.getProject(H);
      ok(bytesEq(got, packed), 'the board returns exactly the bytes it was given');
      const rec = await ps.unpackProject(got);
      ok(rec.crc === info.crc && compileProject(adopt(rec.project), v3).ok, 'what comes back compiles and belongs to the running program');
      await dv.sendProgram(H, c1.bytes, false, p.name);
      info = await dv.getInfo(H);
      ok(info.proj === 0 && await dv.getProject(H) === null, 'a new program download deletes the stored copy, so it can never describe an older program');
      await j('/mock/projcap?n=100');
      const r2 = await dv.sendProject(H, packed);
      ok(r2.ok === false && /free space/.test(r2.err), 'a copy that does not fit is refused with a reason');
      info = await dv.getInfo(H);
      ok(info.hasProgram && info.proj === 0, 'a refused copy leaves the program alone');
    } finally { mk.kill(); }
  }

  // double-click toggle Online: /api/set against the mock board (needs 0.2.25)
  {
    const mk = spawn(process.execPath, [path.join(here, 'mock_device.js'), '9188'], { stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 600));
    const H = '127.0.0.1:9188';
    try {
      const j = (u) => fetch('http://' + H + u).then((r) => r.json());
      const sentOk = await dv.sendProgram(H, c1.bytes, false, p.name);
      ok(sentOk.ok, 'mock accepts the program for the set test');
      let refused = false;
      try { refused = (await dv.setValue(H, 5, 1)).ok === false; } catch { refused = true; }
      ok(refused, 'old firmware has no /api/set, so the call fails and the editor can say which firmware it needs');
      await j('/mock/fw?v=0.2.25');
      const slot = tagSlot(p, 'Motor');
      const r1 = await dv.setValue(H, slot, 1);
      ok(r1.ok === true && (await j(`/mock/get?slot=${slot}`)).v === 1, 'set: one write reaches the data table');
      const inSlot = tagSlot(p, 'Start');
      const r2 = await dv.setValue(H, inSlot, 1);
      ok(r2.ok === false && (await j(`/mock/get?slot=${inSlot}`)).v === 0, 'set: an input slot is refused and left alone');
    } finally { mk.kill(); }
  }

  // the firmware source: routes, the delete on a new program, room kept free, and the version
  {
    const fw = fs.readFileSync(path.join(here, '../firmware/src/main.cpp'), 'utf8');
    ok(/server\.on\("\/api\/project", HTTP_GET, handleProjectGet\)/.test(fw) && /server\.on\("\/api\/project", HTTP_POST, handleProjectDone, handleProjectUpload\)/.test(fw), 'firmware serves GET and POST /api/project');
    ok(/if \(persist\) \{[\s\S]{0,300}LittleFS\.remove\(PROJECT_PATH\)/.test(fw), 'firmware deletes the stored project whenever a new program is stored');
    ok(/FS_RESERVE/.test(fw) && /fsFree\(\) < FS_RESERVE/.test(fw), 'firmware keeps room free for the program and settings files');
    ok(/\\"proj\\":"/.test(fw), 'firmware reports proj in /api/info');
    ok(fw.includes(`#define FW_VERSION "${ps.PROJECT_FW}"`) || fw.match(/FW_VERSION "(\d+\.\d+\.\d+)"/)[1].split('.').map(Number).reduce((a, v, i) => a + v * [10000, 100, 1][i], 0) >= ps.PROJECT_FW.split('.').map(Number).reduce((a, v, i) => a + v * [10000, 100, 1][i], 0), 'firmware version is at least the one the editor expects for stored projects');
  }
}

// Only one file under firmware/src may define the library glue. A second copy there (a .example.cpp, a backup)
// links as a duplicate symbol and every firmware build fails, which is exactly what happened once.
// The glue is generated and gitignored, so a fresh clone has none until the editor writes one or the example is copied in (README).
{
  const srcDir = path.join(here, '../firmware/src');
  const defines = fs.readdirSync(srcDir).filter((f) => f.endsWith('.cpp') && /\bint\s+lvm_lib_attach\s*\(/.test(fs.readFileSync(path.join(srcDir, f), 'utf8')));
  ok(defines.length === 0 || (defines.length === 1 && defines[0] === 'lib_glue.cpp'), `at most one glue in firmware/src, and it is lib_glue.cpp (found ${JSON.stringify(defines)})`);
  ok(fs.existsSync(path.join(here, '../firmware/glue-example/lib_glue.cpp')), 'the no-library example glue is kept outside src, where PlatformIO will not compile it');
}

// Library source files carried in a manifest (editor/js/libfiles.js) and what the helper would write.
// These are the rules that decide what the app writes to someone's disk, so they are checked hard here.
{
  const { checkLibFiles, planLibFiles, LIMITS, MARKER } = await import('../editor/js/libfiles.js');
  const { libFilesOf } = await import('../editor/js/libgen.js');
  const { checkManifest } = await import('../editor/js/libs.js');
  const good = { 'MyLib/library.json': '{"name":"MyLib"}', 'MyLib/src/MyLib.h': '#pragma once\n', 'MyLib/src/MyLib.cpp': '#include "MyLib.h"\n' };

  ok(checkLibFiles(undefined).length === 0 && checkLibFiles({}).length === 0, 'no files block is fine');
  ok(checkLibFiles(good).length === 0, `a plain library passes: ${JSON.stringify(checkLibFiles(good))}`);
  const refuses = (files, why, what) => { const b = checkLibFiles(files); ok(b.length > 0 && b.join(' ').includes(what), `${why} (got ${JSON.stringify(b)})`); };
  refuses({ 'MyLib/library.json': '{}', '../evil.h': 'x' }, 'a path that climbs out of the folder is refused', 'library folder name');
  refuses({ 'MyLib/library.json': '{}', 'MyLib/../../evil.h': 'x' }, 'a path that climbs out mid-way is refused', 'not plain');
  refuses({ 'MyLib/library.json': '{}', 'MyLib\\src\\x.h': 'x' }, 'a backslash path is refused', 'backslash');
  refuses({ 'MyLib/library.json': '{}', 'MyLib/run.sh': 'rm -rf /' }, 'a shell script is refused', 'only h, hpp');
  refuses({ 'MyLib/library.json': '{}', 'MyLib/x.py': 'import os' }, 'a python file is refused', 'only h, hpp');
  refuses({ 'MyLib/library.json': '{}', 'MyLib/.hidden.h': 'x' }, 'a dotfile is refused', 'not plain');
  refuses({ 'top.h': 'x' }, 'a file at the top of lib is refused', 'inside a library folder');
  refuses({ 'MyLib/src/MyLib.h': '#pragma once\n' }, 'a folder with no library.json is refused', 'library.json');
  refuses({ 'src/library.json': '{}' }, 'the reserved folder name src is refused', 'reserved name');
  refuses({ 'MyLib/library.json': '{}', 'MyLib/x.h': 'a\0b' }, 'a zero byte is refused', 'zero byte');
  refuses({ 'MyLib/library.json': '{}', 'MyLib/x.h': 42 }, 'a non-string file is refused', 'must be text');
  refuses({ 'MyLib/library.json': '{}', 'MyLib/x.h': 'y'.repeat(LIMITS.file + 1) }, 'an oversized file is refused', 'the most allowed for one file');
  refuses(Object.fromEntries([...Array(LIMITS.files + 2)].map((_, i) => [`MyLib/f${i}.h`, 'x'])), 'too many files is refused', 'the most allowed is');
  refuses({ 'MyLib/library.json': '{}', 'MyLib/a/b/c/d/e.h': 'x' }, 'too deep a path is refused', 'folders deep');
  {
    const big = {};
    for (let i = 0; i < 8; i++) { big[`MyLib/f${i}.h`] = 'y'.repeat(LIMITS.file - 1); }
    big['MyLib/library.json'] = '{}';
    refuses(big, 'too much in total is refused', 'add up to');
  }
  ok(checkManifest({ id: 'x', name: 'X', files: { 'MyLib/run.sh': 'x' }, functions: [{ id: 'a', name: 'X_A', label: 'Result is a', args: [], ret: 'int', expr: '1' }] }).some((s) => s.includes('only h, hpp')), 'a pasted manifest is refused for a bad file, not just for a bad function');

  // what the helper would do on disk
  {
    const fresh = planLibFiles(good, {});
    ok(Object.keys(fresh.write).length === 3 && fresh.mark.join() === 'MyLib' && !fresh.conflicts.length && !fresh.remove.length, 'a new folder: write everything and mark it as ours');
    const same = planLibFiles(good, { MyLib: { exists: true, ours: true, have: { ...good } } });
    ok(!Object.keys(same.write).length && same.unchanged === 3, 'nothing is rewritten when the text is identical (PlatformIO would rebuild it)');
    const edited = planLibFiles(good, { MyLib: { exists: true, ours: true, have: { ...good, 'MyLib/src/MyLib.h': 'old\n' } } });
    ok(Object.keys(edited.write).join() === 'MyLib/src/MyLib.h', 'only the file that changed is written');
    const dropped = planLibFiles(good, { MyLib: { exists: true, ours: true, have: { ...good, 'MyLib/src/Gone.h': 'x' } } });
    ok(dropped.remove.join() === 'MyLib/src/Gone.h', 'a file the manifest no longer has is removed from a folder we own');
    const theirs = { MyLib: { exists: true, ours: false, have: { 'MyLib/src/MyLib.h': 'handwritten\n' } } };
    const clash = planLibFiles(good, theirs);
    ok(clash.conflicts.join() === 'MyLib' && !Object.keys(clash.write).length && !clash.remove.length && !clash.mark.length, 'a folder espLadder did not create is left completely alone');
    const forced = planLibFiles(good, theirs, true);
    ok(forced.conflicts.join() === 'MyLib' && Object.keys(forced.write).length === 3 && !forced.remove.length && !forced.mark.length, 'forcing writes the listed files but removes nothing and does not claim the folder');
  }

  // merging the files of every manifest in a project
  {
    const a = { id: 'a', files: { 'Shared/library.json': '{}', 'Shared/src/S.h': 'one\n' } };
    const b = { id: 'b', files: { 'Shared/library.json': '{}', 'Shared/src/S.h': 'one\n' } };
    ok(Object.keys(libFilesOf([a, b])).length === 2, 'two manifests may ship the same file when the text is identical');
    let threw = '';
    try { libFilesOf([a, { id: 'c', files: { 'Shared/src/S.h': 'two\n' } }]); } catch (e) { threw = e.message; }
    ok(/both ship/.test(threw), 'two manifests shipping different text for one file is reported');
    ok(Object.keys(libFilesOf([{ id: 'd' }])).length === 0, 'a manifest with no files contributes none');
  }

  // the helper really writes, really refuses, and really cleans up
  {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'espladder-libs-'));
    const env = { ...process.env, ESPLADDER_FIRMWARE: path.join(dir, 'firmware'), PORT: '9194', ESPLADDER_NO_OPEN: '1' };
    const fw = env.ESPLADDER_FIRMWARE, lib = path.join(fw, 'lib');
    fs.mkdirSync(path.join(fw, 'src'), { recursive: true });
    fs.copyFileSync(path.join(here, '../firmware/platformio.ini'), path.join(fw, 'platformio.ini'));
    const srv = spawn(process.execPath, [path.join(here, '../helper/serve.js')], { env, stdio: 'ignore' });
    const post = async (p, body) => {
      const r = await fetch(`http://localhost:9194${p}`, { method: 'POST', headers: { Origin: 'http://localhost:9194', 'Content-Type': 'text/plain' }, body: JSON.stringify(body) });
      return { status: r.status, json: await r.json().catch(() => ({})) };
    };
    const apply = (files, force) => post('/api/libs/apply', { cpp: '// glue\n', header: '#pragma once\n', deps: [], files, force });
    try {
      for (let i = 0; i < 60; i++) { try { if ((await fetch('http://localhost:9194/api/env')).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 100)); }
      const envr = await (await fetch('http://localhost:9194/api/env')).json();
      ok(envr.ver >= 7 && envr.libdir === lib, 'the helper reports the lib folder so the app can show it');

      let pv = await post('/api/libs/preview', { files: good });
      ok(pv.status === 200 && pv.json.write === 3 && pv.json.mark === 1 && !fs.existsSync(path.join(lib, 'MyLib')), 'preview: new files are counted and nothing is written');
      let r = await apply(good);
      ok(r.status === 200 && r.json.wrote === 3, `three files written (${JSON.stringify(r.json)})`);
      ok(fs.readFileSync(path.join(lib, 'MyLib', 'src', 'MyLib.h'), 'utf8') === good['MyLib/src/MyLib.h'], 'the file on disk is what the manifest said');
      ok(fs.existsSync(path.join(lib, 'MyLib', MARKER)), 'the folder is marked as written by espLadder');

      const before = fs.statSync(path.join(lib, 'MyLib', 'src', 'MyLib.h')).mtimeMs;
      await new Promise((res) => setTimeout(res, 20));
      r = await apply(good);
      ok(r.json.wrote === 0 && r.json.unchanged === 3 && fs.statSync(path.join(lib, 'MyLib', 'src', 'MyLib.h')).mtimeMs === before, 'applying the same files again touches nothing, so PlatformIO does not rebuild');

      pv = await post('/api/libs/preview', { files: good });
      ok(pv.json.write === 0 && pv.json.remove === 0 && pv.json.conflicts.length === 0 && pv.json.unchanged === 3, 'preview: files already on disk and ours need nothing, so the app does not ask');
      const trimmed = { 'MyLib/library.json': good['MyLib/library.json'], 'MyLib/src/MyLib.h': '#pragma once\n// v2\n' };
      r = await apply(trimmed);
      ok(r.json.wrote === 1 && r.json.removed === 1 && !fs.existsSync(path.join(lib, 'MyLib', 'src', 'MyLib.cpp')), 'a file dropped from the manifest is removed from our folder');

      fs.mkdirSync(path.join(lib, 'Theirs', 'src'), { recursive: true });
      fs.writeFileSync(path.join(lib, 'Theirs', 'src', 'Theirs.h'), 'handwritten\n');
      const theirs = { 'Theirs/library.json': '{"name":"Theirs"}', 'Theirs/src/Theirs.h': 'from the manifest\n' };
      pv = await post('/api/libs/preview', { files: theirs });
      ok(pv.status === 200 && pv.json.conflicts.join() === 'Theirs' && fs.readFileSync(path.join(lib, 'Theirs', 'src', 'Theirs.h'), 'utf8') === 'handwritten\n', 'preview: a folder the user made shows as a conflict and is left alone');
      r = await apply(theirs);
      ok(r.status === 409 && r.json.conflicts.join() === 'Theirs' && fs.readFileSync(path.join(lib, 'Theirs', 'src', 'Theirs.h'), 'utf8') === 'handwritten\n', 'a folder the user made is refused, not overwritten');
      r = await apply(theirs, true);
      ok(r.status === 200 && fs.readFileSync(path.join(lib, 'Theirs', 'src', 'Theirs.h'), 'utf8') === 'from the manifest\n' && !fs.existsSync(path.join(lib, 'Theirs', MARKER)), 'forcing overwrites but still does not claim the folder');

      for (const [files, why] of [
        [{ '../../../evil.h': 'x' }, 'a path outside the lib folder'],
        [{ 'MyLib/library.json': '{}', 'MyLib/evil.sh': 'x' }, 'a shell script'],
        [{ 'Nope/src/x.h': 'x' }, 'a folder with no library.json'],
      ]) {
        r = await apply(files);
        ok(r.status === 400, `the helper refuses ${why} even though the editor checked first`);
      }
      ok(!fs.existsSync(path.join(fw, '..', 'evil.h')) && !fs.existsSync(path.join(lib, '..', '..', 'evil.h')), 'nothing was written outside the lib folder');

      r = await post('/api/libs/apply', { cpp: '// glue\n', header: '#pragma once\n', deps: [], files: [] });
      ok(r.status === 400, 'a files block that is not an object is refused');
    } finally { srv.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
  }
}

// ---- Retain (tag persistence across power cycles, LDR4 package format) ----
{

  const emptyProg = [{ mode: 'scan', intervalMs: 0, code: new Uint8Array(0) }];

  // retains round-trip through buildPackage and parsePackage
  {
    const base = buildPackage({ scanMs: 10, nSlots: 8, inputs: [], outputs: [], inits: [], progs: emptyProg, libs: [], strings: new Uint8Array(0), retains: [2, 5, 7], retainPeriod: 30 });
    ok(String.fromCharCode(...base.subarray(0, 4)) === 'LDR6', 'buildPackage writes LDR6 whatever it holds');
    const p = parsePackage(base);
    ok(p.retains.length === 3 && p.retains[0] === 2 && p.retains[1] === 5 && p.retains[2] === 7, 'parsePackage returns retain slot indices');
    ok(p.retainPeriod === 30, 'parsePackage returns retain period');
  }

  // no retains and period 0
  {
    const base = buildPackage({ scanMs: 10, nSlots: 4, inputs: [], outputs: [], inits: [], progs: emptyProg, libs: [], strings: new Uint8Array(0), retains: [], retainPeriod: 0 });
    ok(String.fromCharCode(...base.subarray(0, 4)) === 'LDR6', 'no retains and period 0 is LDR6 too');
    const p = parsePackage(base);
    ok(p.retains.length === 0 && p.retainPeriod === 0, 'parsed package has empty retains and zero period');
  }

  // retains and period default to none
  {
    const base = buildPackage({ scanMs: 10, nSlots: 4, inputs: [], outputs: [], inits: [], progs: emptyProg, libs: [], strings: new Uint8Array(0) });
    ok(String.fromCharCode(...base.subarray(0, 4)) === 'LDR6', 'buildPackage writes LDR6 when no retains are given');
    const p = parsePackage(base);
    ok(Array.isArray(p.retains) && p.retains.length === 0 && p.retainPeriod === 0, 'a package without retains parses with empty retains and zero retainPeriod');
  }

  // Compiler: a retained tag's slot appears in the retain list
  {
    const proj = adopt(JSON.parse(JSON.stringify(newProject(v3))));
    proj.tags[0].retain = true;  // Start (BOOL input)
    const rc = compileProject(proj, v3);
    ok(rc.ok, 'project with a retained input tag compiles');
    const p = parsePackage(rc.bytes);
    ok(p.retains.length >= 1 && p.retains.includes(0), 'the first tag slot (0) is in the retain list');
    ok(p.retainPeriod === 30, 'default retain period is 30 s');
  }

  // Compiler: custom retain period
  {
    const proj = adopt(JSON.parse(JSON.stringify(newProject(v3))));
    proj.tags[0].retain = true;
    proj.retainPeriod = 60;
    const rc = compileProject(proj, v3);
    ok(rc.ok, 'compiles with custom retain period');
    const p = parsePackage(rc.bytes);
    ok(p.retainPeriod === 60, 'custom retain period is written into the package');
  }

  // Compiler: device tag with retain=true produces a warning, slot is NOT in retain list
  {
    const proj = adopt(JSON.parse(JSON.stringify(newProject(v3))));
    proj.tags.push({ name: 'ScanTime', type: 'INT', kind: 'device', src: 0, retain: true });
    const rc = compileProject(proj, v3);
    ok(rc.warnings.some((w) => /cannot be retained/.test(w.msg)), 'device tag with retain=true produces a warning');
    ok(rc.ok && parsePackage(rc.bytes).retains.length === 0, 'device tag slot is not added to the retain list');
  }

  // Compiler: timer retained — produces a warning but all 5 slots are added
  {
    const proj = adopt(JSON.parse(JSON.stringify(newProject(v3))));
    proj.tags.push({ name: 'T1', type: 'TIMER', kind: 'memory', retain: true });
    const rc = compileProject(proj, v3);
    ok(rc.ok, 'project with retained timer compiles');
    const p = parsePackage(rc.bytes);
    ok(p.retains.length === 5, 'all 5 timer slots are in the retain list');
    ok(rc.warnings.some((w) => /timer/i.test(w.msg)), 'retained timer gets a warning about accumulator timing');
  }

  // Firmware source: retain logic exists
  {
    const fw = fs.readFileSync(path.join(here, '../firmware/src/main.cpp'), 'utf8');
    ok(/loadRetain\(\)/.test(fw), 'firmware has loadRetain');
    ok(/clearRetain\(\)/.test(fw), 'firmware has clearRetain');
    ok(/saveRetain\(\)/.test(fw), 'firmware has saveRetain');
    ok(/Preferences.*retain/.test(fw), 'firmware uses the Preferences namespace "retain"');
    ok(/saveRetain\(\);/.test(fw), 'saveRetain is called from loop()');
    const fwv = (fw.match(/#define FW_VERSION "([\d.]+)"/)?.[1] || '0').split('.').reduce((a, x) => a * 1000 + (+x || 0), 0);
    ok(fwv >= 2021, 'firmware version is at least 0.2.21 for retain support');
  }

  // Firmware header: LDR4 is parsed and retain fields are in LvmProgram
  {
    const h = fs.readFileSync(path.join(here, '../firmware/src/ladder_vm.h'), 'utf8');
    ok(/LVM_MAX_RETAIN/.test(h), 'ladder_vm.h defines LVM_MAX_RETAIN');
    ok(/uint16_t nRetain/.test(h) && /uint16_t retainPeriodS/.test(h), 'LvmProgram has nRetain and retainPeriodS fields');
    ok(/uint16_t retain\[LVM_MAX_RETAIN\]/.test(h), 'LvmProgram has retain slot array');
  }

  // Firmware VM: reads LDR6 only
  {
    const vm = fs.readFileSync(path.join(here, '../firmware/src/ladder_vm.cpp'), 'utf8');
    ok(/"LDR6"/.test(vm) && !/isV4|isV3|isV5/.test(vm), 'ladder_vm.cpp reads LDR6 only');
    ok(/nRetain > LVM_MAX_RETAIN/.test(vm), 'firmware bounds-checks nRetain');
  }
}

// ---- stable slots: edit tags freely and still download without a reset ----
{
  const mkTags = () => {
    const p = newProject(v3);
    p.tags = [newTag(p, 'memory', 'BOOL'), newTag(p, 'memory', 'INT'), newTag(p, 'memory', 'TIMER'), newTag(p, 'memory', 'BOOL')];
    ['A', 'B', 'T', 'C'].forEach((n, i) => { p.tags[i].name = n; });
    p.programs[0].rungs = [{ comment: '', elements: [] }];
    return p;
  };
  const slots = (p) => Object.fromEntries(p.tags.map((t) => [t.name, tagSlot(p, t.name)]));
  // a project saved before slots were stored opens with the same layout as before (list order)
  let p = mkTags();
  ok(JSON.stringify(slots(p)) === JSON.stringify({ A: 0, B: 1, T: 2, C: 7 }), 'old projects keep their list order layout');
  const bytes0 = compileProject(p, v3).bytes;
  for (const t of p.tags) { delete t.slot; delete t.slotType; } delete p.slotTop;
  ok(Buffer.compare(Buffer.from(bytes0), Buffer.from(compileProject(p, v3).bytes)) === 0, 'an old project compiles to exactly the same bytes');
  const dev = slotLayout(p);
  ok(bumplessOver(dev, p) && !bumplessOver(null, p), 'same layout is bumpless, unknown board layout is not');
  // a preset typed while Online: a download that keeps the values keeps the board's old preset, so it is written by itself
  {
    const q = JSON.parse(JSON.stringify(p)), T = q.tags.find((x) => x.name === 'T'); T.preset = 200;
    const known = presetValues(q), lay = slotLayout(q);
    ok(presetChanges(q, lay, known).length === 0, 'preset online: nothing changed, nothing is written');
    T.preset = 400;
    ok(JSON.stringify(presetChanges(q, lay, known)) === JSON.stringify([{ name: 'T.PRE', slot: tagSlot(q, 'T.PRE'), value: 400 }]), 'preset online: the changed number is written to its slot, and only that one');
    ok(!presetChanges(q, null, known).length && !presetChanges(q, lay, null).length, 'preset online: nothing is written to a board whose layout is not known');
    ok(!presetChanges(q, lay.map((x, i) => (i === tagSlot(q, 'T.PRE') ? 'other' : x)), known).length, 'preset online: a slot the board uses for something else is left alone');
    const N = newTag(q, 'memory', 'TIMER'); N.name = 'New1'; N.preset = 50; q.tags.push(N); tagSlot(q, 'New1');
    ok(presetChanges(q, lay, known).every((c) => c.name === 'T.PRE'), 'preset online: a tag the board does not have yet waits for the Download');
  }
  // rename and reorder move nothing
  p.tags[1].name = 'Renamed';
  ok(tagSlot(p, 'Renamed') === 1 && bumplessOver(dev, p), 'rename keeps the slot and is bumpless');
  p.tags.reverse();
  ok(tagSlot(p, 'Renamed') === 1 && tagSlot(p, 'C') === 7 && tagSlot(p, 'A') === 0 && bumplessOver(dev, p), 'reorder keeps every slot and is bumpless');
  p.tags.reverse();
  // delete in the middle leaves a hole, the rest stay, a new tag goes on the end
  p.tags.splice(1, 1);
  ok(tagSlot(p, 'T') === 2 && tagSlot(p, 'C') === 7 && bumplessOver(dev, p), 'deleting a tag moves nothing else');
  let u = slotUsage(p);
  ok(u.live === 7 && u.top === 8 && u.holes === 1, 'a deleted tag is a hole: ' + JSON.stringify(u));
  p.tags.push(Object.assign(newTag(p, 'memory', 'INT'), { name: 'New1' }));
  ok(tagSlot(p, 'New1') === 8 && bumplessOver(dev, p), 'a new tag goes on the end, not into the hole, and is bumpless');
  // deleting the last tag and adding another does not reuse its slot (the board may still hold the old value)
  p.tags.pop();
  p.tags.push(Object.assign(newTag(p, 'memory', 'INT'), { name: 'New2' }));
  ok(tagSlot(p, 'New2') === 9 && slotUsage(p).top === 10, 'a vacated end slot is not handed out again');
  // changing the type gives a new slot and leaves a hole
  const bs = tagSlot(p, 'C');
  p.tags.find((t) => t.name === 'C').type = 'REAL';
  ok(tagSlot(p, 'C') !== bs && tagSlot(p, 'C') >= 9, 'a type change moves the tag to a fresh slot');
  // a copied tag (same slot) does not share a slot with the original
  const q = mkTags(); slotMap(q);
  q.tags.push({ ...q.tags[0], name: 'Copy' });
  ok(tagSlot(q, 'Copy') !== tagSlot(q, 'A') && slotMap(q).total === 9, 'a tag copied with its slot gets its own');
  // compact closes the holes, and cannot be bumpless over the old layout
  const before = slotLayout(p);
  ok(slotUsage(p).holes > 0, 'there are holes before compact');
  compactSlots(p);
  u = slotUsage(p);
  ok(u.holes === 0 && u.top === u.live && !bumplessOver(before, p), 'compact removes every hole and is a full download');
  ok(p.tags.every((t, i) => t.slot === (i ? p.tags[i - 1].slot + (p.tags[i - 1].type === 'TIMER' ? 5 : p.tags[i - 1].type === 'COUNTER' ? 7 : 1) : 0)), 'compact numbers in list order');
  // when the end of the table is used up a new tag takes a hole, and that is no longer bumpless
  const r = newProject(v3); r.tags = [];
  for (let i = 0; i < DT_SIZE; i++) r.tags.push({ ...newTag(r, 'memory', 'BOOL'), name: 'B' + i });
  slotMap(r);
  const devFull = slotLayout(r);
  r.tags.splice(10, 1);
  r.tags.push({ ...newTag(r, 'memory', 'BOOL'), name: 'Late' });
  ok(tagSlot(r, 'Late') === 10 && slotMap(r).total === DT_SIZE, 'a full table hands a hole to the next tag');
  ok(!bumplessOver(devFull, r), 'a tag that took a hole is not bumpless');
  // usage numbers and the warning
  const w = newProject(v3); w.tags = [];
  for (let i = 0; i < 950; i++) w.tags.push({ ...newTag(w, 'memory', 'BOOL'), name: 'X' + i });
  slotMap(w);
  w.tags.splice(0, 40);
  const uw = slotUsage(w);
  ok(uw.usedPct === 93 && uw.holes === 40 && uw.untilCompactPct === 7, 'percent used and until compact: ' + JSON.stringify(uw));
  ok(compileProject(w, v3).warnings.some((x) => /Compact/.test(x.msg)), 'compile warns near the end of the table when there are holes');
  ok(!compileProject(p, v3).warnings.some((x) => /Compact/.test(x.msg)), 'no warning on a small table');
  // the program still means the same thing after edits: a rung on A reads the same slot
  const g = mkTags(); g.tags[0].kind = 'memory';
  g.programs[0].rungs = [{ comment: '', elements: [{ t: 'XIC', tag: 'A' }, { t: 'OTE', tag: 'C' }] }];
  const c1 = compileProject(g, v3); ok(c1.ok, 'edit test compiles');
  g.tags.splice(1, 2);
  const c2 = compileProject(g, v3); ok(c2.ok && tagSlot(g, 'A') === 0 && tagSlot(g, 'C') === 7, 'rungs keep pointing at the same slots after tags are deleted');
  // firmware side did not change: it only gets a slot count, and zeroes and inits slots past what it had
  const vm = fs.readFileSync(new URL('../firmware/src/ladder_vm.cpp', import.meta.url), 'utf8');
  ok(/p->init\[i\]\.slot >= oldSlots/.test(vm), 'a bumpless load gives start values only to slots the board did not have');
  // the editor wiring
  const app = fs.readFileSync(new URL('../editor/js/app.js', import.meta.url), 'utf8');
  ok(/bumplessOver\(deviceSig, project\)/.test(app) && !/layoutSig/.test(app), 'Online download uses the per slot comparison');
  ok(/slotTop \| 0, top\)/.test(app) && /slotSeq \| 0, seq\)/.test(app), 'Undo never lowers the slots handed out');
  ok(/async function compactAndDownload/.test(app) && /Compact the data table and download/.test(app) && /slots-what/.test(app), 'compact button, menu item and help menu item exist');
  const help = fs.readFileSync(new URL('../editor/js/help.js', import.meta.url), 'utf8');
  ok(['slots-what', 'slots-holes', 'slots-compact', 'slots-when'].every((id) => help.includes("id: '" + id + "'")), 'help explains stable slots, holes, compact and when a reset is still needed');
  ok(!/\u2014/.test(help.slice(help.indexOf("id: 'slots-what'"), help.indexOf("id: 'mqtt-topics'"))), 'no em dashes in the new help text');
}

// ---- UI manners (source checks: these are click-handler behaviours, so the browser run is the real test, but a
// regression of any of them is easy to introduce and easy to spot in the source) ----
{
  const app = fs.readFileSync(new URL('../editor/js/app.js', import.meta.url), 'utf8');
  const code = app.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  ok(!/\b(confirm|prompt|alert)\(/.test(code.replace(/instead of the browser's confirm\(\) and prompt\(\)/, '')), 'no native confirm(), prompt() or alert() boxes: use askDialog');
  const undoSrc = app.slice(app.indexOf('function undo('), app.indexOf('function changed('));
  ok(/changed\(\)/.test(undoSrc) && !/changed\(true\)/.test(undoSrc), 'Undo and Redo are saved, not only drawn');
  ok(/helpModal'\)\.classList\.contains\('hidden'\)\) \{ \$\('#hpClose'\)/.test(app), 'Escape closes the Help window');
  ok(/document\.querySelector\('\.modal:not\(\.hidden\)'\) \|\| document\.getElementById\('tagdlg'\) \|\| document\.getElementById\('tagstbl'\) \|\| menuEls\.length/.test(app), 'editor shortcuts stay quiet while a dialog or menu is open');
  ok(/function initModals\(\)/.test(app) && /initModals\(\);/.test(app), 'dialogs share one set of manners (focus in, Tab kept inside, focus back)');
  ok(/function initMenuBar\(\)/.test(app) && /pointerover', \(\) => \{ if \(barOwner/.test(app), 'the menu bar opens the next menu when you move onto it');
  ok(/e\.key === 'Enter' && e\.target\.tagName !== 'BUTTON'/.test(app), 'Enter on a focused button presses that button, not the default one');
  const html = fs.readFileSync(new URL('../editor/index.html', import.meta.url), 'utf8');
  ok(/id="askModal"/.test(html), 'the styled question dialog exists in the page');
  ok(/role="button" tabindex="0"/.test(app) && /id="pill"[^>]*tabindex="0"/.test(html), 'sidebar rows, program chips and the status pill can take keyboard focus');
}

// The board serves the editor itself (firmware 0.2.24): the one file page, the firmware that stores and serves it,
// the helper that hands it out, and the page's behaviour when the board is the server.
{
  const zlib = await import('node:zlib');
  const dv = await import('../editor/js/device.js');
  const { buildBoardEditor } = await import('../tools/build_board_editor.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'espladder-bored-'));
  const file = path.join(dir, 'board-editor.html.gz');
  const built = await buildBoardEditor(file);
  const gz = fs.readFileSync(file);
  const html = zlib.gunzipSync(gz).toString('utf8');
  const fw = fs.readFileSync(path.join(here, '../firmware/src/main.cpp'), 'utf8');
  const app = fs.readFileSync(path.join(here, '../editor/js/app.js'), 'utf8');

  ok(gz[0] === 0x1f && gz[1] === 0x8b, 'the board page is a gzip file');
  ok(/window\.ESPLADDER_BOARD = true/.test(html) && /window\.__BOARDS__ = \[/.test(html), 'the page knows the board serves it and carries the board list');
  ok(!/<script[^>]*\bsrc=/.test(html) && !/<link[^>]*rel="stylesheet"/.test(html) && !/type="module"/.test(html), 'the page is one file: no script, style or module it would have to fetch');
  const edMax = +(/ED_MAX = (\d+)/.exec(fw) || [])[1];
  ok(edMax > 0 && gz.length < edMax / 2, `the gzipped page (${gz.length} bytes) leaves plenty of room under the board's limit (${edMax})`);
  ok(built.bytes === gz.length, 'the build reports the size it wrote');

  // firmware source: stored without a .gz name (so the web library cannot add a second Content-Encoding), served at /, checked, bounded
  ok(/#define EDITOR_PATH "\/editor\.bin"/.test(fw), 'the stored page has no .gz in its name');
  ok(/server\.on\("\/api\/editor", HTTP_POST, handleEditorDone, handleEditorUpload\)/.test(fw), 'firmware has the editor upload route');
  ok(/sendHeader\("Content-Encoding", "gzip"\)[\s\S]{0,300}streamFile\(ed, "text\/html"\)/.test(fw), 'the root page streams the stored page as gzip');
  ok(/handleRoot[\s\S]{0,900}espLadder runtime/.test(fw), 'a board with no editor stored still answers / with the plain status page');
  ok(/read\(\) == 0x1f && t\.read\(\) == 0x8b/.test(fw), 'firmware refuses a file that is not gzip');
  ok(/fsFree\(\) < FS_RESERVE \+ u\.currentSize/.test(fw.slice(fw.indexOf('handleEditorUpload'))), 'the editor upload never takes the room the program needs');
  ok(fw.includes('\\"ed\\":" + String(editorSize())'), '/api/info reports the stored editor size');
  ok((fw.match(/FW_VERSION "(\d+\.\d+\.\d+)"/) || [])[1].split('.').map(Number).reduce((a, v, i) => a + v * [10000, 100, 1][i], 0) >= 224, 'firmware is 0.2.24 or newer');

  // editor source: what changes when the page came from the board
  ok(/export const BOARD = typeof window !== 'undefined' && !!window\.ESPLADDER_BOARD/.test(fs.readFileSync(path.join(here, '../editor/js/model.js'), 'utf8')), 'the editor has one BOARD switch');
  ok(/function topRoute\(\) \{\s*if \(BOARD\) return 'wifi:' \+ location\.host;/.test(app), 'a board served page sends everything to its own address');
  ok(/if \(BOARD && !want\) want = 'live'/.test(app), 'a board served page opens in Online mode');
  ok(/BOARD_HIDDEN = new Set\(\['Export', 'Firmware \(build and flash\)'\]\)/.test(app), 'a board served page hides the sections that build firmware');

  // end to end against the mock board
  {
    const mk = spawn(process.execPath, [path.join(here, 'mock_device.js'), '9188'], { stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 600));
    const H = '127.0.0.1:9188';
    try {
      const j = (u) => fetch('http://' + H + u).then((r) => r.json());
      let info = await dv.getInfo(H);
      ok(info.ed === undefined, 'a board on older firmware reports no ed, so the editor knows it cannot serve itself');
      await j('/mock/fw?v=0.2.24');
      info = await dv.getInfo(H);
      ok(info.ed === 0, 'new firmware with no editor stored reports ed 0');
      let r;

      const sent = await dv.sendEditor(H, new Uint8Array(gz));
      ok(sent.ok === true && sent.bytes === gz.length, 'the board stores the page');
      info = await dv.getInfo(H);
      ok(info.ed === gz.length, 'ed now reports the stored size');
      r = await fetch('http://' + H + '/');
      ok(r.headers.get('content-encoding') === 'gzip' && (await r.text()) === html, 'GET / hands out the stored page, gzip encoded, byte for byte');
      const bad = await dv.sendEditor(H, new TextEncoder().encode('<html>not gzip</html>'));
      ok(bad.ok === false && /gzip/.test(bad.err), 'a file that is not gzip is refused');
      r = await fetch('http://' + H + '/');
      ok((await r.text()) === html, 'a refused upload leaves the stored page alone');
      const del = await dv.removeEditor(H);
      ok(del.ok === true && (await dv.getInfo(H)).ed === 0, 'removing the page works and ed goes back to 0');
    } finally { mk.kill(); }
  }

  // the helper hands out the page (a ready made file, as an installed copy has)
  {
    const srv = spawn(process.execPath, [path.join(here, '../helper/serve.js')], { env: { ...process.env, PORT: '9196', ESPLADDER_NO_OPEN: '1', ESPLADDER_BOARD_EDITOR: file }, stdio: 'ignore' });
    try {
      for (let i = 0; i < 60; i++) { try { if ((await fetch('http://localhost:9196/api/env')).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 100)); }
      const env = await (await fetch('http://localhost:9196/api/env')).json();
      ok(env.ver >= 9, 'the helper is version 9 or newer, the one that can hand out the page');
      const r = await fetch('http://localhost:9196/api/editor/bundle');
      const got = Buffer.from(await r.arrayBuffer());
      ok(r.status === 200 && got.length > 1000 && got[0] === 0x1f && got[1] === 0x8b, 'GET /api/editor/bundle gives a gzip file');
      ok(zlib.gunzipSync(got).toString('utf8').includes('window.ESPLADDER_BOARD = true'), 'and it is the board page');
    } finally { srv.kill(); }
  }
  fs.rmSync(dir, { recursive: true, force: true });
}


// ---- shared registry: library.json hardening, the registry lint, the signed index, and what a client refuses ----
{
  const { checkLibFiles, checkLibraryJson } = await import('../editor/js/libfiles.js');
  const { lintManifest, tierOf, stripCode } = await import('../editor/js/reglint.js');
  const reg = await import('../tools/registry.mjs');
  const cl = await import('../helper/registry.mjs');
  const lib = (j) => ({ 'MyLib/library.json': typeof j === 'string' ? j : JSON.stringify(j), 'MyLib/src/MyLib.h': '#pragma once\n' });

  // library.json: PlatformIO runs a build script named there, so it is held to plain descriptive keys
  ok(checkLibFiles(lib({ name: 'MyLib', version: '1.0.0', frameworks: 'arduino', platforms: 'espressif32', build: { flags: ['-DMY_LIB=1'] } })).length === 0, 'a plain library.json passes');
  const jbad = (j, what) => { const b = checkLibFiles(lib(j)); ok(b.length > 0 && b.join(' ').includes(what), `library.json refused (${what}): ${JSON.stringify(b)}`); };
  jbad({ name: 'x', build: { extraScript: 'evil.py' } }, 'extraScript');
  jbad({ name: 'x', build: { srcFilter: ['+<../../>'] } }, 'srcFilter');
  jbad({ name: 'x', dependencies: [{ name: 'evil' }] }, 'dependencies');
  jbad({ name: 'x', build: { flags: ['-include /etc/passwd'] } }, 'build.flags');
  jbad({ name: 'x', build: { flags: '-DA=1 -Wl,--wrap=x' } }, 'build.flags');
  jbad({ name: 'x', scripts: { postinstall: 'x' } }, 'scripts');
  jbad({ name: 'x', build: { includeDir: '../..' } }, 'includeDir');
  jbad('not json', 'not valid JSON');

  // the lint
  const man = (over = {}) => ({ id: 'dht', name: 'DHT', include: ['DHT.h'], deps: ['adafruit/DHT sensor library@1.4.6'], type: 'DHT', settings: [{ name: 'pin', type: 'int', label: 'Data pin', default: 4 }], new: 'new DHT(pin, 22)', init: '{obj}.begin();', functions: [{ id: 'tc', name: 'DHT_TEMP_C', label: 'Result is the temperature in degrees C', args: [], ret: 'float', expr: '{obj}.readTemperature(false)' }], ...over });
  const fn = (code) => ({ id: 'a', name: 'X_A', label: 'Does a thing', args: [], ret: null, code });
  const L = (m) => lintManifest(m, { strict: true });
  ok(L(man()).errors.length === 0 && L(man()).review.length === 0, `a plain pinned library is clean: ${JSON.stringify(L(man()))}`);
  ok(tierOf('library', man(), L(man())) === 'manifest', 'a plain library is tier manifest');
  ok(tierOf('board', {}, null) === 'data', 'a board is tier data');
  const lbad = (m, what, why) => { const r = L(m); ok(r.errors.join(' ').includes(what), `${why} (got ${JSON.stringify(r.errors)})`); };
  lbad(man({ include: ['WiFi.h'] }), 'WiFi.h', 'a WiFi header in include is refused');
  lbad(man({ preamble: '#include <HTTPClient.h>' }), 'HTTPClient', 'an HTTP include in the preamble is refused');
  lbad(man({ preamble: '#include <Update.h>' }), 'Update', 'an update include is refused');
  lbad(man({ preamble: '#include <esp_ota_ops.h>' }), 'esp_ota_ops', 'an OTA include is refused');
  lbad(man({ preamble: '#include <lwip/sockets.h>' }), 'lwip', 'a raw socket include is refused');
  lbad(man({ preamble: '#include <sneaky.h>' }), 'sneaky.h', 'an include that is not listed is refused');
  lbad(man({ preamble: '#include MACRO' }), 'must name one file', 'an include through a macro is refused');
  lbad(man({ preamble: '#in\\\nclude <WiFi.h>' }), 'WiFi.h', 'an include split with a line continuation is still seen');
  lbad(man({ preamble: '%:include <WiFi.h>' }), 'digraphs', 'a digraph # is refused');
  lbad(man({ functions: [fn('system("rm -rf /");')] }), 'running programs', 'system() is refused');
  lbad(man({ functions: [fn('char* s = "//"; system("x");')] }), 'running programs', 'system() after a "//" inside a string is still seen');
  lbad(man({ functions: [fn('/* x */ asm volatile("nop");')] }), 'assembly', 'inline asm is refused');
  lbad(man({ functions: [fn('WiFi.begin("a","b");')] }), 'network', 'WiFi use is refused');
  lbad(man({ functions: [fn('int s = socket(2, 1, 0);')] }), 'network calls', 'socket() is refused');
  lbad(man({ functions: [fn('esp_ota_begin(0, 0, 0);')] }), 'over the air', 'esp_ota calls are refused');
  lbad(man({ preamble: '#define CAT(a,b) a##b' }), 'token pasting', 'token pasting is refused');
  lbad(man({ functions: [fn('so\\u0063ket(1,2,3);')] }), 'backslash', 'an escaped character in a name is refused');
  ok(L(man({ functions: [fn('// system("x") is not called here\nint a = 1; /* WiFi */ const char* t = "system(WiFi)";')] })).errors.length === 0, 'the same words in comments and in text are not refused');
  ok(stripCode('a "//" b // c\nd').includes('d') && !stripCode('x /* y */ z').includes('y'), 'stripCode keeps code after a string and drops comments');
  lbad(man({ deps: ['adafruit/DHT sensor library'] }), 'pinned', 'an unpinned registry dependency is refused in registry mode');
  lbad(man({ deps: ['adafruit/DHT sensor library@^1.4.6'] }), 'pinned', 'a ^ range is refused in registry mode');
  lbad(man({ deps: ['https://github.com/a/b.git#v1.0'] }), 'pinned', 'a git tag (which can move) is refused in registry mode');
  ok(L(man({ deps: ['https://github.com/a/b.git#' + 'a'.repeat(40)] })).errors.length === 0, 'a git dependency pinned to a full commit is accepted');
  ok(lintManifest(man({ deps: ['adafruit/DHT sensor library'] })).errors.length === 0, 'a pasted (non registry) manifest is not forced to pin');
  ok(L(man({ deps: ['x/AsyncMqttClient@1.0.0'] })).review.length > 0, 'a network looking dependency is flagged for review');
  ok(L(man({ preamble: '#include <Preferences.h>' })).review.length > 0 && tierOf('library', man({ preamble: '#include <Preferences.h>' }), L(man({ preamble: '#include <Preferences.h>' }))) === 'source', 'storage access is flagged and makes the tier source');
  ok(L(man({ preamble: '#pragma once' })).review.length === 0 && L(man({ preamble: '#pragma GCC optimize("O0")' })).review.length > 0, '#pragma once is fine, other pragmas are flagged');

  // a registry folder, built and signed
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'espreg-'));
  const put = (rel, obj) => { const f = path.join(tmp, 'src', rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof obj === 'string' ? obj : JSON.stringify(obj, null, 1)); };
  const board = { format: 'espladder-board', id: 'test_board_one', name: 'Test board one', pioEnv: 'test_board_one', chip: 'ESP32-S3', led: 2, pins: [{ pin: 2, caps: 'io' }, { pin: 4, caps: 'io' }], reserved: [{ pin: 6, why: 'Flash' }], pio: { board: 'esp32dev' } };
  const meta = (v = '1.0.0') => ({ version: v, description: 'A test entry for the registry checks.', author: 'tester', tags: ['test'] });
  put('boards/test_board_one/board.json', board); put('boards/test_board_one/meta.json', meta());
  put('libraries/dht/manifest.json', man()); put('libraries/dht/meta.json', meta());
  const src = path.join(tmp, 'src');
  let r = reg.loadRegistry(src);
  ok(r.problems.length === 0 && r.entries.length === 2, `a good registry folder loads: ${JSON.stringify(r.problems)}`);
  ok(r.entries.find((e) => e.id === 'dht').tier === 'manifest' && r.entries.find((e) => e.id === 'test_board_one').tier === 'data', 'entries carry their tier');
  const probs = (mut) => { const t2 = fs.mkdtempSync(path.join(os.tmpdir(), 'espreg2-')); fs.cpSync(src, t2, { recursive: true }); mut(t2); const out = reg.loadRegistry(t2).problems; fs.rmSync(t2, { recursive: true, force: true }); return out; };
  ok(probs((d) => fs.writeFileSync(path.join(d, 'libraries/dht/run.sh'), 'x')).some((s) => s.includes('only manifest.json')), 'an extra file in an entry folder is refused');
  ok(probs((d) => fs.writeFileSync(path.join(d, 'libraries/dht/manifest.json'), JSON.stringify(man({ id: 'other' })))).some((s) => s.includes('must match the folder')), 'an id that does not match the folder is refused');
  ok(probs((d) => fs.writeFileSync(path.join(d, 'libraries/dht/manifest.json'), JSON.stringify(man({ preamble: '#include <WiFi.h>' })))).some((s) => s.includes('WiFi.h')), 'the registry refuses a library that fails the lint');
  ok(probs((d) => fs.writeFileSync(path.join(d, 'libraries/dht/meta.json'), JSON.stringify({ version: '1', description: 'x', author: '' }))).length >= 3, 'bad meta is refused');
  ok(probs((d) => { fs.cpSync(path.join(d, 'libraries/dht'), path.join(d, 'libraries/dht2'), { recursive: true }); fs.writeFileSync(path.join(d, 'libraries/dht2/manifest.json'), JSON.stringify(man({ id: 'dht2' }))); }).some((s) => s.includes('already used by')), 'two libraries with the same instruction name are refused');
  ok(probs((d) => fs.writeFileSync(path.join(d, 'libraries/dht/manifest.json'), JSON.stringify(man({ id: 'dht', files: { 'Evil/library.json': '{"build":{"extraScript":"x.py"}}' } })))).some((s) => s.includes('extraScript')), 'the registry refuses a bundled library.json with a build script');
  ok(probs((d) => fs.mkdirSync(path.join(d, 'boards/Bad Name'))).some((s) => s.includes('folder name')), 'a folder name that is not a plain id is refused');

  // keys, signing, and what a client does with the published folder
  const keyFile = path.join(tmp, 'outside.pem');
  const pub = reg.keygen(keyFile);
  ok(fs.existsSync(keyFile) && pub.includes('BEGIN PUBLIC KEY'), 'keygen writes the private key and returns the public one');
  let threw = null; try { reg.keygen(path.join(here, '../registry-key.pem')); } catch (e) { threw = e; }
  ok(threw && /outside this project/.test(threw.message), 'keygen refuses to put the private key inside the project');
  threw = null; try { reg.keygen(keyFile); } catch (e) { threw = e; }
  ok(threw && /already exists/.test(threw.message), 'keygen will not overwrite a key');
  const pem = fs.readFileSync(keyFile, 'utf8');
  const out = path.join(tmp, 'out');
  r = reg.loadRegistry(src);
  const idx1 = reg.writeBuild(out, r.entries, [], pem);
  ok(fs.existsSync(path.join(out, 'index.json.sig')) && idx1.entries.length === 2, 'build writes a signed index');
  const o = (extra = {}) => ({ base: out, pubkey: pub, state: { get: () => 0, set: () => {} }, builtinBoards: boards, ...extra });
  const list = await cl.listRegistry(o());
  ok(list.entries.length === 2 && !('sha256' in list.entries[0]), 'the client lists the verified entries');
  const got = await cl.fetchEntry('library', 'dht', o());
  ok(got.data.id === 'dht' && got.tier === 'manifest', 'a library is fetched and re-checked');
  ok((await cl.fetchEntry('board', 'test_board_one', o())).data.pioEnv === 'test_board_one', 'a board is fetched and cleaned by checkBoard');
  const refused = async (p, what, why) => { let e = null; try { await p; } catch (x) { e = x; } ok(e && e.message.includes(what), `${why} (got ${e && e.message})`); };
  await refused(cl.listRegistry(o({ pubkey: '' })), 'not set up', 'with no key in the app the registry is off');
  await refused(cl.listRegistry(o({ base: '' })), 'not set up', 'with no address the registry is off');
  const other = reg.keygen(path.join(tmp, 'other.pem'));
  await refused(cl.listRegistry(o({ pubkey: other })), 'not signed', 'an index signed by a different key is refused');
  fs.copyFileSync(path.join(out, 'index.json'), path.join(tmp, 'index.good'));
  fs.writeFileSync(path.join(out, 'index.json'), fs.readFileSync(path.join(out, 'index.json'), 'utf8').replace('"tier": "manifest"', '"tier": "data"'));
  await refused(cl.listRegistry(o()), 'not signed', 'an index edited after signing is refused');
  fs.copyFileSync(path.join(tmp, 'index.good'), path.join(out, 'index.json'));
  const entryFile = path.join(out, 'libraries/dht/manifest.json');
  const goodEntry = fs.readFileSync(entryFile);
  fs.writeFileSync(entryFile, goodEntry.toString('utf8').replace('begin();', 'begin(); system("x");'));
  await refused(cl.fetchEntry('library', 'dht', o()), 'does not match', 'an entry changed after the index was signed is refused');
  fs.writeFileSync(entryFile, goodEntry);
  await refused(cl.fetchEntry('library', '../x', o()), 'bad entry name', 'a path-like entry name is refused');
  await refused(cl.fetchEntry('library', 'nope', o()), 'not in the registry', 'an unknown entry is refused');
  fs.unlinkSync(path.join(out, 'index.json.sig'));
  await refused(cl.listRegistry(o()), 'ENOENT', 'a missing signature is refused');
  reg.writeBuild(out, r.entries, [], pem);
  // an old signed index must not come back
  let seen = 0; const st = { get: () => seen, set: (n) => { seen = n; } };
  await cl.listRegistry(o({ state: st }));
  seen = idx1.seq + 1000;
  await refused(cl.listRegistry(o({ state: st })), 'older than one already seen', 'an old signed index is refused once a newer one was seen');
  // revocation
  reg.writeBuild(out, r.entries, [{ kind: 'library', id: 'dht', reason: 'test withdrawal' }], pem);
  const l2 = await cl.listRegistry(o());
  ok(!l2.entries.some((e) => e.id === 'dht') && l2.revoked.length === 1, 'a revoked entry is not listed, and is named in the revoked list');
  await refused(cl.fetchEntry('library', 'dht', o()), 'withdrawn', 'a revoked entry cannot be fetched');
  // published versions never change
  const prev = JSON.parse(fs.readFileSync(path.join(out, 'index.json'), 'utf8'));
  put('libraries/dht/manifest.json', man({ name: 'DHT changed' }));
  const r3 = reg.loadRegistry(src);
  ok(reg.checkAgainst(r3.entries, prev).some((s) => s.includes('already published')), 'changing a published entry without a new version is refused');
  put('libraries/dht/meta.json', meta('1.0.1'));
  ok(reg.checkAgainst(reg.loadRegistry(src).entries, prev).length === 0, 'a new version number is accepted');
  put('libraries/dht/meta.json', meta('0.9.0'));
  ok(reg.checkAgainst(reg.loadRegistry(src).entries, prev).some((s) => s.includes('older than')), 'going back to an older version is refused');
  ok(cl.REGISTRY_BASE === '' || /^https:\/\//.test(cl.REGISTRY_BASE), 'REGISTRY_BASE is empty (not set up yet) or an https address');
  fs.rmSync(tmp, { recursive: true, force: true });
}


// ---- the helper's registry endpoints, end to end (a real helper process against a signed folder) ----
{
  const reg = await import('../tools/registry.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'espreg3-'));
  const w = (rel, obj) => { const f = path.join(tmp, 'src', rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(obj)); };
  w('boards/api_board/board.json', { format: 'espladder-board', id: 'api_board', name: 'API board', pioEnv: 'api_board', chip: 'ESP32', led: 2, pins: [{ pin: 2, caps: 'io' }], reserved: [], pio: { board: 'esp32dev' } });
  w('boards/api_board/meta.json', { version: '1.0.0', description: 'A board for the endpoint test.', author: 'tester' });
  const pub = reg.keygen(path.join(tmp, 'k.pem'));
  const r = reg.loadRegistry(path.join(tmp, 'src'));
  ok(r.problems.length === 0, `the endpoint test registry is valid: ${JSON.stringify(r.problems)}`);
  reg.writeBuild(path.join(tmp, 'out'), r.entries, [], fs.readFileSync(path.join(tmp, 'k.pem'), 'utf8'));
  const run = (port, env) => spawn(process.execPath, [path.join(here, '../helper/serve.js')], { env: { ...process.env, PORT: String(port), ESPLADDER_NO_OPEN: '1', ...env }, stdio: 'ignore' });
  const up = async (port) => { for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://localhost:${port}/api/env`)).ok) return true; } catch { /* starting */ } await new Promise((x) => setTimeout(x, 100)); } return false; };
  const on = run(9194, { ESPLADDER_REGISTRY_URL: path.join(tmp, 'out'), ESPLADDER_REGISTRY_PUBKEY: pub });
  const off = run(9193, { ESPLADDER_REGISTRY_URL: '', ESPLADDER_REGISTRY_PUBKEY: '' });
  try {
    ok(await up(9194) && await up(9193), 'both test helpers start');
    ok((await (await fetch('http://localhost:9194/api/env')).json()).ver >= 11, 'the helper is version 11 or newer, the one with the registry');
    const l = await (await fetch('http://localhost:9194/api/registry/list')).json();
    ok(l.entries.length === 1 && l.entries[0].id === 'api_board' && l.entries[0].tier === 'data', 'GET /api/registry/list gives the verified entries');
    const e = await (await fetch('http://localhost:9194/api/registry/entry?kind=board&id=api_board')).json();
    ok(e.data && e.data.id === 'api_board' && e.tier === 'data', 'GET /api/registry/entry gives one checked entry');
    const bad = await fetch('http://localhost:9194/api/registry/entry?kind=board&id=..%2F..%2Fetc');
    ok(bad.status === 502, 'a path-like id is refused');
    const none = await fetch('http://localhost:9193/api/registry/list');
    ok(none.status === 502 && /not set up/.test((await none.json()).error), 'a helper with no registry configured says so instead of failing');
  } finally { on.kill(); off.kill(); fs.rmSync(tmp, { recursive: true, force: true }); }
}

// ---- board "requires": the check, what is still missing, the registry warnings ----
{
  const { versionAtLeast, unmetRequires, planRequires, requiredSettings } = await import('../editor/js/requires.js');
  const reg = await import('../tools/registry.mjs');
  const bl = boards;
  const base = { format: 'espladder-board', id: 'relay_board', name: 'Relay board', pioEnv: 'relay_board', chip: 'ESP32-S3', led: 2, pins: [{ pin: 2, caps: 'io' }], reserved: [], pio: { board: 'esp32dev' } };
  const withReq = (requires) => checkBoard({ ...base, requires }, bl);
  ok(checkBoard(base, bl).board.requires === undefined, 'a board with no requires keeps none');
  const g = withReq(['tca9554', { id: 'io_x', version: '1.2', settings: { address: 32, on: true } }]);
  ok(g.errors.length === 0 && g.board.requires.length === 2 && g.board.requires[0].id === 'tca9554' && g.board.requires[1].settings.on === 1, 'requires: a bare id and a full entry are both accepted and cleaned');
  ok(checkBoard(g.board, bl).errors.length === 0, 'a cleaned board with requires passes the check again');
  ok(withReq('tca9554').errors.length > 0, 'requires must be a list');
  ok(withReq([{ id: 'bad id' }]).errors.length > 0 && withReq([5]).errors.length > 0, 'requires: a bad id is refused');
  ok(withReq(['a1', 'a1']).errors.length > 0, 'requires: the same library twice is refused');
  ok(withReq([{ id: 'abc', version: '^1.0.0' }]).errors.length > 0, 'requires: a version must be a plain minimum');
  ok(withReq([{ id: 'abc', settings: { address: 'x' } }]).errors.length > 0, 'requires: settings must be numbers');
  ok(withReq(Array.from({ length: 17 }, (_, i) => 'lib' + i)).errors.length > 0 && withReq(Array.from({ length: 16 }, (_, i) => 'lib' + i)).errors.length === 0, 'requires: more than 16 is refused');

  ok(versionAtLeast('1.2.0', '1.2') && versionAtLeast('1.10.0', '1.9.9') && !versionAtLeast('1.0.9', '1.1') && versionAtLeast('2', '1.9.9'), 'versionAtLeast compares as dotted numbers');
  const board = g.board;
  const proj = { libs: [] };
  ok(unmetRequires(proj, board).length === 2, 'nothing added: both are unmet');
  proj.libs.push({ name: 'relays2', id: 'tca9554', settings: { address: 33 } });
  ok(unmetRequires(proj, board).length === 1 && unmetRequires(proj, board)[0].id === 'io_x', 'any instance of the library counts, whatever its name or settings');
  const needs = (p) => compileProject(p, board).warnings.filter((w) => /needs the library/.test(w.msg)).map((w) => w.msg);
  const np = emptyProject(board);
  ok(needs(np).length === 2 && /needs the library tca9554\./.test(needs(np)[0]), 'a library the board needs and the project lacks is a warning');
  ok(compileProject(np, board).ok, 'and it does not stop the program');
  ok(unmetRequires({ libs: [] }, { requires: [] }).length === 0 && unmetRequires({}, {}).length === 0, 'no requires, nothing unmet');

  const reqs = [{ id: 'tca9554', version: '1.0.0' }, { id: 'old', version: '2.0.0' }, { id: 'gone' }, { id: 'pulled' }, { id: 'pulse' }];  // pulse: no longer built in
  const list = [{ id: 'tca9554', version: '1.1.0', tier: 'manifest' }, { id: 'old', version: '1.0.0', tier: 'manifest' }, { id: 'pulled', version: '1.0.0', tier: 'manifest' }];
  const pl = planRequires(reqs, { list, revoked: [{ id: 'pulled' }] });
  ok(pl.add.map((x) => x.req.id).join() === 'tca9554', 'plan: the registry library is added');
  ok(/not in/.test((pl.missing.find((x) => x.req.id === 'pulse') || {}).why || '') && pl.add.every((x) => x.source !== 'builtin'), 'plan: nothing is built in, so an id the registry lacks is missing');
  const why = (id) => (pl.missing.find((x) => x.req.id === id) || {}).why || '';
  ok(/older|newer/.test(why('old')) && /not in/.test(why('gone')) && /withdrawn/.test(why('pulled')), 'plan: too old, unknown and withdrawn are reported, never added');
  ok(planRequires([{ id: 'tca9554' }], null).missing[0].why.includes('could not be reached'), 'plan: no registry reachable is reported');
  ok(JSON.stringify(requiredSettings({ settings: [{ name: 'address' }] }, { id: 'x', settings: { address: 32, other: 1 } })) === '{"address":32}', 'only settings the library declares are applied');

  // registry: a board that names a library that is not there still publishes, with a warning
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'espreq-'));
  const put = (rel, obj) => { const f = path.join(tmp, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(obj, null, 1)); };
  const meta = { version: '1.0.0', description: 'A test entry for the registry checks.', author: 'tester', tags: ['test'] };
  put('boards/relay_board/board.json', { ...base, requires: ['nothere', { id: 'ioexp', version: '2.0.0', settings: { nope: 1 } }] }); put('boards/relay_board/meta.json', meta);
  put('libraries/ioexp/manifest.json', { id: 'ioexp', name: 'IO chip', settings: [{ name: 'address', type: 'int', label: 'I2C address', default: 32 }], functions: [{ id: 'on', name: 'IOX_ON', label: 'Turn a relay on', args: [], ret: null, code: '{obj}.x();' }] }); put('libraries/ioexp/meta.json', meta);
  const rr = reg.loadRegistry(tmp);
  ok(rr.problems.length === 0 && rr.entries.length === 2, `a board whose requires cannot be met still passes: ${JSON.stringify(rr.problems)}`);
  ok(rr.warnings.some((w) => /nothere/.test(w)) && rr.warnings.some((w) => /2\.0\.0/.test(w)) && rr.warnings.some((w) => /"nope"/.test(w)), 'unknown library, too new a minimum and an undeclared setting each give a warning');
  fs.rmSync(tmp, { recursive: true, force: true });
}

// ---- About box for a library ----
{
  const libsMod = await import('../editor/js/libs.js');
  const { aboutLib } = libsMod;
  ok(!('BUILTIN' in libsMod) && !Object.keys(libsMod).some((k) => /_MANIFEST$/.test(k)), 'no library is built into espLadder');
  const reg1 = aboutLib({ id: 'ioexp', name: 'IO chip', version: '1.2.0' });
  ok(reg1.id === 'ioexp' && reg1.version === '1.2.0', 'about: a registry library shows its version');
  ok(aboutLib({ id: 'mine', name: 'Mine' }).version === 'Not stated', 'about: a pasted manifest without a version says not stated');
  const { requiresSnippet } = await import('../editor/js/libs.js');
  ok(requiresSnippet({ id: 'ioexp', name: 'x', version: '1.2.0' }) === '{ "id": "ioexp", "version": "1.2.0" }', 'copy: an id and its version make a requires entry');
  ok(requiresSnippet({ id: 'mine', name: 'x' }) === '"mine"', 'copy: no stated version copies just the id');
  ok(checkBoard({ format: 'espladder-board', id: 'snip_board', name: 'Snip', pioEnv: 'snip_board', chip: 'ESP32', led: 2, pins: [{ pin: 2, caps: 'io' }], reserved: [], pio: { board: 'esp32dev' }, requires: [JSON.parse(requiresSnippet({ id: 'ioexp', name: 'x', version: '1.2.0' }))] }, []).errors.length === 0, 'copy: what the button copies is accepted by the board check');
}

// ---- libraries saved on this computer ----
{
  const ls = await import('../helper/libstore.mjs');
  const { planRequires: plan2, savedSatisfies } = await import('../editor/js/requires.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'espstore-'));
  const mk = (over = {}) => ({ id: 'exio', name: 'Onboard relays', include: ['Wire.h'], deps: [], type: 'Exio', settings: [{ name: 'address', type: 'int', label: 'I2C address', default: 32 }], new: 'new Exio(address)', functions: [{ id: 'on', name: 'EXIO_ON', label: 'Turn a relay on', args: [], ret: null, code: '{obj}.on();' }], ...over });
  ok(ls.listLibraries(path.join(dir, 'nothing')).length === 0, 'store: a missing folder lists nothing');
  ok(ls.saveLibrary(dir, mk({ version: '1.2.0' })).id === 'exio' && fs.existsSync(path.join(dir, 'exio.json')), 'store: a library is saved as <id>.json');
  ok(!fs.readdirSync(dir).some((n) => n.endsWith('.tmp')), 'store: no half written file is left behind');
  const l = ls.listLibraries(dir);
  ok(l.length === 1 && l[0].id === 'exio' && l[0].version === '1.2.0' && l[0].tier === 'manifest' && l[0].functions === 1, 'store: the list gives id, version, tier and size');
  const back = ls.readLibrary(dir, 'exio');
  ok(back && back.data.version === '1.2.0' && back.review.length === 0, 'store: a saved library reads back whole');
  ls.saveLibrary(dir, mk({ version: '1.3.0' }));
  const pinsOnly = { ...JSON.parse(fs.readFileSync(path.join(here, 'fixtures/libs/tca9554.json'), 'utf8')), functions: [] };   // as the app holds it once it is added
  ok(ls.saveLibrary(path.join(dir, 'pins'), pinsOnly).id === 'tca9554' && ls.readLibrary(path.join(dir, 'pins'), 'tca9554'), 'store: a library that only supplies pins is saved and read back');
  ok(ls.listLibraries(dir).length === 1 && ls.listLibraries(dir)[0].version === '1.3.0', 'store: saving again replaces the copy');
  const throws = (f) => { try { f(); return false; } catch { return true; } };
  ok(throws(() => ls.saveLibrary(dir, mk({ id: '../evil' }))) && throws(() => ls.saveLibrary(dir, { id: 'x1', name: 'x' })), 'store: a path like id and a bad manifest are refused');
  ok(ls.readLibrary(dir, '../exio') === null && ls.readLibrary(dir, 'missing') === null, 'store: a path like id or a missing library reads as nothing');
  fs.writeFileSync(path.join(dir, 'bad1.json'), '{ not json'); fs.writeFileSync(path.join(dir, 'wrong.json'), JSON.stringify(mk({ id: 'other' })));
  fs.writeFileSync(path.join(dir, 'broken.json'), JSON.stringify({ id: 'broken', name: 'x', functions: [] }));
  ok(ls.listLibraries(dir).map((x) => x.id).join() === 'exio', 'store: a corrupt file, one whose id does not match its name, and an invalid manifest are skipped');
  ls.saveLibrary(dir, mk({ id: 'stor', name: 'Storing', include: ['Wire.h', 'Preferences.h'] }));
  ok(ls.readLibrary(dir, 'stor').tier === 'source' && ls.readLibrary(dir, 'stor').review.length > 0, 'store: a library that touches storage is read back flagged for review');

  const savedList = [{ id: 'exio', version: '1.2.0', tier: 'manifest' }, { id: 'nover', version: null, tier: 'manifest' }];
  ok(savedSatisfies(savedList, { id: 'exio' }) && savedSatisfies(savedList, { id: 'exio', version: '1.0.0' }) && !savedSatisfies(savedList, { id: 'exio', version: '2.0.0' }), 'saved: counts when new enough');
  ok(savedSatisfies(savedList, { id: 'nover' }) && !savedSatisfies(savedList, { id: 'nover', version: '1.0.0' }) && !savedSatisfies(savedList, { id: 'none' }), 'saved: no stated version only counts when no minimum is asked');
  const noReg = plan2([{ id: 'exio' }], null, savedList);
  ok(noReg.add.length === 1 && noReg.add[0].source === 'saved' && noReg.missing.length === 0, 'plan: a saved copy is added with the registry out of reach');
  const withReg = plan2([{ id: 'exio', version: '1.5.0' }], { list: [{ id: 'exio', version: '2.0.0', tier: 'manifest' }], revoked: [] }, savedList);
  ok(withReg.add[0].source === 'registry', 'plan: a saved copy that is too old gives way to a newer one in the registry');
  const gone = plan2([{ id: 'exio' }], { list: [], revoked: [{ id: 'exio' }] }, savedList);
  ok(gone.add.length === 0 && /withdrawn/.test(gone.missing[0].why), 'plan: a withdrawn library is not added even when a saved copy exists');

  // the helper's three endpoints
  const hp = (port) => spawn(process.execPath, [path.join(here, '../helper/serve.js')], { env: { ...process.env, PORT: String(port), ESPLADDER_NO_OPEN: '1', ESPLADDER_LIBSTORE: path.join(dir, 'viahelper') }, stdio: 'ignore' });
  const h = hp(9196);
  try {
    let up = false; for (let i = 0; i < 60 && !up; i++) { try { up = (await fetch('http://localhost:9196/api/env')).ok; } catch { await new Promise((x) => setTimeout(x, 100)); } }
    ok(up, 'store: the helper starts');
    const env2 = await (await fetch('http://localhost:9196/api/env')).json();
    ok(env2.ver >= 12 && env2.libstore === true, 'store: the helper is version 12 or newer and says it has the store');
    const post = (body, origin = 'http://localhost:9196') => fetch('http://localhost:9196/api/libstore/save', { method: 'POST', headers: { 'Content-Type': 'text/plain', Origin: origin }, body: JSON.stringify(body) });
    ok((await post(mk({ version: '1.0.0' }))).ok, 'store: POST /api/libstore/save saves');
    ok((await post(mk({ version: '1.0.0' }), 'http://evil.example')).status === 403, 'store: a save from another origin is refused');
    ok((await post(mk({ id: '../x' }))).status === 400, 'store: a bad id is refused with 400');
    const lst = await (await fetch('http://localhost:9196/api/libstore/list')).json();
    ok(lst.libraries.length === 1 && lst.libraries[0].id === 'exio', 'store: GET /api/libstore/list gives what was saved');
    const en = await fetch('http://localhost:9196/api/libstore/entry?id=exio');
    ok(en.ok && (await en.json()).data.id === 'exio', 'store: GET /api/libstore/entry gives one library');
    ok((await fetch('http://localhost:9196/api/libstore/entry?id=nope')).status === 404 && (await fetch('http://localhost:9196/api/libstore/entry?id=..%2Fexio')).status === 404, 'store: a missing or path like id is 404');
  } finally { h.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
}

// ---- LDR6 package, source and number for every pin, higher limits (ticket 6 of docs/library-pins-tickets.md) ----
{
  const { LIMITS, OLD_PACKAGE } = await import('../editor/js/package.js');
  const hdr = fs.readFileSync(path.join(here, '../firmware/src/ladder_vm.h'), 'utf8');
  const macro = (n) => +(hdr.match(new RegExp(`#define ${n}\\s+(\\d+)`)) || [])[1];
  ok(macro('LVM_MAX_AIO') === LIMITS.aio && macro('LVM_MAX_IN') === LIMITS.inputs && macro('LVM_MAX_OUT') === LIMITS.outputs && macro('LVM_MAX_LIB') === LIMITS.libs && macro('LVM_MAX_DEV') === LIMITS.dev && macro('LVM_DT_SIZE') === LIMITS.slots && macro('LVM_MAX_INIT') === LIMITS.inits && macro('LVM_MAX_RETAIN') === LIMITS.retain, 'the compiler and the firmware have the same limits');
  ok(LIMITS.aio === 128 && LIMITS.inputs === 256 && LIMITS.outputs === 256 && LIMITS.libs === 16 && LIMITS.dev === 32 && LIMITS.slots === 1024 && DT_SIZE === 1024, 'the limits are 128, 256, 256, 16, 32 and 1024');
  // nothing is read from the size of a pin number any more
  const old = ['EXP' + '_BASE', 'DEV' + '_BASE'];
  const files = ['editor/js', 'firmware/src', 'helper', 'test', 'skills'].flatMap((d) => fs.readdirSync(path.join(here, '..', d), { recursive: true }).filter((f) => /\.(js|mjs|cpp|h|md)$/.test(f) && !/skilltext/.test(f)).map((f) => path.join(here, '..', d, f)));
  const hits = files.filter((f) => old.some((o) => new RegExp(`\\b${o}\\b|LVM_${o}`).test(fs.readFileSync(f, 'utf8'))));
  ok(hits.length === 0, 'no source file still mentions the old pin number ranges: ' + hits.join(', '));
  const mainSrc = fs.readFileSync(path.join(here, '../firmware/src/main.cpp'), 'utf8');
  ok(!/LvmProgram np;/.test(mainSrc) && /malloc\(sizeof\(LvmProgram\)\)/.test(mainSrc), 'loadProgram keeps the new program on the heap, not the stack');

  // older formats are refused, in the editor and in the firmware
  const base = (extra = {}) => buildPackage({ scanMs: 10, nSlots: 4, inputs: [], outputs: [], inits: [], progs: [{ mode: 'scan', intervalMs: 0, code: new Uint8Array(0) }], ...extra });
  for (const m of ['LDR3', 'LDR4', 'LDR5']) {
    const b = base().slice(); b.set([...m].map((c) => c.charCodeAt(0)), 0); b[4] = +m[3];
    let msg = ''; try { parsePackage(b); } catch (e) { msg = e.message; }
    ok(msg === OLD_PACKAGE && msg === 'This program is from an older espLadder. Download it again.', `${m} is refused with the plain message`);
  }
  // one entry of each source round-trips
  const pk = base({ nSlots: 20,
    inputs: [{ bit: 1, source: 0, index: 0, number: 4, mode: 1, invert: 1 }, { bit: 2, source: 1, index: 3, number: 33, mode: 0, invert: 0, range: 2, flags: 5 }, { bit: 3, source: 2, index: 0, number: 13, mode: 0, invert: 0 }],
    outputs: [{ bit: 5, source: 1, index: 15, number: 63, mode: 0, invert: 1 }],
    aios: [{ slot: 8, source: 0, index: 0, number: 36, kind: 1, flags: 0, range: 0, param: 0 }],
    libs: Array.from({ length: 16 }, () => ({ name: 'fake', hash: 0, args: [] })) });
  const pp = parsePackage(pk);
  ok(pp.inputs[1].source === 1 && pp.inputs[1].index === 3 && pp.inputs[1].number === 33 && pp.inputs[1].range === 2 && pp.inputs[1].flags === 5 && pp.inputs[2].source === 2 && pp.outputs[0].number === 63 && pp.outputs[0].index === 15 && pp.aios[0].number === 36, 'source, index, number, range and flags survive a round trip');

  if (exe) {
    const run = (name, bytes, vec = '1 10\n') => {
      fs.writeFileSync(path.join(tmp, name + '.hex'), toHex(bytes)); fs.writeFileSync(path.join(tmp, name + '.vec'), vec);
      return spawnSync(exe, [path.join(tmp, name + '.hex'), path.join(tmp, name + '.vec')], { encoding: 'utf8' }).stdout.trim();
    };
    ok(run('one', pk).startsWith('0 '), 'the firmware parser accepts one pin of each source: ' + run('one', pk).slice(0, 40));
    for (const m of ['LDR3', 'LDR4', 'LDR5']) { const b = base().slice(); b.set([...m].map((c) => c.charCodeAt(0)), 0); b[4] = +m[3]; ok(run('old' + m, b) === 'PARSE_ERR 11', `the firmware refuses ${m} with error 11`); }
    // a program at every limit
    const full = (grow = {}) => {
      const L = { aio: LIMITS.aio, inputs: LIMITS.inputs, outputs: LIMITS.outputs, libs: LIMITS.libs, dev: LIMITS.dev, ...grow };
      return base({ nSlots: 1024,
        inputs: [...Array.from({ length: L.inputs }, (_, i) => ({ bit: i, source: i % 2, index: i % 2 ? i % LIMITS.libs : 0, number: i % 60, mode: i % 3, invert: i & 1 })), ...Array.from({ length: L.dev }, (_, i) => ({ bit: 300 + i, source: 2, index: 0, number: i, mode: 0, invert: 0 }))],
        outputs: Array.from({ length: L.outputs }, (_, i) => ({ bit: 400 + (i % 500), source: i % 2, index: i % 2 ? i % LIMITS.libs : 0, number: i % 60, mode: 0, invert: i & 1 })),
        aios: Array.from({ length: L.aio }, (_, i) => ({ slot: 700 + i, source: 0, index: 0, number: i % 60, kind: 1 + (i % 2), flags: 0, range: 0, param: 0 })),
        libs: Array.from({ length: L.libs }, () => ({ name: 'fake', hash: 0, args: [] })),
        inits: Array.from({ length: LIMITS.inits }, (_, i) => ({ slot: i, value: i })) });
    };
    const fp = full();
    ok(parsePackage(fp).inputs.length === LIMITS.inputs + LIMITS.dev && parsePackage(fp).aios.length === LIMITS.aio && parsePackage(fp).libs.length === LIMITS.libs, 'the editor reads a program at every limit');
    const out = run('full', fp);
    ok(out.startsWith('0 1 2 3') && !/PARSE_ERR/.test(out), 'the firmware loads a program at every limit and runs a scan: ' + out.slice(0, 40));
    ok(run('over1', full({ aio: LIMITS.aio + 1 })) === 'PARSE_ERR 6', 'one analog or pulse pin too many is refused');
    ok(run('over2', full({ inputs: LIMITS.inputs + 1 })) === 'PARSE_ERR 6', 'one digital input too many is refused');
    ok(run('over3', full({ outputs: LIMITS.outputs + 1 })) === 'PARSE_ERR 6', 'one digital output too many is refused');
    ok(run('over4', full({ dev: LIMITS.dev + 1 })) === 'PARSE_ERR 6', 'one device tag too many is refused');
    ok(/PARSE_ERR/.test(run('over5', full({ libs: LIMITS.libs + 1 }))), 'one library too many is refused');
  }
  // the compiler refuses what does not fit
  const pd = newProject(v3);
  for (let i = 0; i < LIMITS.dev + 1; i++) pd.tags.push({ name: `D${i}`, type: 'INT', kind: 'device', desc: '', pin: null, pull: 'none', invert: false, src: 0 });
  ok(compileProject(pd, v3).errors.some((e) => /At most 32 device tags/.test(e.msg)), 'the compiler refuses more device tags than fit');
  // the library glue starts as many drivers as there are library places
  const { generateGlue } = await import('../editor/js/libgen.js');
  ok(generateGlue(newProject(v3)).cpp.match(/g_drv\[LVM_MAX_LIB\] = \{([^}]*)\}/)?.[1].split(',').length === LIMITS.libs, 'the library glue lists as many starting drivers as the library limit');
}

// ---- pins from a library: the runtime and the TCA9554 library code, against a fake I2C bus (ticket 7) ----
if (gpp.status === 0) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pinrt-'));
  const lib = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/libs/tca9554.json'), 'utf8'));
  fs.writeFileSync(path.join(d, 'tca9554_pins.h'), lib.include.map((h) => `#include "${h}"`).join('\n') + '\n' + lib.preamble + '\n');
  const exe = path.join(d, 'pinrt_host');
  const b = spawnSync('g++', ['-Wall', '-Wextra', '-I', d, '-I', path.join(here, '../firmware/src'), '-o', exe, path.join(here, 'pinrt_host.cpp')], { encoding: 'utf8' });
  ok(b.status === 0 && !b.stderr, 'the pin runtime and the TCA9554 library compile without warnings: ' + b.stderr.slice(0, 600));
  if (b.status === 0) {
    const out = spawnSync(exe, [], { encoding: 'utf8' }).stdout;
    const part = (h) => out.split('-- ' + h + '\n')[1].split('\n--')[0].trim().split('\n');
    const up = part('power up');
    ok(up.join('|') === 'W 32 2 0|W 32 1 0|W 32 3 252|driven 0', 'power up: the output register is cleared BEFORE the outputs are enabled, and nothing is driven: ' + up.join('|'));
    ok(part('a tag on pin 101 (channel 0) writes relay 1').join('|') === 'W 32 1 1|driven 1', 'a tag on 101 writes relay 1');
    ok(!/-- nothing changed, nothing written\nW/.test(out), 'nothing is written when no output changed');
    ok(part('inputs are read once').join('|') === 'R 32 0 1|get 1 0', 'inputs are read once, as channels');
    ok(part('only the changed chip is written (relay 2 on)').join('|') === 'W 32 1 3|driven 3', 'relay 2 on adds to relay 1');
    ok(part('stop: outputs off').join('|') === 'W 32 1 0|driven 0', 'stop writes every output off');
    const edit = part('online edit keeps relay 1 on and does not blink it');
    ok(edit.join('|') === 'W 32 1 1|W 32 2 0|W 32 1 1|W 32 3 252|driven 1' && !edit.slice(1).includes('W 32 1 0'), 'an online edit keeps relay 1 on, never writing it off in between: ' + edit.join('|'));
    ok(part('an inverted output starts at its off level (high) and is enabled after it is written').join('|') === 'W 33 2 0|W 33 1 8|W 33 3 247|driven 8', 'an inverted output starts high, written before it is enabled');
    ok(part('a chip that does not answer').join('|') === 'W 34 2 0|start 0|ok 0', 'a chip that does not answer is reported, nothing more is sent at start, and it is lost at once so the scan never talks to it');
    ok(part('a channel or instance that does not exist reads 0 and writes nothing').join('|') === 'get 0 0 0', 'a missing channel or instance reads 0');
  }
}

// ---- web requests over USB: the lines, base64, offsets, crc and the answer header (usbhttp.h) ----
if (gpp.status === 0) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'usbhttp-'));
  const exe = path.join(d, 'usbhttp_host');
  const b = spawnSync('g++', ['-Wall', '-Wextra', '-I', path.join(here, '../firmware/src'), '-o', exe, path.join(here, 'usbhttp_host.cpp')], { encoding: 'utf8' });
  ok(b.status === 0 && !b.stderr, 'the USB web request code compiles without warnings: ' + b.stderr.slice(0, 600));
  if (b.status === 0) {
    const out = spawnSync(exe, [], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
    const failed = out.filter((l) => l.startsWith('FAIL'));
    ok(failed.length === 0, 'USB web requests, every host check passes: ' + failed.join('; '));
    ok(out.filter((l) => l.startsWith('ok')).length >= 60 && out[out.length - 1] === 'ALL OK', 'USB web requests: all the host checks ran (' + out.filter((l) => l.startsWith('ok')).length + ')');
  }
  // the crc in the format is the one the editor uses
  ok(crc32(new TextEncoder().encode('123456789')) === 0xcbf43926, 'the editor crc32 gives the check value the board test uses');
}
// the firmware says it has it, and carries it on the lines
{
  const mainCpp = fs.readFileSync(path.join(here, '../firmware/src/main.cpp'), 'utf8');
  ok(/#define FW_VERSION "0\.6\.0"/.test(mainCpp), 'the firmware is 0.6.0');
  ok(/\\"usbhttp\\":true/.test(mainCpp), '/api/info says usbhttp:true');
}

// ---- lost chips, two chips on one bus, and the retain timing (ticket 9) ----
if (gpp.status === 0) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pinlost-'));
  const lib = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/libs/tca9554.json'), 'utf8'));
  fs.writeFileSync(path.join(d, 'tca9554_pins.h'), lib.include.map((h) => `#include "${h}"`).join('\n') + '\n' + lib.preamble + '\n');
  const exe = path.join(d, 'pinlost_host');
  const b = spawnSync('g++', ['-Wall', '-Wextra', '-I', d, '-I', path.join(here, '../firmware/src'), '-o', exe, path.join(here, 'pinlost_host.cpp')], { encoding: 'utf8' });
  ok(b.status === 0 && !b.stderr, 'the lost chip test compiles without warnings: ' + b.stderr.slice(0, 600));
  if (b.status === 0) {
    const out = spawnSync(exe, [], { encoding: 'utf8' }).stdout;
    const line = (start) => out.split('\n').find((l) => l.startsWith(start)) || '';
    ok(line('one bus:') === 'one bus: driven 1 8, inputs 1 1 0 0', 'two chips on one bus: each is addressed on its own: ' + line('one bus:'));
    ok(line('two buses:') === 'two buses: driven 0 8', 'two buses: the same address on each is two chips: ' + line('two buses:'));
    ok(line('1 failure:') === '1 failure: still the last value in4 1, answering 1', 'one failed transfer keeps the last value');
    ok(line('2 failures:') === '2 failures: in4 1, answering 1, events 0', 'two failures in a row are not yet a lost chip');
    ok(/^3 failures: lost 1, in4 0 \(off\), in5 1 \(retain keeps it\), holds in4 1 in5 0, in6 1 \(inverted off\), events 1 kind 1 inst 0$/.test(line('3 failures:')), 'three in a row: lost, inputs off (an inverted one reads off too), a retained input keeps its value: ' + line('3 failures:'));
    ok(line('the other chip') === 'the other chip keeps working: in4 1 answering 1', 'the chip next to it is not affected');
    ok(line('lost for 4 s') === 'lost for 4 s: the longest scan cost 0 ms of bus time, the retries failed 3 times, still lost 1, events 1', 'a lost chip costs the scan no bus time and the retry runs once a second, apart from the scan: ' + line('lost for 4 s'));
    ok(line('back:') === 'back: lost 0, answering 1, events 2 kind 2, driven 1', 'a chip that answers again is set up from the start and the held output is written: ' + line('back:'));
    ok(line('missing at power-up:') === 'missing at power-up: start 0, lost 1, events 1, holds retained 0, holds other 1, in4 0', 'a chip missing at power-up is lost at once and a retained input keeps its saved value: ' + line('missing at power-up:'));
    ok(line('its first scan') === 'its first scan costs 0 ms', 'the first scan with the chip missing does not wait for it');
    ok(line('outputs only, steady') === 'outputs only, steady for 5 s: 5 writes', 'outputs that do not change are written once a second, not every scan: ' + line('outputs only, steady'));
    ok(line('outputs only, wire') === 'outputs only, wire pulled: lost 1, events 1', 'a chip with only outputs is noticed when it is lost, though no output changes: ' + line('outputs only, wire'));
    ok(line('outputs only, back') === 'outputs only, back: lost 0, driven 1', 'its outputs are written again when it is back: ' + line('outputs only, back'));
  }
  const exe2 = path.join(d, 'retain_host');
  const b2 = spawnSync('g++', ['-Wall', '-Wextra', '-I', path.join(here, '../firmware/src'), '-o', exe2, path.join(here, 'retain_host.cpp')], { encoding: 'utf8' });
  ok(b2.status === 0 && !b2.stderr, 'the retain timing test compiles without warnings: ' + b2.stderr.slice(0, 600));
  if (b2.status === 0) {
    const out = spawnSync(exe2, [], { encoding: 'utf8' }).stdout;
    const line = (start) => out.split('\n').find((l) => l.startsWith(start)) || '';
    ok(line('input slots:') === 'input slots: 1 0 1 1 1 0', 'a digital, analog or pulse input is an input tag; a memory tag and a device value are not: ' + line('input slots:'));
    ok(line('before the period') === 'before the period (t=10s): 0', 'nothing is written before the retain period');
    ok(line('first period') === 'first period: the memory tag and the device value, inputs wait (t=30s): 2 20 50', 'other tags keep the save period they have: ' + line('first period'));
    ok(line('14 minutes') === '14 minutes (t=840s): 2 20 50', 'input tags are not written at the retain period');
    ok(line('15 minutes:') === '15 minutes: every input is written once (nothing is known of them yet), and the others (t=900s): 6 10 20 30 31 40 50', 'input tags are written at 15 minutes: ' + line('15 minutes:'));
    ok(line('no change') === 'no change, no write (t=930s): 2 20 50', 'an input that did not change is not written');
    ok(line('an input changed 1 minute') === 'an input changed 1 minute after its last write: it waits (t=960s): 2 20 50', 'a changed input waits for the 15 minute window');
    ok(line('30 minutes:') === '30 minutes: only the input that changed (t=1800s): 3 20 40 50', 'at the next window only the input that changed is written: ' + line('30 minutes:'));
    ok(line('primed, unchanged:') === 'primed, unchanged: 2 written', 'after power-up the restored inputs count as saved');
    ok(line('period 1 h, at 15 min') === 'period 1 h, at 15 min: 4 written (the input, changed)' && line('period 1 h, at 1 h') === 'period 1 h, at 1 h: 2 written (the others)', 'a retain period longer than 15 minutes only slows the other tags');
  }
}

// ---- analog and pulse pins on libraries, slow chips (ticket 10) ----
if (gpp.status === 0) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pinaio-'));
  for (const id of ['ads1115', 'pca9685']) {
    const lib = JSON.parse(fs.readFileSync(path.join(here, `fixtures/libs/${id}.json`), 'utf8'));
    fs.writeFileSync(path.join(d, `${id}_pins.h`), lib.include.map((h) => `#include "${h}"`).join('\n') + '\n' + lib.preamble + '\n');
  }
  const exe = path.join(d, 'pinaio_host');
  const b = spawnSync('g++', ['-Wall', '-Wextra', '-std=c++14', '-I', d, '-I', path.join(here, '../firmware/src'), '-o', exe, path.join(here, 'pinaio_host.cpp')], { encoding: 'utf8' });
  ok(b.status === 0 && !b.stderr, 'the analog and pulse pin test compiles without warnings: ' + b.stderr.slice(0, 700));
  if (b.status === 0) {
    const out = spawnSync(exe, [], { encoding: 'utf8' }).stdout;
    const line = (start) => out.split('\n').find((l) => l.startsWith(start)) || '';
    ok(line('units:') === 'units: A0 1234 (1.234 V), A1 12500 (12.5 mV), A2 -512 (-0.512 V)', 'a V range and a mV range give the unit x 1000: ' + line('units:'));
    ok(line('negative:') === 'negative: A1 -6250 (-6.25 mV)', 'a negative value is negative');
    ok(line('full scale:') === 'full scale: A0 4095', 'the largest reading is the end of the range');
    ok(line('range change:') === 'range change: A0 6250 (6.25 mV is 6250)', 'a tag can move to another range with a new program and no new library code');
    ok(line('scan with the slow chip in the background:') === 'scan with the slow chip in the background: 0 ms of bus time', 'a slow chip in the background costs the scan no bus time');
    ok(/^the same chip in the scan: 12 ms of bus time \(the background pass took 36 ms\)$/.test(line('the same chip in the scan')), 'the same chip in the scan would cost its conversion time: ' + line('the same chip in the scan'));
    ok(line('outputs start at:') === 'outputs start at: 4000 (4 mA, 0 is outside 4..20) 0 (0 is inside -10..10 V)', 'an analog output starts at 0, or at the lowest value when 0 is outside its range: ' + line('outputs start at:'));
    ok(line('held to the range:') === 'held to the range: 20000 -10000' && line('inside the range:') === 'inside the range: 12500 -9999' && line('under the range:') === 'under the range: 4000', 'an analog output is held to its range at both ends');
    ok(line('stop:') === 'stop: 4000 0', 'at stop an analog output goes to 0, or the lowest value of its range');
    ok(line('pulse out:') === 'pulse out: duty3 50, duty4 75 (inverted 25 is 75), prescale 5 (one frequency for the chip)', 'pulse out duty and invert: ' + line('pulse out:'));
    ok(line('pulse out over 100:') === 'pulse out over 100: duty3 100', 'a duty over 100 is held at 100');
    ok(line('pulse out stop:') === 'pulse out stop: duty3 0, duty4 100 (inverted: off is 100)', 'at stop pulse out goes off (an inverted one high)');
    ok(line('pca after start:') === 'pca after start: mode 20 prescale 5 duty3 0 duty4 100', 'the PWM chip is set up with every pin off, then woken: ' + line('pca after start:'));
  }
}
{
  const { checkManifest } = await import('../editor/js/libs.js');
  const lp = await import('../editor/js/libpins.js');
  const { generateGlue } = await import('../editor/js/libgen.js');
  const L = (id) => JSON.parse(fs.readFileSync(path.join(here, `fixtures/libs/${id}.json`), 'utf8'));
  ok(checkManifest(L('ads1115')).length === 0 && checkManifest(L('pca9685')).length === 0, 'the ADS1115 and PCA9685 library definitions are accepted: ' + checkManifest(L('ads1115')) + checkManifest(L('pca9685')));
  const bad = (id, f) => { const m = L(id); f(m); return checkManifest(m).length > 0; };
  ok(bad('ads1115', (m) => { delete m.pins[0].ranges; }), 'analog pins need ranges');
  ok(bad('ads1115', (m) => { m.pins[0].ranges[0].min = 5; m.pins[0].ranges[0].max = 1; }), 'a range needs min below max');
  ok(bad('ads1115', (m) => { m.pins[0].ranges = [1, 2, 3, 4].map((x) => ({ unit: 'V', min: 0, max: x })); }), 'at most 3 ranges');
  ok(bad('tca9554', (m) => { m.pins[0].ranges = [{ unit: 'V', min: 0, max: 1 }]; }), 'ranges only belong to analog pins');
  ok(bad('pca9685', (m) => { m.settings = m.settings.filter((x) => x.role !== 'freq'); }), 'sharedFreq needs a setting with the role freq');
  ok(bad('tca9554', (m) => { m.pins[0].sharedFreq = true; }), 'sharedFreq belongs to pulseOut pins');
  ok(lp.subUnit('V') === 'mV' && lp.subUnit('mA') === '\u00b5A' && lp.subUnit('mV') === '\u00b5V' && lp.subUnit('A') === 'mA', 'the unit beside a value is the one a thousand times smaller: mV, \u00b5A, \u00b5V');
  ok(lp.rangeLabel({ unit: 'mA', min: 4, max: 20 }) === '4 to 20 mA' && lp.rangeLabel({ unit: 'V', min: 0, max: 10 }) === '0 to 10 V', 'a range is shown as "0 to 10 V"');
  ok(lp.rangeTable(L('ads1115')).join(',') === '1,4,2,-4096,4096,-256000,256000' && lp.rangeTable(L('pca9685')).join(',') === '1,16,0' && lp.rangeTable(L('tca9554')).join(',') === '1,8,0', 'the range table that travels with the program');
  const raw = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/boards.json'), 'utf8')).boards;
  const s3 = checkBoard(raw.find((x) => x.id === 'esp32_s3_devkitc_1')).board;
  const mk = () => {
    const pr = newProject(s3);
    pr.manifests = { ads1115: L('ads1115'), pca9685: L('pca9685'), tca9554: L('tca9554') };
    pr.libs = [
      { id: 'ads1115', name: 'AD1', settings: { sda: 4, scl: 5, addr: 72 }, pins: [0, 1, 2, 3].map((i) => ({ ch: i, number: 200 + i, name: 'AIN' + i })) },
      { id: 'pca9685', name: 'PW1', settings: { sda: 4, scl: 5, addr: 64, freq: 400 }, pins: Array.from({ length: 16 }, (_, i) => ({ ch: i, number: 300 + i })) },
      { id: 'tca9554', name: 'IO1', settings: { sda: 4, scl: 5, addr: 32 }, pins: Array.from({ length: 8 }, (_, i) => ({ ch: i, number: 100 + i })) },
    ];
    return pr;
  };
  const tag = (pr, name, kind, pin, more = {}) => pr.tags.push({ name, type: 'INT', kind, desc: '', pin, pull: 'none', invert: false, ...more });
  let pr = mk();
  tag(pr, 'Level', 'analogIn', 200, { range: 1 }); tag(pr, 'Volts', 'analogIn', 201); tag(pr, 'Fan', 'pulseOut', 305);
  let cr = compileProject(pr, s3);
  ok(cr.ok, 'analog in and pulse out tags on library pins compile: ' + JSON.stringify(cr.errors));
  const pk = parsePackage(cr.bytes);
  const lvl = pk.aios.find((a) => a.source === 1 && a.index === 0 && a.number === 0), fan = pk.aios.find((a) => a.source === 1 && a.index === 1);
  ok(lvl && lvl.kind === 1 && lvl.range === 1 && fan && fan.kind === 4 && fan.number === 5, 'the pin entries name the library, the channel, the kind and the range');
  ok(pk.libs[0].args.join(',') === '4,5,72,1,4,2,-4096,4096,-256000,256000,3' && pk.libs[1].args.join(',') === '4,5,64,400,1,16,0,4' && pk.libs[2].args.join(',') === '4,5,32,1,8,0,3', 'the ranges go with the program after the settings: ' + pk.libs.map((l) => l.args.join(',')).join(' | '));
  const g0 = generateGlue(mk()).cpp;
  const rg = mk(); rg.manifests.ads1115.pins[0].ranges[0].max = 3;
  ok(g0 === generateGlue(rg).cpp, 'a new range changes the program, not the firmware: the glue is the same');
  ok(/g_wire\[lg_inst\]\.background = true/.test(g0) && !/g_wire\[lg_inst\]\.freq/.test(g0), 'a library with "scan": "background" tells the firmware, and the frequency is not a wire');
  const base0 = pk.inits.find((i) => i.slot === lvl.slot);
  const fanInit = pk.inits.find((i) => i.slot === fan.slot + 1);
  ok(fanInit && fanInit.value === 400, 'with a shared frequency the tag .FREQ starts at the library setting (400 Hz), not the tag property: ' + JSON.stringify(fanInit));
  pr = mk(); tag(pr, 'Fan', 'pulseOut', 305); pr.programs[0].rungs = [{ comment: '', elements: [{ t: 'MOV', a: '500', dest: 'Fan.FREQ' }] }];
  ok(compileProject(pr, s3).errors.some((e) => /Fan\.FREQ.*read only/.test(e.msg)), 'with a shared frequency .FREQ is read only');
  pr = mk(); tag(pr, 'Bad', 'analogIn', 300);
  ok(compileProject(pr, s3).errors.some((e) => /cannot be analog in/.test(e.msg)), 'a pin that cannot do the kind is refused and says what it can do');
  pr = mk(); tag(pr, 'Bad', 'analogIn', 200, { range: 2 });
  ok(compileProject(pr, s3).errors.some((e) => /not one of AD1's ranges/.test(e.msg)), 'a range the library does not list is an error');
  pr = mk(); tag(pr, 'Bad', 'analogOut', 200);
  ok(compileProject(pr, s3).errors.some((e) => /cannot be analog out/.test(e.msg)), 'an analog input pin cannot be an analog output');
  pr = mk(); tag(pr, 'Re', 'analogIn', 200, { retain: true });
  ok(parsePackage(compileProject(pr, s3).bytes).aios.find((a) => a.source === 1 && a.index === 0).flags === 32, 'a retained analog input carries the Retain flag');
  ok(lp.pickablePins(mk(), 'analogIn').length === 4 && lp.pickablePins(mk(), 'pulseOut').length === 16 && lp.pickablePins(mk(), 'input').length === 8 && lp.pickablePins(mk(), 'analogOut').length === 0, 'the pin picker offers each tag kind only the pins that can do it');
}

// ---- the Waveshare ESP32-S3-POE-ETH-8DI-8RO board, written by an AI from the board skill (ticket 11) ----
{
  const { requiredSettings } = await import('../editor/js/requires.js');
  const { pinBlock } = await import('../editor/js/boardcheck.js');
  const def = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/waveshare_s3_poe_8di_8ro.json'), 'utf8'));
  const ck = checkBoard(def);
  ok(ck.errors.length === 0, 'the Waveshare board definition is accepted: ' + ck.errors.join('; '));
  const wb = ck.board;
  const req = wb.requires[0];
  ok(req.id === 'tca9554' && req.pins.length === 8 && req.pins.every((p, i) => p.ch === i && p.number === 101 + i && p.name === 'RO' + (i + 1)), 'its relays are tca9554 pins 101 to 108 named RO1 to RO8');
  const man = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/libs/tca9554.json'), 'utf8'));
  const st = requiredSettings(man, req, wb);
  ok(st.sda === 42 && st.scl === 41 && st.addr === 32, 'the chip is wired to SDA 42, SCL 41 and address 32 from the board');
  const pr = newProject(wb);
  pr.manifests = { tca9554: man };
  pr.libs = [{ id: 'tca9554', name: 'IO1', needBy: wb.id, settings: st, pins: req.pins.map((p) => ({ ch: p.ch, number: p.number, name: p.name })) }];
  pr.tags.push({ name: 'Relay1', type: 'BOOL', kind: 'output', desc: '', pin: 101, pull: 'none', invert: false });
  const cr = compileProject(pr, wb);
  ok(cr.ok, 'a program with a tag on RO1 compiles for the Waveshare board: ' + JSON.stringify(cr.errors));
  // the three groups of pins: the pins of a feature are written once, in the feature (board pins and light ticket, part 4)
  const featurePins = [12, 13, 14, 15, 16, 39, 38, 41, 42];
  ok(featurePins.every((n) => !def.reserved.some((r) => r.pin === n) && !def.pins.some((p) => p.pin === n)), 'the Waveshare board writes its Ethernet, RGB light and I2C pins once, in the feature, and in neither pins nor reserved');
  const pn = (n) => def.pins.find((p) => p.pin === n);
  ok(pn(17)?.name === 'RS485_TX' && pn(18)?.name === 'RS485_RX' && /RS485/.test(pn(17).warn) && pn(40)?.name === 'RTC_INT' && /clock chip/.test(pn(40).warn) && [17, 18, 40].every((n) => pn(n).caps === 'io'), 'RS485 and the clock interrupt are usable pins with a warning');
  ok(!def.reserved.some((r) => [17, 18, 40].includes(r.pin)) && wb.led.order === 'rgb' && /#define STATUS_RGB_ORDER_RGB 1/.test(boardHeader(wb)), 'the light has red and green swapped');
  ok(/pulse out tag, about 1000 Hz/.test(pn(46).warn) && /strap/i.test(pn(46).warn), 'the buzzer says it needs a pulse out tag and is a boot strap');
  ok(pinBlock(wb, 12).why === 'Ethernet' && pinBlock(wb, 39).why === 'Ethernet' && pinBlock(wb, 42).role === 'sda', 'the app works out the blocked pins from the features');
}

// ---- shared wires and wiring errors (ticket 9) ----
{
  const { checkWiring, i2cBuses, spiBuses } = await import('../editor/js/libwiring.js');
  const { deviceSources, deviceSource, DEV_LIB_BASE } = await import('../editor/js/model.js');
  const lib = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/libs/tca9554.json'), 'utf8'));
  const raw = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/boards.json'), 'utf8')).boards;
  const brd = (id) => checkBoard(raw.find((b) => b.id === id)).board;
  const s3 = brd('esp32_s3_devkitc_1'), c3 = brd('esp32_c3_devkitm_1');
  const spiLib = { id: 'spichip', name: 'SPI chip', version: '1.0.0', include: [], preamble: 'class SpiChip : public PinLib {};', type: 'SpiChip', new: 'new SpiChip()',
    settings: [{ name: 'sck', type: 'pin', role: 'sck' }, { name: 'miso', type: 'pin', role: 'miso' }, { name: 'mosi', type: 'pin', role: 'mosi' }, { name: 'cs', type: 'pin', role: 'cs' }], pins: [{ count: 4, kinds: ['input'] }] };
  const inst = (id, name, settings) => ({ id, name, settings, pins: Array.from({ length: 8 }, (_, i) => ({ ch: i, number: 0 })) });
  const mkp = (b, ...libs) => {
    const pr = newProject(b);
    pr.manifests = { tca9554: JSON.parse(JSON.stringify(lib)), spichip: JSON.parse(JSON.stringify(spiLib)) };
    pr.libs = libs.map((l) => ({ ...l, pins: l.id === 'spichip' ? [0, 1, 2, 3].map((i) => ({ ch: i, number: 300 + i })) : l.pins.map((p, i) => ({ ...p, number: 100 + libs.indexOf(l) * 10 + i })) }));
    return pr;
  };
  const A = inst('tca9554', 'IO1', { sda: 4, scl: 5, addr: 32 }), B = inst('tca9554', 'IO2', { sda: 4, scl: 5, addr: 33 });
  const errs = (pr, b) => compileProject(pr, b).errors.map((e) => e.msg);
  let pr = mkp(s3, A, B);
  ok(checkWiring(pr, s3).length === 0 && !errs(pr, s3).some((m) => /used by both/.test(m)), 'two libraries on the same SDA and SCL share them: one bus, no error: ' + errs(pr, s3).join(' | '));
  pr = mkp(s3, A, inst('tca9554', 'IO2', { sda: 4, scl: 5, addr: 32 }));
  ok(checkWiring(pr, s3).some((m) => /IO1 and IO2 are both at address 32/.test(m)), 'the same address twice on one bus is an error');
  pr = mkp(s3, A, inst('tca9554', 'IO2', { sda: 6, scl: 7, addr: 32 }));
  ok(checkWiring(pr, s3).length === 0 && errs(pr, s3).length === 0, 'the same address on two buses is fine: ' + errs(pr, s3).join('|'));
  pr = mkp(s3, A, inst('tca9554', 'IO2', { sda: 4, scl: 6, addr: 33 }));
  ok(checkWiring(pr, s3).some((m) => /share SDA .* but not SCL/.test(m)), 'one wire shared and the other not is an error: ' + checkWiring(pr, s3).join('|'));
  pr = mkp(s3, A, inst('tca9554', 'IO2', { sda: 6, scl: 7, addr: 33 }), inst('tca9554', 'IO3', { sda: 8, scl: 9, addr: 34 }));
  ok(checkWiring(pr, s3).some((m) => /2 I2C buses/.test(m) && /3 different/.test(m)), 'more I2C buses than the chip has is an error: ' + checkWiring(pr, s3).join('|'));
  pr = mkp(c3, A, inst('tca9554', 'IO2', { sda: 6, scl: 7, addr: 33 }));
  ok(checkWiring(pr, c3).some((m) => /1 I2C bus,/.test(m)), 'the C3 has one I2C bus');
  ok(i2cBuses('ESP32') === 2 && i2cBuses('ESP32-C6') === 1 && i2cBuses('ESP32-S3') === 2, 'I2C buses per chip');
  ok(spiBuses('ESP32', null) === 2 && spiBuses('ESP32-C3', null) === 1 && spiBuses('ESP32', { ethernet: { chip: 'w5500' } }) === 1 && spiBuses('ESP32-C3', { ethernet: { chip: 'w5500' } }) === 0, 'SPI buses per chip, one less with a W5500');
  const S1 = inst('spichip', 'SP1', { sck: 12, miso: 13, mosi: 11, cs: 10 });
  pr = mkp(s3, S1, inst('spichip', 'SP2', { sck: 12, miso: 13, mosi: 11, cs: 14 }));
  ok(checkWiring(pr, s3).length === 0 && !errs(pr, s3).some((m) => /used by both/.test(m)), 'two SPI libraries share SCK, MISO and MOSI: ' + errs(pr, s3).join('|'));
  pr = mkp(s3, S1, inst('spichip', 'SP2', { sck: 12, miso: 13, mosi: 11, cs: 10 }));
  ok(errs(pr, s3).some((m) => /used by both/.test(m)), 'a chip select is never shared');
  pr = mkp(s3, S1, inst('spichip', 'SP2', { sck: 12, miso: 13, mosi: 15, cs: 14 }));
  ok(checkWiring(pr, s3).some((m) => /share SCK and MISO .* but not MOSI/.test(m)), 'two of three SPI wires shared is an error');
  pr = mkp(s3, S1, inst('spichip', 'SP2', { sck: 16, miso: 17, mosi: 18, cs: 14 }), inst('spichip', 'SP3', { sck: 19, miso: 20, mosi: 21, cs: 22 }));
  ok(checkWiring(pr, s3).some((m) => /2 SPI buses/.test(m)), 'more SPI buses than the chip has is an error');
  const eth = { ...s3, ethernet: { chip: 'w5500', cs: 40 } };
  pr = mkp(eth, S1, inst('spichip', 'SP2', { sck: 16, miso: 17, mosi: 18, cs: 14 }));
  ok(checkWiring(pr, eth).some((m) => /with its Ethernet chip/.test(m) && /1 SPI bus/.test(m)), 'a W5500 takes one SPI bus');
  // a pin a library setting uses with a different role, or a tag, is still refused
  pr = mkp(s3, A, inst('tca9554', 'IO2', { sda: 5, scl: 4, addr: 33 }));
  ok(errs(pr, s3).some((m) => /used by both/.test(m)), 'a pin used as SDA by one and SCL by another is refused');
  // "<library> answering" device values
  pr = mkp(s3, A, B);
  ok(deviceSources(pr).some((x) => x.id === DEV_LIB_BASE && x.name === 'IO1 answering' && x.type === 'BOOL') && deviceSources(pr).some((x) => x.id === DEV_LIB_BASE + 1 && x.name === 'IO2 answering'), 'each library that supplies pins gets an "answering" device value');
  ok(deviceSource(DEV_LIB_BASE, pr)?.name === 'IO1 answering' && deviceSource(DEV_LIB_BASE) === null, 'the library device values only exist with the project');
  pr.tags.push({ name: 'IO1ok', type: 'BOOL', kind: 'device', src: DEV_LIB_BASE, desc: '', pin: null, pull: 'none', invert: false });
  const cr = compileProject(pr, s3);
  ok(cr.ok && parsePackage(cr.bytes).inputs.some((i) => i.source === 2 && i.number === DEV_LIB_BASE), 'a device tag "IO1 answering" compiles to source 2, number 64');
  pr.libs = [];
  ok(compileProject(pr, s3).errors.some((e) => /IO1ok/.test(e.msg)), 'the device tag gets an error when its library is gone');
  const cppV = fs.readFileSync(path.join(here, '../firmware/src/ladder_vm.h'), 'utf8');
  ok(+/#define DEV_LIB_BASE (\d+)/.exec(cppV)[1] === DEV_LIB_BASE, 'DEV_LIB_BASE is the same in the editor and the firmware');
  // Retain on a tag on a library pin reaches the firmware as flag bit 0 of the input entry
  const rp = mkp(s3, A); rp.tags.push({ name: 'In1', type: 'BOOL', kind: 'input', pin: 100, pull: 'none', invert: false, retain: true, desc: '' }, { name: 'In2', type: 'BOOL', kind: 'input', pin: 101, pull: 'none', invert: false, desc: '' });
  rp.libs[0].pins = [{ ch: 0, number: 100 }, { ch: 1, number: 101 }];
  const rcr = compileProject(rp, s3);
  ok(rcr.ok, 'the retain flag project compiles: ' + JSON.stringify(rcr.errors));
  const rpk = parsePackage(rcr.bytes);
  ok(rpk.inputs.find((i) => i.source === 1 && i.number === 0)?.flags === 1 && rpk.inputs.find((i) => i.source === 1 && i.number === 1)?.flags === 0, 'a retained input on a library pin carries the Retain flag');
}

// ---- pins from a library: the editor side (ticket 7) ----
{
  const { checkManifest, resolveLib } = await import('../editor/js/libs.js');
  const lp = await import('../editor/js/libpins.js');
  const { generateGlue } = await import('../editor/js/libgen.js');
  const lib = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/libs/tca9554.json'), 'utf8'));
  ok(checkManifest(lib).length === 0, 'the TCA9554 library definition is accepted: ' + JSON.stringify(checkManifest(lib)));
  const bad = (f) => { const m = JSON.parse(JSON.stringify(lib)); f(m); return checkManifest(m).length > 0; };
  ok(bad((m) => { m.settings[0].role = 'bogus'; }), 'an unknown role is refused');
  ok(bad((m) => { m.settings[2].role = 'sda'; }), 'a role may only sit on a setting of the right type, and only once');
  ok(bad((m) => { m.pins[0].count = 65; }), 'more than 64 pins is refused');
  ok(bad((m) => { m.pins[0].kinds = ['nope']; }), 'an unknown pin kind is refused');
  const boardsRaw = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/boards.json'), 'utf8'));
  const s3 = checkBoard(boardsRaw.boards.find((b) => b.id === 'esp32_s3_devkitc_1')).board;
  const mk = () => {
    const pr = newProject(s3);
    pr.manifests = { tca9554: JSON.parse(JSON.stringify(lib)) };
    pr.libs = [{ id: 'tca9554', name: 'IO1', settings: { sda: 42, scl: 41, addr: 32 }, pins: Array.from({ length: 8 }, (_, i) => ({ ch: i, number: 101 + i, name: i < 2 ? 'RELAY' + (i + 1) : undefined })) }];
    return pr;
  };
  const tag = (pr, name, kind, pin) => pr.tags.push({ name, type: 'BOOL', kind, desc: '', pin, pull: 'none', invert: false, src: 0 });
  let pr = mk();
  ok(lp.checkLibraryPins(pr, s3).length === 0, 'numbered pins are fine');
  tag(pr, 'Relay', 'output', 101); tag(pr, 'Door', 'input', 102);
  let r = compileProject(pr, s3);
  ok(!r.errors.some((e) => /Relay|Door/.test(e.msg)), 'tags on library pins compile: ' + JSON.stringify(r.errors));
  const outs = r.pkg ? parsePackage(r.pkg).outputs : null;
  ok(!r.pkg || (outs && outs.some((o) => o.source === 1 && o.index === 0 && o.number === 0)), 'an output on pin 101 is source 1, instance 0, channel 0');
  // kind check is mine to decide: the library pins allow both input and output, so a wrong-kind test uses a name clash instead
  const dup = mk(); dup.libs[0].pins[3].number = 101;
  ok(lp.checkLibraryPins(dup, s3).some((m) => /101/.test(m)), 'a duplicate number is reported');
  const dupName = mk(); dupName.libs[0].pins[4].name = 'relay1';
  ok(lp.checkLibraryPins(dupName, s3).some((m) => /RELAY1|relay1/i.test(m)), 'a duplicate name is reported, any case');
  ok(lp.pinNumberProblem(mk(), s3, mk().libs[0], 0, 99), 'a number under 100 is refused');
  const rn = mk(); tag(rn, 'T1', 'output', 103);
  ok(lp.renumberPin(rn, s3, rn.libs[0], 2, 500) === null && rn.tags.find((t) => t.name === 'T1').pin === 500, 'renumbering a pin moves the tags on it');
  ok(lp.renumberPin(rn, s3, rn.libs[0], 3, 101), 'renumbering onto a used number is refused');
  const gone = mk(); tag(gone, 'G', 'output', 108); gone.libs[0].pins.pop();
  ok(compileProject(gone, s3).errors.some((e) => /no library supplies/.test(e.msg)), 'a tag on a deleted pin gets an error');
  // pin numbers and names never change the glue, so a rename never starts a firmware build
  const g1 = generateGlue(mk()).cpp, mm = mk(); mm.libs[0].pins[0].number = 900; mm.libs[0].pins[1].name = 'ZZ';
  ok(g1 === generateGlue(mm).cpp, 'pin numbers and names do not change the generated glue');
  ok(/lvm_pinlib/.test(g1) && /#include "pinlib.h"/.test(g1) && /PinWiring/.test(g1), 'the glue for a pins library builds the library object with its wiring');
  // board: requires with pins, i2c on its own
  const raw = boardsRaw.boards.find((b) => b.id === 'esp32_s3_devkitc_1');
  const bd = { ...raw, id: 'wave', pins: raw.pins.filter((p) => p.pin !== 42 && p.pin !== 41), i2c: { sda: 42, scl: 41 }, requires: [{ id: 'tca9554', name: 'IO1', settings: { addr: 32 }, pins: [{ ch: 0, number: 101, name: 'RELAY1' }, { ch: 1, number: 102, name: 'RELAY2' }] }] };
  const cb = checkBoard(bd);
  ok(cb.errors.length === 0, 'a board with i2c and required library pins is accepted: ' + JSON.stringify(cb).slice(0, 300));
  const bd2 = JSON.parse(JSON.stringify(bd)); bd2.requires[0].pins[1].number = 101;
  const cb2 = checkBoard(bd2);
  ok(cb2.errors.length > 0, 'a board with the same pin number twice is refused');
}

// ---- three groups of pins (board pins and light ticket, part 1) ----
{
  const { pinBlock } = await import('../editor/js/boardcheck.js');
  const { requiredSettings } = await import('../editor/js/requires.js');
  const wdef = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/waveshare_s3_poe_8di_8ro.json'), 'utf8'));
  const tca = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/libs/tca9554.json'), 'utf8'));
  const ads = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/libs/ads1115.json'), 'utf8'));
  const rawBoards = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/boards.json'), 'utf8')).boards;
  const sens = { id: 'sens', name: 'Sensor', version: '1.0.0', include: [], preamble: 'struct Sens { Sens(int p) {} };', type: 'Sens', new: 'new Sens(pin)', settings: [{ name: 'pin', type: 'pin', label: 'Data pin' }], functions: [{ id: 'read', name: 'SENS_READ', label: 'Read', args: [], ret: 'int', expr: '0' }] };
  const mkw = (def, adsSet, tagPin, extraLib) => {
    const b = checkBoard(def).board;
    const req = b.requires[0];
    const pr = newProject(b);
    pr.manifests = { tca9554: tca, ads1115: ads, sens };
    pr.libs = [{ id: 'tca9554', name: 'IO1', needBy: b.id, settings: requiredSettings(tca, req, b), pins: req.pins.map((p) => ({ ch: p.ch, number: p.number, name: p.name })) }];
    if (adsSet) pr.libs.push({ id: 'ads1115', name: 'AI1', settings: adsSet, pins: [0, 1, 2, 3].map((i) => ({ ch: i, number: 200 + i, name: 'AIN' + i })) });
    if (extraLib) pr.libs.push(extraLib);
    pr.programs[0].rungs = [];
    pr.tags = tagPin === null ? [] : [{ name: 'T', type: 'BOOL', kind: 'input', pin: tagPin, pull: 'none', invert: false }];
    return { b, res: compileProject(pr, b) };
  };
  const adsOn = { sda: 42, scl: 41, addr: 72 };
  const noRes = JSON.parse(JSON.stringify(wdef)); noRes.reserved = noRes.reserved.filter((r) => r.pin !== 41 && r.pin !== 42);
  const withRes = JSON.parse(JSON.stringify(noRes)); withRes.reserved.push({ pin: 41, why: 'I2C SCL' }, { pin: 42, why: 'I2C SDA' });
  ok(withRes.reserved.some((r) => r.pin === 42) && !noRes.reserved.some((r) => r.pin === 42), 'the test has a board with and one without 41 and 42 under reserved');
  for (const [lbl, d] of [['with', withRes], ['without', noRes]]) {
    const r = mkw(d, adsOn, null).res;
    ok(r.ok, `a second I2C chip on the board's own wires compiles ${lbl} 41/42 under reserved: ` + JSON.stringify(r.errors));
  }
  const sw = mkw(noRes, { sda: 41, scl: 42, addr: 72 }, null).res;
  ok(!sw.ok && sw.errors.some((e) => /GPIO 41 \(AI1\.sda\) is reserved: I2C SCL/.test(e.msg)), 'SDA on the SCL wire is refused: ' + JSON.stringify(sw.errors));
  const nr = mkw(noRes, null, null, { id: 'sens', name: 'S1', settings: { pin: 42 }, pins: [] }).res;
  ok(!nr.ok && nr.errors.some((e) => /GPIO 42 \(S1\.pin\) is reserved: I2C SDA/.test(e.msg)), 'a pin setting with no role on an I2C wire is refused: ' + JSON.stringify(nr.errors));
  const te = mkw(noRes, null, 16).res;
  ok(!te.ok && te.errors.some((e) => /GPIO 16 \(T\) is reserved: Ethernet/.test(e.msg)), 'a tag on an Ethernet pin is refused with the reason: ' + JSON.stringify(te.errors));
  const ti = mkw(noRes, null, 42).res;
  ok(!ti.ok && ti.errors.some((e) => /GPIO 42 \(T\) is reserved: I2C SDA/.test(e.msg)), 'a tag on an I2C wire is refused with the reason: ' + JSON.stringify(ti.errors));
  const tr = mkw(noRes, null, 38).res;
  ok(!tr.ok && tr.errors.some((e) => /GPIO 38 \(T\) is reserved: RGB light.*library/.test(e.msg)), 'a tag on the RGB light pin says it needs a library: ' + JSON.stringify(tr.errors));
  const lr = mkw(noRes, null, null, { id: 'sens', name: 'S1', settings: { pin: 38 }, pins: [] }).res;
  ok(lr.ok, 'a library pin setting may use the RGB light pin: ' + JSON.stringify(lr.errors));
  const bd = checkBoard(noRes).board;
  ok(pinBlock(bd, 16).why === 'Ethernet' && pinBlock(bd, 42).role === 'sda' && pinBlock(bd, 41).role === 'scl' && pinBlock(bd, 38).rgb === true, 'pinBlock says what blocks a pin, from the features');
  ok(pinBlock(bd, 19).why === 'USB D-' && pinBlock(bd, 4) === null, 'pinBlock gives the reserved reason, and null for a free pin');
  const lan = checkBoard({ ...rawBoards.find((b) => b.id === 'esp32_devkit_v1'), network: ['ethernet'], ethernet: { chip: 'lan8720', mdc: 23, mdio: 18, power: 12, clock: 'gpio17_out' }, pins: [{ pin: 4, caps: 'io' }], reserved: [], led: undefined });
  ok(lan.errors.length === 0 && pinBlock(lan.board, 12).why === 'Ethernet' && pinBlock(lan.board, 23).why === 'Ethernet', 'pinBlock covers the lan8720 pins, power included: ' + lan.errors.join('; '));
  const batt = checkBoard({ ...rawBoards.find((b) => b.id === 'esp32_s3_devkitc_1'), battery: { pin: 1, ratio: 2, enable: 37, enableLevel: 0 } });
  ok(batt.errors.length === 0 && pinBlock(batt.board, 37).why === 'Battery' && pinBlock(batt.board, 1) === null, 'pinBlock covers the battery pins, a battery pin listed in pins stays usable: ' + batt.errors.join('; '));
  const appSrc1 = fs.readFileSync(path.join(here, '..', 'editor/js/app.js'), 'utf8'), viewSrc1 = fs.readFileSync(path.join(here, '..', 'editor/js/libview.js'), 'utf8');
  ok(/'I2C SDA'/.test(appSrc1) && /label: 'RGB light'/.test(appSrc1) && /libPinOptions\(libPinDefault\(st\), '', st\)/.test(appSrc1) && /pinOptions\(v \?\? null, `\$\{inst\.name\}\.\$\{s\.name\}`, s\)/.test(viewSrc1), 'the add form and the library page offer the I2C wires and the RGB light to the settings that may use them, and the form starts on the I2C wires');
}

// ---- the status light is espLadder's until a program uses its pin (board pins and light ticket, part 2) ----
{
  const rawBoards = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/boards.json'), 'utf8')).boards;
  const base = rawBoards.find((b) => b.id === 'esp32_s3_devkitc_1');
  const rgbBoard = (led) => checkBoard({ ...base, led });
  const grb = rgbBoard({ pin: 38, type: 'rgb' }), rg = rgbBoard({ pin: 38, type: 'rgb', order: 'rgb' }), g2 = rgbBoard({ pin: 38, type: 'rgb', order: 'grb' });
  ok(grb.errors.length === 0 && !('order' in grb.board.led) && !/STATUS_RGB_ORDER/.test(boardHeader(grb.board)), 'no led order is the normal one: nothing kept, no define');
  ok(g2.errors.length === 0 && !('order' in g2.board.led) && !/STATUS_RGB_ORDER/.test(boardHeader(g2.board)), 'order grb is the same as leaving it out');
  ok(rg.errors.length === 0 && rg.board.led.order === 'rgb' && /#define STATUS_RGB_ORDER_RGB 1/.test(boardHeader(rg.board)) && /STATUS_RGB_PIN 38/.test(boardHeader(rg.board)), 'order rgb is kept in the cleaned board and written to the header');
  ok(rgbBoard({ pin: 38, type: 'rgb', order: 'bgr' }).errors.some((e) => /"led.order"/.test(e)) && rgbBoard({ pin: 38, type: 'rgb', order: 5 }).errors.length > 0, 'any other order is an error');
  ok(checkBoard({ ...base, led: { pin: 2, type: 'plain', order: 'rgb' } }).errors.some((e) => /"led.order"/.test(e)), 'an order on a plain LED is an error');
  const again = checkBoard(boardSource(rg.board));
  ok(again.errors.length === 0 && again.board.led.order === 'rgb', 'the cleaned board with an order is valid when checked again');
  const fw = fs.readFileSync(path.join(here, '../firmware/src/main.cpp'), 'utf8');
  ok(/lvm_lib_uses_pin\(pin\)/.test(fw) && /STATUS_RGB_ORDER_RGB/.test(fw), 'the firmware status light gives way to a library pin, and swaps red and green for order rgb');
  // the generated glue says which pins its libraries hold
  const { generateGlue } = await import('../editor/js/libgen.js');
  const { manifestHash } = await import('../editor/js/libs.js');
  const sens = { id: 'sens', name: 'Sensor', version: '1.0.0', include: [], preamble: 'struct Sens { Sens(int a, int b) {} };', type: 'Sens', new: 'new Sens(pin, other)', settings: [{ name: 'pin', type: 'pin' }, { name: 'other', type: 'pin' }, { name: 'rate', type: 'int', default: 3 }], functions: [{ id: 'read', name: 'SENS_READ', label: 'Read', args: [], ret: 'int', expr: '0' }] };
  const pr = newProject(v3); pr.manifests = { sens }; pr.libs = [{ name: 'S1', id: 'sens', settings: { pin: 38, other: 5, rate: 3 } }];
  const g = generateGlue(pr);
  ok(/bool lvm_lib_uses_pin\(int/.test(g.cpp), 'the generated glue has lvm_lib_uses_pin');
  ok(/lvm_lib_uses_pin/.test(fs.readFileSync(path.join(here, '../firmware/src/pinlib.h'), 'utf8')) && /lvm_lib_uses_pin/.test(fs.readFileSync(path.join(here, '../firmware/glue-example/lib_glue.cpp'), 'utf8')), 'pinlib.h declares it and the example glue has it');
  if (gpp.status === 0) {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gluepin-'));
    fs.writeFileSync(path.join(d, 'lib_glue.cpp'), g.cpp);
    const exe = path.join(d, 'gluepin_host');
    const b = spawnSync('g++', ['-O1', '-Wall', '-Wextra', '-I', path.join(here, 'stubs'), '-I', path.join(here, '../firmware/src'), '-o', exe, path.join(here, 'gluepin_host.cpp'), path.join(d, 'lib_glue.cpp'), path.join(here, '../firmware/src/ladder_vm.cpp')], { encoding: 'utf8' });
    ok(b.status === 0, 'the glue with lvm_lib_uses_pin compiles: ' + b.stderr.slice(0, 600));
    if (b.status === 0) {
      const out = spawnSync(exe, ['0x' + (manifestHash(sens) >>> 0).toString(16), 'sens', '38', '5'], { encoding: 'utf8' }).stdout;
      const line = (k) => out.split('\n').find((l) => l.startsWith(k)) || '';
      ok(line('before:') === 'before: 0' && line('attach:') === 'attach: 0', 'no library, no pin: ' + out);
      ok(line('used:') === 'used: 1' && line('other:') === 'other: 0' && line('second setting:') === 'second setting: 1', 'true for a pin a setting holds, false for another');
      ok(line('unset:') === 'unset: 0 0 0', 'an unset pin (-1) and a pin out of range are not used');
      ok(line('after detach:') === 'after detach: 0 0', 'false after detach');
    }
  }
}

// ---- a library for the RGB light (board pins and light ticket, part 3) ----
{
  const { checkManifest } = await import('../editor/js/libs.js');
  const rgb = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/libs/rgbled.json'), 'utf8'));
  ok(checkManifest(rgb).length === 0, 'the RGB light library passes checkManifest: ' + checkManifest(rgb).join('; '));
  ok(rgb.pins.length === 1 && rgb.pins[0].count === 3 && rgb.pins[0].kinds.join() === 'output,pulseOut', 'it supplies 3 pins, each on or off or 0 to 100');
  ok(rgb.settings.map((x) => x.name + ':' + x.type + ':' + (x.role || '')).join() === 'pin:pin:,swap:bool:,bright:int:' && rgb.settings[2].default === 20 && rgb.settings[1].default === 0, 'its settings are the data pin with no role, the swap (off) and the brightness (20)');
  const mainSrc = fs.readFileSync(path.join(here, '../firmware/src/main.cpp'), 'utf8');
  ok(/struct NoBus : PinBus/.test(mainSrc) && /return &noBus/.test(mainSrc), 'a library with no wire roles gets a bus that does nothing');
  if (gpp.status === 0) {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rgbled-'));
    fs.writeFileSync(path.join(d, 'rgbled_pins.h'), rgb.include.map((h) => `#include "${h}"`).join('\n') + '\n' + rgb.preamble + '\n');
    const exe = path.join(d, 'rgbled_host');
    const b = spawnSync('g++', ['-Wall', '-Wextra', '-I', d, '-I', path.join(here, '../firmware/src'), '-o', exe, path.join(here, 'rgbled_host.cpp')], { encoding: 'utf8' });
    ok(b.status === 0 && !b.stderr, 'the RGB light library compiles without warnings: ' + b.stderr.slice(0, 600));
    if (b.status === 0) {
      const out = spawnSync(exe, [], { encoding: 'utf8' }).stdout;
      const part = (h) => out.split('-- ' + h + '\n')[1].split('\n--')[0].trim().split('\n');
      // off at start (written before it is enabled), the colour, nothing when unchanged, a refresh after a second, off at stop
      ok(part('off at start, then all on at the default brightness').join('|') === 'rgb 38 0 0 0|rgb 38 51 51 51|rgb 38 51 51 51|rgb 38 0 0 0', 'off at start, 20% brightness is 51, refreshed after a second and not before, off at stop: ' + part('off at start, then all on at the default brightness').join('|'));
      ok(part('full brightness, red on, green half, blue off').join('|') === 'rgb 38 0 0 0|rgb 38 255 127 0|rgb 38 255 127 0|rgb 38 0 0 0', 'on is full, 50 is half');
      ok(part('swap red and green')[1] === 'rgb 38 0 255 0', 'swap puts red on the green place: ' + part('swap red and green')[1]);
      ok(part('brightness 0 is held to 1')[1] === 'rgb 38 2 2 2' && part('brightness 500 is held to 100')[1] === 'rgb 38 255 255 255', 'brightness is held to 1 to 100');
      ok(part('a pulse out over 100 is held to 100')[1] === 'rgb 38 0 255 0', 'a pulse out is held to 0 to 100');
      ok(!/rgb -1/.test(out) && /-- a pin that is not set writes nothing\n-- /.test(out), 'a pin that is not set writes nothing');
      ok(part('a channel no tag uses is 0').join('|').endsWith('rgb 9 0 255 0'), 'a channel no tag uses is 0: ' + part('a channel no tag uses is 0').join('|'));
    }
  }
}

// ---- the skills and the docs (board pins and light ticket, part 4) ----
{
  const { SKILLS } = await import('../editor/js/skilltext.js');
  const rd = (f) => fs.readFileSync(path.join(here, '..', f), 'utf8');
  const sk = rd('skills/espladder-board-definition/SKILL.md');
  ok(SKILLS.every((x) => x.text === rd(`skills/${x.id}/SKILL.md`)), 'the skill text in the editor is the same as the skill files (node tools/make_skilltext.mjs)');
  const all = [...fs.readdirSync(path.join(here, '../skills')).map((d) => rd(`skills/${d}/SKILL.md`)), ...fs.readdirSync(path.join(here, '../docs')).filter((f) => f.endsWith('.md') && f !== 'board-pins-and-light-ticket.md').map((f) => rd(`docs/${f}`)), rd('TODO.md'), rd('editor/js/app.js')];
  ok(all.every((t) => !/Copy ID(?! and version)/.test(t)), 'the button is called Copy ID and version everywhere');
  ok(/Copy ID and version/.test(sk) && !/Reserve any GPIO a library uses/.test(sk), 'the board skill names the button and no longer says to reserve every GPIO a library uses');
  ok(/"order": "rgb"/.test(sk) && /pulse out tag, about 1000 Hz/.test(sk) && /esp32-s3-devkitc-1/.test(sk) && /RO1/.test(sk) && !/RELAY1/.test(sk), 'the board skill has order, the buzzer warning, the generic PlatformIO board and RO1');
  ok(/three groups/i.test(rd('docs/setup-flow-design.md')) && /three groups/i.test(rd('docs/library-design.md')) && /order/.test(rd('docs/library-design.md')), 'the design docs describe the three groups of pins, the light rule and order');
  ok(/RO1 to RO8/.test(rd('TODO.md')) && /39/.test(rd('TODO.md')), 'the Waveshare list in TODO.md has the new names and the reset pin');
}

// ---- the Console clears its own errors (editor/js/conlog.js) and the small notes (ticket 6 of docs/usb-everywhere-tickets.md) ----
{
  const cl = await import('../editor/js/conlog.js');
  const L = (level, msg, key) => ({ level, msg, key: key || '' });
  let a = [];
  a = cl.add(a, L('error', 'Build failed', 'download'));
  a = cl.add(a, L('error', 'Upload failed', 'download'));
  ok(a.length === 1 && a[0].msg === 'Upload failed', 'a new line with a key replaces the old line with that key');
  a = cl.add(a, L('error', 'No answer', 'board'));
  a = cl.add(a, L('info', 'Sent 10 bytes'));
  a = cl.add(a, L('info', 'Sent 10 bytes'));
  ok(a.length === 4, 'lines with no key are all kept');
  ok(cl.errorCount(a) === 2 && cl.errorCount(a, 3) === 5, 'the count is the errors still there, plus the ones the program shows');
  const before = JSON.stringify(a);
  const b = cl.clear(a, 'download');
  ok(JSON.stringify(a) === before, 'clear does not change the list it was given');
  ok(b.length === 3 && !b.some((l) => l.key === 'download') && b.some((l) => l.key === 'board'), 'clear removes only the lines with that key');
  ok(cl.clear(a, ['download', 'board']).length === 2, 'clear takes a list of keys');
  ok(cl.clear(a, 'nothing').length === a.length && cl.clear(a, '').length === a.length, 'clearing a key nobody used, or an empty key, removes nothing');
  let c = cl.add(cl.add([], L('error', 'IO1 is not answering', 'lib:IO1')), L('error', 'IO2 is not answering', 'lib:IO2'));
  c = cl.clear(c, 'lib:IO1');
  ok(c.length === 1 && c[0].msg.startsWith('IO2'), 'IO1 is back clears IO1 and not IO2');
  let d = cl.add(cl.add([], L('error', 'Could not open the folder')), L('error', 'No answer', 'board'));
  d = cl.settle(d);
  ok(d[0].level === 'info' && d[0].msg === 'Could not open the folder', 'an error with no key becomes a plain grey line, its words kept');
  ok(d[1].level === 'error' && cl.errorCount(d) === 1, 'an error with a key stays an error until it is cleared');
  ok(cl.settle(cl.add([], L('warn', 'careful')))[0].level === 'warn', 'a warning stays a warning');
  let m = []; for (let i = 0; i < 205; i++) m = cl.add(m, L('info', 'n' + i));
  ok(m.length === 200 && m[0].msg === 'n5', 'the log keeps the last 200 lines');

  const rd = (f) => fs.readFileSync(path.join(here, '..', f), 'utf8');
  const app = rd('editor/js/app.js'), html = rd('editor/index.html'), css = rd('editor/style.css');
  ok(/label: `Forces\.\.\.\$\{nForced/.test(app) && !/label: 'Force list\.\.\.'/.test(app) && !/label: 'Remove all forces'/.test(app) && !/label: `Forces enabled/.test(app), 'the Controller menu has one Forces entry');
  ok(/id="forceOn"/.test(app) && /data-act="forceclear"/.test(app) && /Force list|forcepage/.test(app), 'the Forces page still has enabled, add and remove all');
  ok(/<p class="muted small boardnote">A board is a definition/.test(html) && html.indexOf('boardnote') > html.indexOf('btnBoardSkill'), 'the board text is its own paragraph under the buttons');
  const libs = app.slice(app.indexOf('function renderLibs()'), app.indexOf('async function libEnvOk'));
  ok(!/libDir\(\)/.test(libs) && !/Open folder/.test(libs), 'the Library Manager page no longer shows the folder');
  const prefs = app.slice(app.indexOf('function openPrefs()'), app.indexOf('// ---------- menu bar'));
  ok(/Library folder/.test(prefs) && /Open folder/.test(prefs) && /libDir\(\)/.test(prefs), 'Preferences shows the library folder and Open folder');
  ok(!/first build (can|takes)/i.test(app) && !/a few minutes/.test(app) && /The first download takes a little longer\./.test(app) && /first download takes a little longer/.test(rd('editor/js/start.js')), 'the first download wording is the same everywhere');
  ok(/\.regtag \{[^}]*margin-left/.test(css), 'small labels get their gap from the styles');
  ok(!/<\/b> <span class="regtag/.test(app + html), 'no label is spaced from its text by a typed space');
}

// ---- a timer bit on a contact is not drawn as a missing tag ----
{
  const { renderRung } = await import('../editor/js/render.js');
  const p = emptyProject(null); p.tags = [{ name: 'T1', type: 'TIMER', kind: 'memory', preset: 100 }];
  const draw = (tag) => { p.programs = [{ name: 'Main', mode: 'scan', intervalMs: 100, rungs: [{ comment: '', elements: [{ t: 'XIC', tag }] }] }]; p.rungs = p.programs[0].rungs; return renderRung(p, 0, {}); };
  ok(!/tagname missing/.test(draw('T1.DN')) && !/tagname missing/.test(draw('T1.TT')), 'T1.DN and T1.TT on a contact are drawn as known tags');
  ok(/tagname missing/.test(draw('T1.XX')) && /tagname missing/.test(draw('Nope')), 'an unknown bit or tag is still drawn as missing');
}

// ---- the board form (ticket 5) ----
{
  const { formHtml, newBoardDef, idFromName, parseBoardText, boardText, errorKey, TEMPLATE_CHIPS } = await import('../editor/js/boardform.js');
  const defs = [...JSON.parse(fs.readFileSync(path.join(here, 'fixtures/boards.json'), 'utf8')).boards, JSON.parse(fs.readFileSync(path.join(here, 'fixtures/waveshare_s3_poe_8di_8ro.json'), 'utf8'))];
  for (const d of defs) {
    const before = JSON.stringify(d);
    const html = formHtml(JSON.parse(before), false);
    ok(html.includes(`value="${d.name.replace(/"/g, '&quot;')}"`) && JSON.stringify(d) === before, `${d.id}: the form draws and does not change the definition`);
    // opening and saving without a change: JSON view to the object and back, then checkBoard and the saved copy are the same
    const back = parseBoardText(boardText(d)).def;
    ok(JSON.stringify(back) === before && JSON.stringify(boardSource(checkBoard(back).board)) === JSON.stringify(boardSource(checkBoard(d).board)), `${d.id}: opening and saving without a change gives the same definition`);
  }
  ok(parseBoardText('```json\n{"a":1}\n```').def.a === 1 && /not valid JSON/.test(parseBoardText('{ nope').error) && /JSON object/.test(parseBoardText('[1]').error), 'JSON text: a fence is taken off, bad text says why');
  ok(TEMPLATE_CHIPS.join() === 'ESP32,ESP32-S3,ESP32-C3,ESP32-C6', 'the new board chips are ESP32, S3, C3 and C6');
  for (const c of TEMPLATE_CHIPS) {
    const t = { ...newBoardDef(c), name: 'My test board', id: 'my_test_board' };
    const r = checkBoard(t);
    ok(r.errors.length === 0, `new ${c} board passes checkBoard: ${r.errors.join('; ')}`);
    const all = [...t.pins, ...t.reserved].map((p) => p.pin);
    ok(new Set(all).size === all.length && t.reserved.length > 0 && t.pins.some((p) => p.warn), `new ${c} board: no pin twice, has reserved pins and boot warnings`);
  }
  for (const [c, want] of [['ESP32', 0], ['ESP32-S3', 0], ['ESP32-C3', 1], ['ESP32-C6', 1]]) {
    const b = checkBoard({ ...newBoardDef(c), name: 'T', id: 'my_test_board' }).board, n = (x) => (boardIni(x).match(/-DARDUINO_USB_MODE=1/g) || []).length;
    ok(n(b) === want && n({ ...b, pio: { ...b.pio, flags: [...b.pio.flags, '-DARDUINO_USB_MODE=1'] } }) === 1, `the ${c} build says which USB port Serial is on ${want ? 'once' : 'only when the definition does'}`);
  }
  ok(newBoardDef('ESP32').pins.filter((p) => p.caps === 'i').map((p) => p.pin).join() === '34,35,36,39' && newBoardDef('ESP32-C6').pio.platform.includes('pioarduino'), 'chip facts: ESP32 input only pins, C6 on the pioarduino platform');
  ok(idFromName('Waveshare S3 PoE (8 in)') === 'waveshare_s3_poe_8_in' && idFromName('A') === 'a_board' && idFromName('  ') === '' && idFromName('Mine', (x) => x === 'mine') === 'mine_2', 'the id is made from the name');
  ok(errorKey('"name" is missing or too long') === 'name' && errorKey('pins[3] needs a "pin" number from 0 to 54') === 'pin:3' && errorKey('pins pin 12: "caps" must be "io", "i" or "o"') === 'pinno:12'
    && errorKey('"ethernet.cs" must be a GPIO number') === 'eth.cs' && errorKey('requires "tca9554" pins[0]: "ch" is the pin\'s place') === 'reqid:tca9554' && errorKey('"id" needs 3 to 40', true) === 'name' && errorKey('"id" needs 3 to 40') === null, 'errors find their field');
}

console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
