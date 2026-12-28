import type { Api, HostEvent, HostToWebview, Method } from '../../src/shared/protocol';

declare function acquireVsCodeApi(): { postMessage(m: unknown): void; getState(): any; setState(s: unknown): void };
export const vscode = acquireVsCodeApi();

let nextId = 1;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
type Listener = (e: HostEvent) => void;
const listeners = new Set<Listener>();

window.addEventListener('message', (ev: MessageEvent<HostToWebview>) => {
  const m = ev.data;
  if (m.type === 'res') {
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    m.ok ? p.resolve(m.result) : p.reject(new Error(m.error));
  } else if (m.type === 'evt') for (const l of listeners) l(m);
});

export function call<M extends Method>(
  method: M,
  ...args: Api[M]['params'] extends void ? [] : [Api[M]['params']]
): Promise<Api[M]['result']> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    vscode.postMessage({ type: 'req', id, method, params: args[0] });
  });
}

export function onEvent(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
export const ready = () => vscode.postMessage({ type: 'ready' });
