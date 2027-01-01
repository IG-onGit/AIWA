import type { Workflow } from './workflow';
import type { AgentFrontmatter } from './agent';

export type NodeStatus =
  'pending' | 'queued' | 'delegating' | 'waiting_approval' | 'running' | 'succeeded' | 'failed' | 'skipped' | 'cancelled';
export type RunStatus = 'running' | 'paused' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
export type EdgeState = 'pending' | 'active' | 'dead';

export interface Usage {
  durationMs?: number;
  numTurns?: number;
  /** CLI's own estimate; subscription usage is not billed per call. */
  totalCostUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
}

export interface NodeState {
  status: NodeStatus;
  iteration: number;
  claudeSessionId?: string;
  /** Model id reported by the CLI for this node's latest run. */
  modelUsed?: string;
  startedAt?: string;
  endedAt?: string;
  exitCode?: number | null;
  usage?: Usage;
  verdict?: string;
  warning?: string;
  error?: string;
  errorKind?: string;
  feedback?: string;
  extraInstructions?: string;
  attempts: number;
  /** Set when the node is activated by a "continue-to" exhaustion rather than by its edges. */
  forced?: boolean;
  /** Stopper reached via loop exhaustion: node ids whose output is the result (the loop's target). */
  feedFrom?: string[];
  /** Resume the previous Claude session on the next invocation (loop feedback / approval rejection). */
  resumeNext?: boolean;
  /** Managers: 'plan' (delegate) then 'summarize' (after the children reported back). */
  phase?: 'plan' | 'summarize';
  /** Manager nodes: the task each child was given in the latest delegation (node id → task). */
  delegations?: Record<string, string>;
  /** Child nodes: the task delegated by their manager. */
  assignment?: string;
  /** Child failure / "blocked" reports waiting to be delivered to this (manager) node. */
  pendingReports?: string[];
  /** Number of times this manager was re-run because a child reported a problem. */
  escalations?: number;
  /** Child nodes: why it handed the work back to its manager. */
  report?: string;
}

export interface AgentSnapshot {
  id: string;
  frontmatter: AgentFrontmatter;
  body: string;
}

export interface RunState {
  schemaVersion: 1;
  id: string;
  chatId: string;
  workflowId: string;
  status: RunStatus;
  task: string;
  startedAt: string;
  endedAt?: string;
  error?: string;
  workflow: Workflow;
  agents: Record<string, AgentSnapshot>;
  nodes: Record<string, NodeState>;
  edges: Record<string, EdgeState>;
  loopCounts: Record<string, number>;
  totalAgentRuns: number;
  attachments: string[];
  endReached: boolean;
  rerunOf?: string;
  /** Summary of the chat before this run, handed to the entry agents (frozen at launch). */
  recap?: string;
}

export const ACTIVE_NODE: NodeStatus[] = ['queued', 'running', 'delegating', 'waiting_approval'];
