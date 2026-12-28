import { describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { A, E, FakeRunner, agent, makeEngine, wf } from './helpers';

const S = { id: 's', type: 'start' };
const END = { id: 'end', type: 'end' };
const agents = (...ids: string[]) => Object.fromEntries(ids.map((i) => [i, agent(i)]));

async function run(workflow: any, runner: FakeRunner, ids: string[], extra: any = {}) {
  const env = makeEngine(runner, extra);
  await env.engine.start({ chatId: 'c1', sessionDir: env.sessionDir, runId: 'run-0001', workflow, agents: agents(...ids), task: 'do it' });
  const state = await env.engine.done('run-0001')!;
  return { ...env, state };
}

describe('engine', () => {
  it('runs a linear chain and passes upstream summaries', async () => {
    const r = new FakeRunner();
    const { state } = await run(wf([S, A('a'), A('b'), END], [E('s', 'a'), E('a', 'b'), E('b', 'end')]), r, ['a', 'b']);
    expect(state.status).toBe('succeeded');
    expect(r.calls.map((c) => c.nodeId)).toEqual(['a', 'b']);
    expect(r.calls[1].inv.userPrompt).toContain('output of a #1');
    expect(r.calls[1].inv.cwd).toContain('b_b');
  });

  it('runs parallel branches concurrently and joins with "all"', async () => {
    const r = new FakeRunner((_i, _n) => ({ delay: 30 }));
    const { state } = await run(
      wf([S, A('a'), A('b'), A('c'), END], [E('s', 'a'), E('s', 'b'), E('a', 'c'), E('b', 'c'), E('c', 'end')]),
      r,
      ['a', 'b', 'c'],
    );
    expect(state.status).toBe('succeeded');
    expect(r.maxActive).toBe(2);
    expect(r.calls[2].nodeId).toBe('c');
    expect(r.calls[2].inv.userPrompt).toContain('output of a #1');
    expect(r.calls[2].inv.userPrompt).toContain('output of b #1');
  });

  it('respects the concurrency cap', async () => {
    const r = new FakeRunner(() => ({ delay: 20 }));
    await run(
      wf([S, A('a'), A('b'), A('c'), END], [E('s', 'a'), E('s', 'b'), E('s', 'c'), E('a', 'end'), E('b', 'end'), E('c', 'end')], {
        maxConcurrency: 2,
      }),
      r,
      ['a', 'b', 'c'],
    );
    expect(r.maxActive).toBe(2);
  });

  it('join "any" starts on first arrival', async () => {
    const r = new FakeRunner((_i, id) => ({ delay: id === 'slow' ? 80 : 5 }));
    const { state } = await run(
      wf(
        [S, A('fast'), A('slow'), A('j', { join: 'any' }), END],
        [E('s', 'fast'), E('s', 'slow'), E('fast', 'j'), E('slow', 'j'), E('j', 'end')],
      ),
      r,
      ['fast', 'slow', 'j'],
    );
    expect(state.status).toBe('succeeded');
    expect(r.counts.get('j')).toBe(1);
  });

  it('routes by verdict and skips the other branch', async () => {
    const r = new FakeRunner((_i, id) => (id === 'rev' ? { structured: { verdict: 'approve' } } : {}));
    const { state } = await run(
      wf(
        [S, A('rev', { routing: { field: 'verdict', values: ['approve', 'revise'] } }), A('fix'), A('pub'), END],
        [
          E('s', 'rev'),
          E('rev', 'pub', { condition: { equals: 'approve' } }),
          E('rev', 'fix', { condition: { equals: 'revise' } }),
          E('fix', 'end'),
          E('pub', 'end'),
        ],
      ),
      r,
      ['rev', 'fix', 'pub'],
    );
    expect(state.status).toBe('succeeded');
    expect(state.nodes.fix.status).toBe('skipped');
    expect(state.nodes.pub.status).toBe('succeeded');
    expect(r.calls[0].inv.jsonSchema).toMatchObject({ required: ['verdict'] });
  });

  const loopWf = (onExhausted = 'continue-to:end') =>
    wf(
      [S, A('w'), A('rev', { routing: { field: 'verdict', values: ['approve', 'revise'] } }), END],
      [
        E('s', 'w'),
        E('w', 'rev'),
        E('rev', 'end', { condition: { equals: 'approve' } }),
        E('rev', 'w', { condition: { equals: 'revise' }, loop: { maxIterations: 2, onExhausted } }),
      ],
    );

  it('loops back with feedback, archives old output and resumes the session', async () => {
    const r = new FakeRunner((_i, id, n) => (id === 'rev' ? { structured: { verdict: n < 3 ? 'revise' : 'approve' } } : {}));
    const { state, sessionDir } = await run(loopWf(), r, ['w', 'rev']);
    expect(state.status).toBe('succeeded');
    expect(r.counts.get('w')).toBe(3);
    const w2 = r.calls.filter((c) => c.nodeId === 'w')[1];
    expect(w2.inv.userPrompt).toContain('# Feedback');
    expect(w2.inv.userPrompt).toContain('output of rev #1');
    expect(w2.inv.resume).toBe(true);
    expect(fs.existsSync(path.join(sessionDir, 'runs/run-0001/agents/w_w/.history/iter-1/output.md'))).toBe(true);
  });

  it('continues to the exhaustion target when the loop is exhausted', async () => {
    const r = new FakeRunner((_i, id) => (id === 'rev' ? { structured: { verdict: 'revise' } } : {}));
    const { state, sessionDir } = await run(loopWf(), r, ['w', 'rev']);
    expect(state.status).toBe('succeeded');
    expect(r.counts.get('w')).toBe(3); // initial + 2 loops
    expect(fs.readFileSync(path.join(sessionDir, 'runs/run-0001/final/end/output.md'), 'utf8')).toBe('output of w #3'); // ships the last draft
    expect(state.endReached).toBe(true);
  });

  it('fails the run when a loop is exhausted with onExhausted=fail', async () => {
    const r = new FakeRunner((_i, id) => (id === 'rev' ? { structured: { verdict: 'revise' } } : {}));
    const { state } = await run(loopWf('fail'), r, ['w', 'rev']);
    expect(state.status).toBe('failed');
    expect(state.error).toMatch(/exhausted/);
  });

  it('does one corrective retry on an invalid verdict, then fails the node', async () => {
    const r = new FakeRunner((_i, id) => (id === 'rev' ? { structured: { verdict: 'banana' } } : {}));
    const { state } = await run(loopWf(), r, ['w', 'rev']);
    expect(state.status).toBe('failed');
    expect(r.counts.get('rev')).toBe(2);
    expect(r.calls[2].inv.resume).toBe(true);
  });

  it('enforces maxTotalAgentRuns', async () => {
    const r = new FakeRunner((_i, id) => (id === 'rev' ? { structured: { verdict: 'revise' } } : {}));
    const { state } = await run(
      wf(
        [S, A('w'), A('rev', { routing: { field: 'verdict', values: ['approve', 'revise'] } }), END],
        [
          E('s', 'w'),
          E('w', 'rev'),
          E('rev', 'end', { condition: { equals: 'approve' } }),
          E('rev', 'w', { condition: { equals: 'revise' }, loop: { maxIterations: 50, onExhausted: 'fail' } }),
        ],
        { maxTotalAgentRuns: 5 },
      ),
      r,
      ['w', 'rev'],
    );
    expect(state.status).toBe('failed');
    expect(state.totalAgentRuns).toBe(5);
  });

  it('waits at an approval gate, then approves', async () => {
    const r = new FakeRunner();
    const env = makeEngine(r);
    await env.engine.start({
      chatId: 'c1',
      sessionDir: env.sessionDir,
      runId: 'run-0001',
      workflow: wf([S, A('a', { approvalGate: true }), A('b'), END], [E('s', 'a'), E('a', 'b'), E('b', 'end')]),
      agents: agents('a', 'b'),
      task: 't',
    });
    await new Promise((res) => setTimeout(res, 100));
    expect(env.engine.get('run-0001')!.nodes.a.status).toBe('waiting_approval');
    expect(r.counts.get('b')).toBeUndefined();
    env.engine.decide('run-0001', 'a', { kind: 'approve' });
    expect((await env.engine.done('run-0001'))!.status).toBe('succeeded');
  });

  it('re-runs a gated node with feedback when rejected', async () => {
    const r = new FakeRunner();
    const env = makeEngine(r);
    await env.engine.start({
      chatId: 'c1',
      sessionDir: env.sessionDir,
      runId: 'run-0001',
      workflow: wf([S, A('a', { approvalGate: true }), END], [E('s', 'a'), E('a', 'end')]),
      agents: agents('a'),
      task: 't',
    });
    await new Promise((res) => setTimeout(res, 100));
    env.engine.decide('run-0001', 'a', { kind: 'reject', feedback: 'shorter please' });
    await new Promise((res) => setTimeout(res, 100));
    expect(r.counts.get('a')).toBe(2);
    expect(r.calls[1].inv.userPrompt).toContain('shorter please');
    env.engine.decide('run-0001', 'a', { kind: 'approve' });
    expect((await env.engine.done('run-0001'))!.status).toBe('succeeded');
  });

  it('stops the run on node failure (onNodeFailure=stop)', async () => {
    const r = new FakeRunner((_i, id) => (id === 'a' ? { ok: false, error: { kind: 'other', message: 'boom' } } : {}));
    const { state } = await run(wf([S, A('a'), A('b'), END], [E('s', 'a'), E('a', 'b'), E('b', 'end')]), r, ['a', 'b']);
    expect(state.status).toBe('failed');
    expect(state.nodes.b.status).toBe('cancelled');
  });

  it('pauses on usage limit and resumes the failed node', async () => {
    let limited = true;
    const r = new FakeRunner((_i, id) =>
      id === 'a' && limited ? { ok: false, error: { kind: 'usage-limit', message: 'usage limit reached' } } : {},
    );
    const env = makeEngine(r);
    await env.engine.start({
      chatId: 'c1',
      sessionDir: env.sessionDir,
      runId: 'run-0001',
      workflow: wf([S, A('a'), END], [E('s', 'a'), E('a', 'end')]),
      agents: agents('a'),
      task: 't',
    });
    const paused = await env.engine.done('run-0001')!;
    expect(paused.status).toBe('paused');
    limited = false;
    await env.engine.resume(paused, env.sessionDir);
    expect((await env.engine.done('run-0001'))!.status).toBe('succeeded');
  });

  it('retries a transient crash once', async () => {
    const r = new FakeRunner((_i, _id, n) => (n === 1 ? { ok: false, error: { kind: 'crash', message: 'x' } } : {}));
    const { state } = await run(wf([S, A('a'), END], [E('s', 'a'), E('a', 'end')]), r, ['a']);
    expect(state.status).toBe('succeeded');
    expect(r.counts.get('a')).toBe(2);
  });

  it('falls back to the final text when output.md is missing', async () => {
    const r = new FakeRunner(() => ({ write: false, text: 'final answer' }));
    const { state, sessionDir } = await run(wf([S, A('a'), END], [E('s', 'a'), E('a', 'end')]), r, ['a']);
    expect(state.nodes.a.warning).toMatch(/output\.md was missing/);
    expect(fs.readFileSync(path.join(sessionDir, 'runs/run-0001/agents/a_a/output.md'), 'utf8')).toBe('final answer');
  });

  it('cancels a running run', async () => {
    const r = new FakeRunner(() => ({ delay: 100 }));
    const env = makeEngine(r);
    await env.engine.start({
      chatId: 'c1',
      sessionDir: env.sessionDir,
      runId: 'run-0001',
      workflow: wf([S, A('a'), A('b'), END], [E('s', 'a'), E('a', 'b'), E('b', 'end')]),
      agents: agents('a', 'b'),
      task: 't',
    });
    env.engine.cancel('run-0001');
    const s = await env.engine.done('run-0001')!;
    expect(s.status).toBe('cancelled');
    expect(s.nodes.b.status).toBe('cancelled');
  });

  it('re-runs from a node, keeping upstream results', async () => {
    const r = new FakeRunner();
    const env = makeEngine(r);
    const w = wf([S, A('a'), A('b'), END], [E('s', 'a'), E('a', 'b'), E('b', 'end')]);
    await env.engine.start({
      chatId: 'c1',
      sessionDir: env.sessionDir,
      runId: 'run-0001',
      workflow: w,
      agents: agents('a', 'b'),
      task: 't',
    });
    const first = (await env.engine.done('run-0001'))!;
    await env.engine.start({
      chatId: 'c1',
      sessionDir: env.sessionDir,
      runId: 'run-0002',
      workflow: w,
      agents: agents('a', 'b'),
      task: 't',
      seed: { state: first, fromNodeId: 'b', instructions: 'be brief' },
    });
    const second = (await env.engine.done('run-0002'))!;
    expect(second.status).toBe('succeeded');
    expect(r.counts.get('a')).toBe(1);
    expect(r.counts.get('b')).toBe(2);
    expect(r.calls[2].inv.userPrompt).toContain('be brief');
    expect(second.rerunOf).toBe('run-0001');
  });

  it('refuses invalid workflows', async () => {
    const env = makeEngine(new FakeRunner());
    await expect(
      env.engine.start({
        chatId: 'c',
        sessionDir: env.sessionDir,
        runId: 'r',
        workflow: wf([S, A('a'), END], [E('s', 'a')]),
        agents: agents('a'),
        task: 't',
      }),
    ).rejects.toThrow(/invalid/);
  });
});

const D = (a: string, b: string) => E(a, b, { kind: 'delegate' });

describe('manager / child agents (bottom port)', () => {
  const mgrWf = () => wf([S, A('m'), A('c1'), A('c2'), END], [E('s', 'm'), D('m', 'c1'), D('m', 'c2'), E('m', 'end')]);
  const plan = (a: Record<string, string>) => ({ structured: { assignments: a } });

  it('plans, delegates only the relevant children, then summarizes their reports for the next node', async () => {
    const r = new FakeRunner((_i, id, n) => (id === 'm' && n === 1 ? plan({ c1: 'find the sources', c2: '' }) : {}));
    const { state } = await run(mgrWf(), r, ['m', 'c1', 'c2']);
    expect(state.status).toBe('succeeded');
    expect(r.counts.get('c1')).toBe(1);
    expect(r.counts.get('c2')).toBeUndefined();
    expect(state.nodes.c2.status).toBe('skipped');
    const [m1, m2] = r.calls.filter((c) => c.nodeId === 'm');
    expect(m1.inv.userPrompt).toContain('You are a manager');
    expect(m1.inv.jsonSchema).toMatchObject({ required: ['assignments'] });
    expect(m2.inv.resume).toBe(true);
    expect(m2.inv.userPrompt).toContain('Reports from your child agents');
    expect(m2.inv.userPrompt).toContain('output of c1 #1');
    expect(r.calls.find((c) => c.nodeId === 'c1')!.inv.userPrompt).toContain('find the sources');
    // children start only after the plan; the manager's summary comes last and feeds the stopper
    expect(r.calls.map((c) => c.nodeId)).toEqual(['m', 'c1', 'm']);
  });

  it('the manager output (not the children) is what flows on through the right port', async () => {
    const r = new FakeRunner((_i, id, n) => (id === 'm' && n === 1 ? plan({ c1: 'x', c2: 'y' }) : {}));
    const w = wf(
      [S, A('m'), A('c1'), A('c2'), A('next'), END],
      [E('s', 'm'), D('m', 'c1'), D('m', 'c2'), E('m', 'next'), E('next', 'end')],
    );
    const { state } = await run(w, r, ['m', 'c1', 'c2', 'next']);
    expect(state.status).toBe('succeeded');
    const next = r.calls.find((c) => c.nodeId === 'next')!.inv.userPrompt;
    expect(next).toContain('output of m #2'); // the summarize-phase output
    expect(next).not.toContain('output of c1');
  });

  it('falls back to giving every child the task when the delegation is unusable', async () => {
    const r = new FakeRunner();
    const { state } = await run(mgrWf(), r, ['m', 'c1', 'c2']);
    expect(state.status).toBe('succeeded');
    expect(r.counts.get('m')).toBe(3); // plan + corrective retry + summarize
    expect(r.counts.get('c1')).toBe(1);
    expect(r.counts.get('c2')).toBe(1);
    expect(state.nodes.m.warning).toMatch(/no valid delegation/);
  });

  it('a failing child reports back to the manager, who reassigns it', async () => {
    const r = new FakeRunner((_i, id, n) => {
      if (id === 'm') return plan(n === 1 ? { c1: 'do X', c2: 'do Y' } : { c1: 'do X differently', c2: 'do Y' });
      if (id === 'c1' && n === 1) return { ok: false, error: { kind: 'other', message: 'cannot access the data' } };
      return {};
    });
    const { state } = await run(mgrWf(), r, ['m', 'c1', 'c2']);
    expect(state.status).toBe('succeeded');
    expect(r.counts.get('m')).toBe(3); // plan, re-plan, summarize
    const m2 = r.calls.filter((c) => c.nodeId === 'm')[1];
    expect(m2.inv.resume).toBe(true);
    expect(m2.inv.userPrompt).toContain('cannot access the data');
    expect(r.counts.get('c1')).toBe(2);
    expect(r.counts.get('c2')).toBe(1); // unchanged sibling is not re-run
    expect(r.calls.filter((c) => c.nodeId === 'c1')[1].inv.userPrompt).toContain('do X differently');
  });

  it('a child that writes blocked.md hands the work back instead of succeeding', async () => {
    const fs = await import('fs');
    const path = await import('path');
    const r = new FakeRunner((inv, id, n) => {
      if (id === 'c1' && n === 1) fs.writeFileSync(path.join(inv.cwd, 'blocked.md'), 'Found nothing about topic Z');
      if (id === 'm') return plan(n === 1 ? { c1: 'research Z', c2: 'other' } : { c2: 'other' });
      return {};
    });
    const { state } = await run(mgrWf(), r, ['m', 'c1', 'c2']);
    expect(state.status).toBe('succeeded');
    expect(r.calls.filter((c) => c.nodeId === 'm')[1].inv.userPrompt).toContain('Found nothing about topic Z');
    expect(state.nodes.c1.status).toBe('skipped'); // dropped by the manager
    expect(state.nodes.c1.report).toMatch(/Found nothing/);
  });

  it('stops escalating after the limit and then fails the run', async () => {
    const r = new FakeRunner((_i, id) =>
      id === 'm' ? plan({ c1: 'x', c2: 'y' }) : id === 'c1' ? { ok: false, error: { kind: 'other', message: 'nope' } } : {},
    );
    const { state } = await run(mgrWf(), r, ['m', 'c1', 'c2']);
    expect(state.status).toBe('failed');
    expect(state.nodes.m.escalations).toBe(3);
  });

  it('managers nest: a child can manage its own children', async () => {
    const w = wf(
      [S, A('top'), A('mid'), A('x'), A('y'), A('z'), END],
      [E('s', 'top'), D('top', 'mid'), D('top', 'z'), D('mid', 'x'), D('mid', 'y'), E('top', 'end')],
    );
    const r = new FakeRunner((_i, id, n) =>
      id === 'top' && n === 1 ? plan({ mid: 'm-task', z: 'z-task' }) : id === 'mid' && n === 1 ? plan({ x: 'x-task', y: 'y-task' }) : {},
    );
    const { state } = await run(w, r, ['top', 'mid', 'x', 'y', 'z']);
    expect(state.status).toBe('succeeded');
    expect(r.calls.find((c) => c.nodeId === 'mid')!.inv.userPrompt).toContain('m-task');
    expect(['x', 'y', 'z'].every((k) => r.counts.get(k) === 1)).toBe(true);
    expect(r.counts.get('mid')).toBe(2);
    expect(r.counts.get('top')).toBe(2);
    expect(state.nodes.top.status).toBe('succeeded');
  });

  it('an approval gate on a manager applies to its final summary', async () => {
    const r = new FakeRunner((_i, id, n) => (id === 'm' && n === 1 ? plan({ c1: 'a', c2: 'b' }) : {}));
    const env = makeEngine(r);
    await env.engine.start({
      chatId: 'c1',
      sessionDir: env.sessionDir,
      runId: 'run-0001',
      workflow: wf([S, A('m', { approvalGate: true }), A('c1'), A('c2'), END], [E('s', 'm'), D('m', 'c1'), D('m', 'c2'), E('m', 'end')]),
      agents: agents('m', 'c1', 'c2'),
      task: 't',
    });
    await vi.waitFor(() => expect(env.engine.get('run-0001')!.nodes.m.status).toBe('waiting_approval'), { timeout: 5000 });
    expect(r.counts.get('m')).toBe(2);
    env.engine.decide('run-0001', 'm', { kind: 'approve' });
    expect((await env.engine.done('run-0001'))!.status).toBe('succeeded');
  });

  it('a router with several flow targets is still plain routing', async () => {
    const r = new FakeRunner((_i, id) => (id === 'rev' ? { structured: { verdict: 'approve' } } : {}));
    const { state } = await run(
      wf(
        [S, A('rev', { routing: { field: 'verdict', values: ['approve', 'revise'] } }), A('a'), A('b'), END],
        [
          E('s', 'rev'),
          E('rev', 'a', { condition: { equals: 'approve' } }),
          E('rev', 'b', { condition: { equals: 'revise' } }),
          E('a', 'end'),
          E('b', 'end'),
        ],
      ),
      r,
      ['rev', 'a', 'b'],
    );
    expect(state.status).toBe('succeeded');
    expect(r.calls[0].inv.userPrompt).not.toContain('You are a manager');
  });

  it('plain flow fan-out from an agent still runs the branches in parallel', async () => {
    const r = new FakeRunner();
    const { state } = await run(
      wf([S, A('a'), A('b'), A('c'), END], [E('s', 'a'), E('a', 'b'), E('a', 'c'), E('b', 'end'), E('c', 'end')]),
      r,
      ['a', 'b', 'c'],
    );
    expect(state.status).toBe('succeeded');
    expect(r.counts.get('a')).toBe(1);
  });
});

describe('stopper node', () => {
  const two = () =>
    wf([S, A('a'), { id: 'end', type: 'end', outputFormat: 'A JSON object {"answer": string}' }], [E('s', 'a'), E('a', 'end')]);
  it('without a format it publishes the upstream output as the final output', async () => {
    const r = new FakeRunner();
    const { state, sessionDir } = await run(wf([S, A('a'), END], [E('s', 'a'), E('a', 'end')]), r, ['a']);
    expect(fs.readFileSync(path.join(sessionDir, 'runs/run-0001/final/end/output.md'), 'utf8')).toBe('output of a #1');
    expect(r.calls).toHaveLength(1);
    expect(state.nodes.end.status).toBe('succeeded');
  });
  it('with a format it runs one finalizer call that sees the format and upstream folder', async () => {
    const fsx = fs;
    const r = new FakeRunner((inv, id) => {
      if (id === 'end') {
        fsx.writeFileSync(path.join(inv.cwd, 'output.md'), '{"answer":"42"}');
        return { write: false };
      }
      return {};
    });
    const { state, sessionDir } = await run(two(), r, ['a'], { defaults: () => ({ model: 'haiku', effort: 'low' }) });
    expect(state.status).toBe('succeeded');
    const fin = r.calls.find((c) => c.nodeId === 'end')!;
    expect(fin.inv.userPrompt).toContain('{"answer": string}');
    expect(fin.inv.userPrompt).toContain('output of a #1');
    expect(fin.inv.model).toBe('haiku');
    expect(fin.inv.plan.tools).not.toContain('Bash');
    expect(fs.readFileSync(path.join(sessionDir, 'runs/run-0001/final/end/output.md'), 'utf8')).toBe('{"answer":"42"}');
  });
  it('falls back to the unformatted result when the finalizer fails', async () => {
    const r = new FakeRunner((_i, id) => (id === 'end' ? { ok: false, error: { kind: 'other', message: 'x' } } : {}));
    const { state, sessionDir } = await run(two(), r, ['a']);
    expect(state.status).toBe('succeeded');
    expect(state.nodes.end.warning).toMatch(/unformatted/);
    expect(fs.readFileSync(path.join(sessionDir, 'runs/run-0001/final/end/output.md'), 'utf8')).toBe('output of a #1');
  });
  it('supports several stoppers on different branches', async () => {
    const r = new FakeRunner((_i, id) => (id === 'rev' ? { structured: { verdict: 'revise' } } : {}));
    const { state } = await run(
      wf(
        [
          S,
          A('rev', { routing: { field: 'verdict', values: ['approve', 'revise'] } }),
          { id: 'ok', type: 'end' },
          { id: 'ko', type: 'end' },
        ],
        [E('s', 'rev'), E('rev', 'ok', { condition: { equals: 'approve' } }), E('rev', 'ko', { condition: { equals: 'revise' } })],
      ),
      r,
      ['rev'],
    );
    expect(state.status).toBe('succeeded');
    expect(state.nodes.ko.status).toBe('succeeded');
    expect(state.nodes.ok.status).toBe('skipped');
  });
});

describe('cancellation state', () => {
  it('marks nodes that were running as cancelled, in memory and on disk', async () => {
    const r = new FakeRunner(() => ({ delay: 150 }));
    const env = makeEngine(r);
    await env.engine.start({
      chatId: 'c1',
      sessionDir: env.sessionDir,
      runId: 'run-0001',
      workflow: wf([S, A('a'), END], [E('s', 'a'), E('a', 'end')]),
      agents: agents('a'),
      task: 't',
    });
    await new Promise((res) => setTimeout(res, 30));
    env.engine.cancel('run-0001');
    const s = (await env.engine.done('run-0001'))!;
    expect(s.status).toBe('cancelled');
    expect(s.nodes.a.status).toBe('cancelled');
    await new Promise((res) => setTimeout(res, 250));
    const disk = JSON.parse(fs.readFileSync(path.join(env.sessionDir, 'runs/run-0001/run.json'), 'utf8'));
    expect(disk.nodes.a.status).toBe('cancelled');
  });
});
