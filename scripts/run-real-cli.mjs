import { build } from 'esbuild';
import { spawnSync } from 'child_process';
await build({
  entryPoints: ['test/real-cli/run.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: 'out/real-cli.cjs',
  logLevel: 'error',
  external: ['vscode'],
});
process.exit(spawnSync(process.execPath, ['out/real-cli.cjs'], { stdio: 'inherit' }).status ?? 1);
