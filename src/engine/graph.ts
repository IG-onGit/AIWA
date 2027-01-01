import type { Workflow, WorkflowEdge } from '../schema/workflow';
import { adjacency, reachable } from '../schema/workflow';

export const incomingForward = (wf: Workflow, id: string): WorkflowEdge[] => wf.edges.filter((e) => e.target === id && !e.loop);
/** An agent that the Start node feeds directly (and that is not a child of a manager): where a run's input enters the workflow. */
export function isEntryAgent(wf: Workflow, id: string): boolean {
  const inc = incomingForward(wf, id);
  return inc.length > 0 && inc.every((e) => e.kind !== 'delegate' && wf.nodes.find((n) => n.id === e.source)?.type === 'start');
}
export const outgoing = (wf: Workflow, id: string): WorkflowEdge[] => wf.edges.filter((e) => e.source === id);

/** Node plus everything reachable from it via forward (non-loop) edges. */
export function downstreamClosure(wf: Workflow, id: string): Set<string> {
  return reachable([id], adjacency(wf.edges.filter((e) => !e.loop)));
}

/** All transitive predecessors via forward edges. */
export function upstreamClosure(wf: Workflow, id: string): Set<string> {
  const s = reachable(
    [id],
    adjacency(
      wf.edges.filter((e) => !e.loop),
      true,
    ),
  );
  s.delete(id);
  return s;
}

export type AnyNode = Workflow['nodes'][number];

/** Edges leaving the bottom port: this node's children. */
export const delegateEdges = (wf: Workflow, id: string): WorkflowEdge[] => wf.edges.filter((e) => e.source === id && e.kind === 'delegate');
export const managerChildren = (wf: Workflow, id: string): string[] => [...new Set(delegateEdges(wf, id).map((e) => e.target))];
/** An agent with anything connected to its bottom port is a manager of those child agents. */
export const isManager = (wf: Workflow, node: AnyNode): boolean => node.type === 'agent' && delegateEdges(wf, node.id).length > 0;
export const managersOf = (wf: Workflow, id: string): string[] =>
  wf.edges.filter((e) => e.target === id && e.kind === 'delegate').map((e) => e.source);

export function delegationSchema(children: string[]) {
  return {
    type: 'object',
    properties: {
      assignments: {
        type: 'object',
        properties: Object.fromEntries(children.map((c) => [c, { type: 'string' }])),
        additionalProperties: false,
      },
    },
    required: ['assignments'],
  } as const;
}
