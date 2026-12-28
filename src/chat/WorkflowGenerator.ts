import { z } from 'zod';
import type { AgentRunner } from '../claude/types';
import { WorkflowSchema, validateWorkflow } from '../schema/workflow';
import type { Issue, Workflow } from '../schema/workflow';
import { GENERATOR_MODEL, extractJson, runOneShot } from './AgentGenerator';
import type { OneShotOptions } from './AgentGenerator';

export interface AgentBrief {
  id: string;
  name: string;
  description: string;
  model: string;
  tags: string[];
}

const GenNode = z.object({
  id: z.string().min(1),
  type: z.enum(['start', 'end', 'agent']),
  agentId: z.string().optional(),
  approvalGate: z.boolean().optional(),
  join: z.enum(['all', 'any']).optional(),
  routing: z.object({ field: z.string().min(1), values: z.array(z.string().min(1)).min(1) }).optional(),
  outputFormat: z.string().optional(),
  overrides: z
    .object({ model: z.string().nullable().optional(), effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).nullable().optional() })
    .optional(),
});
const GenEdge = z.object({
  source: z.string().min(1),
  target: z.string().min(1),
  kind: z.enum(['flow', 'delegate']).optional(),
  condition: z.object({ equals: z.string() }).optional(),
  loop: z.object({ maxIterations: z.number().int().min(1).max(50), onExhausted: z.string().optional() }).optional(),
});
const GenSchema = z.object({
  name: z.string().min(1).max(80),
  description: z.string().default(''),
  nodes: z.array(GenNode).min(2),
  edges: z.array(GenEdge),
});

export function buildWorkflowPrompt(description: string, agents: AgentBrief[], current?: Workflow): string {
  const list = agents
    .map(
      (a) =>
        `- id: ${a.id} | name: ${a.name} | ${a.description || 'no description'}${a.tags.length ? ` | tags: ${a.tags.join(', ')}` : ''}`,
    )
    .join('\n');
  const existing = current
    ? JSON.stringify({
        name: current.name,
        description: current.description,
        nodes: current.nodes.map(({ position: _p, ...n }) => n),
        edges: current.edges.map(({ targetPort: _t, ...e }) => e),
      })
    : '';
  const task = current
    ? `The workflow below already exists. Apply the requested changes (or fixes) to it and return the COMPLETE updated workflow in the same format. Keep every node id, setting and edge that the request does not touch; add new nodes with unused ids (n<next number>).

Current workflow:
${existing}

Requested changes:`
    : 'Workflow description:';
  return `You design workflows for AIWA. A workflow is a graph of existing agents that runs from a Start node to a Stop node.

Existing agents (use ONLY these ids, never invent agents):
${list || '(none)'}

Reply with ONE JSON object and nothing else (no prose, no code fence):
{"name": "short title", "description": "one sentence",
 "nodes": [{"id": "start", "type": "start"}, {"id": "n1", "type": "agent", "agentId": "<agent id>"}, {"id": "end", "type": "end"}],
 "edges": [{"source": "start", "target": "n1"}, {"source": "n1", "target": "end"}]}

Rules:
- Exactly one Start node (id "start") and at least one Stop node (type "end", id "end"). Agent node ids are n1, n2, ...; the same agent may appear in several nodes.
- Every node must be reachable from Start and must reach a Stop node. Edges are "flow" by default: the source's result is passed to the target. Several outgoing edges run in parallel; a node with several incoming edges waits for all of them (set "join": "any" to start when any one arrives).
- Prefer a simple graph. Use only the agents the description needs.
- Optional: "approvalGate": true on an agent node pauses for human approval of its result.
- Optional routing: give an agent node "routing": {"field": "<name>", "values": ["a","b"]} and add a "condition": {"equals": "a"} to each of its outgoing edges.
- Optional loop (e.g. reviewer sends work back): an edge back to an earlier node with "loop": {"maxIterations": 3}.
- Optional manager: an edge with "kind": "delegate" from a manager agent to a child agent. A child is connected ONLY by that delegate edge (never by flow edges); the manager itself sits in the main flow.

${task}
"""
${description}
"""`;
}

export interface GeneratedWorkflow {
  name: string;
  description: string;
  workflow: Workflow;
  issues: Issue[];
}

/** Turns the model's reply into a valid workflow (positions are left at 0; the editor lays it out). */
export function parseGeneratedWorkflow(text: string, agentIds: ReadonlySet<string>): GeneratedWorkflow {
  const g = GenSchema.safeParse(extractJson(text));
  if (!g.success)
    throw new Error('Generated workflow is invalid: ' + g.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  const unknown = g.data.nodes.filter((n) => n.type === 'agent' && (!n.agentId || !agentIds.has(n.agentId)));
  if (unknown.length)
    throw new Error(`Claude used agents that do not exist: ${unknown.map((n) => n.agentId ?? '(none)').join(', ')}. Try again.`);
  const workflow = WorkflowSchema.parse({
    id: 'generated',
    name: g.data.name,
    description: g.data.description,
    nodes: g.data.nodes.map((n) => ({ ...n, position: { x: 0, y: 0 } })),
    edges: g.data.edges.map((e, i) => ({
      id: `e${i + 1}`,
      source: e.source,
      target: e.target,
      kind: e.kind ?? 'flow',
      ...(e.condition ? { condition: e.condition } : {}),
      ...(e.loop ? { loop: { maxIterations: e.loop.maxIterations, onExhausted: e.loop.onExhausted ?? 'fail', resume: true } } : {}),
    })),
  });
  return { name: g.data.name, description: g.data.description, workflow, issues: validateWorkflow(workflow, agentIds) };
}

/** Single-shot call (Sonnet 5.5, low effort) that composes a workflow out of the existing agents, or edits `current`. */
export async function generateWorkflow(
  runner: AgentRunner,
  description: string,
  agents: AgentBrief[],
  o: OneShotOptions,
  current?: Workflow,
): Promise<GeneratedWorkflow> {
  if (!agents.length) throw new Error('Create at least one agent first: workflows are built from existing agents.');
  const text = await runOneShot(runner, buildWorkflowPrompt(description, agents, current), {
    ...o,
    label: 'aiwa:generate-workflow',
    model: GENERATOR_MODEL,
    effort: 'low',
  });
  return parseGeneratedWorkflow(text, new Set(agents.map((a) => a.id)));
}
