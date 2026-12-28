import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { AgentRepo } from '../../src/store/AgentRepo';
import { WorkflowRepo } from '../../src/store/WorkflowRepo';
import { ProjectStore, assertInside, assertSafeId } from '../../src/store/ProjectStore';
import { createSampleProject } from '../../src/store/sample';
import { AGENT_BODY_TEMPLATE } from '../../src/schema/agent';
import { tmp } from './helpers';

function repos() {
  const root = tmp();
  const store = new ProjectStore(root, path.join(root, 'data'));
  const ref = {} as { w: WorkflowRepo };
  const a = new AgentRepo(store, () => ref.w);
  const w = (ref.w = new WorkflowRepo(store, () => a));
  return { root, store, agents: a, workflows: w };
}

describe('repos', () => {
  it('works in an empty folder and creates directories lazily', async () => {
    const { root, agents, workflows } = repos();
    expect(await agents.list()).toEqual([]);
    expect(await workflows.list()).toEqual([]);
    expect(fs.readdirSync(root)).toEqual([]);
  });
  it('creates the sample project, validates it and counts usage', async () => {
    const { store, agents, workflows } = repos();
    expect((await createSampleProject(store)).length).toBe(5);
    expect((await createSampleProject(store)).length).toBe(0); // idempotent
    const list = await agents.list();
    expect(list.map((a) => a.id)).toEqual(['fact-checker', 'researcher', 'reviewer', 'writer']);
    expect(list.every((a) => a.valid && a.usedBy[0] === 'blog-pipeline')).toBe(true);
    const wfs = await workflows.list();
    expect(wfs[0]).toMatchObject({ agentCount: 4, issueCount: 0, valid: true });
  });
  it('shows invalid files rather than hiding them', async () => {
    const { store, agents, workflows } = repos();
    fs.mkdirSync(store.agentsDir, { recursive: true });
    fs.mkdirSync(store.workflowsDir, { recursive: true });
    fs.writeFileSync(path.join(store.agentsDir, 'bad.md'), 'nope');
    fs.writeFileSync(path.join(store.workflowsDir, 'bad.json'), '{ broken');
    expect((await agents.list())[0]).toMatchObject({ id: 'bad', valid: false });
    expect((await workflows.list())[0]).toMatchObject({ id: 'bad', valid: false });
  });
  it('blocks saving incomplete instructions; rename updates workflow references', async () => {
    const { store, agents, workflows } = repos();
    await createSampleProject(store);
    const d = await agents.get('writer');
    await expect(agents.save('writer', d.frontmatter, '# ROLE\nonly')).rejects.toThrow(/incomplete/);
    const r = await agents.save('writer', { ...d.frontmatter, name: 'Author' }, d.body, true);
    expect(r.id).toBe('author');
    expect(fs.existsSync(store.agentFile('writer'))).toBe(false);
    const wf = (await workflows.get('blog-pipeline')).workflow;
    expect(wf.nodes.some((n) => n.type === 'agent' && n.agentId === 'author')).toBe(true);
  });
  it('creates new agents with unique ids and duplicates', async () => {
    const { agents } = repos();
    const fm = {
      schemaVersion: 1 as const,
      name: 'Same',
      description: '',
      model: 'sonnet',
      effort: 'low' as const,
      permissions: { preset: 'session-reader' as const, projectAccess: 'none' as const, shell: false, network: 'allowed' as const },
      limits: {},
      outputSchema: null,
      tags: [],
      color: '#fff',
    };
    expect((await agents.save(null, fm, AGENT_BODY_TEMPLATE)).id).toBe('same');
    expect((await agents.save(null, fm, AGENT_BODY_TEMPLATE)).id).toBe('same-2');
    expect(await agents.duplicate('same')).toBe('same-copy');
  });
  it('creates, duplicates and renames workflows', async () => {
    const { workflows } = repos();
    const id = await workflows.create();
    expect(id).toBe('untitled-1');
    const dup = await workflows.duplicate(id);
    expect(dup).toBe('untitled-1-copy');
    await workflows.rename(id, 'Hello');
    expect((await workflows.get(id)).workflow.name).toBe('Hello');
  });
});

describe('path safety', () => {
  it('rejects traversal and unsafe ids', () => {
    expect(() => assertInside('/proj', '../etc/passwd')).toThrow();
    expect(assertInside('/proj', 'a/b')).toBe(path.resolve('/proj/a/b'));
    for (const bad of ['../x', 'a/b', '', '.hidden', 'a\\b']) expect(() => assertSafeId(bad)).toThrow();
    expect(assertSafeId('run-0001_blog.v2')).toBe('run-0001_blog.v2');
  });
});

import { EXAMPLES, installExample } from '../../src/store/examples';
import { hasErrors, validateWorkflow } from '../../src/schema/workflow';
import { parseAgent } from '../../src/schema/agent';

describe('examples gallery', () => {
  for (const ex of EXAMPLES) {
    it(`"${ex.id}" is valid and installable without overwriting`, async () => {
      const issues = validateWorkflow(ex.workflow, new Set(Object.keys(ex.agents)));
      expect(issues.filter((i) => i.level === 'error')).toEqual([]);
      expect(hasErrors(issues)).toBe(false);
      const { store, agents, workflows } = repos();
      expect((await installExample(store, ex)).length).toBe(Object.keys(ex.agents).length + 1);
      expect(await installExample(store, ex)).toEqual([]);
      for (const a of await agents.list()) {
        expect(a.valid).toBe(true);
        expect(parseAgent(a.id, fs.readFileSync(store.agentFile(a.id), 'utf8')).warnings).toEqual([]);
      }
      expect((await workflows.list())[0]).toMatchObject({ valid: true, issueCount: 0 });
    });
  }
});
