import { describe, expect, it, vi } from 'vitest';
import * as fs from 'fs/promises';
import * as path from 'path';
import { ChatService } from '../../src/chat/ChatService';
import { AgentRepo } from '../../src/store/AgentRepo';
import { WorkflowRepo } from '../../src/store/WorkflowRepo';
import { ProjectStore } from '../../src/store/ProjectStore';
import { AgentFrontmatterSchema } from '../../src/schema/agent';
import { A, E, FakeRunner, tmp, wf } from './helpers';

async function setup(runner = new FakeRunner(), events: unknown[] = [], confirmRun = async (_summary: string) => true) {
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
      confirmRun,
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
  return { chats, id: await chats.create(), agents, workflows, runner, store };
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

  it('one agent can be run on its own: same run card, result message labelled as an agent', async () => {
    const { chats, id } = await setup();
    const runId = await chats.launchAgentRun(id, 'a', 'do the thing');
    expect(runId).toMatch(/^run-0001_single-agent-a$/);
    const state = (await chats.engine.done(runId))!;
    expect(state.status).toBe('succeeded');
    expect(state.workflow.nodes.map((n) => n.type)).toEqual(['start', 'agent', 'end']);
    await vi.waitFor(async () => expect((await chats.get(id)).messages.some((m) => m.type === 'run_output')).toBe(true));
    const msgs = (await chats.get(id)).messages;
    expect(msgs.find((m) => m.type === 'run_started')).toMatchObject({ agentId: 'a', agentName: 'a', task: 'do the thing' });
    expect(msgs.find((m) => m.type === 'run_output')).toMatchObject({ agentId: 'a', agentName: 'a' });
    expect(String(msgs.find((m) => m.type === 'run_output')!.text)).toContain('output of n1');
    await expect(chats.launchAgentRun(id, 'nope', 'x')).rejects.toThrow(/not found/);
  });

  it('an agent run locks the chat like a workflow run does', async () => {
    const { chats, id } = await setup(new FakeRunner(() => ({ delay: 200 })));
    const runId = await chats.launchAgentRun(id, 'a', 'first');
    await expect(chats.launchAgentRun(id, 'a', 'second')).rejects.toThrow(/still running/);
    await chats.engine.done(runId);
  });

  describe('chat recap', () => {
    const recapReply = (inv: any) => inv.label === 'aiwa:recap';
    const script = (extra: (inv: any, node: string) => object = () => ({})) =>
      new FakeRunner((inv, node) => (recapReply(inv) ? { text: 'RECAP: they use Postgres', write: false } : extra(inv, node)));
    const talk = async (chats: ChatService, id: string) => {
      await chats.append(id, 'user_message', { text: 'We use Postgres for everything.' });
      await chats.append(id, 'assistant_message', { text: 'Noted, Postgres it is.' });
    };
    const recapCalls = (r: FakeRunner) => r.calls.filter((c) => recapReply(c.inv));
    const promptOf = (r: FakeRunner, node: string) => r.calls.find((c) => c.nodeId === node)!.inv.userPrompt;

    it("an agent run with the box ticked gets a recap written with the chat's model and effort", async () => {
      const runner = script();
      const { chats, id } = await setup(runner);
      await talk(chats, id);
      await chats.setFree(id, 'opus', 'high');
      const runId = await chats.launchAgentRun(id, 'a', 'review the schema', { recap: true });
      await chats.engine.done(runId);
      const [call] = recapCalls(runner);
      expect(call.inv).toMatchObject({ model: 'opus', effort: 'high' });
      expect(call.inv.userPrompt).toContain('We use Postgres');
      const prompt = promptOf(runner, 'n1');
      expect(prompt).toContain('# Task\nreview the schema');
      expect(prompt).toContain('# Chat recap (background)');
      expect(prompt).toContain('RECAP: they use Postgres');
      expect(chats.engine.get(runId)!.recap).toBe('RECAP: they use Postgres');
      expect((await chats.get(id)).messages.find((m) => m.type === 'run_started' && m.recap)).toBeTruthy();
    });

    it('without the box ticked, or in an empty chat, nothing is added and nothing is summarised', async () => {
      const runner = script();
      const { chats, id } = await setup(runner);
      await chats.engine.done(await chats.launchAgentRun(id, 'a', 'first', { recap: true })); // empty chat
      await talk(chats, id);
      await chats.engine.done(await chats.launchAgentRun(id, 'a', 'second')); // box not ticked
      expect(recapCalls(runner)).toHaveLength(0);
      for (const c of runner.calls) expect(c.inv.userPrompt).not.toContain('Chat recap');
    });

    it('in a workflow only the entry agents get it', async () => {
      const runner = script();
      const { chats, id, agents, workflows } = await setup(runner);
      const body = '# ROLE\nx\n# RESOURCES\nx\n# TASK\nx\n# RULES\nx\n# OUTPUT\nx\n';
      await agents.save(null, AgentFrontmatterSchema.parse({ name: 'b', model: 'sonnet', effort: 'medium' }), body);
      await workflows.save({
        ...wf([{ id: 's', type: 'start' }, A('a'), A('b'), { id: 'end', type: 'end' }], [E('s', 'a'), E('a', 'b'), E('b', 'end')]),
        id: 'two',
      });
      await talk(chats, id);
      await chats.engine.done(await chats.launchRun(id, 'two', 'go', { recap: true }));
      expect(promptOf(runner, 'a')).toContain('RECAP: they use Postgres');
      expect(promptOf(runner, 'b')).not.toContain('Chat recap');
      expect(promptOf(runner, 'b')).toContain('Inputs from upstream agents');
    });

    it('is written once and then only brought up to date with the new messages', async () => {
      const runner = script();
      const { chats, id } = await setup(runner);
      await talk(chats, id);
      expect(await chats.buildRecap(id)).toBe('RECAP: they use Postgres');
      expect(await chats.buildRecap(id)).toBe('RECAP: they use Postgres'); // nothing new: instant, no second call
      expect(recapCalls(runner)).toHaveLength(1);
      await chats.append(id, 'user_message', { text: 'And we deploy on Fridays.' });
      await chats.buildRecap(id);
      expect(recapCalls(runner)).toHaveLength(2);
      const prompt = recapCalls(runner)[1].inv.userPrompt;
      expect(prompt).toContain('RECAP: they use Postgres'); // the earlier recap is the starting point
      expect(prompt).toContain('deploy on Fridays');
      expect(prompt).not.toContain('Noted, Postgres it is'); // already summarised
    });

    it('if Claude cannot write the recap, the run still gets the latest messages', async () => {
      const runner = new FakeRunner(
        (inv) => (recapReply(inv) ? { ok: false, exitCode: 1, error: { kind: 'other', message: 'overloaded' } } : {}) as any,
      );
      const { chats, id } = await setup(runner);
      await talk(chats, id);
      const runId = await chats.launchAgentRun(id, 'a', 'go', { recap: true });
      expect((await chats.engine.done(runId))!.status).toBe('succeeded');
      expect(promptOf(runner, 'n1')).toContain('We use Postgres for everything.');
      expect(await chats.buildRecap(id)).toContain('Postgres'); // not cached as a summary: tried again
    });
  });

  describe('profile', () => {
    const chatRunner = () => {
      const calls: any[] = [];
      const chat = async (inv: any) => (calls.push(inv), { ok: true, text: 'ok', sessionId: 's1', usage: {} });
      return { calls, runner: Object.assign(new FakeRunner(), { chat }) };
    };

    it('the free chat gets the profile, read-only, only for messages sent with the box ticked', async () => {
      const { calls, runner } = chatRunner();
      const { chats, id, store } = await setup(runner);
      await chats.sendFree(id, 'one', { profile: true }); // no folder yet: sent as usual
      await fs.mkdir(store.profileDir, { recursive: true });
      await chats.sendFree(id, 'two', { profile: true });
      await chats.sendFree(id, 'three');
      for (const c of [calls[0], calls[2]]) {
        expect(c.prompt).toMatch(/^(one|three)$/);
        expect(c.addDirs).not.toContain(store.profileDir);
      }
      expect(calls[0]).not.toHaveProperty('deny'); // no folder yet: nothing to block
      expect(calls[2].deny.some((r: string) => /^Read\(.*profile\/\*\*\)$/.test(r))).toBe(true);
      expect(calls[2].deny.some((r: string) => /^Edit\(.*profile\/\*\*\)$/.test(r))).toBe(true);
      expect(calls[1].addDirs).toContain(store.profileDir);
      expect(calls[1].deny.length).toBeGreaterThan(0);
      for (const r of calls[1].deny) expect(r).toMatch(/^Edit\(.*profile\/\*\*\)$/);
      expect(calls[1].prompt).toContain(store.profileDir);
      expect(calls[1].prompt).toMatch(/read-only[\s\S]*The user's message:\ntwo$/);
      expect((await chats.get(id)).messages.filter((m) => m.type === 'user_message').map((m) => m.text)).toEqual(['one', 'two', 'three']);
    });

    it('an agent is told about the profile only when it has access, and the run asks first', async () => {
      const asked: string[] = [];
      const runner = new FakeRunner();
      const { chats, id, agents, store } = await setup(runner, [], async (s) => (asked.push(s), true));
      await fs.mkdir(store.profileDir, { recursive: true });
      const system = async (runId: string) =>
        fs.readFile(path.join(store.sessionDir(id), 'runs', runId, 'prompts', 'n1.system.md'), 'utf8');
      const launch = async () => {
        const runId = await chats.launchAgentRun(id, 'a', 'go');
        await chats.engine.done(runId);
        return system(runId);
      };
      expect(await launch()).not.toMatch(/profile/i);
      expect(asked).toEqual([]);
      const { frontmatter, body } = await agents.get('a');
      const allow = (profileAccess: 'read' | 'write') =>
        agents.save('a', { ...frontmatter, permissions: { ...frontmatter.permissions, profileAccess } }, body);
      await allow('read');
      const read = await launch();
      expect(read).toContain(store.profileDir);
      expect(read).toContain('Treat the profile as read-only');
      expect(asked.at(-1)).toMatch(/1 may read your profile \(a\)\.$/);
      await allow('write');
      expect(await launch()).toContain('You may edit the profile files');
      expect(asked.at(-1)).toMatch(/1 may read and edit your profile \(a\)\.$/);
      await fs.rm(store.profileDir, { recursive: true });
      const gone = await chats.launchAgentRun(id, 'a', 'go');
      const state = (await chats.engine.done(gone))!;
      expect(state.status).toBe('succeeded');
      expect(state.nodes.n1.warning).toMatch(/profile folder was not found/);
    });

    it('the confirmation text of agents without profile access is unchanged, so saved answers still count', async () => {
      const asked: string[] = [];
      const { chats, id, agents } = await setup(new FakeRunner(), [], async (s) => (asked.push(s), true));
      const { frontmatter, body } = await agents.get('a');
      await agents.save('a', { ...frontmatter, permissions: { ...frontmatter.permissions, preset: 'project-reader' } }, body);
      await chats.engine.done(await chats.launchAgentRun(id, 'a', 'go'));
      expect(asked).toEqual(['0 agent(s) request shell access (\u2013); 1 request project file access (a).']);
    });
  });

  it('the free chat is told what runs did since it last spoke, once', async () => {
    const prompts: string[] = [];
    const runner = Object.assign(new FakeRunner(), {
      chat: async (inv: any) => (prompts.push(inv.prompt), { ok: true, text: 'ok', sessionId: 's1', usage: {} }),
    });
    const { chats, id } = await setup(runner);
    const runId = await chats.launchAgentRun(id, 'a', 'write the intro');
    await chats.engine.done(runId);
    await vi.waitFor(async () => expect((await chats.get(id)).messages.some((m) => m.type === 'run_output')).toBe(true));
    await chats.sendFree(id, 'what did it say?');
    expect(prompts[0]).toContain('[AIWA note');
    expect(prompts[0]).toContain('write the intro');
    expect(prompts[0]).toContain('output of n1');
    expect(prompts[0]).toContain(path.join('runs', runId, 'final', 'end', 'output.md'));
    expect(prompts[0]).toMatch(/The user's message:\nwhat did it say\?$/);
    await chats.sendFree(id, 'thanks'); // the session remembers: no repeat
    expect(prompts[1]).toBe('thanks');
    const again = await chats.launchAgentRun(id, 'a', 'second task');
    await chats.engine.done(again);
    await vi.waitFor(async () => expect((await chats.get(id)).messages.filter((m) => m.type === 'run_output')).toHaveLength(2));
    await chats.sendFree(id, 'and now?');
    expect(prompts[2]).toContain('second task');
    expect(prompts[2]).not.toContain('write the intro'); // only what is new
    // what the user typed is what the chat shows, without the note
    expect((await chats.get(id)).messages.filter((m) => m.type === 'user_message').map((m) => m.text)).toEqual([
      'what did it say?',
      'thanks',
      'and now?',
    ]);
  });
});
