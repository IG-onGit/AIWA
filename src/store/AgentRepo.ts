import * as fs from 'fs/promises';
import * as path from 'path';
import { parseAgent, serializeAgent, slugify, sectionProblems } from '../schema/agent';
import type { Agent, AgentFrontmatter } from '../schema/agent';
import type { AgentDetail, AgentSummary } from '../shared/protocol';
import { ProjectStore, exists, readText, uniqueId, writeAtomic } from './ProjectStore';
import type { WorkflowRepo } from './WorkflowRepo';

export class AgentRepo {
  constructor(
    private store: ProjectStore,
    private workflows: () => WorkflowRepo,
  ) {}

  private async ids(): Promise<string[]> {
    try {
      return (await fs.readdir(this.store.agentsDir))
        .filter((f) => f.endsWith('.md'))
        .map((f) => f.slice(0, -3))
        .sort();
    } catch {
      return [];
    }
  }

  async usage(): Promise<Record<string, string[]>> {
    const out: Record<string, string[]> = {};
    for (const w of await this.workflows().listRaw()) {
      for (const n of w.workflow?.nodes ?? []) if (n.type === 'agent') (out[n.agentId] ??= []).includes(w.id) || out[n.agentId].push(w.id);
    }
    return out;
  }

  async list(): Promise<AgentSummary[]> {
    const used = await this.usage();
    const res: AgentSummary[] = [];
    for (const id of await this.ids()) {
      const file = this.store.agentFile(id);
      const mtime = (await fs.stat(file)).mtimeMs;
      const p = parseAgent(id, await readText(file));
      res.push(
        p.agent
          ? {
              id,
              valid: true,
              warnings: p.warnings,
              mtime,
              name: p.agent.frontmatter.name,
              model: p.agent.frontmatter.model,
              effort: p.agent.frontmatter.effort,
              preset: p.agent.frontmatter.permissions.preset,
              color: p.agent.frontmatter.color,
              description: p.agent.frontmatter.description,
              usedBy: used[id] ?? [],
            }
          : {
              id,
              valid: false,
              error: p.error,
              warnings: [],
              mtime,
              name: id,
              model: '',
              effort: '',
              preset: '',
              color: '#888888',
              description: '',
              usedBy: used[id] ?? [],
            },
      );
    }
    return res;
  }

  /** Valid agents by id (for validation and runs). */
  async loadAll(): Promise<Record<string, Agent>> {
    const out: Record<string, Agent> = {};
    for (const id of await this.ids()) {
      const p = parseAgent(id, await readText(this.store.agentFile(id)));
      if (p.agent) out[id] = p.agent;
    }
    return out;
  }

  async get(id: string): Promise<AgentDetail> {
    const file = this.store.agentFile(id);
    const mtime = (await fs.stat(file)).mtimeMs;
    const p = parseAgent(id, await readText(file));
    if (!p.agent) throw new Error(p.error ?? 'Invalid agent file.');
    return {
      id,
      mtime,
      frontmatter: p.agent.frontmatter,
      body: p.agent.body,
      warnings: p.warnings,
      usedBy: (await this.usage())[id] ?? [],
    };
  }

  async save(
    id: string | null,
    fm: AgentFrontmatter,
    body: string,
    rename = false,
  ): Promise<{ id: string; mtime: number; warnings: string[] }> {
    const problems = sectionProblems(body);
    if (problems.length) throw new Error('Instructions are incomplete: ' + problems.join(' '));
    let target = id;
    if (!target) target = await uniqueId(this.store.agentsDir, slugify(fm.name), '.md');
    else if (rename && slugify(fm.name) !== target) {
      const next = await uniqueId(this.store.agentsDir, slugify(fm.name), '.md');
      await fs.mkdir(this.store.agentsDir, { recursive: true });
      if (exists(this.store.agentFile(target))) await fs.rename(this.store.agentFile(target), this.store.agentFile(next));
      await this.workflows().renameAgentRefs(target, next);
      target = next;
    }
    const file = this.store.agentFile(target);
    await writeAtomic(file, serializeAgent(fm, body));
    return { id: target, mtime: (await fs.stat(file)).mtimeMs, warnings: parseAgent(target, serializeAgent(fm, body)).warnings };
  }

  async duplicate(id: string): Promise<string> {
    const d = await this.get(id);
    const name = `${d.frontmatter.name} copy`;
    return (await this.save(null, { ...d.frontmatter, name }, d.body)).id;
  }

  filePath(id: string) {
    return this.store.agentFile(id);
  }
  dir() {
    return path.dirname(this.store.agentFile('x'));
  }
}
