import type { Usage } from '../schema/run';
import type { PermissionPlan } from '../permissions/PermissionMapper';
import type { NormalizedEvent } from './StreamParser';
import type { Capabilities } from './Capabilities';

export interface AgentInvocation {
  label: string;
  cwd: string;
  userPrompt: string;
  systemPromptFile?: string;
  model: string;
  effort: string;
  sessionId: string;
  resume: boolean;
  plan: PermissionPlan;
  jsonSchema?: object;
  maxTurns?: number;
  timeoutMs: number;
  logFile?: string;
  loadUserConfig: boolean;
}

export const PERMISSION_MODES = ['manual', 'acceptEdits', 'plan', 'auto'] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

/** One interactive chat turn: Claude Code working in the project folder, asking the host about anything it may not do alone. */
export interface ChatInvocation {
  label: string;
  cwd: string;
  prompt: string;
  model: string;
  effort: string;
  permissionMode: PermissionMode;
  sessionId: string;
  resume: boolean;
  addDirs: string[];
  /** Rules for what this turn may not do, e.g. `Edit(//abs/folder/**)`. */
  deny?: string[];
}

/** A `can_use_tool` request from the CLI (this includes AskUserQuestion and ExitPlanMode). */
export interface PermissionRequest {
  requestId: string;
  tool: string;
  input: Record<string, unknown>;
  description?: string;
  suggestions?: unknown[];
  toolUseId?: string;
}
export type PermissionDecision =
  { behavior: 'allow'; updatedInput?: Record<string, unknown>; updatedPermissions?: unknown[] } | { behavior: 'deny'; message: string };

export interface ChatHandlers {
  onEvent: (e: NormalizedEvent) => void;
  onPermission: (req: PermissionRequest) => Promise<PermissionDecision>;
  /** The CLI withdrew a pending request (e.g. it was interrupted). */
  onCancel?: (requestId: string) => void;
}

export type FailureKind = 'usage-limit' | 'timeout' | 'cancelled' | 'crash' | 'other';

export interface AgentResult {
  ok: boolean;
  exitCode: number | null;
  text: string;
  structured?: unknown;
  usage: Usage;
  sessionId?: string;
  error?: { kind: FailureKind; message: string };
}

export interface AgentRunner {
  capabilities: Capabilities;
  run(inv: AgentInvocation, onEvent: (e: NormalizedEvent) => void, signal: AbortSignal): Promise<AgentResult>;
  /** Interactive chat turn with permission prompts answered by the host. Absent in simple runners. */
  chat?(inv: ChatInvocation, h: ChatHandlers, signal: AbortSignal): Promise<AgentResult>;
}
