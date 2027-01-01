import * as vscode from 'vscode';
import * as fs from 'fs/promises';
import * as path from 'path';
import { ClaudeRunner } from './claude/ClaudeRunner';
import { UNKNOWN_STATUS, detectCli, sandboxSupported } from './claude/Detect';
import type { CliStatus } from './claude/Detect';
import type { AgentResult, AgentRunner } from './claude/types';
import { ChatService } from './chat/ChatService';
import type { HostUi } from './chat/ChatService';
import { ProjectStore } from './store/ProjectStore';
import { AgentRepo } from './store/AgentRepo';
import { WorkflowRepo } from './store/WorkflowRepo';
import { ProfileRepo } from './store/ProfileRepo';
import { findLegacy, importLegacy, isDirectory, normalizeDataFolder, prepareDataFolder } from './store/dataFolder';
import type { AppState, HostEvent, SettingsDto } from './shared/protocol';
import { DEFAULT_MODEL } from './shared/models';

export function readSettings(): SettingsDto {
  const c = vscode.workspace.getConfiguration('aiwa');
  return {
    claudePath: c.get('claudePath', ''),
    autoOpenPanel: c.get('autoOpenPanel', true),
    maxConcurrency: c.get('maxConcurrency', 3),
    defaultModel: c.get('defaultModel', DEFAULT_MODEL),
    defaultEffort: c.get('defaultEffort', 'medium'),
    sandbox: c.get('sandbox', 'auto'),
    agentTimeoutMinutes: c.get('agentTimeoutMinutes', 30),
    loadUserClaudeConfig: c.get('loadUserClaudeConfig', false),
    maxAttachmentMB: c.get('maxAttachmentMB', 25),
  };
}

/** Machine-scoped setting: VS Code ignores workspace values, so a project cannot point AIWA at its own agents. */
export function readDataFolder(): string | undefined {
  try {
    return normalizeDataFolder(vscode.workspace.getConfiguration('aiwa').get('dataFolder', ''));
  } catch {
    return undefined; // empty, or a relative path typed by hand: ask again
  }
}

export class Logger {
  readonly channel = vscode.window.createOutputChannel('AIWA');
  log = (level: 'info' | 'warn' | 'error', msg: string) =>
    this.channel.appendLine(`[${new Date().toISOString()}] ${level.toUpperCase()} ${msg}`);
}

/** Delegates to a ClaudeRunner built from the latest CLI detection result. */
class DynamicRunner implements AgentRunner {
  constructor(
    private status: () => CliStatus,
    private log: Logger['log'],
  ) {}
  get capabilities() {
    return this.status().capabilities;
  }
  /** The CLI must be found and signed in; returns the failure to report otherwise. */
  private precheck(): { s: CliStatus; fail?: AgentResult } {
    const s = this.status();
    const bad = (message: string) => ({
      s,
      fail: { ok: false, exitCode: null, text: '', usage: {}, error: { kind: 'other' as const, message } },
    });
    if (!s.found || !s.path) return bad(s.error ?? 'Claude Code CLI not found.');
    if (!s.signedIn) return bad('Claude Code is not signed in. Run `claude` in a terminal and log in.');
    return { s };
  }
  async chat(...args: Parameters<NonNullable<AgentRunner['chat']>>): Promise<AgentResult> {
    const { s, fail } = this.precheck();
    if (fail) return fail;
    return new ClaudeRunner({ exe: s.path!, capabilities: s.capabilities, log: this.log }).chat(...args);
  }
  async run(...args: Parameters<AgentRunner['run']>): Promise<AgentResult> {
    const s = this.status();
    if (!s.found || !s.path)
      return { ok: false, exitCode: null, text: '', usage: {}, error: { kind: 'other', message: s.error ?? 'Claude Code CLI not found.' } };
    if (!s.signedIn)
      return {
        ok: false,
        exitCode: null,
        text: '',
        usage: {},
        error: { kind: 'other', message: 'Claude Code is not signed in. Run `claude` in a terminal and log in.' },
      };
    const c = s.capabilities;
    if (!c.settings || !c.dontAsk || !c.appendSystemPromptFile)
      return {
        ok: false,
        exitCode: null,
        text: '',
        usage: {},
        error: {
          kind: 'other',
          message: `This Claude Code version (${s.version ?? '?'}) lacks ${[
            !c.settings && '--settings',
            !c.dontAsk && '--permission-mode dontAsk',
            !c.appendSystemPromptFile && '--append-system-prompt-file',
          ]
            .filter(Boolean)
            .join(
              ' and ',
            )}. Without it AIWA cannot apply agent permissions or deliver agent instructions, so the run was refused. Run \`claude update\`.`,
        },
      };
    return new ClaudeRunner({ exe: s.path, capabilities: s.capabilities, log: this.log }).run(...args);
  }
}

export class Services {
  cli: CliStatus = { ...UNKNOWN_STATUS };
  readonly store: ProjectStore;
  readonly agents: AgentRepo;
  readonly workflows: WorkflowRepo;
  readonly profile: ProfileRepo;
  readonly chats: ChatService;
  private listeners = new Set<(e: HostEvent) => void>();

  constructor(
    readonly root: string,
    readonly logger: Logger,
    private ctx: vscode.ExtensionContext,
  ) {
    this.store = new ProjectStore(root, readDataFolder());
    let wfRef!: WorkflowRepo, agRef!: AgentRepo;
    this.agents = agRef = new AgentRepo(this.store, () => wfRef);
    this.workflows = wfRef = new WorkflowRepo(this.store, () => agRef);
    this.profile = new ProfileRepo(this.store, (p) => Promise.resolve(vscode.workspace.fs.delete(vscode.Uri.file(p), { useTrash: true })));
    const ui: HostUi = {
      trash: (p) => Promise.resolve(vscode.workspace.fs.delete(vscode.Uri.file(p), { recursive: true, useTrash: true })),
      pickFiles: async () => (await vscode.window.showOpenDialog({ canSelectMany: true, openLabel: 'Attach' }))?.map((u) => u.fsPath) ?? [],
      isTrusted: () => vscode.workspace.isTrusted,
      confirmRun: async (summary) => {
        const key = `aiwa.trust.${summary}`;
        if (ctx.workspaceState.get(key)) return true;
        const pick = await vscode.window.showWarningMessage(
          `AIWA: this workflow's agents request elevated permissions. ${summary}`,
          { modal: true },
          'Run',
          "Run and don't ask again",
        );
        if (pick === "Run and don't ask again") await ctx.workspaceState.update(key, true);
        return !!pick;
      },
    };
    this.chats = new ChatService({
      store: this.store,
      agents: this.agents,
      workflows: this.workflows,
      ui,
      log: logger.log,
      runner: new DynamicRunner(() => this.cli, logger.log),
      sandboxAvailable: sandboxSupported(),
      emit: (e) => this.emit(e),
      settings: () => {
        const s = readSettings();
        return {
          maxConcurrency: s.maxConcurrency,
          timeoutMinutes: s.agentTimeoutMinutes,
          sandbox: s.sandbox,
          loadUserConfig: s.loadUserClaudeConfig,
          maxAttachmentMB: s.maxAttachmentMB,
          defaultModel: s.defaultModel,
          defaultEffort: s.defaultEffort,
        };
      },
    });
  }

  onEvent(fn: (e: HostEvent) => void) {
    this.listeners.add(fn);
    return { dispose: () => this.listeners.delete(fn) };
  }
  emit(e: HostEvent) {
    for (const l of this.listeners) l(e);
  }

  async refreshCli(): Promise<CliStatus> {
    this.cli = await detectCli(readSettings().claudePath);
    this.logger.log(
      'info',
      `CLI: ${this.cli.found ? `${this.cli.path} v${this.cli.version}` : 'not found'}; signed in: ${this.cli.signedIn}`,
    );
    this.emit({ type: 'evt', name: 'cli', data: this.cli });
    return this.cli;
  }

  state(): AppState {
    return {
      folder: this.root,
      dataFolder: this.store.dataRoot ?? null,
      dataFolderReady: this.dataFolderReady(),
      trusted: vscode.workspace.isTrusted,
      platform: process.platform,
      cli: this.cli,
      settings: readSettings(),
      sandboxAvailable: sandboxSupported(),
    };
  }

  /* ───────── data folder ───────── */

  private wasReady?: boolean;

  /** Checked live, because the folder may sit on a drive that comes and goes. A change makes watchers and views catch up. */
  dataFolderReady(): boolean {
    const ready = !!this.store.dataRoot && isDirectory(this.store.dataRoot);
    const changed = this.wasReady !== undefined && this.wasReady !== ready;
    this.wasReady = ready;
    if (changed) setTimeout(() => this.emit({ type: 'evt', name: 'changed', data: { scope: 'settings' } }), 0);
    return ready;
  }

  /** Re-reads the setting and tells every view to reload. */
  applyDataFolder() {
    this.store.dataRoot = readDataFolder();
    for (const scope of ['settings', 'agents', 'workflows', 'profile'] as const)
      this.emit({ type: 'evt', name: 'changed', data: { scope } });
  }

  async browseDataFolder(current?: string): Promise<string | null> {
    const start = [current, this.store.dataRoot].find((p) => p && isDirectory(p));
    const pick = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: 'Use this folder',
      title: 'AIWA: folder for your agents, workflows and profile',
      defaultUri: start ? vscode.Uri.file(start) : undefined,
    });
    return pick?.[0]?.fsPath ?? null;
  }

  /* ───────── profile pickers ───────── */

  async pickPhoto(): Promise<string | undefined> {
    const pick = await vscode.window.showOpenDialog({
      openLabel: 'Use this image',
      title: 'AIWA: profile photo',
      filters: { Images: ['jpg', 'jpeg', 'png', 'webp', 'gif'] },
    });
    return pick?.[0]?.fsPath;
  }

  async pickProfileFiles(): Promise<string[]> {
    const pick = await vscode.window.showOpenDialog({ canSelectMany: true, openLabel: 'Upload', title: 'AIWA: files for your profile' });
    return pick?.map((u) => u.fsPath) ?? [];
  }

  async browseProjectFolder(current?: string): Promise<string | null> {
    const pick = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      openLabel: 'Use this folder',
      title: 'AIWA: project folder',
      defaultUri: current && path.isAbsolute(current) && isDirectory(current) ? vscode.Uri.file(current) : undefined,
    });
    return pick?.[0]?.fsPath ?? null;
  }

  async setDataFolder(input: string): Promise<AppState> {
    const dir = await prepareDataFolder(input);
    await vscode.workspace.getConfiguration('aiwa').update('dataFolder', dir, vscode.ConfigurationTarget.Global);
    await fs.mkdir(this.store.sessionsDir, { recursive: true });
    this.applyDataFolder();
    this.logger.log('info', `Data folder: ${dir}`);
    void this.offerSetupHelp();
    return this.state();
  }

  /** One-time offers, one after the other so the notifications do not pile up. */
  async offerSetupHelp() {
    try {
      await this.offerLegacyImport();
      await this.offerGitignore();
    } catch (e) {
      this.logger.log('error', `Setup: ${(e as Error).message}`);
      void vscode.window.showErrorMessage(`AIWA: ${(e as Error).message}`);
    }
  }

  /** Offers to copy agents/, workflows/ and sessions/ that an older AIWA version kept in the project root. */
  async offerLegacyImport() {
    const flag = 'aiwa.legacyImportAsked';
    if (!this.dataFolderReady() || this.ctx.workspaceState.get(flag)) return;
    const legacy = await findLegacy(this.store);
    const parts = [
      [legacy.agents.length, 'agent(s)'],
      [legacy.workflows.length, 'workflow(s)'],
      [legacy.chats.length, 'chat(s)'],
    ].filter(([n]) => n);
    if (!parts.length) return;
    const pick = await vscode.window.showInformationMessage(
      `AIWA found ${parts.map((p) => p.join(' ')).join(', ')} in this project from the old folder layout. Copy agents and workflows to your data folder and chats to .aiwa/? The originals are kept.`,
      'Copy',
      "Don't copy",
    );
    if (!pick) return; // dismissed: ask again next time
    if (pick === 'Copy') {
      const { copied, skipped } = await importLegacy(this.store, legacy);
      await this.chats.markInterrupted();
      for (const scope of ['agents', 'workflows', 'chats'] as const) this.emit({ type: 'evt', name: 'changed', data: { scope } });
      if (skipped.length) this.logger.log('warn', `Import skipped files that already exist: ${skipped.join(', ')}`);
      void vscode.window.showInformationMessage(
        `AIWA: copied ${copied} item(s).` + (skipped.length ? ` Skipped ${skipped.length} that already exist: ${skipped.join(', ')}.` : ''),
      );
    }
    await this.ctx.workspaceState.update(flag, true);
  }

  /** Quick pick of bundled examples → installs the chosen one without overwriting existing files. */
  async addExample(): Promise<string | null> {
    const { EXAMPLES, installExample } = await import('./store/examples');
    const pick = await vscode.window.showQuickPick(
      EXAMPLES.map((e) => ({ label: e.title, description: `${Object.keys(e.agents).length} agents`, detail: e.description, ex: e })),
      { title: 'AIWA: Add example', placeHolder: 'Choose an example to add to this project', matchOnDetail: true },
    );
    if (!pick) return null;
    const created = await installExample(this.store, pick.ex);
    this.emit({ type: 'evt', name: 'changed', data: { scope: 'agents' } });
    this.emit({ type: 'evt', name: 'changed', data: { scope: 'workflows' } });
    void vscode.window.showInformationMessage(
      created.length ? `AIWA: added "${pick.ex.title}" (${created.length} files).` : `AIWA: "${pick.ex.title}" is already in this project.`,
    );
    return pick.ex.title;
  }

  async offerGitignore() {
    const flag = 'aiwa.gitignoreAsked.dotAiwa';
    if (this.ctx.workspaceState.get(flag)) return;
    const file = path.join(this.root, '.gitignore');
    const text = await fs.readFile(file, 'utf8').catch(() => '');
    if (/^\/?\.aiwa\/?\r?$/m.test(text)) return;
    if (
      !(await fs.stat(path.join(this.root, '.git')).then(
        () => true,
        () => false,
      ))
    )
      return;
    await this.ctx.workspaceState.update(flag, true);
    const pick = await vscode.window.showInformationMessage(
      "AIWA stores this project's chats and run outputs in .aiwa/. Add it to .gitignore?",
      'Add',
      'No',
    );
    if (pick === 'Add') await fs.writeFile(file, text + (text && !text.endsWith('\n') ? '\n' : '') + '.aiwa/\n', 'utf8');
  }

  diagnostics(): string {
    const s = this.cli;
    return [
      `AIWA diagnostics`,
      `Platform: ${process.platform} ${process.arch}`,
      `Node: ${process.version}`,
      `VS Code: ${vscode.version}`,
      `Workspace trusted: ${vscode.workspace.isTrusted}`,
      `Data folder: ${this.store.dataRoot ?? '(not set)'}${this.store.dataRoot && !this.dataFolderReady() ? ' (not available)' : ''}`,
      `Claude path: ${s.path ?? '(not found)'}`,
      `Claude version: ${s.version ?? '?'}`,
      `Signed in: ${s.signedIn}${s.authMethod ? ` (${s.authMethod})` : ''}`,
      `Sandbox supported: ${sandboxSupported()}`,
      `Capabilities: ${Object.entries(s.capabilities)
        .map(([k, v]) => `${k}=${v}`)
        .join(', ')}`,
      s.error ? `Problem: ${s.error}` : '',
    ]
      .filter(Boolean)
      .join('\n');
  }
}
