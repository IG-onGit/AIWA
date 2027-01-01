import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { Logger, Services } from './Services';
import { AiwaPanel, VIEW_TYPE } from './panel/AiwaPanel';
import { ChatItem, ChatsTreeProvider } from './sidebar/ChatsTreeProvider';
import { createSampleProject } from './store/sample';

let services: Services | undefined;

export async function activate(ctx: vscode.ExtensionContext) {
  const logger = new Logger();
  ctx.subscriptions.push(logger.channel);
  const tree = new ChatsTreeProvider(() => services);
  let watchers: vscode.Disposable[] = [];

  const rebuild = async () => {
    watchers.forEach((w) => w.dispose());
    watchers = [];
    const folder = vscode.workspace.workspaceFolders?.[0];
    services = folder ? new Services(folder.uri.fsPath, logger, ctx) : undefined;
    AiwaPanel.rebind();
    tree.refresh();
    if (!services) return;
    const svc = services;
    // Debounced file watching: agents, workflows, profile, and chat metadata only (not whole runs).
    const timers = new Map<string, NodeJS.Timeout>();
    type Scope = 'agents' | 'workflows' | 'profile' | 'chats';
    const fire = (scope: Scope) => {
      clearTimeout(timers.get(scope));
      timers.set(
        scope,
        setTimeout(() => {
          svc.emit({ type: 'evt', name: 'changed', data: { scope } });
          if (scope === 'chats') tree.refresh();
        }, 250),
      );
    };
    const watch = (scope: Scope, base: vscode.WorkspaceFolder | vscode.Uri, glob: string) => {
      const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(base, glob));
      w.onDidChange(() => fire(scope));
      w.onDidCreate(() => fire(scope));
      w.onDidDelete(() => fire(scope));
      return w;
    };
    watchers.push(watch('chats', folder!, '.aiwa/sessions/*/chat.json'));
    // The data folder is usually outside the workspace. Watching each subfolder with a flat glob keeps that non-recursive.
    let dataWatchers: vscode.Disposable[] = [];
    const watchData = () => {
      dataWatchers.forEach((w) => w.dispose());
      dataWatchers = [];
      if (!svc.dataFolderReady()) return;
      for (const [scope, dir, glob] of [
        ['agents', svc.store.agentsDir, '*.md'],
        ['workflows', svc.store.workflowsDir, '*.json'],
        ['profile', svc.store.profileDir, '*'],
      ] as const) {
        try {
          fs.mkdirSync(dir, { recursive: true });
        } catch (e) {
          logger.log('warn', `Cannot create ${dir}: ${(e as Error).message}`);
        }
        dataWatchers.push(watch(scope, vscode.Uri.file(dir), glob));
      }
    };
    watchData();
    const sub = svc.onEvent((e) => {
      if (e.type !== 'evt' || e.name !== 'changed') return;
      if (e.data.scope === 'chats') tree.refresh();
      if (e.data.scope === 'settings') watchData();
    });
    watchers.push(sub, { dispose: () => dataWatchers.forEach((w) => w.dispose()) });
    await svc.chats.markInterrupted().catch((e) => logger.log('error', `markInterrupted: ${e}`));
    void svc.refreshCli();
    void svc.offerLegacyImport().catch((e) => logger.log('error', `Import: ${e}`));
    tree.refresh();
  };
  /** Commands that need agents or workflows open the setup screen instead while there is no data folder. */
  const needsSetup = () => {
    if (services?.dataFolderReady()) return false;
    open();
    return true;
  };
  AiwaPanel.getSvc = () => services;

  const open = (route?: string, preserveFocus = false) => AiwaPanel.show(ctx, route, preserveFocus);
  const chatIdOf = (item?: ChatItem | string) => (typeof item === 'string' ? item : item?.chat.id);

  const view = vscode.window.createTreeView('aiwa.chats', { treeDataProvider: tree });
  ctx.subscriptions.push(
    view,
    view.onDidChangeVisibility((e) => {
      if (e.visible && vscode.workspace.getConfiguration('aiwa').get('autoOpenPanel', true)) open(undefined, true);
    }),
    vscode.window.registerWebviewPanelSerializer(VIEW_TYPE, {
      async deserializeWebviewPanel(panel) {
        AiwaPanel.restore(ctx, panel);
      },
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => void rebuild()),
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      for (const scope of ['settings', 'chats'] as const) services?.emit({ type: 'evt', name: 'changed', data: { scope } });
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('aiwa.claudePath')) void services?.refreshCli();
      if (e.affectsConfiguration('aiwa.dataFolder')) services?.applyDataFolder();
    }),
    vscode.commands.registerCommand('aiwa.open', () => open()),
    vscode.commands.registerCommand('aiwa.refresh', () => {
      tree.refresh();
      void services?.refreshCli();
    }),
    vscode.commands.registerCommand('aiwa.openChat', (id: string) => open(`/chat/${id}`)),
    vscode.commands.registerCommand('aiwa.newChat', async () => {
      if (needsSetup() || !services) return;
      const { chats } = services;
      const id = await chats.create();
      void services.offerGitignore();
      tree.refresh();
      open(`/chat/${id}`);
    }),
    vscode.commands.registerCommand('aiwa.renameChat', async (item?: ChatItem) => {
      const id = chatIdOf(item);
      if (!id || !services) return;
      const title = await vscode.window.showInputBox({ prompt: 'Chat title', value: item instanceof ChatItem ? item.chat.title : '' });
      if (title) {
        await services.chats.rename(id, title);
        tree.refresh();
      }
    }),
    vscode.commands.registerCommand('aiwa.deleteChat', async (item?: ChatItem) => {
      const id = chatIdOf(item);
      if (!id || !services) return;
      const detail = await services.chats.get(id);
      const ok = await vscode.window.showWarningMessage(
        `Delete chat "${detail.chat.title}"? It has ${detail.runs.length} run(s) and ${detail.attachments.length} attachment(s). The folder is moved to the trash.`,
        { modal: true },
        'Delete',
      );
      if (ok !== 'Delete') return;
      try {
        await services.chats.remove(id);
        tree.refresh();
      } catch (e) {
        void vscode.window.showErrorMessage(`AIWA: ${(e as Error).message}`);
      }
    }),
    vscode.commands.registerCommand('aiwa.revealChat', (item?: ChatItem) => {
      const id = chatIdOf(item);
      if (id && services) void vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(services.store.sessionDir(id)));
    }),
    vscode.commands.registerCommand('aiwa.diagnostics', async () => {
      if (services) await services.refreshCli();
      logger.channel.appendLine(services?.diagnostics() ?? 'No folder open.');
      logger.channel.show(true);
    }),
    vscode.commands.registerCommand('aiwa.addExample', async () => {
      if (!services) {
        void vscode.window.showInformationMessage('AIWA: open a folder first.');
        return;
      }
      if (needsSetup()) return;
      await services.addExample();
    }),
    vscode.commands.registerCommand('aiwa.createSample', async () => {
      if (!services) {
        void vscode.window.showInformationMessage('AIWA: open a folder first.');
        return;
      }
      if (needsSetup()) return;
      const created = await createSampleProject(services.store);
      services.emit({ type: 'evt', name: 'changed', data: { scope: 'agents' } });
      services.emit({ type: 'evt', name: 'changed', data: { scope: 'workflows' } });
      void vscode.window.showInformationMessage(
        created.length ? `AIWA: created ${created.map((c) => path.basename(c)).join(', ')}` : 'AIWA: sample files already exist.',
      );
    }),
  );
  await rebuild();
}

export function deactivate() {
  // Runs in progress are marked `interrupted` on next start; child processes die with the extension host.
}
