// Runs the real extension host code (activation, commands, page requests) on a fake `vscode` module.
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { activate } from '../../src/extension';
import { AiwaPanel } from '../../src/panel/AiwaPanel';
import { ProjectStore } from '../../src/store/ProjectStore';
import { createSampleProject } from '../../src/store/sample';
import { fake } from './fakes/vscode';
import { tmp } from './helpers';

// Never look for or start the real Claude Code CLI; record which path would have been used.
const detected = vi.hoisted(() => [] as string[]);
vi.mock('../../src/claude/Detect', async (original) => {
  const real = await original<typeof import('../../src/claude/Detect')>();
  return { ...real, detectCli: async (configured: string) => (detected.push(configured), real.UNKNOWN_STATUS) };
});

let ctx: ReturnType<typeof fake.context>;
async function start(project: string | undefined, settings: Record<string, unknown> = {}) {
  fake.reset(project);
  Object.assign(fake.settings, settings);
  ctx = fake.context();
  await activate(ctx);
}
const command = (id: string) => fake.commands.get(id)!();
const live = () => fake.watchers.filter((w) => !w.disposed).map((w) => path.join(w.dir, w.pattern));
const scopes = () => fake.panels[0].events.filter((e) => e.name === 'changed').map((e) => e.data.scope);
const settled = (check: () => void) => vi.waitFor(check, { timeout: 3000 });

afterEach(() => {
  ctx.subscriptions.forEach((s: { dispose(): void }) => s.dispose());
  AiwaPanel.current?.dispose();
});

describe('extension host', () => {
  it('registers every command from package.json', async () => {
    await start(tmp());
    const manifest = JSON.parse(fs.readFileSync('package.json', 'utf8'));
    for (const c of manifest.contributes.commands) expect(fake.commands.has(c.command), c.command).toBe(true);
    expect(manifest.contributes.configuration.properties['aiwa.dataFolder'].scope).toBe('machine');
  });

  it('a project cannot choose the program, the data folder, the sandbox policy or the user configuration', async () => {
    detected.length = 0;
    fake.reset(tmp());
    fake.projectSettings = {
      'aiwa.claudePath': './evil.cmd',
      'aiwa.dataFolder': tmp(),
      'aiwa.sandbox': 'off',
      'aiwa.loadUserClaudeConfig': true,
    };
    ctx = fake.context();
    await activate(ctx);
    await command('aiwa.diagnostics');
    expect(detected.length).toBeGreaterThan(0);
    expect(new Set(detected)).toEqual(new Set(['']));
    await command('aiwa.open');
    expect((await fake.panels[0].request('state.get')).result).toMatchObject({
      dataFolder: null,
      settings: { claudePath: '', sandbox: 'auto', loadUserClaudeConfig: false },
    });
  });

  it('the Settings page saves security settings for the user and other settings for the project', async () => {
    await start(tmp(), { 'aiwa.dataFolder': tmp() });
    await command('aiwa.open');
    const res = await fake.panels[0].request('settings.set', {
      claudePath: '/opt/claude',
      sandbox: 'required',
      loadUserClaudeConfig: true,
      maxConcurrency: 5,
    });
    expect(res).toMatchObject({ ok: true, result: { claudePath: '/opt/claude', maxConcurrency: 5 } });
    expect(fake.settings).toMatchObject({
      'aiwa.claudePath': '/opt/claude',
      'aiwa.sandbox': 'required',
      'aiwa.loadUserClaudeConfig': true,
    });
    expect(fake.projectSettings).toEqual({ 'aiwa.maxConcurrency': 5 });
    expect(detected.at(-1)).toBe('/opt/claude');
  });

  it('without a folder open, commands only show the page or a hint', async () => {
    await start(undefined);
    for (const c of ['aiwa.newChat', 'aiwa.createSample', 'aiwa.addExample', 'aiwa.diagnostics']) await command(c);
    expect((await fake.panels[0].request('state.get')).result).toMatchObject({ folder: null, dataFolderReady: false });
  });

  it('without a data folder, commands open the setup page and create nothing', async () => {
    const project = tmp();
    await start(project);
    for (const c of ['aiwa.newChat', 'aiwa.createSample', 'aiwa.addExample']) await command(c);
    expect(fake.panels).toHaveLength(1);
    expect((await fake.panels[0].request('state.get')).result).toMatchObject({ dataFolder: null, dataFolderReady: false });
    expect(fs.readdirSync(project)).toEqual([]);
    expect(live()).toEqual([path.join(project, '.aiwa/sessions/*/chat.json')]);
  });

  it('browse, submit, then sample and chat end up in the right places', async () => {
    const project = tmp();
    const data = path.join(tmp(), 'global');
    await start(project);
    await command('aiwa.open');
    const page = fake.panels[0];

    expect((await page.request('data.browse', {})).result).toBeNull(); // cancelled
    fake.openDialog = data;
    expect((await page.request('data.browse', {})).result).toBe(data);
    expect(fake.settings['aiwa.dataFolder']).toBeUndefined(); // browsing alone saves nothing

    const res = await page.request('data.set', { path: data });
    expect(res).toMatchObject({ ok: true, result: { folder: project, dataFolder: data, dataFolderReady: true } });
    expect(fake.settings['aiwa.dataFolder']).toBe(data);
    expect(fs.readdirSync(data).sort()).toEqual(['agents', 'profile', 'workflows']);
    expect(fs.readdirSync(project)).toEqual(['.aiwa']);
    expect(scopes()).toEqual(expect.arrayContaining(['settings', 'agents', 'workflows', 'profile']));
    expect(live()).toEqual(expect.arrayContaining([path.join(data, 'agents', '*.md'), path.join(data, 'workflows', '*.json')]));
    expect(live()).toContain(path.join(data, 'profile', '*'));
    expect(live()).toHaveLength(4);

    await command('aiwa.createSample');
    expect(fs.readdirSync(path.join(data, 'agents'))).toHaveLength(4);
    expect((await page.request('agents.list')).result).toHaveLength(4);
    await command('aiwa.newChat');
    const sessions = path.join(project, '.aiwa', 'sessions');
    const [chat] = fs.readdirSync(sessions);
    expect(fs.readdirSync(path.join(sessions, chat))).toEqual(expect.arrayContaining(['chat.json', 'messages.jsonl', 'attachments']));
    expect(fs.readdirSync(project)).toEqual(['.aiwa']);
  });

  it('reports a bad path and keeps the current folder', async () => {
    const data = tmp();
    await start(tmp(), { 'aiwa.dataFolder': data });
    await command('aiwa.open');
    for (const p of ['relative/path', '   ', path.resolve('package.json')])
      expect((await fake.panels[0].request('data.set', { path: p })).ok, p).toBe(false);
    expect(fake.settings['aiwa.dataFolder']).toBe(data);
  });

  it('a second project shares the agents but not the chats, and opening it leaves no trace', async () => {
    const data = tmp();
    await createSampleProject(new ProjectStore(tmp(), data));
    const project = tmp();
    await start(project, { 'aiwa.dataFolder': data });
    await command('aiwa.open');
    expect((await fake.panels[0].request('agents.list')).result).toHaveLength(4);
    expect((await fake.panels[0].request('chats.list')).result).toEqual([]);
    expect(fs.readdirSync(project)).toEqual([]);
  });

  it('does not create a configured folder that is missing, and recovers when it appears', async () => {
    const data = path.join(tmp(), 'usb');
    await start(tmp(), { 'aiwa.dataFolder': data });
    await command('aiwa.createSample');
    expect(fs.existsSync(data)).toBe(false);
    expect((await fake.panels[0].request('state.get')).result).toMatchObject({ dataFolder: data, dataFolderReady: false });
    fs.mkdirSync(data);
    expect((await fake.panels[0].request('state.get')).result.dataFolderReady).toBe(true);
    await settled(() => expect(live()).toContain(path.join(data, 'agents', '*.md')));
    await command('aiwa.createSample');
    expect(fs.existsSync(path.join(data, 'workflows', 'blog-pipeline.json'))).toBe(true);
  });

  it('switching folders replaces the watchers', async () => {
    const [a, b] = [tmp(), tmp()];
    await start(tmp(), { 'aiwa.dataFolder': a });
    await command('aiwa.open');
    await fake.panels[0].request('data.set', { path: b });
    expect(live().filter((w) => w.startsWith(a))).toEqual([]);
    expect(live().filter((w) => w.startsWith(b))).toHaveLength(3);
    fake.panels[0].events.length = 0;
    fake.watchers.find((w) => !w.disposed && w.dir === path.join(b, 'agents'))!.fire();
    await settled(() => expect(scopes()).toContain('agents'));
  });

  it('profile requests: saves, pickers, confirmation and errors', async () => {
    const data = tmp();
    await start(tmp(), { 'aiwa.dataFolder': data });
    await command('aiwa.open');
    const page = fake.panels[0];
    const at = (f: string) => path.join(data, 'profile', f);

    expect(await page.request('profile.save', { name: 'Nino', links: [{ network: 'X', url: 'https://x.com/n' }] })).toMatchObject({
      ok: true,
    });
    expect(scopes()).toContain('profile');
    expect(await page.request('profile.save', { name: 'Nino', admin: true })).toMatchObject({ ok: false });
    expect(await page.request('profile.save', { links: [{ network: 'X', url: 'x.com' }] })).toMatchObject({ ok: false });
    expect((await page.request('profile.get')).result).toMatchObject({ name: 'Nino', links: [{ network: 'X' }] });

    expect((await page.request('profile.setPhoto')).result).toBe(false); // cancelled
    expect((await page.request('profile.addFiles')).result).toEqual({ added: [], skipped: [] });
    const [a, b] = [path.join(tmp(), 'a.txt'), path.join(tmp(), 'b.txt')];
    for (const f of [a, b]) fs.writeFileSync(f, 'x');
    fake.openDialog = [a, b];
    expect((await page.request('profile.addFiles')).result.added).toEqual(['a.txt', 'b.txt']);
    await page.request('profile.deleteFile', { name: 'a.txt' }); // question dismissed
    expect(fs.existsSync(at('a.txt'))).toBe(true);
    fake.answer = (_t, items) => items[0];
    await page.request('profile.deleteFile', { name: 'a.txt' });
    expect(fs.existsSync(at('a.txt'))).toBe(false);
    expect((await page.request('profile.deleteFile', { name: '../agents' })).ok).toBe(false);

    const entity = { name: 'Acme', type: 'LLC', country: 'Georgia', creationDate: '2024-03-05', description: '' };
    const { id } = (await page.request('profile.saveRecord', { kind: 'entities', id: null, data: entity })).result;
    const bad = await page.request('profile.saveRecord', { kind: 'entities', id: null, data: { ...entity, name: '' } });
    expect(bad).toMatchObject({ ok: false, error: expect.stringContaining('name: Required') });
    expect((await page.request('profile.records', { kind: 'agents' })).ok).toBe(false);
    fake.answer = () => undefined;
    await page.request('profile.deleteRecord', { kind: 'entities', id });
    expect((await page.request('profile.records', { kind: 'entities' })).result.records).toHaveLength(1);
    fake.answer = (_t, items) => items[0];
    await page.request('profile.deleteRecord', { kind: 'entities', id });
    expect(fake.messages.at(-1)).toContain('"Acme"');
    expect((await page.request('profile.records', { kind: 'entities' })).result.records).toHaveLength(0);
  });

  it('granting workspace trust reloads the page state', async () => {
    await start(tmp(), { 'aiwa.dataFolder': tmp() });
    await command('aiwa.open');
    await fake.panels[0].request('state.get');
    fake.trustGranted.fire();
    expect(scopes()).toContain('settings');
  });

  it('offers the old-layout import until it is answered, then never again', async () => {
    const project = tmp();
    const data = tmp();
    await createSampleProject(new ProjectStore(project, project));
    await start(project, { 'aiwa.dataFolder': data });
    await settled(() => expect(fake.messages.join()).toMatch(/4 agent\(s\), 1 workflow\(s\)/));
    expect(fs.existsSync(path.join(data, 'agents', 'writer.md'))).toBe(false); // dismissed

    fake.answer = (_t, items) => items.find((i) => i === 'Copy');
    await command('aiwa.open');
    await fake.panels[0].request('data.set', { path: data }); // asks again
    await settled(() => expect(fake.messages.join()).toMatch(/copied 5 item/));
    expect(fs.existsSync(path.join(data, 'agents', 'writer.md'))).toBe(true);
    expect(fs.existsSync(path.join(project, 'agents', 'writer.md'))).toBe(true);
    await settled(() => expect(ctx.workspaceState.get('aiwa.legacyImportAsked')).toBe(true));
    const asked = () => fake.messages.filter((m) => /old folder layout/.test(m)).length;
    const before = asked();
    await fake.panels[0].request('data.set', { path: data });
    expect(asked()).toBe(before);
  });

  it('offers .aiwa/ for .gitignore once and does not duplicate it', async () => {
    const project = tmp();
    fs.mkdirSync(path.join(project, '.git'));
    fs.writeFileSync(path.join(project, '.gitignore'), 'dist/');
    await start(project, { 'aiwa.dataFolder': tmp() });
    fake.answer = (_t, items) => items[0];
    await command('aiwa.newChat');
    const ignore = () => fs.readFileSync(path.join(project, '.gitignore'), 'utf8');
    await settled(() => expect(ignore()).toBe('dist/\n.aiwa/\n'));
    await command('aiwa.newChat');
    expect(ignore()).toBe('dist/\n.aiwa/\n');
  });
});
