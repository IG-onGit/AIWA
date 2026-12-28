import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runTests } from '@vscode/test-electron';

async function run(mode: 'folder' | 'no-folder') {
  const extensionDevelopmentPath = path.resolve(__dirname, '../..');
  const extensionTestsPath = path.resolve(__dirname, 'suite/index');
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwa-it-'));
  const data = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aiwa-data-')), 'global');
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwa-ud-'));
  await runTests({
    extensionDevelopmentPath,
    extensionTestsPath,
    launchArgs: [
      ...(mode === 'folder' ? [workspace] : []),
      '--disable-extensions',
      '--disable-workspace-trust',
      `--user-data-dir=${userData}`,
    ],
    extensionTestsEnv: { AIWA_IT_MODE: mode, AIWA_IT_DATA: data },
  });
}

(async () => {
  try {
    await run('folder'); // normal project (starts empty: lazy folder creation)
    await run('no-folder'); // no workspace folder open at all
  } catch (e) {
    console.error('Integration tests failed:', e);
    process.exit(1);
  }
})();
