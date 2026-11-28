/**
 * Bundles the Express server (server.ts + src/server/*) into a single
 * self-contained ESM file at api/index.js, which Vercel then deploys as a
 * Node.js serverless function.
 *
 * Why a bundle instead of letting Vercel transpile server.ts directly:
 *  - @vercel/node transpiles entry files individually and, because this
 *    project uses `noEmit` in tsconfig, sibling modules were emitted as empty
 *    stubs -> runtime "does not provide an export named ..." crashes.
 *  - A single bundled file also removes every extensionless-import
 *    (ERR_MODULE_NOT_FOUND) surprise at runtime.
 *
 * express + dotenv stay external: @vercel/node traces and bundles them from
 * node_modules itself, which is more reliable than bundling Express by hand.
 */
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const root = path.resolve(here, '..');
const outfile = path.join(root, 'api', 'index.js');

fs.mkdirSync(path.dirname(outfile), { recursive: true });

await build({
  entryPoints: [path.join(root, 'server.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  sourcemap: false,
  minify: false,
  logLevel: 'info',
  // Provided by node_modules at runtime (traced by @vercel/node).
  external: ['express', 'dotenv'],
  banner: {
    js: [
      "import { createRequire as __bitriotCreateRequire } from 'node:module';",
      'const require = __bitriotCreateRequire(import.meta.url);',
    ].join('\n'),
  },
});

const sizeKb = (fs.statSync(outfile).size / 1024).toFixed(1);
console.log(`[build] api/index.js written (${sizeKb} kB)`);
