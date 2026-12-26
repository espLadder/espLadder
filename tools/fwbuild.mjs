// Builds the firmware for one board in a COPY of the firmware folder (so the repository stays clean) and prints the
// memory use. Never uploads anything.
//   node tools/fwbuild.mjs <board definition .json | id from test/fixtures/boards.json> [project .json] [--clean]
// With a project file the library glue and the libraries' dependencies are written as the editor would.
// The copy is kept in the temp folder per board, so a second build only compiles what changed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkBoard, boardHeader, boardIni } from '../editor/js/boardcheck.js';
import { generateGlue } from '../editor/js/libgen.js';
import { adopt } from '../editor/js/model.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const clean = process.argv.includes('--clean');
const [boardArg, projArg] = args;
if (!boardArg) { console.error('usage: node tools/fwbuild.mjs <board.json | fixture id> [project.json] [--clean]'); process.exit(2); }
let def;
if (fs.existsSync(boardArg)) { const j = JSON.parse(fs.readFileSync(boardArg, 'utf8')); def = j.board || j; }
else def = JSON.parse(fs.readFileSync(path.join(here, '../test/fixtures/boards.json'), 'utf8')).boards.find((b) => b.id === boardArg || b.id.endsWith(boardArg));
if (!def) { console.error('no such board: ' + boardArg); process.exit(2); }
const r = checkBoard(def);
if (r.errors.length) { console.error('board definition: ' + r.errors.join('; ')); process.exit(2); }
const b = r.board;
const work = path.join(os.tmpdir(), 'espladder-fwbuild', b.id);
if (clean) fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(work, { recursive: true });
fs.cpSync(path.join(here, '../firmware'), work, { recursive: true, filter: (s) => !s.includes(`${path.sep}.pio`) && !s.endsWith('lib_glue.cpp') && !s.endsWith('lib_glue.h') });
fs.writeFileSync(path.join(work, 'include', 'board_custom.h'), boardHeader(b));
const ini = path.join(work, 'platformio.ini');
let t = fs.readFileSync(ini, 'utf8');
t = t.replace(/(; BOARD-BEGIN[^\n]*\n)[\s\S]*?(; BOARD-END)/, (_, a, c) => a + boardIni(b) + c);
const project = projArg ? adopt(JSON.parse(fs.readFileSync(projArg, 'utf8'))) : adopt({ name: 'none', tags: [], programs: [], libs: [] });
const glue = generateGlue(project);
fs.writeFileSync(path.join(work, 'src', 'lib_glue.cpp'), glue.cpp);
fs.writeFileSync(path.join(work, 'src', 'lib_glue.h'), glue.header);
t = t.replace(/(; LIBS-BEGIN[^\n]*\n)[\s\S]*?(\s*; LIBS-END)/, (_, a, c) => a + glue.deps.map((d) => `    ${d}\n`).join('') + '    ' + c.trim());
fs.writeFileSync(ini, t);
if (glue.files) for (const [f, text] of Object.entries(glue.files)) { fs.mkdirSync(path.dirname(path.join(work, 'lib', f)), { recursive: true }); fs.writeFileSync(path.join(work, 'lib', f), text); }
const pio = path.join(os.homedir(), '.platformio', 'penv', 'bin', 'pio');
console.log(`building ${b.id} (${b.chip}) in ${work}`);
const run = spawnSync(pio, ['run', '-d', work, '-e', b.pioEnv || b.id], { encoding: 'utf8', maxBuffer: 1 << 28 });
const out = run.stdout + run.stderr;
const ram = out.match(/RAM:\s+\[[^\]]*\]\s+([\d.]+%)\s+\(used (\d+) bytes from (\d+) bytes\)/);
const flash = out.match(/Flash:\s+\[[^\]]*\]\s+([\d.]+%)\s+\(used (\d+) bytes from (\d+) bytes\)/);
if (run.status !== 0) { console.log(out.split('\n').filter((l) => /error|Error|undefined reference/.test(l)).slice(0, 25).join('\n')); console.log('BUILD FAILED'); process.exit(1); }
console.log(`BUILD OK ${b.id}: RAM used ${ram ? ram[2] : '?'} of ${ram ? ram[3] : '?'}, flash used ${flash ? flash[2] : '?'}`);
