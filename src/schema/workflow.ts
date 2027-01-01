import { z } from 'zod';
import { EFFORT_LEVELS } from '../shared/models';

const Position = z.object({ x: z.number(), y: z.number() });
/** Node ids become file-name segments in run folders, so they must be safe (no separators or leading dots). */
export const NODE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const NodeId = z
  .string()
  .regex(NODE_ID_RE, 'Node ids may contain only letters, digits, ".", "_" and "-" and must start with a letter or digit.');

export const NodeSchema = z.discriminatedUnion('type', [
  z.object({ id: NodeId, type: z.literal('start'), position: Position }),
  /** The Stopper: ends the execution. `outputFormat` (optional) describes the format of the final output. */
  z.object({ id: NodeId, type: z.literal('end'), position: Position, outputFormat: z.string().optional() }),
  z.object({
    id: NodeId,
    type: z.literal('agent'),
    agentId: z.string().min(1),
    position: Position,
    overrides: z
      .object({
        model: z.string().nullable().optional(),
        effort: z.enum(EFFORT_LEVELS).nullable().optional(),
      })
      .optional(),
    approvalGate: z.boolean().default(false),
    join: z.enum(['all', 'any']).default('all'),
    routing: z.object({ field: z.string().min(1), values: z.array(z.string().min(1)).min(1), condition: z.string().optional() }).optional(),
  }),
]);

export const EdgeSchema = z.object({
  id: z.string().min(1),
  source: z.string().min(1),
  target: z.string().min(1),
  /** flow: right port → left/top port (result passed on). delegate: bottom port → child's left/top port. */
  kind: z.enum(['flow', 'delegate']).default('flow'),
  /** Which input port of the target the edge was drawn to (cosmetic). */
  targetPort: z.enum(['left', 'top']).optional(),
  condition: z.object({ equals: z.string() }).optional(),
  loop: z
    .object({
      maxIterations: z.number().int().min(1).max(50),
      /** "fail" or "continue-to:<nodeId>" */
      onExhausted: z.string().default('fail'),
      /** Resume the target agent's previous Claude session (default) or start fresh. */
      resume: z.boolean().default(true),
    })
    .optional(),
});

export const WorkflowSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().default(''),
  cover: z
    .union([z.object({ type: z.literal('auto') }), z.object({ type: z.literal('file'), path: z.string() })])
    .default({ type: 'auto' }),
  settings: z
    .object({
      maxConcurrency: z.number().int().min(1).default(3),
      maxTotalAgentRuns: z.number().int().min(1).default(30),
      onNodeFailure: z.enum(['stop', 'continue']).default('stop'),
    })
    .default({}),
  nodes: z.array(NodeSchema),
  edges: z.array(EdgeSchema),
});

export type WorkflowNode = z.infer<typeof NodeSchema>;
export type AgentNode = Extract<WorkflowNode, { type: 'agent' }>;
export type WorkflowEdge = z.infer<typeof EdgeSchema>;
export type Workflow = z.infer<typeof WorkflowSchema>;

export function emptyWorkflow(id: string, name: string): Workflow {
  return WorkflowSchema.parse({
    id,
    name,
    nodes: [
      { id: 'start', type: 'start', position: { x: 0, y: 0 } },
      { id: 'end', type: 'end', position: { x: 600, y: 0 } },
    ],
    edges: [],
  });
}

export interface Issue {
  level: 'error' | 'warning';
  code: string;
  message: string;
  nodeId?: string;
  edgeId?: string;
}

/** Edges that are not loop (back) edges. */
export const forwardEdges = (wf: Workflow) => wf.edges.filter((e) => !e.loop);

export function reachable(start: string[], adj: Map<string, string[]>): Set<string> {
  const seen = new Set<string>(start);
  const stack = [...start];
  while (stack.length) {
    const n = stack.pop()!;
    for (const m of adj.get(n) ?? [])
      if (!seen.has(m)) {
        seen.add(m);
        stack.push(m);
      }
  }
  return seen;
}

export function adjacency(edges: WorkflowEdge[], reverse = false): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const e of edges) {
    const [a, b] = reverse ? [e.target, e.source] : [e.source, e.target];
    if (!m.has(a)) m.set(a, []);
    m.get(a)!.push(b);
  }
  return m;
}

export function validateWorkflow(wf: Workflow, knownAgents: ReadonlySet<string>): Issue[] {
  const issues: Issue[] = [];
  const err = (code: string, message: string, extra: Partial<Issue> = {}) => issues.push({ level: 'error', code, message, ...extra });
  const warn = (code: string, message: string, extra: Partial<Issue> = {}) => issues.push({ level: 'warning', code, message, ...extra });

  const ids = new Set<string>();
  const byId = new Map(wf.nodes.map((n) => [n.id, n]));
  for (const n of wf.nodes) {
    if (ids.has(n.id)) err('duplicate-node', `Duplicate node id "${n.id}".`, { nodeId: n.id });
    ids.add(n.id);
  }
  const starts = wf.nodes.filter((n) => n.type === 'start');
  const ends = wf.nodes.filter((n) => n.type === 'end');
  if (starts.length !== 1) err('start-count', `A workflow needs exactly one Start node (found ${starts.length}).`);
  if (ends.length < 1) err('end-count', 'A workflow needs at least one Stop node.');

  for (const e of wf.edges) {
    if (!ids.has(e.source) || !ids.has(e.target)) err('dangling-edge', `Edge ${e.id} references a missing node.`, { edgeId: e.id });
    if (e.source === e.target) err('self-edge', `Edge ${e.id} connects a node to itself.`, { edgeId: e.id });
  }
  const edges = wf.edges.filter((e) => ids.has(e.source) && ids.has(e.target));

  for (const n of wf.nodes) {
    if (n.type === 'agent' && !knownAgents.has(n.agentId)) err('missing-agent', `Agent "${n.agentId}" does not exist.`, { nodeId: n.id });
  }

  // Port rules
  const delegateIn = new Map<string, number>();
  for (const e of edges) {
    const src = byId.get(e.source)!,
      dst = byId.get(e.target)!;
    if (dst.type === 'start') err('into-start', 'Nothing can connect into the Start node.', { edgeId: e.id });
    if (src.type === 'end') err('out-of-end', 'A Stop node has no output port.', { edgeId: e.id });
    if (e.kind === 'delegate') {
      if (src.type !== 'agent' || dst.type !== 'agent')
        err('delegate-endpoints', 'Delegation edges (bottom port) must connect an agent to a child agent.', { edgeId: e.id });
      if (e.condition || e.loop) err('delegate-modifiers', 'Delegation edges cannot have conditions or loops.', { edgeId: e.id });
      delegateIn.set(e.target, (delegateIn.get(e.target) ?? 0) + 1);
    }
  }
  for (const [id, n] of delegateIn) {
    if (n > 1) err('multi-manager', `Node "${id}" has more than one manager; an agent can have only one.`, { nodeId: id });
    const flow = edges.filter((e) => e.kind === 'flow' && (e.source === id || e.target === id));
    if (flow.length)
      err('child-flow', `Node "${id}" is a child agent: it reports to its manager and cannot also be wired into the main flow.`, {
        nodeId: id,
      });
  }

  // Cycles: removing loop edges must leave a DAG (Kahn). Delegation edges count as forward edges.
  const fwd = edges.filter((e) => !e.loop);
  const indeg = new Map<string, number>(wf.nodes.map((n) => [n.id, 0]));
  for (const e of fwd) indeg.set(e.target, (indeg.get(e.target) ?? 0) + 1);
  const queue = [...indeg].filter(([, d]) => d === 0).map(([id]) => id);
  const fAdj = adjacency(fwd);
  let visited = 0;
  while (queue.length) {
    const n = queue.pop()!;
    visited++;
    for (const m of fAdj.get(n) ?? []) {
      indeg.set(m, indeg.get(m)! - 1);
      if (indeg.get(m) === 0) queue.push(m);
    }
  }
  if (visited < wf.nodes.length) {
    err(
      'unbounded-cycle',
      'The graph has a cycle without a bounded loop edge. Mark one edge of the cycle as a loop with a max iteration count.',
    );
  }
  for (const e of edges.filter((x) => x.loop)) {
    if (!reachable([e.target], fAdj).has(e.source)) {
      err('loop-not-backward', `Loop edge ${e.id} does not close a cycle (target cannot reach source).`, { edgeId: e.id });
    }
    const ex = e.loop!.onExhausted;
    if (ex !== 'fail') {
      const m = /^continue-to:(.+)$/.exec(ex);
      if (!m || !ids.has(m[1]))
        err('bad-exhausted', `Loop edge ${e.id}: onExhausted must be "fail" or "continue-to:<existing node id>".`, { edgeId: e.id });
    }
  }

  // Reachability. A child reaches the end through its manager (it reports back to it).
  if (starts.length === 1) {
    const fromStart = reachable([starts[0].id], adjacency(edges));
    const back = [
      ...edges,
      ...edges
        .filter((e) => e.kind === 'delegate')
        .map((e) => ({ ...e, id: `${e.id}~`, source: e.target, target: e.source, kind: 'flow' as const })),
    ];
    const toEnd = reachable(
      ends.map((n) => n.id),
      adjacency(back, true),
    );
    for (const n of wf.nodes) {
      if (!fromStart.has(n.id)) err('unreachable', `Node "${label(n)}" is not reachable from Start.`, { nodeId: n.id });
      else if (!toEnd.has(n.id)) err('dead-end', `Node "${label(n)}" cannot reach a Stop node.`, { nodeId: n.id });
    }
  }

  // Routing (flow edges only)
  for (const n of wf.nodes) {
    const out = edges.filter((e) => e.source === n.id && e.kind === 'flow');
    const cond = out.filter((e) => e.condition);
    if (n.type !== 'agent') {
      if (cond.length) err('condition-on-non-agent', `Only agent nodes can have conditional edges.`, { nodeId: n.id });
      continue;
    }
    if (cond.length && !n.routing)
      err('routing-missing', `Node "${n.id}" has conditional edges but no routing declared.`, { nodeId: n.id });
    if (n.routing) {
      for (const e of cond) {
        if (!n.routing.values.includes(e.condition!.equals))
          err('condition-value', `Edge ${e.id}: "${e.condition!.equals}" is not one of the routing values.`, { edgeId: e.id });
      }
      for (const v of n.routing.values) {
        if (!cond.some((e) => e.condition!.equals === v))
          warn('routing-uncovered', `Routing value "${v}" of node "${n.id}" has no outgoing edge; the run ends there if chosen.`, {
            nodeId: n.id,
          });
      }
      if (!out.length) warn('routing-no-edges', `Node "${n.id}" declares routing but has no outgoing edges.`, { nodeId: n.id });
    }
  }
  return issues;
}

const label = (n: WorkflowNode) => (n.type === 'agent' ? n.agentId : n.type);

export const hasErrors = (issues: Issue[]) => issues.some((i) => i.level === 'error');

/** Auto-generated JSON schema for a routing node (§7.4). */
export function routingSchema(routing: { field: string; values: string[]; condition?: string }) {
  return {
    type: 'object',
    properties: {
      [routing.field]: {
        type: 'string',
        enum: routing.values,
        ...(routing.condition?.trim() ? { description: routing.condition.trim() } : {}),
      },
      reason: { type: 'string' },
    },
    required: [routing.field],
  } as const;
}
