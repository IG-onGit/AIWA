// A small in-memory stand-in for the `vscode` module, so extension-host code can be tested without starting VS Code.
// vitest.config.ts maps `vscode` to this file. It covers only the APIs AIWA uses.
import { readFileSync } from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';

type Listener<T> = (e: T) => unknown;
export class Disposable {
  constructor(private fn: () => void = () => undefined) {}
  dispose() {
    this.fn();
  }
}
export class EventEmitter<T> {
  private listeners = new Set<Listener<T>>();
  event = (fn: Listener<T>) => {
    this.listeners.add(fn);
    return new Disposable(() => this.listeners.delete(fn));
  };
  fire(e: T) {
    [...this.listeners].forEach((l) => l(e));
  }
}
export const Uri = {
  file: (fsPath: string) => ({ fsPath, toString: () => fsPath }),
  joinPath: (u: { fsPath: string }, ...p: string[]) => Uri.file(path.join(u.fsPath, ...p)),
};
export class RelativePattern {
  constructor(
    public base: any,
    public pattern: string,
  ) {}
}
export class ThemeColor {
  constructor(public id: string) {}
}
export class ThemeIcon {
  constructor(
    public id: string,
    public color?: ThemeColor,
  ) {}
}
export class TreeItem {
  constructor(public label: string) {}
}
export const TreeItemCollapsibleState = { None: 0 };
export const ViewColumn = { One: 1 };
export const ConfigurationTarget = { Global: 1, Workspace: 2 };
export const version = 'fake';

const declared = JSON.parse(readFileSync('package.json', 'utf8')).contributes.configuration.properties as Record<
  string,
  { scope?: string }
>;
const userOnly = (key: string) => declared[key]?.scope === 'machine';

/** What a test can inspect and control. */
export const fake = {
  /** User settings. */
  settings: {} as Record<string, any>,
  /** The project's .vscode/settings.json; like VS Code, machine-scoped keys in it are ignored. */
  projectSettings: {} as Record<string, any>,
  commands: new Map<string, (...a: any[]) => any>(),
  messages: [] as string[],
  /** Answers a notification by its text; undefined = dismissed. */
  answer: (_text: string, _items: string[]): string | undefined => undefined,
  openDialog: undefined as string | string[] | undefined,
  watchers: [] as { dir: string; pattern: string; disposed: boolean; fire: () => void }[],
  panels: [] as { request: (method: string, params?: unknown) => Promise<any>; events: any[] }[],
  configChanged: new EventEmitter<{ affectsConfiguration: (k: string) => boolean }>(),
  trustGranted: new EventEmitter<void>(),
  reset(folder?: string) {
    fake.settings = {};
    fake.projectSettings = {};
    fake.commands.clear();
    fake.messages = [];
    fake.answer = () => undefined;
    fake.openDialog = undefined;
    fake.watchers = [];
    fake.panels = [];
    fake.configChanged = new EventEmitter();
    fake.trustGranted = new EventEmitter();
    workspace.workspaceFolders = folder ? [{ uri: Uri.file(folder) }] : undefined;
    workspace.isTrusted = true;
  },
  context() {
    const state = new Map<string, unknown>();
    return {
      subscriptions: [] as { dispose(): void }[],
      extensionUri: Uri.file(path.resolve('.')),
      workspaceState: { get: (k: string) => state.get(k), update: async (k: string, v: unknown) => void state.set(k, v) },
    } as any;
  },
};

const message = async (text: string, ...items: any[]) => {
  fake.messages.push(text);
  return fake.answer(
    text,
    items.filter((i) => typeof i === 'string'),
  );
};
function createWebviewPanel() {
  const received = new EventEmitter<any>();
  const disposed = new EventEmitter<void>();
  const waiting = new Map<number, (m: any) => void>();
  const events: any[] = [];
  let id = 0;
  received.event(() => undefined);
  fake.panels.push({
    events,
    request: (method, params) =>
      new Promise((resolve) => {
        waiting.set(++id, resolve);
        received.fire({ type: 'ready' });
        received.fire({ type: 'req', id, method, params });
      }),
  });
  return {
    webview: {
      cspSource: 'fake:',
      asWebviewUri: (u: unknown) => u,
      onDidReceiveMessage: received.event,
      postMessage: async (m: any) => (m.type === 'res' ? waiting.get(m.id)?.(m) : events.push(m)),
    },
    onDidDispose: disposed.event,
    reveal: () => undefined,
    dispose: () => disposed.fire(),
  };
}
export const window = {
  createOutputChannel: () => ({ appendLine: () => undefined, show: () => undefined, dispose: () => undefined }),
  createTreeView: () => ({ onDidChangeVisibility: new EventEmitter().event, dispose: () => undefined }),
  registerWebviewPanelSerializer: () => new Disposable(),
  createWebviewPanel,
  showInformationMessage: message,
  showWarningMessage: message,
  showErrorMessage: message,
  showOpenDialog: async () => (fake.openDialog ? [fake.openDialog].flat().map((f) => Uri.file(f)) : undefined),
};
export const commands = {
  registerCommand: (id: string, fn: (...a: any[]) => any) => {
    fake.commands.set(id, fn);
    return new Disposable(() => fake.commands.delete(id));
  },
  executeCommand: async (id: string, ...args: any[]) => fake.commands.get(id)?.(...args),
};
export const workspace = {
  workspaceFolders: undefined as { uri: { fsPath: string } }[] | undefined,
  isTrusted: true,
  fs: { delete: (u: { fsPath: string }) => fsp.rm(u.fsPath, { recursive: true }) },
  getConfiguration: (section: string) => ({
    get: (k: string, dflt?: unknown) => {
      const key = `${section}.${k}`;
      return (userOnly(key) ? undefined : fake.projectSettings[key]) ?? fake.settings[key] ?? dflt;
    },
    update: async (k: string, value: unknown, target: number) => {
      const key = `${section}.${k}`;
      if (userOnly(key) && target !== ConfigurationTarget.Global) throw new Error('machine-scoped setting');
      (target === ConfigurationTarget.Global ? fake.settings : fake.projectSettings)[key] = value;
      fake.configChanged.fire({ affectsConfiguration: (x) => x === key });
    },
  }),
  onDidChangeWorkspaceFolders: new EventEmitter().event,
  onDidGrantWorkspaceTrust: (fn: Listener<void>) => fake.trustGranted.event(fn),
  onDidChangeConfiguration: (fn: Listener<any>) => fake.configChanged.event(fn),
  createFileSystemWatcher: (p: RelativePattern) => {
    const changed = new EventEmitter<void>();
    const w = { dir: (p.base.uri ?? p.base).fsPath, pattern: p.pattern, disposed: false, fire: () => changed.fire() };
    fake.watchers.push(w);
    return {
      onDidChange: changed.event,
      onDidCreate: () => new Disposable(),
      onDidDelete: () => new Disposable(),
      dispose: () => (w.disposed = true),
    };
  },
};
