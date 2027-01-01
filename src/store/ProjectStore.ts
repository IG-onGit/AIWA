import * as fs from 'fs/promises';
import * as fssync from 'fs';
import * as path from 'path';

export async function writeAtomic(file: string, content: string) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, content.replace(/\r\n/g, '\n'), 'utf8');
  await fs.rename(tmp, file);
}

export const readText = async (f: string) => (await fs.readFile(f, 'utf8')).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
export const exists = (p: string) => fssync.existsSync(p);

/** Throws when `target` is outside `root` (path traversal guard for webview-supplied paths). */
export function assertInside(root: string, target: string): string {
  const abs = path.resolve(root, target);
  const rel = path.relative(root, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`Path escapes the workspace: ${target}`);
  return abs;
}

/** Safe id used as a file name: letters, digits, dash, underscore, dot (no separators). */
export function assertSafeId(id: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) throw new Error(`Invalid id: ${id}`);
  return id;
}

export async function uniqueId(dir: string, base: string, ext: string): Promise<string> {
  let id = base,
    n = 2;
  while (exists(path.join(dir, id + ext))) id = `${base}-${n++}`;
  return id;
}

/**
 * Where everything lives:
 * - agents, workflows and the profile are global, in the user's data folder (`dataRoot`);
 * - chats and runs belong to the open project, in `<root>/.aiwa/sessions`.
 */
export class ProjectStore {
  constructor(
    public readonly root: string,
    /** Undefined until the user has chosen a data folder. */
    public dataRoot?: string,
  ) {}
  private get data() {
    if (!this.dataRoot) throw new Error('Choose a data folder for agents and workflows first.');
    return this.dataRoot;
  }
  get agentsDir() {
    return path.join(this.data, 'agents');
  }
  get workflowsDir() {
    return path.join(this.data, 'workflows');
  }
  get profileDir() {
    return path.join(this.data, 'profile');
  }
  get sessionsDir() {
    return path.join(this.root, '.aiwa', 'sessions');
  }
  agentFile(id: string) {
    return path.join(this.agentsDir, assertSafeId(id) + '.md');
  }
  workflowFile(id: string) {
    return path.join(this.workflowsDir, assertSafeId(id) + '.json');
  }
  sessionDir(id: string) {
    return path.join(this.sessionsDir, assertSafeId(id));
  }
}
