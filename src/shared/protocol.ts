import type { AgentFrontmatter } from '../schema/agent';
import type { Workflow, Issue } from '../schema/workflow';
import type { Chat, ChatMessage } from '../schema/chat';
import type { RunState } from '../schema/run';
import type { ProfileLink, ProfilePatch, ProfileRecord, RecordKind } from '../schema/profile';
import type { NormalizedEvent } from '../claude/StreamParser';
import type { GeneratedAgent } from '../chat/AgentGenerator';
import type { GeneratedWorkflow } from '../chat/WorkflowGenerator';
import type { Capabilities } from '../claude/Capabilities';

export interface CliStatusDto {
  found: boolean;
  path?: string;
  version?: string;
  supported: boolean;
  signedIn: boolean;
  authMethod?: string;
  error?: string;
  capabilities: Capabilities;
  checking?: boolean;
}

export interface SettingsDto {
  claudePath: string;
  autoOpenPanel: boolean;
  maxConcurrency: number;
  defaultModel: string;
  defaultEffort: string;
  sandbox: 'auto' | 'required' | 'off';
  agentTimeoutMinutes: number;
  loadUserClaudeConfig: boolean;
  maxAttachmentMB: number;
}

export interface AppState {
  /** The project open in VS Code; its chats and runs live in `<folder>/.aiwa/sessions`. */
  folder: string | null;
  /** The user's global folder with agents/, workflows/ and profile/; null until chosen. */
  dataFolder: string | null;
  /** False when no data folder is set or it cannot be reached (deleted, unplugged drive, …). */
  dataFolderReady: boolean;
  trusted: boolean;
  platform: string;
  cli: CliStatusDto;
  settings: SettingsDto;
  sandboxAvailable: boolean;
}

export interface AgentSummary {
  id: string;
  valid: boolean;
  error?: string;
  warnings: string[];
  mtime: number;
  name: string;
  model: string;
  effort: string;
  preset: string;
  color: string;
  description: string;
  usedBy: string[];
}
export interface AgentDetail {
  id: string;
  mtime: number;
  frontmatter: AgentFrontmatter;
  body: string;
  warnings: string[];
  usedBy: string[];
}

export interface WorkflowSummary {
  id: string;
  valid: boolean;
  error?: string;
  mtime: number;
  name: string;
  description: string;
  agentCount: number;
  issueCount: number;
  workflow?: Workflow;
  agentColors: Record<string, string>;
}
export interface WorkflowDetail {
  workflow: Workflow;
  mtime: number;
  agents: Record<string, { name: string; model: string; effort: string; color: string }>;
}

export interface ChatSummary {
  id: string;
  title: string;
  createdAt: string;
  status: 'idle' | 'running' | 'waiting' | 'done' | 'failed';
  updatedAt: number;
}
export interface AskQuestion {
  question: string;
  header?: string;
  multiSelect: boolean;
  options: { label: string; description?: string }[];
}
/** Something Claude needs from the user before it can go on: a decision, an approval, or a plan to approve. */
export interface AskRequest {
  id: string;
  chatId: string;
  kind: 'question' | 'permission' | 'plan';
  tool: string;
  title: string;
  /** Command, file path, diff preview or plan (Markdown) shown to the user. */
  detail?: string;
  questions?: AskQuestion[];
  /** Offer "don't ask again this session". */
  canRemember?: boolean;
}
export interface AskAnswer {
  allow: boolean;
  answers?: Record<string, string>;
  remember?: boolean;
  message?: string;
}

export interface ChatDetail {
  chat: Chat;
  messages: ChatMessage[];
  runs: RunState[];
  attachments: string[];
  /** Requests Claude is waiting on, and whether a chat turn is in progress. */
  pending: AskRequest[];
  freeRunning: boolean;
}

export interface ProfileDto {
  name: string;
  role: string;
  about: string;
  links: ProfileLink[];
  /** Set when networks.json cannot be read; links cannot be saved until it is fixed. */
  linksError?: string;
  /** Uploaded files, without the ones AIWA manages. */
  files: { name: string; size: number }[];
  /** Changes whenever the photo does; null = no photo. The image itself comes from `profile.photo`. */
  photo: string | null;
}
export interface AddedFiles {
  added: string[];
  skipped: { name: string; reason: string }[];
}
export interface ProfileRecords {
  /** Sorted, newest first. */
  records: ProfileRecord[];
  /** Items in the file that could not be read. They are kept in it. */
  invalid: number;
}

export interface SaveAgentParams {
  id: string | null;
  frontmatter: AgentFrontmatter;
  body: string;
  rename?: boolean;
}
export interface SendParams {
  chatId: string;
  /** `run`: a workflow, `agent`: a single agent, `chat`: free chat with Claude. */
  mode: 'run' | 'agent' | 'chat';
  workflowId?: string;
  agentId?: string;
  /** Run modes: give the entry agents a summary of the chat so far. */
  recap?: boolean;
  /** Free chat: let Claude read the user's profile for this message. */
  profile?: boolean;
  text: string;
}
export interface RerunParams {
  chatId: string;
  runId: string;
  nodeId: string;
  instructions?: string;
}
export type DecisionParams = { chatId: string; runId: string; nodeId: string } & (
  { kind: 'approve' } | { kind: 'reject'; feedback: string }
);

export interface Api {
  'state.get': { params: void; result: AppState };
  'cli.refresh': { params: void; result: CliStatusDto };
  'settings.set': { params: Partial<SettingsDto>; result: SettingsDto };
  /** Native folder picker; returns the chosen path (or null if cancelled) without saving it. */
  'data.browse': { params: { current?: string }; result: string | null };
  /** Validates, creates and saves the global data folder, and prepares `.aiwa/sessions` in the project. */
  'data.set': { params: { path: string }; result: AppState };
  'project.createSample': { params: void; result: void };
  /** Shows a picker of bundled examples and installs the chosen one; returns its title (or null if cancelled). */
  'project.addExample': { params: void; result: string | null };
  'project.openFolder': { params: void; result: void };
  'agents.list': { params: void; result: AgentSummary[] };
  'agents.get': { params: { id: string }; result: AgentDetail };
  'agents.save': { params: SaveAgentParams; result: { id: string; mtime: number; warnings: string[] } };
  'agents.delete': { params: { id: string }; result: void };
  'agents.duplicate': { params: { id: string }; result: { id: string } };
  /** Single-shot Claude call (Sonnet 5.5, medium) that turns a plain description into agent fields. */
  'agents.generate': { params: { description: string; current?: GeneratedAgent }; result: GeneratedAgent };
  'agents.openFile': { params: { id: string }; result: void };
  'workflows.list': { params: void; result: WorkflowSummary[] };
  'workflows.get': { params: { id: string }; result: WorkflowDetail };
  'workflows.save': { params: { workflow: Workflow }; result: { mtime: number; issues: Issue[] } };
  'workflows.create': { params: void; result: { id: string } };
  'workflows.duplicate': { params: { id: string }; result: { id: string } };
  'workflows.rename': { params: { id: string; name: string }; result: void };
  'workflows.delete': { params: { id: string }; result: void };
  'workflows.openFile': { params: { id: string }; result: void };
  /** Single-shot Claude call (Sonnet 5.5, low effort) that composes a workflow from the existing agents. */
  'workflows.generate': { params: { description: string; current?: Workflow }; result: GeneratedWorkflow };
  'workflows.validate': { params: { workflow: Workflow }; result: Issue[] };
  'profile.get': { params: void; result: ProfileDto };
  /** Saves only the given fields; the others keep what is on disk. */
  'profile.save': { params: ProfilePatch; result: void };
  /** The photo as a data URL. */
  'profile.photo': { params: void; result: string | null };
  /** Native image picker; false when cancelled. */
  'profile.setPhoto': { params: void; result: boolean };
  'profile.removePhoto': { params: void; result: void };
  /** Native file picker; copies the chosen files into the profile folder. */
  'profile.addFiles': { params: void; result: AddedFiles };
  'profile.deleteFile': { params: { name: string }; result: void };
  'profile.records': { params: { kind: RecordKind }; result: ProfileRecords };
  /** `id: null` adds a record. */
  'profile.saveRecord': { params: { kind: RecordKind; id: string | null; data: Record<string, unknown> }; result: { id: string } };
  'profile.deleteRecord': { params: { kind: RecordKind; id: string }; result: void };
  /** Native folder picker; returns the choice without saving it. */
  'profile.browseFolder': { params: { current?: string }; result: string | null };
  'chats.list': { params: void; result: ChatSummary[] };
  'chats.create': { params: { workflowId?: string } | void; result: { id: string } };
  'chats.get': { params: { id: string }; result: ChatDetail };
  'chats.rename': { params: { id: string; title: string }; result: void };
  'chats.delete': { params: { id: string }; result: void };
  'chats.send': { params: SendParams; result: void };
  'chats.detach': { params: { chatId: string; name: string }; result: void };
  'chats.attach': { params: { chatId: string; paths?: string[] }; result: string[] };
  'chats.setFree': {
    params: { chatId: string; model: string; effort: string; permissionMode?: Chat['freeChat']['permissionMode'] };
    result: void;
  };
  'chats.answer': { params: { chatId: string; id: string; answer: AskAnswer }; result: void };
  'chats.stopFree': { params: { chatId: string }; result: void };
  'runs.cancel': { params: { chatId: string; runId: string }; result: void };
  'runs.decide': { params: DecisionParams; result: void };
  'runs.resume': { params: { chatId: string; runId: string }; result: void };
  'runs.rerun': { params: RerunParams; result: { runId: string } };
  'runs.openFolder': { params: { chatId: string; runId: string; nodeId?: string }; result: void };
  'runs.openOutput': { params: { chatId: string; runId: string; nodeId: string }; result: void };
  'runs.readOutput': { params: { chatId: string; runId: string; nodeId: string }; result: string };
}
export type Method = keyof Api;

export type ReqMsg = { type: 'req'; id: number; method: Method; params: unknown };
export type ResMsg = { type: 'res'; id: number; ok: true; result: unknown } | { type: 'res'; id: number; ok: false; error: string };

export type HostEvent =
  | { type: 'evt'; name: 'changed'; data: { scope: 'agents' | 'workflows' | 'profile' | 'chats' | 'settings' } }
  | { type: 'evt'; name: 'run'; data: RunState }
  | { type: 'evt'; name: 'nodeEvent'; data: { runId: string; nodeId: string; event: NormalizedEvent } }
  | { type: 'evt'; name: 'chatMessage'; data: { chatId: string; message: ChatMessage } }
  | { type: 'evt'; name: 'freeStream'; data: { chatId: string; text: string; done?: boolean; running?: boolean; activity?: string } }
  | { type: 'evt'; name: 'chatAsk'; data: { request: AskRequest } }
  | { type: 'evt'; name: 'chatAskDone'; data: { chatId: string; id: string } }
  /** A chat was deleted (from the sidebar or the page); a page showing it goes back to "Start a chat". */
  | { type: 'evt'; name: 'chatDeleted'; data: { chatId: string } }
  | { type: 'evt'; name: 'cli'; data: CliStatusDto }
  | { type: 'evt'; name: 'navigate'; data: { route: string } };
export type HostToWebview = ResMsg | HostEvent;
