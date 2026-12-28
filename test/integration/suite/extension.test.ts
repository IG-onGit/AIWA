import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

const mode = process.env.AIWA_IT_MODE;
const root = () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 10000) {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await sleep(100);
  assert.ok(cond(), 'condition not met in time');
}
const webviewTabs = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => t.input instanceof vscode.TabInputWebview);

describe(`AIWA (${mode})`, () => {
  before(async () => {
    const ext = vscode.extensions.all.find((e) => e.packageJSON?.name === 'aiwa');
    assert.ok(ext, 'extension is installed in the test host');
    await ext.activate();
  });

  it('registers all commands', async () => {
    const cmds = await vscode.commands.getCommands(true);
    for (const c of [
      'aiwa.open',
      'aiwa.newChat',
      'aiwa.refresh',
      'aiwa.diagnostics',
      'aiwa.createSample',
      'aiwa.addExample',
      'aiwa.renameChat',
      'aiwa.deleteChat',
    ]) {
      assert.ok(cmds.includes(c), `${c} is registered`);
    }
  });

  it('opens the full AIWA page in the editor area', async () => {
    await vscode.commands.executeCommand('aiwa.open');
    await until(() => webviewTabs().length > 0);
    assert.ok(webviewTabs().some((t) => (t.input as vscode.TabInputWebview).viewType.includes('aiwa.panel')));
  });

  it('diagnostics does not throw', async () => {
    await vscode.commands.executeCommand('aiwa.diagnostics');
  });

  if (mode === 'folder') {
    const data = process.env.AIWA_IT_DATA!;
    const sessions = () => path.join(root()!, '.aiwa', 'sessions');

    it('creates nothing before a data folder is chosen', async () => {
      await vscode.commands.executeCommand('aiwa.newChat');
      await vscode.commands.executeCommand('aiwa.createSample');
      assert.deepStrictEqual(fs.readdirSync(root()!), []);
    });

    it('ignores a data folder set by the project itself', () => {
      const info = vscode.workspace.getConfiguration('aiwa').inspect('dataFolder');
      assert.ok(info, 'setting is contributed');
      return assert.rejects(async () =>
        vscode.workspace.getConfiguration('aiwa').update('dataFolder', data, vscode.ConfigurationTarget.Workspace),
      );
    });

    it('does not create a configured folder that is missing, and recovers when it appears', async () => {
      await vscode.workspace.getConfiguration('aiwa').update('dataFolder', data, vscode.ConfigurationTarget.Global);
      await vscode.commands.executeCommand('aiwa.createSample');
      assert.ok(!fs.existsSync(data), 'a missing folder may be an unplugged drive');
      fs.mkdirSync(data);
      await vscode.commands.executeCommand('aiwa.refresh');
    });

    it('the sample command writes agents and a workflow to the data folder only', async () => {
      await vscode.commands.executeCommand('aiwa.createSample');
      await until(() => fs.existsSync(path.join(data, 'workflows', 'blog-pipeline.json')));
      assert.ok(fs.readdirSync(path.join(data, 'agents')).length >= 4);
      for (const d of ['agents', 'workflows', 'sessions'])
        assert.ok(!fs.existsSync(path.join(root()!, d)), `${d}/ must not be in the project`);
    });

    it('"New Chat" creates a chat folder with chat.json and messages.jsonl', async () => {
      await vscode.commands.executeCommand('aiwa.newChat');
      await until(() => fs.existsSync(sessions()) && fs.readdirSync(sessions()).length > 0);
      const dir = path.join(sessions(), fs.readdirSync(sessions())[0]);
      const chat = JSON.parse(fs.readFileSync(path.join(dir, 'chat.json'), 'utf8'));
      assert.strictEqual(chat.title, 'New chat');
      assert.ok(fs.existsSync(path.join(dir, 'messages.jsonl')));
      assert.ok(fs.existsSync(path.join(dir, 'attachments')));
    });
  } else {
    it('has no workspace folder', () => assert.strictEqual(root(), undefined));

    it('commands that need a folder degrade gracefully', async () => {
      await vscode.commands.executeCommand('aiwa.newChat');
      await vscode.commands.executeCommand('aiwa.createSample');
      await vscode.commands.executeCommand('aiwa.addExample');
    });
  }
});
