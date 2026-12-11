import { build } from 'esbuild';
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';

rmSync('build', { recursive: true, force: true });
mkdirSync('build');
const common = { bundle: true, logLevel: 'warning' };
await build({ ...common, entryPoints: ['src/main/main.ts'], outfile: 'build/main.cjs', platform: 'node', format: 'cjs', external: ['electron'] });
await build({ ...common, entryPoints: ['src/main/preload.ts'], outfile: 'build/preload.cjs', platform: 'node', format: 'cjs', external: ['electron'] });
await build({ ...common, entryPoints: ['src/renderer/app.ts'], outfile: 'build/app.js', platform: 'browser', format: 'iife' });
for (const f of ['index.html', 'styles.css']) copyFileSync(`src/renderer/${f}`, `build/${f}`);
