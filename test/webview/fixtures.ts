// Builds realistic mock data for the webview harness by running the REAL engine against a scripted fake runner.
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { NO_CAPABILITIES } from '../../src/claude/Capabilities';
import type { AgentInvocation, AgentRunner } from '../../src/claude/types';
import { WorkflowEngine } from '../../src/engine/WorkflowEngine';
import { EXAMPLES } from '../../src/store/examples';
import type { RunState } from '../../src/schema/run';

class Scripted implements AgentRunner {
  capabilities = { ...NO_CAPABILITIES, version: '2.1.358', jsonSchema: true, restricted: true };
  constructor(private script: (nodeId: string, call: number) => object) {}
  private counts = new Map<string, number>();
  async run(inv: AgentInvocation, onEvent: (e: any) => void) {
    const nodeId = inv.label.split(':')[2];
    const n = (this.counts.get(nodeId) ?? 0) + 1;
    this.counts.set(nodeId, n);
    onEvent({
      kind: 'init',
      model: inv.model.startsWith('claude')
        ? inv.model
        : { opus: 'claude-opus-5-6', sonnet: 'claude-sonnet-5-6', haiku: 'claude-haiku-5-5' }[inv.model],
    });
    await new Promise((r) => setTimeout(r, 15));
    const s = this.script(nodeId, n) as any;
    if (s.hold) await new Promise((r) => setTimeout(r, 60_000));
    if (s.blocked) fs.writeFileSync(path.join(inv.cwd, 'blocked.md'), s.blocked);
    fs.writeFileSync(
      path.join(inv.cwd, 'output.md'),
      s.output ?? `## ${nodeId}\n\nSample result for **${nodeId}** (call ${n}).\n\n- point one\n- point two\n`,
    );
    return {
      ok: true,
      exitCode: 0,
      text: 'done',
      usage: { durationMs: 4200 + n * 900, numTurns: 3, totalCostUsd: 0.004 },
      sessionId: inv.sessionId,
      ...s,
    };
  }
}

async function runExample(
  id: string,
  script: (nodeId: string, call: number) => object,
  runId: string,
  task: string,
  settle: (s: RunState) => boolean,
) {
  const ex = EXAMPLES.find((e) => e.id === id)!;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwa-fx-'));
  const engine = new WorkflowEngine({
    runner: new Scripted(script),
    projectRoot: root,
    globalConcurrency: () => 3,
    timeoutMinutes: () => 5,
    sandbox: () => 'auto',
    sandboxAvailable: true,
    loadUserConfig: () => false,
    defaults: () => ({ model: 'sonnet', effort: 'medium' }),
  });
  const sessionDir = path.join(root, 'sessions', 'c1');
  const agents = Object.fromEntries(Object.entries(ex.agents).map(([k, a]) => [k, { id: k, frontmatter: a.fm, body: a.body }]));
  await engine.start({ chatId: 'c1', sessionDir, runId, workflow: ex.workflow, agents, task });
  for (let i = 0; i < 200 && !settle(engine.get(runId)!); i++) await new Promise((r) => setTimeout(r, 50));
  const state = JSON.parse(JSON.stringify(engine.get(runId)));
  const outputs: Record<string, string> = {};
  for (const n of state.workflow.nodes as any[]) {
    const dir = n.type === 'end' ? path.join('final', n.id) : n.type === 'agent' ? path.join('agents', `${n.id}_${n.agentId}`) : '';
    const f = dir && path.join(sessionDir, 'runs', runId, dir, 'output.md');
    if (f && fs.existsSync(f)) outputs[`${runId}:${n.id}`] = fs.readFileSync(f, 'utf8');
  }
  return { state, outputs };
}

const now = new Date().toISOString();
const blogTask = 'Write a blog post about how small teams can adopt solar power.';
const reviewTask = 'Review the authentication module in src/auth for problems.';

export async function makeFixtures() {
  // 1) blog pipeline paused at the writer's approval gate
  const blog = await runExample(
    'blog-pipeline',
    (n) =>
      n === 'n1'
        ? { structured: { assignments: { n4: 'Verify the three headline statistics in the topic.' } } }
        : n === 'n2'
          ? { output: '# Solar for small teams\n\nA short draft with **three** key points…\n' }
          : {},
    'run-0001_blog-pipeline',
    blogTask,
    (s) => s.nodes.n2?.status === 'waiting_approval',
  );
  // 2) code review finished, with a child that handed work back once
  const review = await runExample(
    'code-review',
    (n, c) =>
      n === 'lead' && c === 1
        ? {
            structured: {
              assignments: {
                sec: 'Review src/auth for injection and session issues.',
                perf: 'Look for slow paths in src/auth.',
                style: 'Check naming and tests in src/auth.',
              },
            },
          }
        : n === 'lead' && c === 2
          ? {
              structured: {
                assignments: { sec: 'Review src/auth for injection and session issues.', style: 'Check naming and tests in src/auth.' },
              },
            }
          : n === 'lead'
            ? {
                output:
                  '## Summary\n\nTwo specialists reported; the performance reviewer was blocked and was dropped.\n\n**Blocking:** token compare is not constant-time.\n',
              }
            : n === 'perf'
              ? { blocked: 'Could not find any performance-sensitive code in src/auth; nothing to review.' }
              : n === 'end'
                ? {
                    output:
                      '## Summary\n\nAuthentication looks sound overall.\n\n## Blocking issues\n\n- Token comparison is not constant-time (`src/auth/token.ts:42`).\n\n## Suggestions\n\n- Add tests for expired sessions.\n\nVerdict: request changes\n',
                  }
                : {},
    'run-0001_code-review',
    reviewTask,
    (s) => s.status !== 'running',
  );
  void review;
  return { blog, review, now };
}
