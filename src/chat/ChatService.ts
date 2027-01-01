import * as fs from 'fs/promises';
import * as fssync from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { ChatSchema } from '../schema/chat';
import type { Chat, ChatMessage, MessageType } from '../schema/chat';
import type { RunState } from '../schema/run';
import { WorkflowSchema } from '../schema/workflow';
import type { Workflow } from '../schema/workflow';
import { WorkflowEngine } from '../engine/WorkflowEngine';
import type { AgentRunner } from '../claude/types';
import { generateAgent, runOneShot } from './AgentGenerator';
import type { GeneratedAgent } from './AgentGenerator';
import { generateWorkflow } from './WorkflowGenerator';
import type { GeneratedWorkflow } from './WorkflowGenerator';
import { buildRecapPrompt, fallbackRecap, freeChatNote, transcriptLine } from './recap';
import type { AskAnswer, AskQuestion, AskRequest, ChatDetail, ChatSummary, HostEvent } from '../shared/protocol';
import type { PermissionDecision, PermissionRequest } from '../claude/types';
import { summarizeInput } from '../claude/StreamParser';
import { blockRules, editRules } from '../permissions/PermissionMapper';
import { profileGuide } from '../shared/profileGuide';
import { ProjectStore, assertSafeId, readText, writeAtomic } from '../store/ProjectStore';
import type { AgentRepo } from '../store/AgentRepo';
import type { WorkflowRepo } from '../store/WorkflowRepo';

export interface HostUi {
  trash(p: string): Promise<void>;
  pickFiles(): Promise<string[]>;
  confirmRun(summary: string): Promise<boolean>;
  isTrusted(): boolean;
}

export interface ChatServiceDeps {
  store: ProjectStore;
  agents: AgentRepo;
  workflows: WorkflowRepo;
  runner: AgentRunner;
  ui: HostUi;
  emit: (e: HostEvent) => void;
  settings: () => {
    maxConcurrency: number;
    timeoutMinutes: number;
    sandbox: 'auto' | 'required' | 'off';
    loadUserConfig: boolean;
    maxAttachmentMB: number;
    defaultModel: string;
    defaultEffort: string;
  };
  sandboxAvailable: boolean;
  log: (level: 'info' | 'warn' | 'error', msg: string) => void;
}

/** A single agent is run as a three-node workflow (Start, the agent, Stop). Its id starts with this, so its messages can say "agent". */
const SINGLE_AGENT = 'single-agent-';
const agentRunInfo = (wf: Workflow) =>
  wf.id.startsWith(SINGLE_AGENT) ? { agentId: wf.id.slice(SINGLE_AGENT.length), agentName: wf.name } : {};

const stamp = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
};

export class ChatService {
  readonly engine: WorkflowEngine;
  private lastStatus = new Map<string, Record<string, string>>();
  private pending = new Map<string, NodeJS.Timeout>();
  /** Chat turns in progress, with the requests Claude is waiting on. */
  private free = new Map<
    string,
    { abort: AbortController; asks: Map<string, { req: AskRequest; raw: PermissionRequest; resolve: (d: PermissionDecision) => void }> }
  >();

  constructor(private d: ChatServiceDeps) {
    this.engine = new WorkflowEngine({
      runner: d.runner,
      projectRoot: d.store.root,
      profileDir: () => this.profileDir(),
      sandboxAvailable: d.sandboxAvailable,
      globalConcurrency: () => d.settings().maxConcurrency,
      timeoutMinutes: () => d.settings().timeoutMinutes,
      defaults: () => ({ model: d.settings().defaultModel, effort: d.settings().defaultEffort }),
      sandbox: () => d.settings().sandbox,
      loadUserConfig: () => d.settings().loadUserConfig,
      log: d.log,
      onChange: (s) => this.onRunChange(s),
      onNodeEvent: (runId, nodeId, event) => d.emit({ type: 'evt', name: 'nodeEvent', data: { runId, nodeId, event } }),
      onApprovalRequest: (runId, nodeId) => {
        const s = this.engine.get(runId);
        if (s) void this.append(s.chatId, 'approval_request', { runId, nodeId });
      },
    });
  }

  /** The user's profile folder, when there is one (the data folder may be unset or on a missing drive). */
  private profileDir(): string | undefined {
    const dir = this.d.store.dataRoot && this.d.store.profileDir;
    return dir && fssync.existsSync(dir) ? dir : undefined;
  }

  /* ───────── chats ───────── */

  private chatFile(id: string) {
    return path.join(this.d.store.sessionDir(id), 'chat.json');
  }
  private msgFile(id: string) {
    return path.join(this.d.store.sessionDir(id), 'messages.jsonl');
  }

  async readChat(id: string): Promise<Chat> {
    return ChatSchema.parse(JSON.parse(await readText(this.chatFile(id))));
  }
  async writeChat(c: Chat) {
    await writeAtomic(this.chatFile(c.id), JSON.stringify(c, null, 2) + '\n');
  }

  async create(): Promise<string> {
    const id = `${stamp()}_${randomUUID().slice(0, 6)}`;
    const dir = this.d.store.sessionDir(id);
    await fs.mkdir(path.join(dir, 'attachments'), { recursive: true });
    await fs.mkdir(path.join(dir, 'free'), { recursive: true });
    await this.writeChat(
      ChatSchema.parse({
        id,
        title: 'New chat',
        createdAt: new Date().toISOString(),
        freeChat: { claudeSessionId: null, model: this.d.settings().defaultModel, effort: this.d.settings().defaultEffort },
      }),
    );
    await fs.writeFile(this.msgFile(id), '', 'utf8');
    this.d.emit({ type: 'evt', name: 'changed', data: { scope: 'chats' } });
    return id;
  }

  async list(): Promise<ChatSummary[]> {
    let ids: string[];
    try {
      ids = (await fs.readdir(this.d.store.sessionsDir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
    } catch {
      return [];
    }
    const out: ChatSummary[] = [];
    for (const id of ids) {
      try {
        const chat = await this.readChat(id);
        const st = await fs.stat(this.msgFile(id)).catch(() => fs.stat(this.chatFile(id)));
        out.push({ id, title: chat.title, createdAt: chat.createdAt, updatedAt: st.mtimeMs, status: await this.statusOf(chat) });
      } catch {
        /* not a chat folder */
      }
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  private async statusOf(chat: Chat): Promise<ChatSummary['status']> {
    const last = chat.runs[chat.runs.length - 1];
    if (!last) return 'idle';
    const s = this.engine.get(last) ?? (await this.readRun(chat.id, last));
    if (!s) return 'idle';
    if (s.status === 'running' || s.status === 'paused')
      return Object.values(s.nodes).some((n) => n.status === 'waiting_approval') ? 'waiting' : 'running';
    return s.status === 'succeeded' ? 'done' : s.status === 'failed' || s.status === 'interrupted' ? 'failed' : 'idle';
  }

  async get(id: string): Promise<ChatDetail> {
    const chat = await this.readChat(id);
    let messages: ChatMessage[] = [];
    try {
      messages = (await readText(this.msgFile(id)))
        .split('\n')
        .filter(Boolean)
        .flatMap((l) => {
          try {
            return [JSON.parse(l) as ChatMessage];
          } catch {
            return [];
          }
        })
        .slice(-1000);
    } catch {
      /* new */
    }
    const runs: RunState[] = [];
    for (const r of chat.runs) {
      const s = this.engine.get(r) ?? (await this.readRun(id, r));
      if (s) runs.push(s);
    }
    let attachments: string[] = [];
    try {
      attachments = await fs.readdir(path.join(this.d.store.sessionDir(id), 'attachments'));
    } catch {
      /* none */
    }
    const f = this.free.get(id);
    return { chat, messages, runs, attachments, pending: f ? [...f.asks.values()].map((a) => a.req) : [], freeRunning: !!f };
  }

  async rename(id: string, title: string) {
    const c = await this.readChat(id);
    await this.writeChat({ ...c, title: title.trim() || c.title });
    this.d.emit({ type: 'evt', name: 'changed', data: { scope: 'chats' } });
  }

  async remove(id: string) {
    const c = await this.readChat(id);
    for (const r of c.runs) if (this.engine.isActive(r)) throw new Error('A run is still active in this chat. Stop it first.');
    await this.d.ui.trash(this.d.store.sessionDir(id));
    this.d.emit({ type: 'evt', name: 'chatDeleted', data: { chatId: id } });
    this.d.emit({ type: 'evt', name: 'changed', data: { scope: 'chats' } });
  }

  async setFree(id: string, model: string, effort: string, permissionMode?: Chat['freeChat']['permissionMode']) {
    const c = await this.readChat(id);
    await this.writeChat({
      ...c,
      freeChat: {
        ...c.freeChat,
        model,
        effort: effort as Chat['freeChat']['effort'],
        permissionMode: permissionMode ?? c.freeChat.permissionMode,
      },
    });
  }

  async append(chatId: string, type: MessageType, payload: Record<string, unknown> = {}): Promise<ChatMessage> {
    const message: ChatMessage = { id: randomUUID(), ts: new Date().toISOString(), type, ...payload };
    await fs.appendFile(this.msgFile(chatId), JSON.stringify(message) + '\n', 'utf8');
    this.d.emit({ type: 'evt', name: 'chatMessage', data: { chatId, message } });
    return message;
  }

  /* ───────── attachments ───────── */

  async attach(chatId: string, paths?: string[]): Promise<string[]> {
    const files = paths?.length ? paths : await this.d.ui.pickFiles();
    const dir = path.join(this.d.store.sessionDir(chatId), 'attachments');
    await fs.mkdir(dir, { recursive: true });
    const added: string[] = [];
    for (const src of files) {
      const st = await fs.stat(src);
      if (!st.isFile()) continue;
      if (st.size > this.d.settings().maxAttachmentMB * 1024 * 1024)
        this.d.log('warn', `Attachment ${src} is larger than ${this.d.settings().maxAttachmentMB} MB.`);
      const ext = path.extname(src),
        base = path.basename(src, ext);
      let name = base + ext,
        n = 2;
      while (fssync.existsSync(path.join(dir, name))) name = `${base} (${n++})${ext}`;
      await fs.copyFile(src, path.join(dir, name));
      added.push(name);
      await this.append(chatId, 'attachment_added', { name, size: st.size });
    }
    return added;
  }

  async detach(chatId: string, name: string): Promise<void> {
    const dir = path.join(this.d.store.sessionDir(chatId), 'attachments');
    const file = path.join(dir, path.basename(name));
    if (path.dirname(file) !== dir) throw new Error('Invalid attachment name.');
    await fs.rm(file, { force: true });
  }

  private async attachmentPaths(chatId: string): Promise<string[]> {
    const dir = path.join(this.d.store.sessionDir(chatId), 'attachments');
    try {
      return (await fs.readdir(dir)).map((f) => path.join(dir, f));
    } catch {
      return [];
    }
  }

  /* ───────── runs ───────── */

  async readRun(chatId: string, runId: string): Promise<RunState | undefined> {
    try {
      return JSON.parse(await readText(path.join(this.d.store.sessionDir(chatId), 'runs', assertSafeId(runId), 'run.json')));
    } catch {
      return undefined;
    }
  }

  private async nextRunId(chatId: string, workflowId: string): Promise<string> {
    let n = 1;
    try {
      n = (await fs.readdir(path.join(this.d.store.sessionDir(chatId), 'runs'))).length + 1;
    } catch {
      /* first */
    }
    return `run-${String(n).padStart(4, '0')}_${workflowId}`;
  }

  private async guardRun(agentIds: string[], agents: Record<string, import('../schema/agent').Agent>) {
    if (!this.d.ui.isTrusted()) throw new Error('Workflows cannot run in Restricted Mode. Trust this workspace first.');
    const shell = agentIds.filter(
      (a) =>
        agents[a]?.frontmatter.permissions.shell &&
        agents[a].frontmatter.permissions.preset !== 'isolated' &&
        agents[a].frontmatter.permissions.preset !== 'session-reader',
    );
    const project = agentIds.filter(
      (a) =>
        (agents[a] && ['project-reader', 'project-editor'].includes(agents[a].frontmatter.permissions.preset)) ||
        agents[a]?.frontmatter.permissions.projectAccess === 'write',
    );
    const profile = (access: 'read' | 'write') => agentIds.filter((a) => agents[a]?.frontmatter.permissions.profileAccess === access);
    const [reads, edits] = [profile('read'), profile('write')];
    if (shell.length || project.length || reads.length || edits.length) {
      // This text is also the key of "don't ask again": the profile part is only there when an agent uses the profile.
      const ok = await this.d.ui.confirmRun(
        `${shell.length} agent(s) request shell access (${shell.join(', ') || '–'}); ${project.length} request project file access (${project.join(', ') || '–'}).` +
          (reads.length ? ` ${reads.length} may read your profile (${reads.join(', ')}).` : '') +
          (edits.length ? ` ${edits.length} may read and edit your profile (${edits.join(', ')}).` : ''),
      );
      if (!ok) throw new Error('Run cancelled.');
    }
  }

  /** One thing at a time: while a workflow runs in a chat, nothing else can be sent in it. */
  private async assertNoActiveRun(chatId: string) {
    const chat = await this.readChat(chatId);
    if (chat.runs.some((r) => this.engine.isActive(r)))
      throw new Error('A workflow is still running in this chat. Wait until it finishes, or stop it first.');
  }

  async launchRun(chatId: string, workflowId: string, task: string, opts: { recap?: boolean } = {}): Promise<string> {
    await this.assertNoActiveRun(chatId);
    const wf = (await this.d.workflows.get(workflowId)).workflow;
    return this.startRun(chatId, wf, await this.d.agents.loadAll(), task, opts);
  }

  /** Runs one agent on its own: the same machinery as a workflow (run card, permission check, result message). */
  async launchAgentRun(chatId: string, agentId: string, task: string, opts: { recap?: boolean } = {}): Promise<string> {
    await this.assertNoActiveRun(chatId);
    const agent = (await this.d.agents.loadAll())[agentId];
    if (!agent) throw new Error(`Agent "${agentId}" was not found or its file is invalid.`);
    const wf = WorkflowSchema.parse({
      id: SINGLE_AGENT + agentId,
      name: agent.frontmatter.name,
      description: `Runs the agent "${agent.frontmatter.name}" on its own.`,
      nodes: [
        { id: 'start', type: 'start', position: { x: 0, y: 0 } },
        { id: 'n1', type: 'agent', agentId, position: { x: 160, y: 0 } },
        { id: 'end', type: 'end', position: { x: 380, y: 0 } },
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'n1' },
        { id: 'e2', source: 'n1', target: 'end' },
      ],
    });
    return this.startRun(chatId, wf, { [agentId]: agent }, task, opts);
  }

  private async startRun(
    chatId: string,
    wf: Workflow,
    agents: Record<string, import('../schema/agent').Agent>,
    task: string,
    opts: { recap?: boolean } = {},
  ): Promise<string> {
    const workflowId = wf.id;
    const chat = await this.readChat(chatId);
    await this.guardRun(
      wf.nodes.flatMap((n) => (n.type === 'agent' ? [n.agentId] : [])),
      agents,
    );
    // After the permission check, so declining it does not cost a Claude call. Nothing to pass in an empty chat.
    const recap = opts.recap ? await this.buildRecap(chatId) : undefined;
    const runId = await this.nextRunId(chatId, workflowId);
    const sessionDir = this.d.store.sessionDir(chatId);
    const attachmentsDir = path.join(sessionDir, 'attachments');
    await fs.mkdir(attachmentsDir, { recursive: true });
    await this.writeChat({ ...chat, runs: [...chat.runs, runId], title: chat.title === 'New chat' ? titleFrom(task) : chat.title });
    await this.append(chatId, 'run_started', { runId, workflowId, task, ...agentRunInfo(wf), ...(recap ? { recap: true } : {}) });
    await this.engine.start({
      chatId,
      sessionDir,
      runId,
      workflow: wf,
      agents,
      task,
      recap,
      attachments: await this.attachmentPaths(chatId),
      attachmentsDir,
    });
    this.d.emit({ type: 'evt', name: 'changed', data: { scope: 'chats' } });
    return runId;
  }

  /* ───────── chat recap ───────── */

  private recapFile(chatId: string) {
    return path.join(this.d.store.sessionDir(chatId), 'recap.json');
  }
  private async readMessages(chatId: string): Promise<ChatMessage[]> {
    try {
      return (await readText(this.msgFile(chatId)))
        .split('\n')
        .filter(Boolean)
        .flatMap((l) => {
          try {
            return [JSON.parse(l) as ChatMessage];
          } catch {
            return [];
          }
        });
    } catch {
      return [];
    }
  }

  /**
   * A summary of the chat so far, written by Claude with the chat's own model and effort (the selectors at the top of the chat).
   * It is kept in recap.json and only brought up to date with the messages that are new since, so asking again without
   * new messages is instant and a later ask summarises just the new part.
   */
  async buildRecap(chatId: string): Promise<string | undefined> {
    const messages = await this.readMessages(chatId);
    let cache: { upTo: string; text: string } | undefined;
    try {
      cache = JSON.parse(await readText(this.recapFile(chatId)));
    } catch {
      /* no recap yet */
    }
    const from = cache ? messages.findIndex((m) => m.id === cache!.upTo) + 1 : 0;
    const fresh = messages.slice(from).flatMap((m) => transcriptLine(m) ?? []);
    if (!fresh.length) return cache?.text;
    const chat = await this.readChat(chatId);
    const st = this.d.settings();
    try {
      const text = (
        await runOneShot(this.d.runner, buildRecapPrompt(cache?.text, fresh.join('\n\n')), {
          label: 'aiwa:recap',
          model: chat.freeChat.model,
          effort: chat.freeChat.effort,
          projectRoot: this.d.store.root,
          sandbox: st.sandbox,
          sandboxAvailable: this.d.sandboxAvailable,
          loadUserConfig: st.loadUserConfig,
        })
      ).trim();
      if (!text) throw new Error('Claude returned an empty recap.');
      await writeAtomic(
        this.recapFile(chatId),
        JSON.stringify(
          { upTo: messages[messages.length - 1].id, text, model: chat.freeChat.model, effort: chat.freeChat.effort },
          null,
          2,
        ) + '\n',
      );
      return text;
    } catch (e) {
      // The run should not fail because the summary did: pass the newest messages as they are, and try again next time.
      this.d.log('warn', `Chat recap: ${(e as Error).message}; passing the latest messages instead.`);
      return fallbackRecap(cache?.text, fresh);
    }
  }

  async rerun(chatId: string, runId: string, nodeId: string, instructions?: string): Promise<string> {
    const old = this.engine.get(runId) ?? (await this.readRun(chatId, runId));
    if (!old) throw new Error('Run not found.');
    if (this.engine.isActive(runId)) throw new Error('Stop the run before re-running a node.');
    const chat = await this.readChat(chatId);
    const agents = Object.fromEntries(Object.values(old.agents).map((a) => [a.id, a]));
    await this.guardRun(
      old.workflow.nodes.flatMap((n) => (n.type === 'agent' ? [n.agentId] : [])),
      agents,
    );
    const newId = await this.nextRunId(chatId, old.workflowId);
    const sessionDir = this.d.store.sessionDir(chatId);
    await this.writeChat({ ...chat, runs: [...chat.runs, newId] });
    await this.append(chatId, 'run_started', {
      runId: newId,
      workflowId: old.workflowId,
      task: old.task,
      ...agentRunInfo(old.workflow),
      rerunOf: runId,
      fromNode: nodeId,
    });
    await this.engine.start({
      chatId,
      sessionDir,
      runId: newId,
      workflow: old.workflow,
      agents,
      task: old.task,
      recap: old.recap,
      attachments: await this.attachmentPaths(chatId),
      attachmentsDir: path.join(sessionDir, 'attachments'),
      seed: { state: old, fromNodeId: nodeId, instructions },
    });
    return newId;
  }

  async resumeRun(chatId: string, runId: string) {
    const s = this.engine.get(runId) ?? (await this.readRun(chatId, runId));
    if (!s) throw new Error('Run not found.');
    if (!this.d.ui.isTrusted()) throw new Error('Restricted Mode: cannot run workflows.');
    const dir = this.d.store.sessionDir(chatId);
    // Runs store absolute paths; point them at this chat's folder in case the project was moved or imported.
    if (!this.engine.isActive(runId)) s.attachments = s.attachments.map((a) => path.join(dir, 'attachments', path.basename(a)));
    await this.engine.resume(s, dir, path.join(dir, 'attachments'));
  }

  /** On startup: runs left in `running`/`paused` state by a previous session are marked interrupted. */
  async markInterrupted() {
    for (const c of await this.list()) {
      const chat = await this.readChat(c.id).catch(() => undefined);
      if (!chat) continue;
      for (const rid of chat.runs) {
        if (this.engine.isActive(rid)) continue;
        const s = await this.readRun(c.id, rid);
        if (s && s.status === 'running') {
          s.status = 'interrupted';
          for (const n of Object.values(s.nodes))
            if (n.status === 'running' || n.status === 'queued') {
              n.status = 'failed';
              n.errorKind = 'interrupted';
              n.error = 'Interrupted by restart.';
            }
          await writeAtomic(path.join(this.d.store.sessionDir(c.id), 'runs', rid, 'run.json'), JSON.stringify(s, null, 2));
        }
      }
    }
  }

  runDir(chatId: string, runId: string) {
    return path.join(this.d.store.sessionDir(chatId), 'runs', assertSafeId(runId));
  }

  async nodeDir(chatId: string, runId: string, nodeId: string): Promise<string> {
    const s = this.engine.get(runId) ?? (await this.readRun(chatId, runId));
    const n = s?.workflow.nodes.find((x) => x.id === nodeId);
    if (!s || !n || n.type === 'start') throw new Error('Unknown node.');
    if (n.type === 'end') return path.join(this.runDir(chatId, runId), 'final', nodeId);
    return path.join(this.runDir(chatId, runId), 'agents', `${nodeId}_${n.agentId}`);
  }

  /** The result of a successful run arrives as its own chat message, like an answer, not inside the run card. */
  private async publishFinal(s: RunState) {
    for (const n of s.workflow.nodes) {
      if (n.type !== 'end' || s.nodes[n.id]?.status !== 'succeeded') continue;
      const file = path.join(this.runDir(s.chatId, s.id), 'final', n.id, 'output.md');
      const text = (await fs.readFile(file, 'utf8').catch(() => '')).trim();
      if (text)
        await this.append(s.chatId, 'run_output', {
          runId: s.id,
          nodeId: n.id,
          workflowId: s.workflow.id,
          text,
          warning: s.nodes[n.id].warning,
          ...agentRunInfo(s.workflow),
        });
    }
  }

  private onRunChange(s: RunState) {
    const prev = this.lastStatus.get(s.id) ?? {};
    const next: Record<string, string> = {};
    for (const [id, n] of Object.entries(s.nodes)) {
      next[id] = n.status;
      if (
        prev[id] !== n.status &&
        ['running', 'delegating', 'succeeded', 'failed', 'waiting_approval'].includes(n.status) &&
        s.workflow.nodes.find((x) => x.id === id)?.type === 'agent'
      ) {
        void this.append(s.chatId, 'run_event', { runId: s.id, nodeId: id, status: n.status, iteration: n.iteration, error: n.error });
      }
    }
    const runStatusKey = '__run';
    next[runStatusKey] = s.status;
    if (prev[runStatusKey] !== s.status && ['succeeded', 'failed', 'cancelled', 'paused'].includes(s.status)) {
      void this.append(s.chatId, 'run_finished', { runId: s.id, status: s.status, error: s.error });
      if (s.status === 'succeeded') void this.publishFinal(s).catch((e) => this.d.log('error', `Final output: ${(e as Error).message}`));
      this.d.emit({ type: 'evt', name: 'changed', data: { scope: 'chats' } });
    }
    this.lastStatus.set(s.id, next);
    if (!this.pending.has(s.id)) {
      this.pending.set(
        s.id,
        setTimeout(() => {
          this.pending.delete(s.id);
          const cur = this.engine.get(s.id);
          if (cur) this.d.emit({ type: 'evt', name: 'run', data: cur });
        }, 80),
      );
    }
  }

  /* ───────── free chat ───────── */

  generateAgent(description: string, current?: GeneratedAgent): Promise<GeneratedAgent> {
    if (!this.d.ui.isTrusted()) throw new Error('Generating agents is disabled in Restricted Mode.');
    const st = this.d.settings();
    return generateAgent(
      this.d.runner,
      description,
      {
        projectRoot: this.d.store.root,
        sandbox: st.sandbox,
        sandboxAvailable: this.d.sandboxAvailable,
        loadUserConfig: st.loadUserConfig,
      },
      current,
    );
  }

  async generateWorkflow(description: string, current?: import('../schema/workflow').Workflow): Promise<GeneratedWorkflow> {
    if (!this.d.ui.isTrusted()) throw new Error('Generating workflows is disabled in Restricted Mode.');
    const st = this.d.settings();
    const agents = (await this.d.agents.list())
      .filter((a) => a.valid)
      .map((a) => ({ id: a.id, name: a.name, description: a.description, model: a.model }));
    return generateWorkflow(
      this.d.runner,
      description,
      agents,
      {
        projectRoot: this.d.store.root,
        sandbox: st.sandbox,
        sandboxAvailable: this.d.sandboxAvailable,
        loadUserConfig: st.loadUserConfig,
      },
      current,
    );
  }

  /* ───────── free chat: Claude Code in the project folder ───────── */

  private toAsk(chatId: string, raw: PermissionRequest): AskRequest {
    const id = raw.requestId;
    if (raw.tool === 'AskUserQuestion') {
      const qs = Array.isArray(raw.input.questions) ? (raw.input.questions as Record<string, unknown>[]) : [];
      const questions: AskQuestion[] = qs.map((q) => ({
        question: String(q.question ?? ''),
        header: typeof q.header === 'string' ? q.header : undefined,
        multiSelect: !!q.multiSelect,
        options: (Array.isArray(q.options) ? (q.options as Record<string, unknown>[]) : []).map((o) => ({
          label: String(o.label ?? ''),
          description: typeof o.description === 'string' ? o.description : undefined,
        })),
      }));
      return { id, chatId, kind: 'question', tool: raw.tool, title: 'Claude has a question', questions };
    }
    if (raw.tool === 'ExitPlanMode')
      return {
        id,
        chatId,
        kind: 'plan',
        tool: raw.tool,
        title: 'Approve this plan?',
        detail: String(raw.input.plan ?? ''),
        canRemember: !!raw.suggestions?.length,
      };
    const i = raw.input;
    let detail = summarizeInput(i);
    if (typeof i.command === 'string') detail = i.command;
    else if (typeof i.old_string === 'string' && typeof i.new_string === 'string')
      detail = `${i.file_path}\n\n- ${String(i.old_string).split('\n').join('\n- ')}\n+ ${String(i.new_string).split('\n').join('\n+ ')}`;
    else if (typeof i.content === 'string') detail = `${i.file_path}\n\n${i.content}`;
    return {
      id,
      chatId,
      kind: 'permission',
      tool: raw.tool,
      title: `Allow ${raw.tool}?`,
      detail: detail.length > 4000 ? detail.slice(0, 4000) + '\n…' : detail,
      canRemember: !!raw.suggestions?.length,
    };
  }

  private askSummary(r: AskRequest, a: AskAnswer): string {
    if (r.kind === 'question')
      return a.allow
        ? `Answered: ${
            Object.entries(a.answers ?? {})
              .map(([q, v]) => `${q} → ${v}`)
              .join('; ') || '(no answer)'
          }`
        : 'Skipped the question';
    const what = r.kind === 'plan' ? 'plan' : `${r.tool}${r.detail ? ` ${r.detail.split('\n')[0].slice(0, 100)}` : ''}`;
    return a.allow ? `Approved ${what}${a.remember ? ' (and similar actions this session)' : ''}` : `Denied ${what}`;
  }

  async answer(chatId: string, id: string, a: AskAnswer) {
    const f = this.free.get(chatId);
    const ask = f?.asks.get(id);
    if (!f || !ask) throw new Error('This request is no longer pending.');
    f.asks.delete(id);
    const { req, raw } = ask;
    let d: PermissionDecision;
    if (!a.allow) {
      d = {
        behavior: 'deny',
        message:
          a.message ||
          (req.kind === 'question'
            ? 'The user cancelled the decision and chose not to answer these questions.'
            : req.kind === 'plan'
              ? 'The user wants changes to the plan. Keep planning.'
              : 'The user denied this action.'),
      };
    } else if (req.kind === 'question') {
      d = { behavior: 'allow', updatedInput: { ...raw.input, answers: a.answers ?? {} } };
    } else {
      d = {
        behavior: 'allow',
        updatedInput: raw.input,
        ...(a.remember && raw.suggestions?.length ? { updatedPermissions: raw.suggestions } : {}),
      };
    }
    ask.resolve(d);
    this.d.emit({ type: 'evt', name: 'chatAskDone', data: { chatId, id } });
    if (req.kind === 'question' && !a.allow) {
      // Skipping a question is something the user said: it appears as their own message in the chat.
      const asked = (req.questions ?? []).map((q) => `"${q.question}"`).join('; ');
      await this.append(chatId, 'user_message', { text: `I cancelled the decision${asked ? `: ${asked}` : ''}`, skippedQuestion: true });
    } else await this.append(chatId, 'ask_decision', { text: this.askSummary(req, a), kind: req.kind, allow: a.allow });
  }

  /** Interrupts the running chat turn; pending requests are declined. */
  async stopFree(chatId: string) {
    const f = this.free.get(chatId);
    if (!f) return;
    for (const [id, ask] of f.asks) {
      ask.resolve({ behavior: 'deny', message: 'The user stopped the session.' });
      this.d.emit({ type: 'evt', name: 'chatAskDone', data: { chatId, id } });
    }
    f.asks.clear();
    f.abort.abort();
  }

  async sendFree(chatId: string, text: string, opts: { profile?: boolean } = {}) {
    await this.assertNoActiveRun(chatId);
    if (this.free.has(chatId)) throw new Error('Claude is still working on the previous message.');
    if (!this.d.ui.isTrusted()) throw new Error('Chat is disabled in Restricted Mode.');
    if (!this.d.runner.chat) throw new Error('This Claude Code integration does not support interactive chat.');
    const state = { abort: new AbortController(), asks: new Map() as NonNullable<ReturnType<typeof this.free.get>>['asks'] };
    this.free.set(chatId, state);
    const emitStream = (extra: { text?: string; done?: boolean; activity?: string }) =>
      this.d.emit({ type: 'evt', name: 'freeStream', data: { chatId, text: extra.text ?? '', running: !extra.done, ...extra } });
    try {
      const chat = await this.readChat(chatId);
      await this.append(chatId, 'user_message', { text });
      if (chat.title === 'New chat') await this.writeChat({ ...chat, title: titleFrom(text) });
      const dir = this.d.store.sessionDir(chatId);
      const runDirs = chat.runs.map((r) => path.join(dir, 'runs', r)).filter((p) => fssync.existsSync(p));
      const attachments = path.join(dir, 'attachments');
      // Sessions started before chat moved to the project folder cannot be resumed from there.
      const resume = !!chat.freeChat.claudeSessionId && chat.freeChat.projectCwd;
      const sessionId = resume ? chat.freeChat.claudeSessionId! : randomUUID();
      // The free chat is its own Claude session: tell it about runs that happened since it last spoke (always on).
      const messages = await this.readMessages(chatId);
      const note = freeChatNote(messages, resume ? chat.freeChat.syncedMessageId : null, (runId, nodeId) =>
        path.join(this.runDir(chatId, runId), 'final', nodeId, 'output.md'),
      );
      const syncedMessageId = messages[messages.length - 1]?.id ?? null;
      const profileDir = opts.profile ? this.profileDir() : undefined;
      const notes = [
        note,
        profileDir && ['The user allowed you to use their profile for this message.', ...profileGuide(profileDir, 'read')].join('\n'),
      ].filter(Boolean);
      let streamed = '';
      emitStream({ text: '' });
      const res = await this.d.runner.chat(
        {
          label: `aiwa:${chatId}:chat`,
          cwd: this.d.store.root,
          prompt: notes.length ? `${notes.join('\n\n')}\n\n---\nThe user's message:\n${text}` : text,
          model: chat.freeChat.model,
          effort: chat.freeChat.effort,
          permissionMode: chat.freeChat.permissionMode,
          sessionId,
          resume,
          addDirs: [attachments, ...runDirs, ...(profileDir ? [profileDir] : [])].filter((p) => fssync.existsSync(p)),
          // Ticked: read-only, and "Accept edits" must not cover the profile. Unticked: closed, as for agents without access.
          ...(() => {
            const dir = this.profileDir();
            return dir ? { deny: opts.profile ? editRules(dir) : blockRules(dir) } : {};
          })(),
        },
        {
          onEvent: (e) => {
            if (e.kind === 'text') {
              streamed += e.text;
              emitStream({ text: streamed });
            } else if (e.kind === 'tool_use') emitStream({ text: streamed, activity: `${e.name} ${e.summary}`.trim() });
            else if (e.kind === 'tool_result') emitStream({ text: streamed });
          },
          onPermission: (raw) =>
            new Promise<PermissionDecision>((resolve) => {
              const req = this.toAsk(chatId, raw);
              state.asks.set(req.id, { req, raw, resolve });
              this.d.emit({ type: 'evt', name: 'chatAsk', data: { request: req } });
            }),
          onCancel: (id) => {
            if (state.asks.delete(id)) this.d.emit({ type: 'evt', name: 'chatAskDone', data: { chatId, id } });
          },
        },
        state.abort.signal,
      );
      const latest = await this.readChat(chatId);
      if (res.sessionId || res.ok)
        await this.writeChat({
          ...latest,
          freeChat: { ...latest.freeChat, claudeSessionId: res.sessionId ?? sessionId, projectCwd: true, syncedMessageId },
        });
      if (res.ok) await this.append(chatId, 'assistant_message', { text: res.text, usage: res.usage });
      else if (res.error?.kind === 'cancelled')
        await this.append(chatId, 'assistant_message', { text: streamed ? streamed + '\n\n_(stopped)_' : '_(stopped)_' });
      else await this.append(chatId, 'assistant_message', { text: `⚠️ ${res.error?.message ?? 'Claude failed.'}`, error: true });
    } finally {
      this.free.delete(chatId);
      emitStream({ done: true });
    }
  }
}

export function titleFrom(text: string): string {
  const words = text.trim().replace(/\s+/g, ' ').split(' ').slice(0, 6).join(' ');
  return words.length > 60 ? words.slice(0, 57) + '…' : words || 'New chat';
}
