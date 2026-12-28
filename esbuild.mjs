import { build, context } from 'esbuild';
const watch = process.argv.includes('--watch');
const opts = {
  entryPoints: ['src/extension.ts'],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  outfile: 'dist/extension.js',
  external: ['vscode'],
  sourcemap: true,
  minify: !watch,
  logLevel: 'info',
};
if (watch) {
  const c = await context(opts);
  await c.watch();
} else {
  await build(opts);
}
