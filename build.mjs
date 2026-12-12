import { build } from 'esbuild';
import { cp, mkdir } from 'node:fs/promises';

await mkdir('dist/renderer', { recursive: true });
const common = { bundle: true, sourcemap: true, logLevel: 'info' };

await build({ ...common, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.js',
  platform: 'node', format: 'cjs', target: 'node20', external: ['electron'] });
await build({ ...common, entryPoints: ['src/main/preload.ts'], outfile: 'dist/preload.js',
  platform: 'node', format: 'cjs', target: 'node20', external: ['electron'] });
await build({ ...common, entryPoints: ['src/renderer/app.ts'], outfile: 'dist/renderer/app.js',
  platform: 'browser', format: 'iife', target: 'chrome120' });

await cp('src/renderer/index.html', 'dist/renderer/index.html');
await cp('src/renderer/style.css', 'dist/renderer/style.css');
