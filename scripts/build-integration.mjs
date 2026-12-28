import { build } from 'esbuild';
import * as fs from 'fs';
const tests = fs
  .readdirSync('test/integration/suite')
  .filter((f) => f.endsWith('.test.ts'))
  .map((f) => `test/integration/suite/${f}`);
await build({
  entryPoints: ['test/integration/runTest.ts', 'test/integration/suite/index.ts', ...tests],
  outdir: 'out/test',
  outbase: 'test/integration',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['vscode', 'mocha'],
  logLevel: 'error',
});
