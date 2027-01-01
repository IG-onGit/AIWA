import * as fs from 'fs/promises';
import * as fssync from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parseAgent, sectionProblems } from '../schema/agent';
import { ChatSchema } from '../schema/chat';
import { WorkflowSchema } from '../schema/workflow';
import type { RunState } from '../schema/run';
import { ProjectStore, exists, readText, writeAtomic } from './ProjectStore';

/** Turns what the user typed or pasted into an absolute path; throws a readable error otherwise. */
export function normalizeDataFolder(input: string, home = os.homedir()): string {
  let p = input.trim().replace(/^(["'])(.*)\1$/, '$2');
  if (!p) throw new Error('Choose a data folder.');
  if (/^~(?=$|[\\/])/.test(p)) p = path.join(home, p.slice(1));
  if (!path.isAbsolute(p) || (process.platform === 'win32' && /^[\\/](?![\\/])/.test(p)))
    throw new Error('Enter the full path of the data folder, for example ' + path.join(home, 'AIWA') + '.');
  return path.resolve(p);
}

export const isDirectory = (p: string) => {
  try {
    return fssync.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** Validates the chosen folder, creates it with `agents/`, `workflows/` and `profile/` when needed, and checks it is writable. */
export async function prepareDataFolder(input: string): Promise<string> {
  const dir = normalizeDataFolder(input);
  if (exists(dir) && !isDirectory(dir)) throw new Error(`Not a folder: ${dir}`);
  try {
    for (const sub of ['agents', 'workflows', 'profile']) await fs.mkdir(path.join(dir, sub), { recursive: true });
    const probe = path.join(dir, `.aiwa-write-test-${process.pid}`);
    await fs.writeFile(probe, '');
    await fs.rm(probe, { force: true });
  } catch (e) {
    throw new Error(`Cannot write to ${dir}: ${(e as Error).message}`, { cause: e });
  }
  return dir;
}

/* ───────── files from the old layout (agents/, workflows/ and sessions/ in the project root) ───────── */

export interface LegacyFiles {
  /** File names in `<project>/agents`, only those that really are AIWA agents. */
  agents: string[];
  workflows: string[];
  /** Chat folder names in `<project>/sessions`. */
  chats: string[];
}

const readdir = (d: string) => fs.readdir(d).catch(() => [] as string[]);
const samePath = (a: string, b: string) => path.relative(a, b) === '';

async function filterAsync(items: string[], ok: (x: string) => Promise<boolean>): Promise<string[]> {
  const keep = await Promise.all(items.map((x) => ok(x).catch(() => false)));
  return items.filter((_, i) => keep[i]);
}

/** Other tools use folders with these names too, so every file is parsed before it counts as AIWA's. */
export async function findLegacy(store: ProjectStore): Promise<LegacyFiles> {
  const at = (...p: string[]) => path.join(store.root, ...p);
  // Names that could not be copied safely throw in agentFile/workflowFile/sessionDir and are left out.
  const shared = !store.dataRoot || samePath(store.dataRoot, store.root);
  const agents = shared ? [] : (await readdir(at('agents'))).filter((f) => f.endsWith('.md'));
  const workflows = shared ? [] : (await readdir(at('workflows'))).filter((f) => f.endsWith('.json'));
  return {
    agents: await filterAsync(agents, async (f) => {
      store.agentFile(f.slice(0, -3));
      const a = parseAgent(f.slice(0, -3), await readText(at('agents', f))).agent;
      return !!a && !sectionProblems(a.body).length;
    }),
    workflows: await filterAsync(
      workflows,
      async (f) => !!store.workflowFile(f.slice(0, -5)) && WorkflowSchema.safeParse(JSON.parse(await readText(at('workflows', f)))).success,
    ),
    chats: await filterAsync(
      await readdir(at('sessions')),
      async (f) => !!store.sessionDir(f) && ChatSchema.safeParse(JSON.parse(await readText(at('sessions', f, 'chat.json')))).success,
    ),
  };
}

/** Copies old-layout files to their new places. Never overwrites and never touches the originals. */
export async function importLegacy(store: ProjectStore, legacy: LegacyFiles): Promise<{ copied: number; skipped: string[] }> {
  let copied = 0;
  const skipped: string[] = [];
  const copy = async (from: string, to: string, label: string) => {
    if (exists(to)) {
      skipped.push(label);
      return false;
    }
    await fs.mkdir(path.dirname(to), { recursive: true });
    await fs.cp(from, to, { recursive: true, errorOnExist: true, force: false });
    copied++;
    return true;
  };
  for (const f of legacy.agents) await copy(path.join(store.root, 'agents', f), path.join(store.agentsDir, f), `agents/${f}`);
  for (const f of legacy.workflows) await copy(path.join(store.root, 'workflows', f), path.join(store.workflowsDir, f), `workflows/${f}`);
  for (const f of legacy.chats) {
    const to = store.sessionDir(f);
    if (await copy(path.join(store.root, 'sessions', f), to, `sessions/${f}`)) await forgetClaudeSessions(to);
  }
  return { copied, skipped };
}

/** Claude Code finds a session by its working folder, so a copied chat cannot resume the old ones and must start fresh. */
async function forgetClaudeSessions(sessionDir: string) {
  const chatFile = path.join(sessionDir, 'chat.json');
  const chat = ChatSchema.parse(JSON.parse(await readText(chatFile)));
  await writeAtomic(
    chatFile,
    JSON.stringify({ ...chat, freeChat: { ...chat.freeChat, claudeSessionId: null, syncedMessageId: null } }, null, 2) + '\n',
  );
  for (const id of chat.runs) {
    const file = path.join(sessionDir, 'runs', id, 'run.json');
    try {
      const run = JSON.parse(await readText(file)) as RunState;
      for (const n of Object.values(run.nodes)) delete n.claudeSessionId;
      await writeAtomic(file, JSON.stringify(run, null, 2));
    } catch {
      /* missing or unreadable run: shown as "not loaded" just like before */
    }
  }
}
