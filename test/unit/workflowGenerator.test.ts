import { describe, expect, it } from 'vitest';
import { buildWorkflowPrompt, parseGeneratedWorkflow } from '../../src/chat/WorkflowGenerator';

const agents = new Set(['editor', 'analyst']);
const reply = (o: object) => 'Here you go:\n' + JSON.stringify(o);

describe('workflow generator', () => {
  const ok = {
    name: 'Report',
    description: 'd',
    nodes: [
      { id: 'start', type: 'start' },
      { id: 'n1', type: 'agent', agentId: 'analyst' },
      { id: 'n2', type: 'agent', agentId: 'editor' },
      { id: 'end', type: 'end' },
    ],
    edges: [
      { source: 'start', target: 'n1' },
      { source: 'n1', target: 'n2' },
      { source: 'n2', target: 'end' },
    ],
  };

  it('builds a valid workflow with ids and defaults', () => {
    const g = parseGeneratedWorkflow(reply(ok), agents);
    expect(g.workflow.edges.map((e) => e.id)).toEqual(['e1', 'e2', 'e3']);
    expect(g.workflow.edges[0].kind).toBe('flow');
    expect(g.issues.filter((i) => i.level === 'error')).toEqual([]);
  });

  it('rejects unknown agents', () => {
    const bad = { ...ok, nodes: ok.nodes.map((n) => (n.id === 'n1' ? { ...n, agentId: 'ghost' } : n)) };
    expect(() => parseGeneratedWorkflow(reply(bad), agents)).toThrow(/ghost/);
  });

  it('reports graph problems as issues instead of failing', () => {
    const g = parseGeneratedWorkflow(reply({ ...ok, edges: ok.edges.slice(0, 2) }), agents);
    expect(g.issues.some((i) => i.level === 'error')).toBe(true);
  });

  it('lists agents in the prompt', () => {
    expect(buildWorkflowPrompt('x', [{ id: 'editor', name: 'Editor', description: 'edits', model: 'm', tags: [] }])).toContain(
      'id: editor',
    );
  });

  it('sends the current workflow when editing', () => {
    const cur = parseGeneratedWorkflow(reply(ok), agents).workflow;
    const prompt = buildWorkflowPrompt('add a reviewer', [], cur);
    expect(prompt).toContain('already exists');
    expect(prompt).toContain('"agentId":"analyst"');
    expect(prompt).toContain('add a reviewer');
    expect(prompt).not.toContain('"position"');
  });
});
