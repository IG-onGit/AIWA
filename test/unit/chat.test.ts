import { describe, expect, it, vi } from 'vitest';
import * as fs from 'fs/promises';
import * as path from 'path';
import { ChatService } from '../../src/chat/ChatService';
import { AgentRepo } from '../../src/store/AgentRepo';
import { WorkflowRepo } from '../../src/store/WorkflowRepo';
import { ProjectStore } from '../../src/store/ProjectStore';
import { AgentFrontmatterSchema } from '../../src/schema/agent';
import { A, E, FakeRunner, tmp, wf } from './helpers';

async function setup(runner = new FakeRunner(), events: unknown[] = []) {
  const root = tmp();
  const store = new ProjectStore(root, path.join(root, 'data'));
  const ref = {} as { w: WorkflowRepo };
  const agents = new AgentRepo(store, () => ref.w);
  const workflows = (ref.w = new WorkflowRepo(store, () => agents));
  const body = '# ROLE\nx\n# RESOURCES\nx\n# TASK\nx\n# RULES\nx\n# OUTPUT\nx\n';
  await agents.save(null, AgentFrontmatterSchema.parse({ name: 'a', model: 'sonnet', effort: 'medium' }), body);
  await workflows.save(wf([{ id: 's', type: 'start' }, A('a'), { id: 'end', type: 'end' }], [E('s', 'a'), E('a', 'end')]));
  const chats = new ChatService({
    store,
    agents,
    workflows,
    runner,
    ui: {
      trash: (p) => fs.rm(p, { recursive: true, force: true }),
      pickFiles: async () => [],
      confirmRun: async () => true,
      isTrusted: () => true,
    },
    emit: (e) => void events.push(e),
    settings: () => ({
      maxConcurrency: 2,
      timeoutMinutes: 5,
      sandbox: 'auto',
      loadUserConfig: false,
      maxAttachmentMB: 25,
      defaultModel: 'sonnet',
      defaultEffort: 'medium',
    }),
    sandboxAvailable: false,
    log: () => undefined,
  });
  return { chats, id: await chats.create() };
}

describe('chat messages for a run', () => {
  it('the final output of a successful run arrives as its own chat message, once', async () => {
    const { chats, id } = await setup();
    const runId = await chats.launchRun(id, 'w', 'write something');
    await chats.engine.done(runId);
    await vi.waitFor(async () => expect((await chats.get(id)).messages.some((m) => m.type === 'run_output')).toBe(true));
    const out = (await chats.get(id)).messages.filter((m) => m.type === 'run_output');
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ runId, nodeId: 'end', workflowId: 'w' });
    expect(String(out[0].text)).toContain('output of a');
    const types = (await chats.get(id)).messages.map((m) => m.type);
    expect(types.indexOf('run_started')).toBeLessThan(types.indexOf('run_output'));
  });

  it('a failed run produces no result message', async () => {
    const { chats, id } = await setup(new FakeRunner(() => ({ ok: false, exitCode: 1, error: { kind: 'other', message: 'boom' } }) as any));
    const runId = await chats.launchRun(id, 'w', 'task');
    await chats.engine.done(runId);
    await new Promise((r) => setTimeout(r, 200));
    expect((await chats.get(id)).messages.some((m) => m.type === 'run_output')).toBe(false);
  });

  it('while a workflow runs nothing else can be sent in that chat; afterwards it can again', async () => {
    const { chats, id } = await setup(new FakeRunner(() => ({ delay: 200 })));
    const runId = await chats.launchRun(id, 'w', 'first');
    await expect(chats.launchRun(id, 'w', 'second')).rejects.toThrow(/still running/);
    await expect(chats.sendFree(id, 'hello?')).rejects.toThrow(/still running/);
    await chats.engine.done(runId);
    const again = await chats.launchRun(id, 'w', 'third');
    expect(again).not.toBe(runId);
    await chats.engine.done(again);
  });

  it("skipping a question shows up as the user's own message and tells Claude", async () => {
    const { chats, id } = await setup();
    let decision: any;
    const req = {
      id: 'q1',
      chatId: id,
      kind: 'question' as const,
      tool: 'AskUserQuestion',
      title: 'Claude has a question',
      questions: [{ question: 'Which database?', multiSelect: false, options: [{ label: 'SQLite' }, { label: 'Postgres' }] }],
    };
    const ask = { req, raw: { requestId: 'q1', tool: 'AskUserQuestion', input: {} }, resolve: (d: unknown) => (decision = d) };
    (chats as any).free.set(id, { abort: new AbortController(), asks: new Map([['q1', ask]]) });
    await chats.answer(id, 'q1', { allow: false });
    expect(decision.behavior).toBe('deny');
    expect(decision.message).toMatch(/cancelled the decision/);
    const m = (await chats.get(id)).messages.filter((x) => x.type === 'user_message' || x.type === 'ask_decision');
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ type: 'user_message', text: 'I cancelled the decision: "Which database?"' });
  });

  it('deleting a chat announces it, so a page showing that chat can go back to "Start a chat"', async () => {
    const events: any[] = [];
    const { chats, id } = await setup(new FakeRunner(), events);
    await chats.remove(id);
    const names = events.filter((e) => e.type === 'evt').map((e) => e.name);
    expect(events.find((e) => e.name === 'chatDeleted')).toMatchObject({ data: { chatId: id } });
    expect(names.indexOf('chatDeleted')).toBeLessThan(names.lastIndexOf('changed'));
    await expect(chats.get(id)).rejects.toThrow();
  });
});
