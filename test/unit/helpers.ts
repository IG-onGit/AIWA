import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { NO_CAPABILITIES } from '../../src/claude/Capabilities';
import type { AgentInvocation, AgentResult, AgentRunner } from '../../src/claude/types';
import { AgentFrontmatterSchema } from '../../src/schema/agent';
import type { Agent } from '../../src/schema/agent';
import { WorkflowSchema } from '../../src/schema/workflow';
import { WorkflowEngine } from '../../src/engine/WorkflowEngine';

export const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aiwa-'));

export function agent(id: string): Agent {
  return {
    id,
    frontmatter: AgentFrontmatterSchema.parse({ name: id, model: 'sonnet', effort: 'medium' }),
    body: '# ROLE\nx\n# RESOURCES\nx\n# TASK\nx\n# RULES\nx\n# OUTPUT\nx\n',
  };
}

export type Script = (inv: AgentInvocation, nodeId: string, call: number) => Partial<AgentResult> & { write?: boolean; delay?: number };

export class FakeRunner implements AgentRunner {
  capabilities = { ...NO_CAPABILITIES, version: '9.9.9', jsonSchema: true, restricted: true };
  calls: { nodeId: string; inv: AgentInvocation }[] = [];
  counts = new Map<string, number>();
  active = 0;
  maxActive = 0;
  constructor(private script: Script = () => ({})) {}
  async run(inv: AgentInvocation): Promise<AgentResult> {
    const nodeId = inv.label.split(':')[2];
    const n = (this.counts.get(nodeId) ?? 0) + 1;
    this.counts.set(nodeId, n);
    this.calls.push({ nodeId, inv });
    this.active++;
    this.maxActive = Math.max(this.maxActive, this.active);
    const s = this.script(inv, nodeId, n);
    await new Promise((r) => setTimeout(r, s.delay ?? 5));
    this.active--;
    if (s.write !== false && s.ok !== false) fs.writeFileSync(path.join(inv.cwd, 'output.md'), `output of ${nodeId} #${n}`);
    return { ok: true, exitCode: 0, text: `done ${nodeId}`, usage: { numTurns: 1 }, sessionId: inv.sessionId, ...s };
  }
}

export function makeEngine(runner: FakeRunner, extra: Record<string, unknown> = {}) {
  const root = tmp();
  const engine = new WorkflowEngine({
    runner,
    projectRoot: root,
    globalConcurrency: () => 3,
    timeoutMinutes: () => 5,
    sandbox: () => 'auto',
    sandboxAvailable: true,
    loadUserConfig: () => false,
    ...extra,
  });
  return { engine, root, sessionDir: path.join(root, 'sessions', 'c1') };
}

export const wf = (nodes: any[], edges: any[], settings: any = {}) =>
  WorkflowSchema.parse({ id: 'w', name: 'W', settings, nodes: nodes.map((n) => ({ position: { x: 0, y: 0 }, ...n })), edges });
export const A = (id: string, extra: any = {}) => ({ id, type: 'agent', agentId: id, ...extra });
export const E = (source: string, target: string, extra: any = {}) => ({ id: `${source}-${target}`, source, target, ...extra });
