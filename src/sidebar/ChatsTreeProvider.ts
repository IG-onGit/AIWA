import * as vscode from 'vscode';
import type { ChatSummary } from '../shared/protocol';
import type { Services } from '../Services';

const ICON: Record<ChatSummary['status'], vscode.ThemeIcon> = {
  idle: new vscode.ThemeIcon('comment'),
  running: new vscode.ThemeIcon('sync~spin'),
  waiting: new vscode.ThemeIcon('debug-pause', new vscode.ThemeColor('charts.yellow')),
  done: new vscode.ThemeIcon('check', new vscode.ThemeColor('charts.green')),
  failed: new vscode.ThemeIcon('error', new vscode.ThemeColor('charts.red')),
};

export function relativeTime(ms: number): string {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

export class ChatItem extends vscode.TreeItem {
  constructor(readonly chat: ChatSummary) {
    super(chat.title, vscode.TreeItemCollapsibleState.None);
    this.id = chat.id;
    this.description = relativeTime(chat.updatedAt);
    this.iconPath = ICON[chat.status];
    this.contextValue = 'chat';
    this.tooltip = `${chat.title}\n${chat.status}`;
    this.command = { command: 'aiwa.openChat', title: 'Open chat', arguments: [chat.id] };
  }
}

export class ChatsTreeProvider implements vscode.TreeDataProvider<ChatItem> {
  private emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;
  constructor(private svc: () => Services | undefined) {}
  refresh() {
    this.emitter.fire();
  }
  getTreeItem(e: ChatItem) {
    return e;
  }
  async getChildren(): Promise<ChatItem[]> {
    const s = this.svc();
    if (!s) return [];
    return (await s.chats.list()).map((c) => new ChatItem(c));
  }
}
