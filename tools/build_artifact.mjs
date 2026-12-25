// Bundles the editor into one self-contained HTML fragment for publishing as a hosted preview.
// Usage: npm i -D esbuild && node tools/build_artifact.mjs   ->  dist/ladder-artifact.html
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rd = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const r = await build({ entryPoints: [path.join(root, 'editor/js/app.js')], bundle: true, format: 'iife', write: false, target: 'es2020' });
const js = r.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const boards = '[]';  // no built in boards: a project brings its board definition with it
const html = rd('editor/index.html');
const body = html.slice(html.indexOf('<body>') + 6, html.indexOf('<script type="module"'));
const out = `<title>espLadder</title>\n<style>\n${rd('editor/style.css')}\n</style>\n${body}\n<script>window.__BOARDS__ = ${boards};</script>\n<script>\n${js}\n</script>\n`;
fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
fs.writeFileSync(path.join(root, 'dist/ladder-artifact.html'), out);
console.log(`dist/ladder-artifact.html ${(out.length / 1024).toFixed(0)} KB`);
