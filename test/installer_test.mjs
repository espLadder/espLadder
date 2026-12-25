// Run with: node test/installer_test.mjs
// Tests the installer's own code: the zip writer, the firmware sync (first run, upgrade, what survives), the data folder rules,
// and the launcher end to end (stages the real app, starts it on a spare port, checks it serves, reuses, and refuses a taken port).
// tools/build_installer.mjs runs this first. test/run.js is separate and unchanged.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { makeZip } from '../tools/installer/lib/zip.mjs';
import { extractFromTgz } from '../tools/installer/lib/tar.mjs';
import { makeIco, makeIcns } from '../tools/installer/lib/icon.mjs';
import { syncFirmware, spliceIni, iniCore, STAMP } from '../tools/installer/sync-firmware.mjs';
import { dataDir } from '../tools/installer/paths.mjs';
import { stageApp, buildFirmwareTemplate } from '../tools/installer/stage.mjs';
import { winExeForProgId, macAppForBundle, linuxBinForDesktop, findAppBrowser, appCommand, tabCommand, spawnOptions, firstSize, FIRST_SIZE } from '../tools/installer/openapp.mjs';
import { parseVersion, newerThan, installKind, appVersion, assetKey, canApply, checkManifest, readSettings, writeSettings, dueForCheck, checkForUpdate, downloadFile, cleanOldDownloads, sourceKind, checkSource, localManifest, localFileFor, CHECK_EVERY_MS } from '../helper/update.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passes = 0, fails = 0;
const ok = (c, msg) => { if (c) passes++; else { fails++; console.log('FAIL', msg); } };
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `espladder-inst-${n}-`));
const put = (f, t) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t); };
const get = (f) => fs.readFileSync(f, 'utf8');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const cleanup = [];

// ---------- zip writer, read back by Python's own zipfile when Python is there ----------
{
  const entries = [
    { name: 'a/run.sh', data: Buffer.from('#!/bin/sh\necho hi\n'), mode: 0o755 },
    { name: 'a/data.bin', data: crypto.randomBytes(70000) },
    { name: 'a/zeros.txt', data: Buffer.alloc(100000) },
    { name: 'a/empty.txt', data: Buffer.alloc(0) },
    { name: 'a/näme ü.txt', data: Buffer.from('unicode') },
    { name: 'a/dir/', data: Buffer.alloc(0) },
  ];
  const d = tmp('zip'); cleanup.push(d);
  const zf = path.join(d, 't.zip'); fs.writeFileSync(zf, makeZip(entries));
  const py = ['python', 'python3', 'py'].find((c) => spawnSync(c, ['-I', '-c', 'pass']).status === 0);
  if (py) {
    const code = 'import zipfile,sys,hashlib,json\nz=zipfile.ZipFile(sys.argv[1])\nbad=z.testzip()\nout={"bad":bad,"items":{i.filename:[hashlib.sha256(z.read(i.filename)).hexdigest() if not i.is_dir() else "",(i.external_attr>>16)&0o777] for i in z.infolist()}}\nprint(json.dumps(out))';
    const r = spawnSync(py, ['-I', '-c', code, zf], { encoding: 'utf8' });
    let j = null; try { j = JSON.parse(r.stdout); } catch { /* reported below */ }
    ok(j && j.bad === null, `zip passes Python testzip (${r.stderr})`);
    if (j) for (const e of entries) {
      const got = j.items[e.name];
      ok(got !== undefined, `zip has ${e.name}`);
      if (got && !e.name.endsWith('/')) ok(got[0] === sha(e.data), `zip content of ${e.name}`);
      if (got && e.mode) ok(got[1] === e.mode, `zip mode of ${e.name} is ${got && got[1].toString(8)}`);
    }
  } else console.log('note: no Python found, zip read-back check skipped');
}

// ---------- tar.gz reader, against the system tar when there is one ----------
{
  const d = tmp('tar'); cleanup.push(d);
  put(path.join(d, 'src', 'pkg', 'bin', 'node'), 'NODEBINARY'); put(path.join(d, 'src', 'pkg', 'other'), 'x');
  const tarExe = process.platform === 'win32' ? path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';   // Windows' own bsdtar; Git's GNU tar does not take drive letters
  const r = spawnSync(tarExe, ['-czf', path.join(d, 't.tgz'), '-C', path.join(d, 'src'), 'pkg'], { encoding: 'utf8' });
  if (r.status === 0) {
    ok(extractFromTgz(fs.readFileSync(path.join(d, 't.tgz')), 'pkg/bin/node').toString() === 'NODEBINARY', 'tgz extract');
    let threw = false; try { extractFromTgz(fs.readFileSync(path.join(d, 't.tgz')), 'pkg/none'); } catch { threw = true; }
    ok(threw, 'tgz extract of a missing file throws');
  } else console.log(`note: tar failed, tgz check skipped (${r.error ? r.error.message : r.stderr})`);
}

// ---------- icons ----------
{
  const ico = makeIco(); ok(ico.readUInt16LE(2) === 1 && ico.readUInt16LE(4) === 6, 'ico has 6 images');
  const icns = makeIcns(); ok(icns.toString('ascii', 0, 4) === 'icns' && icns.readUInt32BE(4) === icns.length, 'icns header');
}

// ---------- data folder rules ----------
{
  ok(dataDir({ root: '/x', env: { ESPLADDER_DATA: path.resolve('/custom') }, platform: 'win32' }) === path.resolve('/custom'), 'override wins');
  ok(dataDir({ root: '/nope', env: { LOCALAPPDATA: 'C:\\L' }, platform: 'win32' }) === path.join('C:\\L', 'espLadder'), 'windows data folder');
  ok(dataDir({ root: '/nope', env: {}, platform: 'darwin', home: '/Users/u' }) === path.join('/Users/u', 'Library', 'Application Support', 'espLadder'), 'mac data folder');
  ok(dataDir({ root: '/nope', env: {}, platform: 'linux', home: '/home/u' }) === path.join('/home/u', '.local', 'share', 'espLadder'), 'linux data folder');
  const r = tmp('port'); cleanup.push(r); put(path.join(r, 'portable.txt'), '');
  ok(dataDir({ root: r, env: { LOCALAPPDATA: 'C:\\L' }, platform: 'win32' }) === path.join(r, 'data'), 'portable.txt keeps data beside the program');
}

// ---------- firmware sync ----------
const INI = (base, libs, board) => `[env]\nframework = arduino\n${base}lib_deps =\n    foo/Bar\n    ; LIBS-BEGIN (helper)\n${libs}    ; LIBS-END\n\n[env:one]\nboard = esp32dev\n\n; BOARD-BEGIN (helper)\n${board}; BOARD-END\n`;
function makeTemplate(dir, files) {
  fs.rmSync(dir, { recursive: true, force: true });
  const hashes = {};
  for (const [rel, text] of Object.entries(files)) { put(path.join(dir, rel), text); hashes[rel] = sha(Buffer.from(text)); }
  const id = sha(Buffer.from(JSON.stringify(Object.entries(hashes).sort()))).slice(0, 12);
  put(path.join(dir, 'TEMPLATE.json'), JSON.stringify({ id, files: hashes }));
  return id;
}
{
  const base = tmp('sync'); cleanup.push(base);
  const T = path.join(base, 'tpl'), F = path.join(base, 'data', 'firmware'), B = path.join(base, 'data', 'firmware-backups');
  const v1 = { 'platformio.ini': INI('', '', ''), 'src/main.cpp': 'main v1', 'src/old.cpp': 'old file', 'src/lib_glue.cpp': 'glue stub', 'include/board.h': 'board v1', 'include/board_custom.h': 'custom stub', 'lib/README.md': 'readme' };
  const id1 = makeTemplate(T, v1);
  const sync = () => syncFirmware({ templateDir: T, targetDir: F, backupDir: B });

  let r = sync();
  ok(r.action === 'created' && get(path.join(F, 'src/main.cpp')) === 'main v1' && fs.existsSync(path.join(F, STAMP)), 'first run copies the template');
  r = sync(); ok(r.action === 'current', 'same build changes nothing');

  // the user works: a library, a board definition, glue, a build cache, and an edit to main.cpp
  put(path.join(F, 'platformio.ini'), INI('', '    https://example.test/lib.git\n', '[env:mine]\nboard = esp32dev\n'));
  put(path.join(F, 'lib/MyLib/MyLib.h'), 'mine'); put(path.join(F, 'include/board_custom.h'), 'my board'); put(path.join(F, 'src/lib_glue.cpp'), 'my glue');
  put(path.join(F, '.pio/build/x/firmware.bin'), 'cache'); put(path.join(F, 'src/main.cpp'), 'main edited by user');

  const v2 = { 'platformio.ini': INI('upload_speed = 1\n', '', ''), 'src/main.cpp': 'main v2', 'src/new.cpp': 'new file', 'src/lib_glue.cpp': 'glue stub 2', 'include/board.h': 'board v2', 'include/board_custom.h': 'custom stub 2', 'lib/README.md': 'readme 2' };
  const id2 = makeTemplate(T, v2);
  r = sync();
  ok(r.action === 'upgraded' && r.from === id1 && r.id === id2, 'upgrade is detected');
  ok(get(path.join(F, 'src/main.cpp')) === 'main v2', 'app owned file is replaced (never a stale firmware)');
  ok(get(path.join(F, 'src/new.cpp')) === 'new file', 'new file arrives');
  ok(!fs.existsSync(path.join(F, 'src/old.cpp')), 'file the new build dropped is removed (it would still compile)');
  ok(get(path.join(F, 'include/board.h')) === 'board v2', 'board.h replaced');
  ok(get(path.join(F, 'lib/MyLib/MyLib.h')) === 'mine', 'user library survives');
  ok(get(path.join(F, 'lib/README.md')) === 'readme', 'lib/README.md is not overwritten');
  ok(get(path.join(F, 'include/board_custom.h')) === 'my board', 'custom board header survives');
  ok(get(path.join(F, 'src/lib_glue.cpp')) === 'my glue', 'library glue survives');
  ok(fs.existsSync(path.join(F, '.pio/build/x/firmware.bin')), 'build cache survives');
  const ini = get(path.join(F, 'platformio.ini'));
  ok(ini.includes('upload_speed = 1') && ini.includes('https://example.test/lib.git') && ini.includes('[env:mine]'), 'ini: new base text plus the user LIBS and BOARD blocks');
  ok(fs.existsSync(path.join(r.backup, 'src/main.cpp')) && get(path.join(r.backup, 'src/main.cpp')) === 'main edited by user' && !fs.existsSync(path.join(r.backup, '.pio')), 'backup holds the old files, not the cache');
  ok(r.notes.some((n) => n.startsWith('src/main.cpp')), 'an edited app file is reported');
  ok(get(path.join(base, 'data', 'firmware-upgrade-note.txt')).includes('src/main.cpp'), 'note file written');
  ok(sync().action === 'current', 'after an upgrade it is current');

  // a folder this installer did not make (no stamp): backed up, replaced, nothing lost
  fs.rmSync(path.join(F, STAMP)); put(path.join(F, 'src/main.cpp'), 'hand made');
  makeTemplate(T, { ...v2, 'src/main.cpp': 'main v3' });
  r = sync(); ok(r.action === 'upgraded' && get(path.join(F, 'src/main.cpp')) === 'main v3' && get(path.join(r.backup, 'src/main.cpp')) === 'hand made', 'folder with no stamp is backed up then replaced');

  // only the newest three backups are kept
  for (let i = 0; i < 5; i++) { makeTemplate(T, { ...v2, 'src/main.cpp': `main v${10 + i}` }); syncFirmware({ templateDir: T, targetDir: F, backupDir: B, now: new Date(Date.UTC(2030, 0, 1, 0, 0, i)) }); }
  ok(fs.readdirSync(B).length === 3, `three backups kept (${fs.readdirSync(B).length})`);

  // ini without markers is replaced and said so
  ok(spliceIni('[env]\nfoo\n', INI('', '', '')) === null, 'ini without markers cannot be spliced');
  ok(iniCore(INI('', 'x\n', 'y\n')) === iniCore(INI('', '', '')), 'iniCore ignores what is between the markers');
  ok(spliceIni(INI('', 'x\n', 'y\n'), INI('base\n', '', '')) === INI('base\n', 'x\n', 'y\n'), 'splice puts the user blocks into the new ini exactly as the helper wrote them');
  ok(spliceIni(INI('', '', ''), INI('base\n', '', '')) === INI('base\n', '', ''), 'splice of empty blocks is the new ini');
}

// ---------- the firmware project a new user gets is clean ----------
{
  const d = tmp('tpl'); cleanup.push(d);
  const t = await buildFirmwareTemplate(repo, path.join(d, 'fw'));
  const fw = path.join(d, 'fw');
  const ini = get(path.join(fw, 'platformio.ini'));
  ok(!/^\[env:/m.test(ini) && !fs.existsSync(path.join(repo, 'editor/boards.json')), 'no board is built in: the template ini has no board env (the helper writes the picked one)');
  ok(/#error "No board/.test(get(path.join(fw, 'include/board.h'))) && !/BOARD_HELTEC|heltec/i.test(get(path.join(fw, 'include/board.h'))), 'board.h has no boards of its own and stops a build with no board picked');
  ok(/; LIBS-BEGIN[^\n]*\n\s*; LIBS-END/.test(ini) && /; BOARD-BEGIN[^\n]*\n\s*; BOARD-END/.test(ini), 'template ini has empty LIBS and BOARD blocks');
  ok(!/secplus|AS5600|EspSoftwareSerial|esp32_wroom_da/.test(ini), 'no personal libraries or custom board in the template ini');
  ok(fs.readdirSync(path.join(fw, 'lib')).join() === 'README.md', 'firmware/lib holds only its README');
  ok(get(path.join(fw, 'src/lib_glue.h')).includes('LIB_JSON "{}"'), 'library glue is the empty one');
  {
    // Two files in src defining the glue link as a duplicate symbol and every build in the installed copy fails.
    const srcFiles = fs.readdirSync(path.join(fw, 'src'));
    const glue = srcFiles.filter((f) => f.endsWith('.cpp') && /\bint\s+lvm_lib_attach\s*\(/.test(get(path.join(fw, 'src', f))));
    ok(glue.join() === 'lib_glue.cpp', `the template ships exactly one library glue (found ${JSON.stringify(glue)})`);
  }
  ok(get(path.join(fw, 'src/embedded_program.h')).includes('EMBED_NAME') && get(path.join(fw, 'src/embedded_program.h')).includes('EMBED_LEN = 0'), 'embedded program is the empty one');
  ok(!get(path.join(fw, 'include/board_custom.h')).includes('BOARD_ID'), 'custom board header is a stub');
  ok(!fs.existsSync(path.join(fw, '.pio')), 'no build cache');
  ok(fs.existsSync(path.join(fw, 'src/main.cpp')) && fs.existsSync(path.join(fw, 'src/ladder_vm.cpp')), 'the firmware source is there');
  ok(Object.entries(t.files).every(([rel, h]) => sha(fs.readFileSync(path.join(fw, rel))) === h), 'TEMPLATE.json hashes match the files');
  ok(!/ratgdo|gdo|garage/i.test(Object.keys(t.files).join(' ')), 'no product specific library files shipped');
}

// ---------- shipped text rules: no em dashes anywhere the owner or a user reads ----------
{
  const files = ['launch.mjs', 'openapp.mjs', 'sync-firmware.mjs', 'paths.mjs', 'EspLadder.cs', 'espLadder.iss', 'install-platformio.ps1', 'install-platformio.sh', 'README-windows.txt', 'mac/README.txt', 'mac/espLadder.sh', 'mac/Quit.command', 'mac/InstallFirmwareTools.command'];
  const bad = files.filter((f) => get(path.join(repo, 'tools/installer', f)).includes('\u2014'));
  ok(bad.length === 0, `no em dashes in ${bad.join(', ')}`);
  const more = ['helper/update.mjs', 'editor/js/update.js'].filter((f) => get(path.join(repo, f)).includes('\u2014'));
  ok(more.length === 0, `no em dashes in ${more.join(', ')}`);
}

// ---------- opening the editor in a window of its own (openapp.mjs) ----------
{
  // which browser the user's default ProgId, bundle id or .desktop name means, and which ones are left to a tab
  ok(winExeForProgId('ChromeHTML.8FEB1A2C') === 'chrome.exe', 'a Chrome ProgId picks chrome.exe');
  ok(winExeForProgId('MSEdgeHTM') === 'msedge.exe' && winExeForProgId('MSEdgeDHTML') === 'msedge.exe', 'both Edge ProgIds pick msedge.exe');
  ok(winExeForProgId('BraveHTML') === 'brave.exe' && winExeForProgId('VivaldiHTM.ABC') === 'vivaldi.exe', 'Brave and Vivaldi are picked up');
  ok(winExeForProgId('FirefoxURL-308046B0AF4A39CB') === '' && winExeForProgId('') === '' && winExeForProgId(null) === '', 'Firefox and an unknown ProgId mean a plain tab');
  ok(macAppForBundle('com.google.Chrome').startsWith('Google Chrome.app/') && macAppForBundle('org.mozilla.firefox') === '', 'mac bundle ids map the same way');
  ok(linuxBinForDesktop('google-chrome.desktop') === 'google-chrome' && linuxBinForDesktop('firefox.desktop') === '', 'linux desktop names map the same way');

  // the command that is actually run
  ok(JSON.stringify(appCommand('/opt/chrome', 'http://localhost:9091')) === JSON.stringify({ cmd: '/opt/chrome', args: ['--app=http://localhost:9091'] }), 'a window is --app and nothing else');
  ok(appCommand('chrome', 'http://x', '1500,950').args.includes('--window-size=1500,950'), 'a size is passed when there is one');
  ok(JSON.stringify(tabCommand('http://x', 'win32')) === JSON.stringify({ cmd: 'rundll32', args: ['url.dll,FileProtocolHandler', 'http://x'] }), 'the Windows tab fallback is what it always was');
  ok(tabCommand('http://x', 'darwin').cmd === 'open' && tabCommand('http://x', 'linux').cmd === 'xdg-open', 'the Mac and Linux tab fallbacks are unchanged');

  // windowsHide means SW_HIDE, and Chromium obeys it for its first window, so the app window would be made and
  // never shown. It belongs on the tab fallback only. This caught it once, keep it.
  ok(spawnOptions('C:/x/chrome.exe').windowsHide === false, 'a browser is never started with windowsHide');
  ok(spawnOptions('').windowsHide === true, 'the tab fallback keeps windowsHide so rundll32 flashes no console');
  ok(spawnOptions('x').detached === true && spawnOptions('x').stdio === 'ignore', 'either way it outlives the launcher');

  // the escape hatch, both ways
  ok(findAppBrowser({ platform: 'win32', env: { ESPLADDER_BROWSER: 'tab' } }) === '', 'ESPLADDER_BROWSER=tab always gives a tab');
  ok(findAppBrowser({ platform: 'win32', env: { ESPLADDER_BROWSER: process.execPath } }) === process.execPath, 'ESPLADDER_BROWSER=<path> is used as the browser');
  ok(findAppBrowser({ platform: 'win32', env: { ESPLADDER_BROWSER: path.join(os.tmpdir(), 'no-such-browser-here.exe') } }) === '', 'ESPLADDER_BROWSER pointing at nothing falls back to a tab');

  // only the first window of all gets a size, so a resize sticks
  const sz = tmp('size'); cleanup.push(sz);
  const senv = { ESPLADDER_DATA: sz };
  ok(firstSize(sz, senv) === FIRST_SIZE && fs.existsSync(path.join(sz, 'appwindow.json')), 'the first open asks for a size and leaves a mark');
  ok(firstSize(sz, senv) === '', 'every later open leaves the size to the browser');

  // the module end to end, as the tray program runs it. node stands in for a browser: it is spawned with a flag
  // it does not understand and exits at once, which is enough to prove the window path runs and reports itself.
  const oa = path.join(repo, 'tools', 'installer', 'openapp.mjs');
  const quiet = spawnSync(process.execPath, [oa, 'http://127.0.0.1:1'], { encoding: 'utf8', env: { ...process.env, ESPLADDER_NO_OPEN: '1' } });
  ok(quiet.stdout.trim() === 'none', 'ESPLADDER_NO_OPEN opens nothing');
  const win = tmp('win'); cleanup.push(win);
  const ran = spawnSync(process.execPath, [oa, 'http://127.0.0.1:1'], { encoding: 'utf8', env: { ...process.env, ESPLADDER_NO_OPEN: '', ESPLADDER_DATA: win, ESPLADDER_BROWSER: process.execPath } });
  ok(ran.stdout.trim() === 'window', `the window path runs and says so (${ran.stdout.trim()})`);
}

// ---------- updates (helper/update.mjs) ----------
{
  // version comparison, the thing that decides whether anyone is told anything at all
  ok(JSON.stringify(parseVersion('v0.1.10')) === '[0,1,10]' && parseVersion('nope') === null, 'version numbers parse, and rubbish does not');
  ok(newerThan('0.1.1', '0.1.0') && newerThan('0.2.0', '0.1.9') && newerThan('1.0.0', '0.9.9'), 'a higher version is newer');
  ok(!newerThan('0.1.0', '0.1.0') && !newerThan('0.1.0', '0.2.0') && !newerThan('0.1.0', ''), 'the same, older, or an unknown current version is not newer');
  ok(newerThan('0.2.0', '0.2.0-beta') && !newerThan('0.2.0-beta', '0.2.0'), 'a release beats its own prerelease');
  ok(!newerThan('0.1.9', '0.1.10'), '0.1.10 is newer than 0.1.9, not older (a string compare would get this wrong)');

  // the manifest is checked hard, because it ends in a program being run
  const good = { product: 'espLadder', version: '0.2.0', files: { 'windows-setup': { url: 'https://x.test/a.exe', sha256: 'a'.repeat(64), size: 1000 } } };
  ok(checkManifest(good).length === 0, 'a good update file passes');
  ok(checkManifest({ ...good, version: 'soon' }).length === 1, 'an update file with no version number is refused');
  ok(checkManifest({ ...good, product: 'something else' }).some((e) => /not espLadder/.test(e)), 'an update file for another product is refused');
  ok(checkManifest({ ...good, files: { x: { url: 'http://x.test/a.exe', sha256: 'a'.repeat(64) } } }).some((e) => /https/.test(e)), 'a plain http download is refused');
  ok(checkManifest({ ...good, files: { x: { url: 'https://x.test/a.exe' } } }).some((e) => /SHA-256/.test(e)), 'a download with no checksum is refused');
  ok(checkManifest({ ...good, files: { x: { url: 'https://x.test/a.exe', sha256: 'a'.repeat(64), size: 9e9 } } }).some((e) => /size/.test(e)), 'an unbelievable size is refused');
  ok(checkManifest(null).length === 1 && checkManifest('x').length === 1, 'something that is not an update file at all is refused');

  // which kind of copy this is, which is what decides whether anything can be installed in place
  const kdir = tmp('kind'); cleanup.push(kdir);
  ok(installKind({ app: kdir, platform: 'win32' }) === 'dev', 'a folder with no VERSION.json is a source copy');
  put(path.join(kdir, 'VERSION.json'), JSON.stringify({ version: '0.1.0' }));
  ok(installKind({ app: kdir, platform: 'win32' }) === 'windows' && appVersion(kdir) === '0.1.0', 'VERSION.json makes it an install and gives the version');
  ok(installKind({ app: kdir, platform: 'darwin' }) === 'mac' && installKind({ app: kdir, platform: 'linux' }) === 'linux', 'the platform names the rest');
  put(path.join(path.dirname(kdir), 'portable.txt'), 'x');
  ok(installKind({ app: kdir, platform: 'win32' }) === 'portable', 'portable.txt beside the program means the portable copy');
  fs.unlinkSync(path.join(path.dirname(kdir), 'portable.txt'));
  ok(assetKey('windows') === 'windows-setup' && assetKey('portable') === 'windows-portable', 'each Windows copy asks for its own download');
  ok(assetKey('mac', 'arm64') === 'mac-arm64' && assetKey('mac', 'x64') === 'mac-x64' && assetKey('linux') === null, 'the Mac asks by processor, Linux has nothing published');
  ok(canApply('windows') && !canApply('portable') && !canApply('mac', {}) && !canApply('dev'), 'only the Windows install replaces itself by default');
  ok(canApply('mac', { ESPLADDER_SHELL: '1' }) && !canApply('portable', { ESPLADDER_SHELL: '1' }) && !canApply('dev', { ESPLADDER_SHELL: '1' }), 'a Mac copy started by the native shell can swap its own app');

  // settings and the once a day rule
  const sdir = tmp('upset'); cleanup.push(sdir);
  ok(readSettings(sdir).auto === true && readSettings(sdir).url.startsWith('https://'), 'with no settings file the defaults are on and https');
  writeSettings(sdir, { auto: false, lastCheck: 1000 });
  ok(readSettings(sdir).auto === false && readSettings(sdir).lastCheck === 1000, 'settings are remembered');
  ok(!dueForCheck({ auto: false, lastCheck: 0 }), 'turned off means it never looks');
  ok(!dueForCheck({ auto: true, lastCheck: Date.now() }) && dueForCheck({ auto: true, lastCheck: Date.now() - CHECK_EVERY_MS - 1 }), 'it looks once a day and no more often');

  // asking, against a stand in for the release host (no network, and it proves the plain words on each failure)
  const reply = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, text: async () => body, headers: { get: () => null } });
  const udir = tmp('upchk'); cleanup.push(udir);
  const manifest = { product: 'espLadder', version: '0.9.0', released: '2026-10-22', notesUrl: 'https://x.test/n', files: { 'windows-setup': { url: 'https://x.test/espLadder-Setup-0.9.0.exe', sha256: 'b'.repeat(64), size: 24 } } };
  const ask = (body, status) => checkForUpdate({ app: kdir, data: udir, url: 'https://x.test/latest.json', kind: 'windows', fetchImpl: async () => reply(body, status) });
  const r1 = await ask(JSON.stringify(manifest));
  ok(r1.newer && r1.latest === '0.9.0' && r1.current === '0.1.0' && r1.canApply, 'a newer release is reported and can be installed here');
  ok(readSettings(udir).last && readSettings(udir).last.latest === '0.9.0', 'the answer is remembered for the Help menu');
  const r2 = await ask(JSON.stringify({ ...manifest, version: '0.0.9' }));
  ok(!r2.newer && readSettings(udir).last === null, 'an older release is not an update, and the remembered one is dropped');
  const noMac = await checkForUpdate({ app: kdir, data: null, url: 'https://x.test/latest.json', kind: 'mac', fetchImpl: async () => reply(JSON.stringify(manifest)) });
  ok(noMac.newer && !noMac.file && !noMac.canApply, 'a Mac copy is told about the release even when there is no Mac download in it');
  const said = async (body, status) => { try { await ask(body, status); return ''; } catch (e) { return String(e.message); } };
  ok(/private/.test(await said('', 404)), 'a 404 says the releases may be private rather than showing a status code');
  ok(/not readable JSON/.test(await said('<html>hi</html>')), 'a page that is not the update file says so');
  ok(/version number/.test(await said(JSON.stringify({ files: {} }))), 'a broken update file reports its first real problem');

  // fetching: the checksum is the gate, nothing else
  const bytes = Buffer.from('pretend this is a setup program');
  const sum = crypto.createHash('sha256').update(bytes).digest('hex');
  const bodyOf = (buf) => ({ getReader: () => { let sent = false; return { read: async () => (sent ? { done: true } : (sent = true, { value: new Uint8Array(buf), done: false })), cancel: async () => {} }; } });
  const fileRes = (buf) => ({ ok: true, status: 200, headers: { get: () => String(buf.length) }, body: bodyOf(buf) });
  const ddir = tmp('updl'); cleanup.push(ddir);
  let seen = 0;
  const got = await downloadFile({ url: 'https://x.test/espLadder-Setup-0.9.0.exe', sha256: sum, size: bytes.length }, ddir, (n) => { seen = n; }, async () => fileRes(bytes));
  ok(fs.existsSync(got.path) && got.bytes === bytes.length && seen === bytes.length, 'a download lands on disk and reports its progress');
  const refused = async (file, buf) => { try { await downloadFile(file, ddir, () => {}, async () => fileRes(buf)); return ''; } catch (e) { return String(e.message); } };
  ok(/checksum/.test(await refused({ url: 'https://x.test/a.exe', sha256: 'c'.repeat(64) }, bytes)), 'a file that does not match its checksum is refused, so nothing unchecked is ever run');
  ok(/https/.test(await refused({ url: 'http://x.test/a.exe', sha256: sum }, bytes)), 'a plain http download is refused');
  ok(/checksum/.test(await refused({ url: 'https://x.test/a.exe' }, bytes)), 'a download with no checksum is refused before it is fetched');
  ok(/odd file name/.test(await refused({ url: 'https://x.test/a%20b.exe', sha256: sum }, bytes)), 'an odd file name is refused');
  put(path.join(ddir, 'old-setup.exe'), 'stale');
  cleanOldDownloads(ddir, got.path);
  ok(fs.existsSync(got.path) && !fs.existsSync(path.join(ddir, 'old-setup.exe')), 'an older download is cleared out when a new one lands');
}

// ---------- the update path through the helper, the tray and the installer (source checks) ----------
{
  const serve = get(path.join(repo, 'helper/serve.js'));
  ok(serve.includes("'/api/update/source'"), 'the helper can be told where to look');
  ok(serve.includes("'/api/update/check'") && serve.includes("'/api/update/apply'") && serve.includes("'/api/update/info'"), 'the helper has the three update endpoints');
  ok(/ver: (1\d|[2-9]\d)/.test(serve), 'the helper reports ver 10 or newer (serial bridge, registry), so an older one is called out by the editor');
  ok(/canApply\(KIND\)/.test(serve), 'apply refuses a copy that cannot install over itself');
  const tray = get(path.join(repo, 'tools/installer/EspLadder.cs'));
  ok(tray.includes('UPDATE-RUN ') && tray.includes('StartUpdate'), 'the tray program acts on the helper line that hands it the setup');
  ok(tray.includes('RELAUNCH=1') && tray.includes('VERYSILENT'), 'it installs silently and asks for espLadder to be started again');
  ok(tray.includes('setup.StartsWith(dataDir'), 'it only ever runs a setup from inside the user data folder');
  const startUpdate = tray.split('void StartUpdate')[1].split('void OnExited')[0].replace(/\/\/.*/g, '');
  ok(!/\bQuit\(\)/.test(startUpdate), 'it does not quit by itself, the setup asks it to at the right moment');
  const iss = get(path.join(repo, 'tools/installer/espLadder.iss'));
  ok(/function WantRelaunch/.test(iss) && /Check: WantRelaunch/.test(iss), 'the installer starts espLadder again after a silent update');
  ok(/latest\.json/.test(get(path.join(repo, 'tools/build_installer.mjs'))), 'the build writes latest.json beside the installers');
}

// ---------- a folder as the update source, which is how new versions stay private ----------
{
  // what counts as a place to look
  ok(sourceKind('https://x.test/latest.json') === 'https', 'an https address is a source');
  ok(sourceKind('http://x.test/latest.json') === 'bad' && sourceKind('ftp://x.test/f') === 'bad' && sourceKind('') === 'bad', 'plain http, other protocols and nothing are refused');
  ok(sourceKind('C:/builds/espLadder') === 'local' && sourceKind('/srv/espladder') === 'local' && sourceKind('\\\\nas\\builds') === 'local', 'a drive path, a unix path and a share are all folders');

  // a folder with a build in it
  const rel = tmp('release'); cleanup.push(rel);
  const setup = Buffer.from('this stands in for espLadder-Setup-9.9.9.exe');
  const sum = crypto.createHash('sha256').update(setup).digest('hex');
  put(path.join(rel, 'espLadder-Setup-9.9.9.exe'), setup);
  const man = { product: 'espLadder', version: '9.9.9', files: { 'windows-setup': { url: 'espLadder-Setup-9.9.9.exe', sha256: sum, size: setup.length } } };
  put(path.join(rel, 'latest.json'), JSON.stringify(man));

  ok(checkSource(rel) === '', 'a folder holding latest.json is usable');
  ok(/nothing at/.test(checkSource(path.join(rel, 'nope'))), 'a path that is not there says so, naming what was typed');
  ok(/no latest\.json/.test(checkSource(tmp('bare'))), 'a folder with no latest.json says which folder');
  ok(localManifest(rel) === path.join(rel, 'latest.json') && localManifest(path.join(rel, 'latest.json')) === path.join(rel, 'latest.json'), 'the folder or the file itself both work');

  // a local manifest may name its files plainly, and the build's own https names are taken by their last part
  ok(checkManifest(man, true).length === 0, 'a local update file may name files by name');
  ok(checkManifest(man, false).some((e) => /https/.test(e)), 'the same file from the network still has to carry https addresses');
  ok(localFileFor({ url: 'https://github.test/x/y/espLadder-Setup-9.9.9.exe' }, path.join(rel, 'latest.json')) === path.join(rel, 'espLadder-Setup-9.9.9.exe'), 'the build-written manifest works in a folder, by file name');
  ok(localFileFor({ url: '../../../etc/passwd' }, path.join(rel, 'latest.json')) === null, 'a path that tries to lead out of the folder is refused');
  ok(localFileFor({ url: 'not-there.exe' }, path.join(rel, 'latest.json')) === null, 'a file the manifest names but the folder does not hold is refused');

  // the whole loop against that folder
  const lapp = tmp('lapp'); cleanup.push(lapp);
  put(path.join(lapp, 'VERSION.json'), JSON.stringify({ version: '0.1.0' }));
  const ldata = tmp('ldata'); cleanup.push(ldata);
  const r = await checkForUpdate({ app: lapp, data: ldata, url: rel, kind: 'windows' });
  ok(r.newer && r.latest === '9.9.9' && r.canApply && r.file.local === path.join(rel, 'espLadder-Setup-9.9.9.exe'), 'a folder source finds the newer build and points at the real file');
  const copied = await downloadFile(r.file, path.join(ldata, 'updates'));
  ok(fs.existsSync(copied.path) && copied.sha256 === sum, 'the file is copied into the data folder and its checksum checked, the same gate as a download');
  const wrong = async (f) => { try { await downloadFile(f, path.join(ldata, 'updates')); return ''; } catch (e) { return String(e.message); } };
  ok(/does not match the checksum/.test(await wrong({ ...r.file, sha256: 'd'.repeat(64) })), 'a folder holding a different build than its latest.json says is refused');
  fs.unlinkSync(path.join(rel, 'espLadder-Setup-9.9.9.exe'));
  const gone = await (async () => { try { await checkForUpdate({ app: lapp, data: null, url: rel, kind: 'windows' }); return ''; } catch (e) { return String(e.message); } })();
  ok(/not in that folder/.test(gone), 'a latest.json whose file is missing says so rather than failing later');

  // a saved folder survives, where rubbish falls back to the default
  const fdata = tmp('fdata'); cleanup.push(fdata);
  writeSettings(fdata, { url: rel });
  ok(readSettings(fdata).url === rel, 'a folder can be saved as the place to look');
  writeSettings(fdata, { url: 'http://nope.test/x' });
  ok(readSettings(fdata).url.startsWith('https://'), 'a bad saved source falls back to the default rather than being used');
}

// ---------- the launcher, end to end ----------
const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const httpGet = (port, p, headers = {}, method = 'GET') => new Promise((res) => { const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { Host: `localhost:${port}`, ...headers }, timeout: 5000 }, (x) => { let b = ''; x.on('data', (d) => { b += d; }); x.on('end', () => res({ status: x.statusCode, body: b })); }); r.on('error', () => res({ status: 0, body: '' })); r.end(); });
const waitFor = (child, re, ms) => new Promise((res) => { let out = ''; const t = setTimeout(() => res({ ok: false, out }), ms); child.stdout.on('data', (d) => { out += d; if (re.test(out)) { clearTimeout(t); res({ ok: true, out }); } }); child.on('exit', () => { clearTimeout(t); res({ ok: re.test(out), out, exited: true }); }); });
const exited = (child, ms) => new Promise((res) => { if (child.exitCode !== null) return res(child.exitCode); const t = setTimeout(() => res(null), ms); child.on('exit', (c) => { clearTimeout(t); res(c); }); });
{
  const stage = tmp('stage'); cleanup.push(stage);
  await stageApp({ repo, out: path.join(stage, 'app'), version: '0.0.0-test' });
  { const f = path.join(stage, 'app', 'build', 'board-editor.html.gz'); const g = fs.existsSync(f) ? fs.readFileSync(f) : Buffer.alloc(0); ok(g.length > 1000 && g[0] === 0x1f && g[1] === 0x8b, 'the install ships the editor page a board can serve, ready made (no build tools there)'); }
  const data = tmp('data'); cleanup.push(data);
  const port = await freePort();
  const env = { ...process.env, PORT: String(port), ESPLADDER_DATA: data, ESPLADDER_NO_UPDATE_CHECK: '1' };
  delete env.ESPLADDER_FIRMWARE;
  const launch = path.join(stage, 'app', 'launcher', 'launch.mjs');
  const start = (extra = []) => spawn(process.execPath, [launch, '--no-open', ...extra], { env, cwd: stage });

  const prep = start(['--prepare']); const pr = await waitFor(prep, /PREPARED/, 15000);
  ok(pr.ok && fs.existsSync(path.join(data, 'firmware', 'platformio.ini')), '--prepare fills the firmware folder');
  ok((await exited(prep, 5000)) === 0 && (await httpGet(port, '/api/env')).status === 0, '--prepare exits and starts no server');

  const a = start(); const r1 = await waitFor(a, /^READY$/m, 20000);
  ok(r1.ok, `launcher reaches READY (${r1.out})`);
  { const ed = await httpGet(port, '/api/editor/bundle'); ok(ed.status === 200 && ed.body.length > 1000, 'the installed helper hands out the board editor page'); }
  const env1 = await httpGet(port, '/api/env');
  const j = (() => { try { return JSON.parse(env1.body); } catch { return {}; } })();
  ok(env1.status === 200 && j.helper === true, 'helper answers /api/env');
  ok(path.resolve(j.firmware) === path.join(data, 'firmware'), `helper builds from the data folder firmware (${j.firmware})`);
  const idx = await httpGet(port, '/');
  ok(idx.status === 200 && /<title>/i.test(idx.body), 'editor page is served');
  ok((await httpGet(port, '/js/app.js')).status === 200, 'editor script is served');
  ok((await httpGet(port, '/api/env', { Host: 'evil.example' })).status === 403, 'a wrong Host header is still refused');
  ok((await httpGet(port, '/api/libs/apply', { Origin: 'http://evil.example' }, 'POST')).status === 403, 'a wrong Origin on POST is still refused');
  ok((await httpGet(port, '/..%2f..%2fpackage.json')).status !== 200 || !/"private"/.test((await httpGet(port, '/..%2f..%2fpackage.json')).body), 'path traversal does not leave the editor folder');

  const b = start(); const r2 = await waitFor(b, /ALREADY-RUNNING/, 15000);
  ok(r2.ok && (await exited(b, 5000)) === 0, 'a second launch reuses the running helper and exits 0');

  // something else on the port: refuse, say so, exit 2
  const port2 = await freePort();
  const blocker = http.createServer((q, s) => { s.end('not espLadder'); }).listen(port2, '127.0.0.1');
  await new Promise((r) => blocker.once('listening', r));
  const c = spawn(process.execPath, [launch, '--no-open'], { env: { ...env, PORT: String(port2) }, cwd: stage });
  const r3 = await waitFor(c, /ERROR:/, 15000);
  ok(r3.ok && /Port \d+ is being used/.test(r3.out) && (await exited(c, 5000)) === 2, `a taken port gives a plain error and exit 2 (${r3.out.trim()})`);
  blocker.close();

  a.kill();
  await exited(a, 5000);
  let closed = false; for (let i = 0; i < 20 && !closed; i++) { closed = (await httpGet(port, '/api/env')).status === 0; if (!closed) await new Promise((r) => setTimeout(r, 200)); }
  ok(closed, 'stopping the launcher frees the port');
  ok(fs.existsSync(path.join(data, 'logs', 'launcher.log')), 'launcher writes a log');
  ok(!fs.existsSync(path.join(data, 'update.json')), 'the launcher asked nothing about updates while ESPLADDER_NO_UPDATE_CHECK was set');
  ok(fs.existsSync(path.join(stage, 'app', 'launcher', 'openapp.mjs')), 'the install ships openapp.mjs');
  ok(fs.existsSync(path.join(stage, 'app', 'helper', 'update.mjs')) && fs.existsSync(path.join(stage, 'app', 'editor', 'js', 'update.js')), 'the install ships both halves of the update feature');
}

for (const d of cleanup) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* temp */ } }
console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
