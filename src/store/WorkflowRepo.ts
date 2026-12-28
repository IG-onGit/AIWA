import * as fs from 'fs/promises';
import { WorkflowSchema, emptyWorkflow, validateWorkflow } from '../schema/workflow';
import type { Workflow, Issue } from '../schema/workflow';
import type { WorkflowDetail, WorkflowSummary } from '../shared/protocol';
import { ProjectStore, readText, uniqueId, writeAtomic } from './ProjectStore';
import type { AgentRepo } from './AgentRepo';

export interface RawWorkflow {
  id: string;
  mtime: number;
  workflow?: Workflow;
  error?: string;
}

export class WorkflowRepo {
  constructor(
    private store: ProjectStore,
    private agents: () => AgentRepo,
  ) {}

  private async ids(): Promise<string[]> {
    try {
      return (await fs.readdir(this.store.workflowsDir))
        .filter((f) => f.endsWith('.json'))
        .map((f) => f.slice(0, -5))
        .sort();
    } catch {
      return [];
    }
  }

  async read(id: string): Promise<RawWorkflow> {
    const file = this.store.workflowFile(id);
    const mtime = (await fs.stat(file)).mtimeMs;
    try {
      const parsed = WorkflowSchema.safeParse(JSON.parse(await readText(file)));
      if (!parsed.success) return { id, mtime, error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') };
      return { id, mtime, workflow: { ...parsed.data, id } };
    } catch (e) {
      return { id, mtime, error: (e as Error).message };
    }
  }

  async listRaw(): Promise<RawWorkflow[]> {
    return Promise.all((await this.ids()).map((id) => this.read(id)));
  }

  async list(): Promise<WorkflowSummary[]> {
    const agents = await this.agents().list();
    const known = new Set(agents.filter((a) => a.valid).map((a) => a.id));
    const colors = Object.fromEntries(agents.map((a) => [a.id, a.color]));
    return (await this.listRaw()).map((r) =>
      r.workflow
        ? {
            id: r.id,
            valid: true,
            mtime: r.mtime,
            name: r.workflow.name,
            description: r.workflow.description,
            workflow: r.workflow,
            agentColors: colors,
            agentCount: r.workflow.nodes.filter((n) => n.type === 'agent').length,
            issueCount: validateWorkflow(r.workflow, known).filter((i) => i.level === 'error').length,
          }
        : {
            id: r.id,
            valid: false,
            error: r.error,
            mtime: r.mtime,
            name: r.id,
            description: '',
            agentCount: 0,
            issueCount: 1,
            agentColors: {},
          },
    );
  }

  async get(id: string): Promise<WorkflowDetail> {
    const r = await this.read(id);
    if (!r.workflow) throw new Error(r.error ?? 'Invalid workflow file.');
    const agents = await this.agents().list();
    return {
      workflow: r.workflow,
      mtime: r.mtime,
      agents: Object.fromEntries(
        agents.filter((a) => a.valid).map((a) => [a.id, { name: a.name, model: a.model, effort: a.effort, color: a.color }]),
      ),
    };
  }

  async validate(wf: Workflow): Promise<Issue[]> {
    return validateWorkflow(wf, new Set((await this.agents().list()).filter((a) => a.valid).map((a) => a.id)));
  }

  async save(wf: Workflow): Promise<{ mtime: number; issues: Issue[] }> {
    const parsed = WorkflowSchema.parse(wf);
    const file = this.store.workflowFile(parsed.id);
    await writeAtomic(file, JSON.stringify(parsed, null, 2) + '\n');
    return { mtime: (await fs.stat(file)).mtimeMs, issues: await this.validate(parsed) };
  }

  async create(): Promise<string> {
    let n = 1;
    let id: string;
    do {
      id = `untitled-${n++}`;
    } while (
      await fs.stat(this.store.workflowFile(id)).then(
        () => true,
        () => false,
      )
    );
    await this.save(emptyWorkflow(id, `Untitled ${n - 1}`));
    return id;
  }

  async duplicate(id: string): Promise<string> {
    const r = await this.read(id);
    if (!r.workflow) throw new Error(r.error);
    const next = await uniqueId(this.store.workflowsDir, `${id}-copy`, '.json');
    await this.save({ ...r.workflow, id: next, name: `${r.workflow.name} copy` });
    return next;
  }

  async rename(id: string, name: string) {
    const r = await this.read(id);
    if (!r.workflow) throw new Error(r.error);
    await this.save({ ...r.workflow, name });
  }

  async renameAgentRefs(from: string, to: string) {
    for (const r of await this.listRaw()) {
      if (!r.workflow?.nodes.some((n) => n.type === 'agent' && n.agentId === from)) continue;
      await this.save({
        ...r.workflow,
        nodes: r.workflow.nodes.map((n) => (n.type === 'agent' && n.agentId === from ? { ...n, agentId: to } : n)),
      });
    }
  }

  filePath(id: string) {
    return this.store.workflowFile(id);
  }
}
