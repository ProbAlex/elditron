// Builds the renderer with the in-memory mock for previews and screenshots.
// Output: build/preview/ (index.html, styles.css, app.js, mock.js, preview.html).
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'src', 'renderer');
const out = path.join(root, 'build', 'preview');
await mkdir(out, { recursive: true });

const common = { bundle: true, format: 'iife', target: 'es2023', logLevel: 'warning' };
await esbuild.build({ ...common, entryPoints: [path.join(src, 'app.ts')], outfile: path.join(out, 'app.js') });
await esbuild.build({ ...common, entryPoints: [path.join(src, 'mock.ts')], outfile: path.join(out, 'mock.js') });

await copyFile(path.join(src, 'index.html'), path.join(out, 'index.html'));
await copyFile(path.join(src, 'styles.css'), path.join(out, 'styles.css'));

const html = await readFile(path.join(src, 'index.html'), 'utf8');
const appTag = '<script src="app.js" defer></script>';
if (!html.includes(appTag)) throw new Error('index.html no longer loads app.js in the expected form');
await writeFile(path.join(out, 'preview.html'), html.replace(appTag, `<script src="mock.js"></script>\n  ${appTag}`));

console.log(`Preview built in ${out}`);
