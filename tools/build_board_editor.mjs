// Bundles the editor into ONE gzipped HTML page for the board to serve (firmware 0.2.24+, GET /).
// Usage: node tools/build_board_editor.mjs [out]   ->  build/board-editor.html.gz (about 190 KB)
// The page knows it is served by the board (window.ESPLADDER_BOARD), so it needs no helper and talks to its own address.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rd = (p) => fs.readFileSync(path.join(root, p), 'utf8');
export async function buildBoardEditor(outFile) {
  const r = await build({ entryPoints: [path.join(root, 'editor/js/app.js')], bundle: true, minify: true, format: 'iife', write: false, target: 'es2020', legalComments: 'none' });
  const js = r.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  const boards = '[]';  // no built in boards: the project stored on the board carries its board definition
  const html = rd('editor/index.html');
  const body = html.slice(html.indexOf('<body>') + 6, html.indexOf('<script type="module"'));
  const css = rd('editor/style.css');
  const out = `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">\n<title>espLadder</title>\n<style>\n${css}\n</style></head>\n<body>\n${body}\n<script>window.__BOARDS__ = ${boards}; window.ESPLADDER_BOARD = true;</script>\n<script>\n${js}\n</script>\n</body></html>\n`;
  const gz = zlib.gzipSync(Buffer.from(out, 'utf8'), { level: 9 });
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, gz);
  return { bytes: gz.length, raw: out.length, file: outFile };
}
export const BOARD_EDITOR_FILE = path.join(root, 'build/board-editor.html.gz');
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = await buildBoardEditor(process.argv[2] ? path.resolve(process.argv[2]) : BOARD_EDITOR_FILE);
  console.log(`${path.relative(root, res.file)} ${(res.bytes / 1024).toFixed(0)} KB gzipped (${(res.raw / 1024).toFixed(0)} KB raw)`);
}
