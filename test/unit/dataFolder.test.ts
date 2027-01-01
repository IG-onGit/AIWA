import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ProjectStore } from '../../src/store/ProjectStore';
import { createSampleProject } from '../../src/store/sample';
import { findLegacy, importLegacy, normalizeDataFolder, prepareDataFolder } from '../../src/store/dataFolder';
import { tmp } from './helpers';

const write = (file: string, data: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
};

/** A project in the old layout: agents/, workflows/ and sessions/ directly in the project root. */
async function legacyProject() {
  const root = tmp();
  await createSampleProject(new ProjectStore(root, root));
  const chat = {
    schemaVersion: 1,
    id: 'c1',
    title: 'Old chat',
    createdAt: '2026-01-01T00:00:00Z',
    freeChat: { claudeSessionId: 'old', model: 'opus', effort: 'high' },
    runs: ['r1', 'gone'],
  };
  write(path.join(root, 'sessions', 'c1', 'chat.json'), chat);
  write(path.join(root, 'sessions', 'c1', 'runs', 'r1', 'run.json'), { id: 'r1', nodes: { n1: { status: 'done', claudeSessionId: 'x' } } });
  write(path.join(root, 'sessions', 'c1', 'runs', 'r1', 'n1', 'output.md'), 'result');
  // look-alikes that belong to other tools
  write(path.join(root, 'agents', 'README.md'), '# About our agents');
  write(path.join(root, 'workflows', 'ci.json'), { on: 'push' });
  write(path.join(root, 'sessions', 'cookie', 'data.txt'), 'x');
  return { root, store: new ProjectStore(root, await prepareDataFolder(path.join(tmp(), 'data'))) };
}

describe('data folder', () => {
  it('keeps agents and workflows in the data folder and sessions in the project', () => {
    const s = new ProjectStore('/p', '/d');
    expect(s.agentsDir).toBe(path.join('/d', 'agents'));
    expect(s.workflowsDir).toBe(path.join('/d', 'workflows'));
    expect(s.profileDir).toBe(path.join('/d', 'profile'));
    expect(s.sessionsDir).toBe(path.join('/p', '.aiwa', 'sessions'));
  });
  it('still knows the sessions folder, but refuses the others, before a data folder is chosen', () => {
    const s = new ProjectStore('/p');
    expect(s.sessionsDir).toBe(path.join('/p', '.aiwa', 'sessions'));
    expect(() => s.agentsDir).toThrow(/data folder/);
    expect(() => s.workflowsDir).toThrow(/data folder/);
    expect(() => s.profileDir).toThrow(/data folder/);
  });
  it('accepts pasted paths and rejects empty and relative ones', () => {
    const abs = path.join(os.tmpdir(), 'my data');
    expect(normalizeDataFolder(`  "${abs}" `)).toBe(abs);
    expect(normalizeDataFolder('~/aiwa', os.tmpdir())).toBe(path.join(os.tmpdir(), 'aiwa'));
    expect(normalizeDataFolder(abs + path.sep)).toBe(abs);
    expect(() => normalizeDataFolder('  ')).toThrow(/Choose/);
    for (const p of ['aiwa', './aiwa', '../aiwa', '~other/aiwa']) expect(() => normalizeDataFolder(p)).toThrow(/full path/);
  });
  it('creates the folder with agents/, workflows/ and profile/, leaves no probe file, and can be repeated', async () => {
    const dir = path.join(tmp(), 'new', 'data');
    expect(await prepareDataFolder(dir)).toBe(dir);
    expect(await prepareDataFolder(dir)).toBe(dir);
    expect(fs.readdirSync(dir).sort()).toEqual(['agents', 'profile', 'workflows']);
  });
  it('rejects a file and an impossible location', async () => {
    const file = path.join(tmp(), 'file.txt');
    fs.writeFileSync(file, '');
    await expect(prepareDataFolder(file)).rejects.toThrow(/Not a folder/);
    await expect(prepareDataFolder(path.join(file, 'sub'))).rejects.toThrow(/Cannot write/);
  });
});

describe('import from the old layout', () => {
  it('finds only real AIWA files', async () => {
    const { store } = await legacyProject();
    const found = await findLegacy(store);
    expect(found.agents).toHaveLength(4);
    expect(found.workflows).toEqual(['blog-pipeline.json']);
    expect(found.chats).toEqual(['c1']);
  });
  it('finds nothing in an ordinary project', async () => {
    expect(await findLegacy(new ProjectStore(tmp(), tmp()))).toEqual({ agents: [], workflows: [], chats: [] });
  });
  it('imports only chats when the data folder is the project itself', async () => {
    const { root } = await legacyProject();
    expect(await findLegacy(new ProjectStore(root, root))).toEqual({ agents: [], workflows: [], chats: ['c1'] });
  });
  it('copies everything, keeps the originals, and clears Claude session ids in the copy', async () => {
    const { root, store } = await legacyProject();
    const before = fs.readFileSync(path.join(root, 'sessions', 'c1', 'chat.json'), 'utf8');
    expect(await importLegacy(store, await findLegacy(store))).toEqual({ copied: 6, skipped: [] });
    expect(fs.readdirSync(store.agentsDir)).toHaveLength(4);
    const dir = store.sessionDir('c1');
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'chat.json'), 'utf8')).freeChat).toEqual({
      claudeSessionId: null,
      model: 'opus',
      effort: 'high',
      permissionMode: 'manual',
      projectCwd: false,
      syncedMessageId: null,
    });
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'runs', 'r1', 'run.json'), 'utf8')).nodes.n1).toEqual({ status: 'done' });
    expect(fs.readFileSync(path.join(dir, 'runs', 'r1', 'n1', 'output.md'), 'utf8')).toBe('result');
    expect(fs.readFileSync(path.join(root, 'sessions', 'c1', 'chat.json'), 'utf8')).toBe(before);
  });
  it('never overwrites: existing files are reported as skipped', async () => {
    const { store } = await legacyProject();
    write(store.agentFile('writer'), 'mine');
    const r = await importLegacy(store, await findLegacy(store));
    expect(r).toEqual({ copied: 5, skipped: ['agents/writer.md'] });
    expect(fs.readFileSync(store.agentFile('writer'), 'utf8')).toBe('mine');
  });
});
