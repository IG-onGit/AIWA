import * as vscode from 'vscode';
import { randomBytes } from 'crypto';
import type { HostEvent, Method, ReqMsg } from '../shared/protocol';
import { paramSchemas } from './rpcSchemas';
import { createHandlers } from './handlers';
import type { Services } from '../Services';

export const VIEW_TYPE = 'aiwa.panel';

export class AiwaPanel {
  static current: AiwaPanel | undefined;
  private disposables: vscode.Disposable[] = [];
  private ready = false;
  private queue: HostEvent[] = [];
  private handlers: ReturnType<typeof createHandlers> | undefined;

  static getSvc: () => Services | undefined = () => undefined;

  static show(ctx: vscode.ExtensionContext, route?: string, preserveFocus = false) {
    if (AiwaPanel.current) {
      AiwaPanel.current.panel.reveal(vscode.ViewColumn.One, preserveFocus);
      if (route) AiwaPanel.current.send({ type: 'evt', name: 'navigate', data: { route } });
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      VIEW_TYPE,
      'AIWA',
      { viewColumn: vscode.ViewColumn.One, preserveFocus },
      AiwaPanel.options(ctx),
    );
    AiwaPanel.current = new AiwaPanel(panel, ctx);
    if (route) AiwaPanel.current.send({ type: 'evt', name: 'navigate', data: { route } });
  }

  static options(ctx: vscode.ExtensionContext): vscode.WebviewPanelOptions & vscode.WebviewOptions {
    return {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(ctx.extensionUri, 'dist', 'webview')],
    };
  }

  static restore(ctx: vscode.ExtensionContext, panel: vscode.WebviewPanel) {
    AiwaPanel.current = new AiwaPanel(panel, ctx);
  }

  /** Re-bind services after the workspace folder changed. */
  static rebind() {
    AiwaPanel.current?.bind();
  }

  private constructor(
    private panel: vscode.WebviewPanel,
    private ctx: vscode.ExtensionContext,
  ) {
    panel.iconPath = vscode.Uri.joinPath(ctx.extensionUri, 'media', 'icon-tab.svg');
    panel.webview.options = AiwaPanel.options(ctx);
    panel.webview.html = this.html();
    panel.onDidDispose(() => this.dispose(), null, this.disposables);
    panel.webview.onDidReceiveMessage((m) => void this.onMessage(m), null, this.disposables);
    this.bind();
  }

  private svcSub?: vscode.Disposable;
  private bind() {
    this.svcSub?.dispose();
    const svc = AiwaPanel.getSvc();
    this.handlers = svc ? createHandlers(svc) : undefined;
    this.svcSub = svc?.onEvent((e) => this.send(e));
  }

  send(e: HostEvent) {
    if (!this.ready && e.name !== 'navigate') return;
    if (!this.ready) {
      this.queue.push(e);
      return;
    }
    void this.panel.webview.postMessage(e);
  }

  private async onMessage(m: unknown) {
    if (!m || typeof m !== 'object') return;
    const msg = m as { type?: string };
    if (msg.type === 'ready') {
      this.ready = true;
      for (const e of this.queue.splice(0)) void this.panel.webview.postMessage(e);
      return;
    }
    if (msg.type !== 'req') return;
    const req = m as ReqMsg;
    const reply = (r: object) => void this.panel.webview.postMessage({ type: 'res', id: req.id, ...r });
    try {
      const method = req.method as Method;
      if (method === 'state.get' && !this.handlers) {
        return reply({
          ok: true,
          result: {
            folder: null,
            dataFolder: null,
            dataFolderReady: false,
            trusted: vscode.workspace.isTrusted,
            platform: process.platform,
            cli: { found: false, supported: false, signedIn: false, capabilities: {} },
            settings: {},
            sandboxAvailable: false,
          },
        });
      }
      if (method === 'project.openFolder') {
        void vscode.commands.executeCommand('vscode.openFolder');
        return reply({ ok: true, result: undefined });
      }
      const h = this.handlers?.[method] as ((p: unknown) => unknown) | undefined;
      if (!h) throw new Error(this.handlers ? `Unknown method ${String(method)}` : 'Open a folder first.');
      const schema = paramSchemas[method];
      const params = schema ? schema.parse(req.params) : req.params;
      reply({ ok: true, result: await h(params) });
    } catch (e) {
      const err = e as { issues?: { path: (string | number)[]; message: string }[]; message?: string };
      reply({
        ok: false,
        error: err.issues
          ? 'Invalid request: ' + err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')
          : (err.message ?? String(e)),
      });
    }
  }

  private html(): string {
    const w = this.panel.webview;
    const nonce = randomBytes(16).toString('base64');
    const base = vscode.Uri.joinPath(this.ctx.extensionUri, 'dist', 'webview');
    const js = w.asWebviewUri(vscode.Uri.joinPath(base, 'index.js'));
    const css = w.asWebviewUri(vscode.Uri.joinPath(base, 'index.css'));
    const csp = [
      `default-src 'none'`,
      `script-src 'nonce-${nonce}'`,
      `style-src ${w.cspSource} 'unsafe-inline'`,
      `font-src ${w.cspSource}`,
      `img-src ${w.cspSource} data:`,
    ].join('; ');
    return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="${css}"><title>AIWA</title></head>
<body><div id="root"></div><script type="module" nonce="${nonce}" src="${js}"></script></body></html>`;
  }

  dispose() {
    AiwaPanel.current = undefined;
    this.svcSub?.dispose();
    this.disposables.forEach((d) => d.dispose());
  }
}
