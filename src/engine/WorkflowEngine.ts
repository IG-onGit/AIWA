import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { randomUUID } from 'crypto';
import type { AgentRunner, AgentResult, AgentInvocation } from '../claude/types';
import type { NormalizedEvent } from '../claude/StreamParser';
import type { Agent } from '../schema/agent';
import type { AgentNode, Workflow } from '../schema/workflow';
import { routingSchema, validateWorkflow, hasErrors } from '../schema/workflow';
import type { NodeState, RunState } from '../schema/run';
import { mapPermissions } from '../permissions/PermissionMapper';
import {
  delegateEdges,
  delegationSchema,
  downstreamClosure,
  incomingForward,
  isEntryAgent,
  isManager,
  managerChildren,
  managersOf,
  outgoing,
  upstreamClosure,
} from './graph';
import { agentDirName, buildSystemPrompt, buildUserPrompt, readTruncated } from './prompt';
import type { PromptContext } from './prompt';

export interface EngineConfig {
  runner: AgentRunner;
  projectRoot: string;
  /** The user's profile folder; undefined while there is none. */
  profileDir?: () => string | undefined;
  globalConcurrency: () => number;
  timeoutMinutes: () => number;
  sandbox: () => 'auto' | 'required' | 'off';
  sandboxAvailable: boolean;
  loadUserConfig: () => boolean;
  platform?: NodeJS.Platform;
  /** Automatic retries for transient (crash) failures. */
  transientRetries?: number;
  /** Model/effort used by Stopper nodes that format the final output. */
  defaults?: () => { model: string; effort: string };
  onChange?: (s: RunState) => void;
  onNodeEvent?: (runId: string, nodeId: string, e: NormalizedEvent) => void;
  onApprovalRequest?: (runId: string, nodeId: string) => void;
  log?: (level: 'info' | 'warn' | 'error', msg: string) => void;
}

export interface StartOptions {
  chatId: string;
  sessionDir: string;
  runId: string;
  workflow: Workflow;
  agents: Record<string, Agent>;
  task: string;
  /** Chat recap for the entry agents (see PromptContext.recap). */
  recap?: string;
  attachments?: string[];
  attachmentsDir?: string;
  /** Re-run: keep results of nodes outside the downstream closure of `fromNodeId`. */
  seed?: { state: RunState; fromNodeId: string; instructions?: string };
}

export type Decision = { kind: 'approve' } | { kind: 'reject'; feedback: string };

interface Live {
  state: RunState;
  opts: { sessionDir: string; attachmentsDir?: string };
  runDir: string;
  queue: string[];
  controllers: Map<string, AbortController>;
  tokens: Map<string, number>;
  writeChain: Promise<void>;
  done: Promise<RunState>;
  finish: (s: RunState) => void;
  finished: boolean;
}

const now = () => new Date().toISOString();
const MAX_ESCALATIONS = 3;
const fresh = (): NodeState => ({ status: 'pending', iteration: 1, attempts: 0 });

export class WorkflowEngine {
  private runs = new Map<string, Live>();
  constructor(private cfg: EngineConfig) {}

  get(runId: string) {
    return this.runs.get(runId)?.state;
  }
  isActive(runId: string) {
    const l = this.runs.get(runId);
    return !!l && !l.finished;
  }
  done(runId: string) {
    return this.runs.get(runId)?.done;
  }

  /* ───────────────────────── lifecycle ───────────────────────── */

  async start(o: StartOptions): Promise<RunState> {
    const wf = o.workflow;
    const issues = validateWorkflow(wf, new Set(Object.keys(o.agents)));
    if (hasErrors(issues))
      throw new Error(
        'Workflow is invalid: ' +
          issues
            .filter((i) => i.level === 'error')
            .map((i) => i.message)
            .join(' '),
      );

    const runDir = path.join(o.sessionDir, 'runs', o.runId);
    await fsp.mkdir(path.join(runDir, 'agents'), { recursive: true });
    await fsp.mkdir(path.join(runDir, 'logs'), { recursive: true });
    await fsp.mkdir(path.join(runDir, 'prompts'), { recursive: true });
    await fsp.writeFile(path.join(runDir, 'task.md'), o.task, 'utf8');

    const snapshot: RunState['agents'] = {};
    for (const n of wf.nodes)
      if (n.type === 'agent')
        snapshot[n.agentId] = { id: n.agentId, frontmatter: o.agents[n.agentId].frontmatter, body: o.agents[n.agentId].body };

    const state: RunState = {
      schemaVersion: 1,
      id: o.runId,
      chatId: o.chatId,
      workflowId: wf.id,
      status: 'running',
      task: o.task,
      ...(o.recap ? { recap: o.recap } : {}),
      startedAt: now(),
      workflow: wf,
      agents: snapshot,
      nodes: Object.fromEntries(wf.nodes.map((n) => [n.id, fresh()])),
      edges: Object.fromEntries(wf.edges.map((e) => [e.id, 'pending' as const])),
      loopCounts: {},
      totalAgentRuns: 0,
      attachments: o.attachments ?? [],
      endReached: false,
    };

    const start = wf.nodes.find((n) => n.type === 'start')!;
    if (o.seed) {
      const R = downstreamClosure(wf, o.seed.fromNodeId);
      const old = o.seed.state;
      state.rerunOf = old.id;
      state.totalAgentRuns = 0;
      for (const n of wf.nodes) {
        if (R.has(n.id)) continue;
        const prev = old.nodes[n.id];
        if (prev) state.nodes[n.id] = { ...prev };
        if (n.type === 'agent' && prev) {
          const from = path.join(o.sessionDir, 'runs', old.id, 'agents', agentDirName(n.id, n.agentId));
          const to = path.join(runDir, 'agents', agentDirName(n.id, n.agentId));
          if (fs.existsSync(from)) await fsp.cp(from, to, { recursive: true });
        }
      }
      for (const e of wf.edges) if (!R.has(e.source) && old.edges[e.id]) state.edges[e.id] = old.edges[e.id];
      const target = state.nodes[o.seed.fromNodeId];
      target.extraInstructions = o.seed.instructions;
      target.resumeNext = false;
      state.endReached = false;
    } else {
      state.nodes[start.id].status = 'succeeded';
      for (const e of outgoing(wf, start.id)) state.edges[e.id] = 'active';
    }

    const live = this.makeLive(state, runDir, { sessionDir: o.sessionDir, attachmentsDir: o.attachmentsDir });
    this.touch(live);
    this.evaluate(live);
    this.settle(live);
    return state;
  }

  /** Re-attach a persisted run (VS Code restart, usage-limit pause). Interrupted nodes are re-queued. */
  async resume(state: RunState, sessionDir: string, attachmentsDir?: string): Promise<RunState> {
    const existing = this.runs.get(state.id);
    if (existing && !existing.finished) return existing.state;
    const runDir = path.join(sessionDir, 'runs', state.id);
    for (const [id, n] of Object.entries(state.nodes)) {
      if (
        n.status === 'running' ||
        n.status === 'queued' ||
        (n.status === 'failed' && (n.errorKind === 'usage-limit' || n.errorKind === 'interrupted'))
      ) {
        state.nodes[id] = { ...n, status: 'pending', attempts: 0, error: undefined, errorKind: undefined };
      }
    }
    state.status = 'running';
    state.error = undefined;
    state.endedAt = undefined;
    const live = this.makeLive(state, runDir, { sessionDir, attachmentsDir });
    this.touch(live);
    for (const [id, n] of Object.entries(state.nodes)) if (n.status === 'waiting_approval') this.cfg.onApprovalRequest?.(state.id, id);
    this.evaluate(live);
    this.settle(live);
    return state;
  }

  private makeLive(state: RunState, runDir: string, opts: Live['opts']): Live {
    let finish!: (s: RunState) => void;
    const done = new Promise<RunState>((r) => (finish = r));
    const live: Live = {
      state,
      opts,
      runDir,
      queue: [],
      controllers: new Map(),
      tokens: new Map(),
      writeChain: Promise.resolve(),
      done,
      finish,
      finished: false,
    };
    this.runs.set(state.id, live);
    return live;
  }

  cancel(runId: string) {
    const l = this.runs.get(runId);
    if (!l || l.finished) return;
    l.state.status = 'cancelled';
    for (const [id, n] of Object.entries(l.state.nodes)) {
      if (['pending', 'queued', 'running', 'delegating', 'waiting_approval'].includes(n.status)) {
        n.status = 'cancelled';
        n.endedAt ??= now();
      }
      l.controllers.get(id)?.abort();
    }
    l.queue = [];
    this.conclude(l);
  }

  decide(runId: string, nodeId: string, d: Decision) {
    const l = this.runs.get(runId);
    const n = l?.state.nodes[nodeId];
    if (!l || !n || n.status !== 'waiting_approval') throw new Error('Node is not waiting for approval.');
    if (d.kind === 'approve') {
      this.completeNode(l, nodeId);
    } else {
      n.iteration += 1;
      n.attempts = 0;
      n.feedback = d.feedback;
      n.resumeNext = true;
      n.verdict = undefined;
      n.status = 'queued';
      l.queue.push(nodeId);
    }
    this.touch(l);
    this.evaluate(l);
    this.settle(l);
  }

  /* ───────────────────────── scheduling ───────────────────────── */

  private touch(l: Live) {
    const snap = JSON.stringify(l.state, null, 2);
    const file = path.join(l.runDir, 'run.json');
    l.writeChain = l.writeChain.then(async () => {
      const tmp = `${file}.${process.pid}.tmp`;
      try {
        await fsp.writeFile(tmp, snap, 'utf8');
        await fsp.rename(tmp, file);
      } catch (e) {
        this.cfg.log?.('error', `persist failed: ${(e as Error).message}`);
      }
    });
    this.cfg.onChange?.(l.state);
  }

  /** Promote pending nodes to queued/skipped/succeeded according to their incoming edges. */
  private evaluate(l: Live) {
    const { state } = l;
    const wf = state.workflow;
    let changed = true;
    while (changed) {
      changed = false;
      for (const node of wf.nodes) {
        const ns = state.nodes[node.id];
        if (node.type === 'start' || ns.status !== 'pending') continue;
        let ready = !!ns.forced;
        let skip = false;
        if (!ready) {
          const inc = incomingForward(wf, node.id).map((e) => state.edges[e.id]);
          if (!inc.length) continue;
          const active = inc.some((s) => s === 'active');
          const waiting = inc.some((s) => s === 'pending');
          const join = node.type === 'agent' ? node.join : 'all';
          if (active && (join === 'any' || !waiting)) ready = true;
          else if (!active && !waiting) skip = true;
        }
        if (ready) {
          ns.forced = false;
          ns.status = 'queued';
          if (node.type === 'agent' && isManager(wf, node)) ns.phase = 'plan';
          l.queue.push(node.id);
          changed = true;
        } else if (skip) {
          ns.status = 'skipped';
          for (const e of outgoing(wf, node.id)) state.edges[e.id] = 'dead';
          changed = true;
        }
      }
      // A manager whose children have all reported back gets another turn to summarize their reports.
      for (const node of wf.nodes) {
        const ns = state.nodes[node.id];
        if (ns.status !== 'delegating') continue;
        if (managerChildren(wf, node.id).every((k) => ['succeeded', 'skipped', 'failed', 'cancelled'].includes(state.nodes[k].status))) {
          ns.status = 'queued';
          ns.phase = 'summarize';
          ns.resumeNext = true;
          l.queue.push(node.id);
          changed = true;
        }
      }
    }
  }

  private settle(l: Live) {
    if (l.finished || l.state.status !== 'running') return;
    const { state } = l;
    const limit = Math.max(1, Math.min(state.workflow.settings.maxConcurrency, this.cfg.globalConcurrency()));
    const running = () => Object.values(state.nodes).filter((n) => n.status === 'running').length;
    while (l.queue.length && running() < limit) {
      const id = l.queue.shift()!;
      if (state.nodes[id].status !== 'queued') continue;
      state.nodes[id].status = 'running';
      void this.runNode(l, id).catch((e) => this.failNode(l, id, { kind: 'crash', message: `Engine error: ${(e as Error).stack ?? e}` }));
    }
    this.touch(l);
    const busy = Object.values(state.nodes).some(
      (n) => n.status === 'queued' || n.status === 'running' || n.status === 'delegating' || n.status === 'waiting_approval',
    );
    if (!busy) {
      if (state.status === 'running') {
        if (state.endReached) state.status = 'succeeded';
        else {
          state.status = 'failed';
          state.error ??= 'The run finished without reaching an End node.';
        }
      }
      this.conclude(l);
    }
  }

  private conclude(l: Live) {
    if (l.finished) return;
    l.finished = true;
    l.state.endedAt = now();
    this.touch(l);
    void l.writeChain.then(() => l.finish(l.state));
  }

  /* ───────────────────────── node execution ───────────────────────── */

  private async runNode(l: Live, nodeId: string) {
    const def = l.state.workflow.nodes.find((n) => n.id === nodeId)!;
    if (def.type === 'end') return this.runStopper(l, nodeId);
    return this.runAgent(l, nodeId);
  }

  /** Stopper: ends the execution; with an output format, one final call shapes the result. */
  private async runStopper(l: Live, nodeId: string) {
    const { state } = l;
    const wf = state.workflow;
    const node = wf.nodes.find((n) => n.id === nodeId) as Extract<(typeof wf.nodes)[number], { type: 'end' }>;
    const ns = state.nodes[nodeId];
    const token = (l.tokens.get(nodeId) ?? 0) + 1;
    l.tokens.set(nodeId, token);
    ns.startedAt = now();
    const dir = path.join(l.runDir, 'final', nodeId);
    await fsp.mkdir(dir, { recursive: true });
    const feederIds = ns.feedFrom?.length
      ? ns.feedFrom
      : incomingForward(wf, nodeId)
          .filter((e) => state.edges[e.id] === 'active')
          .map((e) => e.source);
    const feeders = feederIds
      .map((id) => wf.nodes.find((n) => n.id === id)!)
      .flatMap((n) =>
        n.type === 'agent'
          ? [{ name: state.agents[n.agentId].frontmatter.name, dir: path.join(l.runDir, 'agents', agentDirName(n.id, n.agentId)) }]
          : [],
      );
    const body = feeders.length
      ? feeders
          .map((f) => (feeders.length > 1 ? `## ${f.name}\n` : '') + readTruncated(path.join(f.dir, 'output.md'), 40 * 1024))
          .join('\n\n')
      : state.task;
    const out = path.join(dir, 'output.md');
    const fmt = node.outputFormat?.trim();
    let text = body;
    if (fmt) {
      const caps = this.cfg.runner.capabilities;
      const d = this.cfg.defaults?.() ?? { model: 'sonnet', effort: 'medium' };
      const plan = mapPermissions(
        { preset: 'isolated', projectAccess: 'none', shell: false, network: 'denied', tools: undefined },
        {
          agentDir: dir,
          upstreamDirs: feeders.map((f) => f.dir),
          projectRoot: this.cfg.projectRoot,
          profileDir: this.cfg.profileDir?.(),
          platform: this.cfg.platform ?? process.platform,
          sandbox: this.cfg.sandbox(),
          sandboxAvailable: this.cfg.sandboxAvailable,
          restrictedFlag: caps.restricted,
        },
      );
      const sys = path.join(l.runDir, 'prompts', `${nodeId}.system.md`);
      await fsp.writeFile(
        sys,
        `You are the final stage of a multi-agent workflow. Rewrite the results you are given into the requested output format. Do not add facts that are not in the inputs. Write the final result to \`output.md\` in your working folder (${dir}).\n`,
        'utf8',
      );
      const ac = new AbortController();
      l.controllers.set(nodeId, ac);
      state.totalAgentRuns += 1;
      this.touch(l);
      const res = await this.cfg.runner.run(
        {
          label: `aiwa:${state.id}:${nodeId}`,
          cwd: dir,
          userPrompt: `# Task\n${state.task}\n\n# Results to finalize\n${body}\n\n# Required output format\n${fmt}\n`,
          systemPromptFile: sys,
          model: d.model,
          effort: d.effort,
          sessionId: randomUUID(),
          resume: false,
          plan,
          timeoutMs: this.cfg.timeoutMinutes() * 60_000,
          logFile: path.join(l.runDir, 'logs', `${nodeId}.jsonl`),
          loadUserConfig: this.cfg.loadUserConfig(),
          maxTurns: 10,
        },
        (e) => {
          if (l.tokens.get(nodeId) === token && !l.finished) this.cfg.onNodeEvent?.(state.id, nodeId, e);
        },
        ac.signal,
      );
      l.controllers.delete(nodeId);
      if (l.tokens.get(nodeId) !== token || l.finished) return;
      ns.usage = sumUsage(ns.usage, res.usage);
      if (!res.ok) {
        const k = res.error?.kind;
        if (k === 'cancelled') {
          if (state.status === 'running') ns.status = 'cancelled';
          this.touch(l);
          return;
        }
        if (k === 'usage-limit') return this.failNode(l, nodeId, res.error!);
        ns.warning = `Could not apply the output format (${res.error?.message ?? 'failed'}); the unformatted result was used.`;
      } else {
        text = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : res.text || body;
      }
    }
    await fsp.writeFile(out, text, 'utf8');
    ns.status = 'succeeded';
    ns.endedAt = now();
    state.endReached = true;
    this.touch(l);
    this.evaluate(l);
    this.settle(l);
  }

  private async runAgent(l: Live, nodeId: string) {
    const { state } = l;
    const node = state.workflow.nodes.find((n) => n.id === nodeId) as AgentNode;
    const ns = state.nodes[nodeId];
    const agent = state.agents[node.agentId];
    const fm = agent.frontmatter;
    const token = (l.tokens.get(nodeId) ?? 0) + 1;
    l.tokens.set(nodeId, token);
    const stale = () => l.tokens.get(nodeId) !== token || l.finished;

    if (state.totalAgentRuns >= state.workflow.settings.maxTotalAgentRuns) {
      return this.failRun(l, `Reached the limit of ${state.workflow.settings.maxTotalAgentRuns} agent runs (maxTotalAgentRuns).`, nodeId);
    }
    state.totalAgentRuns += 1;
    ns.startedAt = now();
    ns.endedAt = undefined;
    ns.error = undefined;
    ns.errorKind = undefined;
    if (ns.phase !== 'summarize') ns.warning = undefined; // keep plan-phase warnings through the summary turn

    const agentDir = path.join(l.runDir, 'agents', agentDirName(nodeId, node.agentId));
    await fsp.mkdir(agentDir, { recursive: true });
    const mgr0 = isManager(state.workflow, node);
    const phase: 'plan' | 'summarize' | undefined = mgr0 ? (ns.phase ?? 'plan') : undefined;
    if (ns.iteration > 1 && ns.attempts === 0 && phase !== 'summarize') await archiveIteration(agentDir, ns.iteration - 1);

    // Upstream context
    const direct = incomingForward(state.workflow, nodeId).map((e) => e.source);
    const allUp = new Set<string>([...upstreamClosure(state.workflow, nodeId)]);
    for (const e of state.workflow.edges.filter((x) => x.loop && x.target === nodeId)) allUp.add(e.source);
    const dirOf = (id: string) => {
      const n = state.workflow.nodes.find((x) => x.id === id);
      return n?.type === 'agent' ? path.join(l.runDir, 'agents', agentDirName(id, n.agentId)) : undefined;
    };
    const upstreamFor = (ids: Iterable<string>) =>
      [...ids].flatMap((id) => {
        const n = state.workflow.nodes.find((x) => x.id === id);
        const dir = dirOf(id);
        const fromManager = state.workflow.edges.some((e) => e.source === id && e.target === nodeId && e.kind === 'delegate');
        const ok = ['succeeded', 'delegating'].includes(state.nodes[id].status);
        return n?.type === 'agent' && dir && ok
          ? [
              {
                nodeId: id,
                agentName: state.agents[n.agentId].frontmatter.name,
                dir,
                file: fromManager ? 'notes.md' : 'output.md',
                fromManager,
              },
            ]
          : [];
      });
    const caps = this.cfg.runner.capabilities;
    const profileDir = this.cfg.profileDir?.();
    const profileAccess = fm.permissions.profileAccess ?? 'none';
    const plan = mapPermissions(fm.permissions, {
      agentDir,
      upstreamDirs: [
        ...upstreamFor(allUp).map((u) => u.dir),
        ...managerChildren(state.workflow, nodeId)
          .map((c) => dirOf(c))
          .filter((d): d is string => !!d),
      ],
      attachmentsDir: l.opts.attachmentsDir,
      projectRoot: this.cfg.projectRoot,
      profileDir,
      platform: this.cfg.platform ?? process.platform,
      sandbox: this.cfg.sandbox(),
      sandboxAvailable: this.cfg.sandboxAvailable,
      restrictedFlag: caps.restricted,
    });
    if (plan.refuse) return this.failNode(l, nodeId, { kind: 'other', message: plan.refuse });
    if (profileAccess !== 'none' && !profileDir) plan.warnings.push('The profile folder was not found, so this agent runs without it.');
    for (const w of plan.warnings) this.cfg.log?.('warn', `[${nodeId}] ${w}`);
    if (plan.warnings.length) ns.warning = plan.warnings.join(' ');

    const wfg = state.workflow;
    const mgr = isManager(wfg, node);
    const childIds = mgr ? managerChildren(wfg, nodeId) : [];
    const childInfo = childIds.map((id) => {
      const cn = wfg.nodes.find((x) => x.id === id) as AgentNode;
      const cf = state.agents[cn.agentId].frontmatter;
      return { id, name: cf.name, description: cf.description, model: cn.overrides?.model || cf.model };
    });
    const parentMgr = managersOf(wfg, nodeId).find((m) => ['succeeded', 'running', 'delegating'].includes(state.nodes[m].status));
    const managerName =
      ns.assignment && parentMgr
        ? state.agents[(wfg.nodes.find((x) => x.id === parentMgr) as AgentNode).agentId].frontmatter.name
        : undefined;
    if (ns.pendingReports?.length) {
      ns.feedback = [
        ns.feedback,
        'Agents you delegated to have handed work back to you:',
        ...ns.pendingReports,
        'Current delegation status:',
        ...childIds.map(
          (c) => `- ${c}: ${state.nodes[c].status}${state.nodes[c].assignment ? ` - assignment: ${state.nodes[c].assignment}` : ''}`,
        ),
        'Decide for each problem: send a clearer/different assignment, do it yourself, or drop it. Return updated assignments - a child is only re-run if its assignment is new/changed or it failed.',
      ]
        .filter(Boolean)
        .join('\n\n');
      ns.pendingReports = undefined;
    }
    const needsVerdictFile = ((!!node.routing && phase !== 'plan') || phase === 'plan') && !caps.jsonSchema;
    const reports =
      phase === 'summarize'
        ? childIds.map((c) => {
            const cn = wfg.nodes.find((x) => x.id === c) as AgentNode;
            const cs = state.nodes[c];
            return {
              id: c,
              name: state.agents[cn.agentId].frontmatter.name,
              status: cs.status,
              assignment: cs.assignment ?? '',
              text: cs.status === 'succeeded' ? readTruncated(path.join(dirOf(c)!, 'output.md')) : (cs.report ?? cs.error ?? '(not run)'),
            };
          })
        : undefined;
    const ctx: PromptContext = {
      state,
      node,
      runDir: l.runDir,
      agentDir,
      upstream: upstreamFor(direct),
      readDirs: plan.addDirs,
      attachmentsDir: l.opts.attachmentsDir,
      projectReadable: plan.addDirs.includes(this.cfg.projectRoot),
      projectRoot: this.cfg.projectRoot,
      profile: profileDir && profileAccess !== 'none' ? { dir: profileDir, access: profileAccess } : undefined,
      verdictFile: needsVerdictFile,
      children: mgr ? childInfo : undefined,
      managerName,
      phase,
      reports,
      recap: state.recap && isEntryAgent(wfg, nodeId) && !(ns.resumeNext && ns.claudeSessionId) ? state.recap : undefined,
    };
    const systemFile = path.join(l.runDir, 'prompts', `${nodeId}.system.md`);
    await fsp.writeFile(systemFile, buildSystemPrompt(agent.body, ctx), 'utf8');
    const userPrompt = buildUserPrompt(ctx, ns);

    const model = node.overrides?.model || fm.model;
    const effort = node.overrides?.effort || fm.effort;
    const schema =
      phase === 'plan' ? delegationSchema(childIds) : node.routing ? routingSchema(node.routing) : (fm.outputSchema ?? undefined);
    const resume = !!(ns.resumeNext && ns.claudeSessionId);
    if (!resume) ns.claudeSessionId = randomUUID();
    ns.resumeNext = false;
    const inv = (prompt: string, doResume: boolean): AgentInvocation => ({
      label: `aiwa:${state.id}:${nodeId}`,
      cwd: agentDir,
      userPrompt: prompt,
      systemPromptFile: systemFile,
      model,
      effort,
      sessionId: ns.claudeSessionId!,
      resume: doResume,
      plan,
      jsonSchema: schema ?? undefined,
      maxTurns: fm.limits.maxTurns,
      timeoutMs: (fm.limits.timeoutMinutes ?? this.cfg.timeoutMinutes()) * 60_000,
      logFile: path.join(l.runDir, 'logs', `${nodeId}.jsonl`),
      loadUserConfig: this.cfg.loadUserConfig(),
    });

    const ac = new AbortController();
    l.controllers.set(nodeId, ac);
    this.touch(l);
    const emit = (e: NormalizedEvent) => {
      if (stale()) return;
      if (e.kind === 'init' && e.model) ns.modelUsed = e.model;
      this.cfg.onNodeEvent?.(state.id, nodeId, e);
    };

    let res: AgentResult = await this.cfg.runner.run(inv(userPrompt, resume), emit, ac.signal);
    if (stale()) return;

    // Routing verdict (with one corrective retry) - only meaningful on success.
    let verdict: string | undefined;
    if (res.ok && node.routing && phase !== 'plan') {
      verdict = await readVerdict(node, res, agentDir);
      if (verdict === undefined) {
        const msg = `Your previous answer did not contain a valid "${node.routing.field}". Reply again with "${node.routing.field}" set to exactly one of: ${node.routing.values.join(', ')}.${needsVerdictFile ? ' Write verdict.json again.' : ''}`;
        const r2 = await this.cfg.runner.run(inv(msg, true), emit, ac.signal);
        if (stale()) return;
        res = { ...r2, usage: sumUsage(res.usage, r2.usage) };
        if (res.ok) verdict = await readVerdict(node, res, agentDir);
        if (res.ok && verdict === undefined)
          res = {
            ...res,
            ok: false,
            error: { kind: 'other', message: `Agent did not produce a valid routing verdict (${node.routing.values.join(' | ')}).` },
          };
      }
    }

    // Manager: read the delegation (one corrective retry, then fall back to delegating the whole task to every child).
    let delegations: Record<string, string> | undefined;
    if (res.ok && phase === 'plan') {
      delegations = await readDelegation(childIds, res, agentDir);
      if (!delegations) {
        const r2 = await this.cfg.runner.run(
          inv(
            `Your previous answer did not contain valid delegation assignments. Reply again with {"assignments": {${childIds.map((c) => `"${c}": "<task or empty>"`).join(', ')}}}.${needsVerdictFile ? ' Write delegation.json again.' : ''}`,
            true,
          ),
          emit,
          ac.signal,
        );
        if (stale()) return;
        res = { ...r2, usage: sumUsage(res.usage, r2.usage) };
        if (res.ok) delegations = await readDelegation(childIds, res, agentDir);
        if (res.ok && !delegations) {
          delegations = Object.fromEntries(childIds.map((c) => [c, state.task]));
          ns.warning = [ns.warning, 'Manager returned no valid delegation; the task was given to every child.'].filter(Boolean).join(' ');
        }
      }
    }

    ns.usage = sumUsage(ns.usage, res.usage);
    ns.exitCode = res.exitCode;
    if (res.sessionId) ns.claudeSessionId = res.sessionId;
    ns.endedAt = now();
    l.controllers.delete(nodeId);

    if (!res.ok) {
      const err = res.error ?? { kind: 'other' as const, message: 'Agent failed.' };
      if (err.kind === 'cancelled') {
        if (state.status === 'running') ns.status = 'cancelled';
        this.touch(l);
        return;
      }
      if (err.kind === 'crash' && ns.attempts < (this.cfg.transientRetries ?? 1)) {
        ns.attempts += 1;
        ns.status = 'queued';
        ns.resumeNext = false;
        l.queue.unshift(nodeId);
        this.cfg.log?.('warn', `[${nodeId}] transient failure, retrying: ${err.message}`);
        this.settle(l);
        return;
      }
      return this.failNode(l, nodeId, err);
    }

    if (phase === 'plan') {
      // Plan done: hand the assignments to the children. The manager waits until they have all reported back.
      ns.delegations = delegations;
      this.applyDelegations(l, nodeId);
      if (ns.status !== 'queued') ns.status = 'delegating'; // 'queued' = a child already reported a problem: re-plan
      ns.phase = 'summarize';
      this.touch(l);
      this.evaluate(l);
      this.settle(l);
      return;
    }

    // output.md contract
    const outFile = path.join(agentDir, 'output.md');
    if (!fs.existsSync(outFile)) {
      await fsp.writeFile(outFile, res.text || '(the agent produced no output)', 'utf8');
      ns.warning = [ns.warning, 'output.md was missing; the final answer was used instead.'].filter(Boolean).join(' ');
    }
    ns.verdict = verdict;

    // A managed child that wrote blocked.md hands the work back to its manager instead of succeeding.
    const blocked = path.join(agentDir, 'blocked.md');
    if (parentMgr && fs.existsSync(blocked)) {
      return this.failNode(l, nodeId, { kind: 'blocked', message: readTruncated(blocked) });
    }

    if (node.approvalGate) {
      ns.status = 'waiting_approval';
      this.touch(l);
      this.cfg.onApprovalRequest?.(state.id, nodeId);
      this.settle(l);
      return;
    }
    this.completeNode(l, nodeId);
    this.evaluate(l);
    this.settle(l);
  }

  private failNode(l: Live, nodeId: string, err: { kind: string; message: string }) {
    const { state } = l;
    const ns = state.nodes[nodeId];
    ns.status = 'failed';
    ns.error = err.message;
    ns.errorKind = err.kind;
    ns.endedAt = now();
    l.controllers.delete(nodeId);
    this.cfg.log?.('error', `[${nodeId}] failed (${err.kind}): ${err.message}`);
    if (state.status !== 'running') {
      this.touch(l);
      return;
    }
    if (this.tryEscalate(l, nodeId, err)) {
      this.touch(l);
      this.evaluate(l);
      this.settle(l);
      return;
    }
    if (err.kind === 'usage-limit') {
      // Pause instead of failing the whole workflow; Resume re-queues this node.
      state.status = 'paused';
      state.error = 'Usage limit reached. Retry later.';
      for (const [id, n] of Object.entries(state.nodes))
        if (n.status === 'queued') {
          n.status = 'pending';
          l.controllers.get(id)?.abort();
        }
      l.queue = [];
      const stillRunning = Object.values(state.nodes).some((n) => n.status === 'running');
      this.touch(l);
      if (!stillRunning) this.conclude(l);
      return;
    }
    if (state.workflow.settings.onNodeFailure === 'stop') return this.failRun(l, `Node "${nodeId}" failed: ${err.message}`);
    for (const e of outgoing(state.workflow, nodeId)) state.edges[e.id] = 'dead';
    this.evaluate(l);
    this.settle(l);
  }

  private failRun(l: Live, message: string, nodeId?: string) {
    if (l.finished) return;
    const { state } = l;
    if (nodeId) {
      const n = state.nodes[nodeId];
      n.status = 'failed';
      n.error = message;
    }
    state.status = 'failed';
    state.error = message;
    for (const [id, n] of Object.entries(state.nodes)) {
      l.controllers.get(id)?.abort();
      if (['pending', 'queued', 'running', 'delegating', 'waiting_approval'].includes(n.status)) {
        n.status = 'cancelled';
        n.endedAt ??= now();
      }
    }
    l.queue = [];
    this.conclude(l);
  }

  /** Mark a node succeeded and resolve its outgoing edges (routing, loops, exhaustion). */
  private completeNode(l: Live, nodeId: string) {
    const { state } = l;
    const wf = state.workflow;
    const ns = state.nodes[nodeId];
    ns.status = 'succeeded';
    ns.endedAt = ns.endedAt ?? now();
    const loops: typeof wf.edges = [];
    for (const e of outgoing(wf, nodeId)) {
      if (e.kind === 'delegate') continue; // resolved by applyDelegations when the manager planned
      const matches = !e.condition || e.condition.equals === ns.verdict;
      if (e.loop) {
        if (matches) loops.push(e);
        else state.edges[e.id] = 'dead';
      } else state.edges[e.id] = matches ? 'active' : 'dead';
    }
    for (const e of loops) {
      const count = state.loopCounts[e.id] ?? 0;
      if (count >= e.loop!.maxIterations) {
        state.edges[e.id] = 'dead';
        const ex = e.loop!.onExhausted;
        const cont = /^continue-to:(.+)$/.exec(ex);
        if (cont) this.forceNode(l, cont[1], e.target);
        else return this.failRun(l, `Loop ${e.id} exhausted after ${e.loop!.maxIterations} iterations.`);
      } else {
        state.loopCounts[e.id] = count + 1;
        this.loopReset(l, e.target, nodeId, e.loop!.resume);
      }
    }
  }

  /** Activate only the children that received an assignment; re-run children whose assignment changed or that handed work back. */
  private applyDelegations(l: Live, managerId: string) {
    const { state } = l;
    const wf = state.workflow;
    const ns = state.nodes[managerId];
    const del = ns.delegations ?? {};
    for (const e of delegateEdges(wf, managerId)) {
      const c = e.target;
      const want = (del[c] ?? '').trim();
      const cs = state.nodes[c];
      if (want) {
        const keep = ['running', 'queued', 'waiting_approval', 'succeeded'].includes(cs.status) && cs.assignment === want;
        if (!keep && cs.status !== 'pending') this.resetClosure(l, c);
        if (!keep) state.nodes[c].assignment = want;
        state.edges[e.id] = 'active';
      } else {
        state.edges[e.id] = 'dead';
        if (cs.status === 'failed') {
          cs.status = 'skipped'; // dropped by its manager after reporting a problem
          for (const o of outgoing(wf, c)) state.edges[o.id] = 'dead';
        }
      }
    }
    // Problems reported while this manager was busy: go around again.
    if (ns.pendingReports?.length) this.requeueManager(l, managerId);
  }

  private requeueManager(l: Live, id: string) {
    const m = l.state.nodes[id];
    m.escalations = (m.escalations ?? 0) + 1;
    m.iteration += 1;
    m.attempts = 0;
    m.resumeNext = true;
    m.verdict = undefined;
    m.status = 'queued';
    m.phase = 'plan';
    l.queue.push(id);
  }

  /** A managed child failed or reported "blocked": hand the report to its manager instead of failing the run. */
  private tryEscalate(l: Live, nodeId: string, err: { kind: string; message: string }): boolean {
    if (err.kind === 'usage-limit' || err.kind === 'cancelled' || err.kind === 'interrupted') return false;
    const { state } = l;
    const wf = state.workflow;
    const mid = managersOf(wf, nodeId).find(
      (m) => ['delegating', 'queued', 'running'].includes(state.nodes[m].status) && (state.nodes[m].escalations ?? 0) < MAX_ESCALATIONS,
    );
    if (!mid) return false;
    const m = state.nodes[mid];
    const child = wf.nodes.find((n) => n.id === nodeId) as AgentNode;
    const name = state.agents[child.agentId].frontmatter.name;
    state.nodes[nodeId].report = err.message;
    (m.pendingReports ??= []).push(
      `## ${name} (${nodeId}) ${err.kind === 'blocked' ? 'is blocked' : `failed (${err.kind})`}\n${err.message}`,
    );
    if (m.status === 'delegating') this.requeueManager(l, mid);
    return true;
  }

  private resetClosure(l: Live, targetId: string): Set<string> {
    const { state } = l;
    const R = downstreamClosure(state.workflow, targetId);
    for (const id of R) {
      const prev = state.nodes[id];
      l.tokens.set(id, (l.tokens.get(id) ?? 0) + 1);
      l.controllers.get(id)?.abort();
      l.queue = l.queue.filter((q) => q !== id);
      state.nodes[id] = {
        status: 'pending',
        iteration: prev.iteration + 1,
        attempts: 0,
        claudeSessionId: prev.claudeSessionId,
        usage: prev.usage,
      };
    }
    for (const e of state.workflow.edges) if (R.has(e.source)) state.edges[e.id] = 'pending';
    return R;
  }

  private loopReset(l: Live, targetId: string, sourceId: string, resume: boolean) {
    const src = state2dir(l, sourceId);
    const feedback = src ? readTruncated(path.join(src, 'output.md')) : undefined;
    this.resetClosure(l, targetId);
    const t = l.state.nodes[targetId];
    t.feedback = feedback;
    t.resumeNext = resume;
  }

  private forceNode(l: Live, id: string, feedFrom?: string) {
    this.resetClosure(l, id);
    l.state.nodes[id].forced = true;
    if (feedFrom) l.state.nodes[id].feedFrom = [feedFrom];
  }
}

/* ───────────────────────── helpers ───────────────────────── */

function state2dir(l: Live, nodeId: string): string | undefined {
  const n = l.state.workflow.nodes.find((x) => x.id === nodeId);
  return n?.type === 'agent' ? path.join(l.runDir, 'agents', agentDirName(nodeId, n.agentId)) : undefined;
}

async function archiveIteration(dir: string, iter: number) {
  const entries = (await fsp.readdir(dir)).filter((e) => e !== '.history');
  if (!entries.length) return;
  let dest = path.join(dir, '.history', `iter-${iter}`);
  if (fs.existsSync(dest)) dest += `-${Date.now()}`;
  await fsp.mkdir(dest, { recursive: true });
  for (const e of entries) await fsp.rename(path.join(dir, e), path.join(dest, e));
}

async function readDelegation(children: string[], res: AgentResult, agentDir: string): Promise<Record<string, string> | undefined> {
  const pick = (o: unknown) => {
    const a = o && typeof o === 'object' ? (o as Record<string, unknown>).assignments : undefined;
    if (!a || typeof a !== 'object') return undefined;
    const out: Record<string, string> = {};
    for (const c of children) {
      const v = (a as Record<string, unknown>)[c];
      if (typeof v === 'string' && v.trim()) out[c] = v;
    }
    return out;
  };
  const s = pick(res.structured);
  if (s) return s;
  try {
    return pick(JSON.parse(await fsp.readFile(path.join(agentDir, 'delegation.json'), 'utf8')));
  } catch {
    return undefined;
  }
}

async function readVerdict(node: AgentNode, res: AgentResult, agentDir: string): Promise<string | undefined> {
  const r = node.routing!;
  const pick = (o: unknown) => {
    const v = o && typeof o === 'object' ? (o as Record<string, unknown>)[r.field] : undefined;
    return typeof v === 'string' && r.values.includes(v) ? v : undefined;
  };
  const fromStructured = pick(res.structured);
  if (fromStructured) return fromStructured;
  try {
    return pick(JSON.parse(await fsp.readFile(path.join(agentDir, 'verdict.json'), 'utf8')));
  } catch {
    return undefined;
  }
}

function sumUsage(a: NodeState['usage'], b: NodeState['usage']): NonNullable<NodeState['usage']> {
  const add = (x?: number, y?: number) => (x === undefined && y === undefined ? undefined : (x ?? 0) + (y ?? 0));
  return {
    durationMs: add(a?.durationMs, b?.durationMs),
    numTurns: add(a?.numTurns, b?.numTurns),
    totalCostUsd: add(a?.totalCostUsd, b?.totalCostUsd),
    inputTokens: add(a?.inputTokens, b?.inputTokens),
    outputTokens: add(a?.outputTokens, b?.outputTokens),
  };
}
