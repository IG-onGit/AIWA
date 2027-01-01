import { describe, expect, it } from 'vitest';
import { AgentFrontmatterSchema, AGENT_BODY_TEMPLATE, checkSections, parseAgent, serializeAgent, slugify } from '../../src/schema/agent';
import { validateWorkflow, WorkflowSchema, routingSchema } from '../../src/schema/workflow';
import { nearestEffort, supportedEfforts } from '../../src/shared/models';
import { A, E, wf } from './helpers';

const S = { id: 's', type: 'start' };
const END = { id: 'end', type: 'end' };
const codes = (w: any, agents = ['a', 'b', 'rev']) =>
  validateWorkflow(w, new Set(agents))
    .filter((i) => i.level === 'error')
    .map((i) => i.code);

describe('agent files', () => {
  const fmText = `---\nname: Researcher\nmodel: opus\neffort: high\n---\n\n${AGENT_BODY_TEMPLATE}`;
  it('profile access is optional: files without it stay without it', () => {
    const p = parseAgent('researcher', fmText).agent!;
    expect(p.frontmatter.permissions.profileAccess).toBeUndefined();
    expect(serializeAgent(p.frontmatter, p.body)).not.toContain('profileAccess');
    // unticking the box in the editor sets it to undefined, which must not leave a trace either
    const off = { ...p.frontmatter, permissions: { ...p.frontmatter.permissions, profileAccess: undefined } };
    expect(serializeAgent(off, p.body)).not.toContain('profileAccess');
    const on = { ...p.frontmatter, permissions: { ...p.frontmatter.permissions, profileAccess: 'write' as const } };
    expect(parseAgent('researcher', serializeAgent(on, p.body)).agent!.frontmatter.permissions.profileAccess).toBe('write');
  });
  it('parses and round-trips without loss', () => {
    const p = parseAgent('researcher', fmText);
    expect(p.agent?.frontmatter.permissions.preset).toBe('session-reader');
    expect(p.warnings).toEqual([]);
    const again = parseAgent('researcher', serializeAgent(p.agent!.frontmatter, p.agent!.body));
    expect(again.agent).toEqual(p.agent);
  });
  it('tolerates CRLF and BOM', () => {
    expect(parseAgent('x', '\uFEFF' + fmText.replace(/\n/g, '\r\n')).agent?.frontmatter.name).toBe('Researcher');
  });
  it('reports invalid frontmatter instead of throwing', () => {
    expect(parseAgent('x', '---\nname: A\n---\n# ROLE\n').error).toMatch(/model|effort/);
    expect(parseAgent('x', 'no frontmatter').error).toMatch(/frontmatter/);
  });
  it('checks the five sections: missing, empty, order, fenced headings', () => {
    const body = '# ROLE\n```\n# OUTPUT\n```\n# TASK\nx\n# RESOURCES\nx\n# RULES\n\n';
    const c = Object.fromEntries(checkSections(body).map((x) => [x.section, x]));
    expect(c.TASK.inOrder).toBe(false); // TASK appears before RESOURCES
    expect(c.RULES.nonEmpty).toBe(false);
    expect(c.OUTPUT.present).toBe(false);
  });
  it('warns on unsupported effort for the model', () => {
    const p = parseAgent('x', `---\nname: A\nmodel: haiku\neffort: max\n---\n${AGENT_BODY_TEMPLATE}`);
    expect(p.warnings.join()).toMatch(/not supported/);
    expect(nearestEffort('haiku', 'max')).toBe('high');
    expect(supportedEfforts('claude-opus-4-1')).toContain('xhigh');
  });
  it('slugifies names', () => {
    expect(slugify('Déjà Vu Writer!')).toBe('deja-vu-writer');
    expect(slugify('***')).toBe('untitled');
  });
  it('applies defaults', () => {
    expect(AgentFrontmatterSchema.parse({ name: 'a', model: 'sonnet', effort: 'low' }).limits).toEqual({});
  });
});

describe('workflow validation', () => {
  it('accepts a valid linear workflow', () => {
    expect(codes(wf([S, A('a'), END], [E('s', 'a'), E('a', 'end')]))).toEqual([]);
  });
  it('requires exactly one start and one end', () => {
    expect(codes(wf([A('a'), END], [E('a', 'end')]))).toContain('start-count');
    expect(codes(wf([S, A('a')], [E('s', 'a')]))).toContain('end-count');
  });
  it('flags missing agents, unreachable and dead-end nodes', () => {
    expect(codes(wf([S, A('zzz'), END], [E('s', 'zzz'), E('zzz', 'end')]))).toContain('missing-agent');
    expect(codes(wf([S, A('a'), A('b'), END], [E('s', 'a'), E('a', 'end')]))).toContain('unreachable');
    expect(codes(wf([S, A('a'), A('b'), END], [E('s', 'a'), E('a', 'b'), E('s', 'end')]))).toContain('dead-end');
  });
  it('rejects unbounded cycles, accepts bounded loops', () => {
    const nodes = [S, A('a'), A('b'), END];
    expect(codes(wf(nodes, [E('s', 'a'), E('a', 'b'), E('b', 'a'), E('b', 'end')]))).toContain('unbounded-cycle');
    expect(codes(wf(nodes, [E('s', 'a'), E('a', 'b'), E('b', 'a', { loop: { maxIterations: 2 } }), E('b', 'end')]))).toEqual([]);
  });
  it('requires routing for conditional edges and valid condition values', () => {
    const nodes = [S, A('a'), A('rev'), END];
    expect(codes(wf(nodes, [E('s', 'a'), E('a', 'rev', { condition: { equals: 'x' } }), E('rev', 'end')]))).toContain('routing-missing');
    const r = [S, A('a', { routing: { field: 'verdict', values: ['yes', 'no'] } }), END];
    expect(codes(wf(r, [E('s', 'a'), E('a', 'end', { condition: { equals: 'maybe' } })]))).toContain('condition-value');
  });
  it('validates exhaustion targets', () => {
    const w = wf(
      [S, A('a'), A('b'), END],
      [E('s', 'a'), E('a', 'b'), E('b', 'a', { loop: { maxIterations: 1, onExhausted: 'continue-to:nope' } }), E('b', 'end')],
    );
    expect(codes(w)).toContain('bad-exhausted');
  });
  it('applies schema defaults and generates routing JSON schema', () => {
    const w = WorkflowSchema.parse({
      id: 'w',
      name: 'w',
      nodes: [{ id: 'a', type: 'agent', agentId: 'a', position: { x: 0, y: 0 } }],
      edges: [],
    });
    expect(w.nodes[0]).toMatchObject({ approvalGate: false, join: 'all' });
    expect(routingSchema({ field: 'verdict', values: ['a', 'b'] })).toEqual({
      type: 'object',
      properties: { verdict: { type: 'string', enum: ['a', 'b'] }, reason: { type: 'string' } },
      required: ['verdict'],
    });
  });
  it('enforces port rules for delegation edges', () => {
    const D = (a: string, b: string, x: any = {}) => E(a, b, { kind: 'delegate', ...x });
    const base = [S, A('a'), A('b'), A('rev'), END];
    expect(codes(wf([S, A('a'), A('b'), END], [E('s', 'a'), D('a', 'b'), E('a', 'end')]))).toEqual([]);
    expect(codes(wf(base, [E('s', 'a'), D('a', 'end'), E('a', 'end')]))).toContain('delegate-endpoints');
    expect(codes(wf(base, [E('s', 'a'), E('s', 'rev'), D('a', 'b'), D('rev', 'b'), E('a', 'end'), E('rev', 'end')]))).toContain(
      'multi-manager',
    );
    expect(codes(wf(base, [E('s', 'a'), D('a', 'b'), E('b', 'end'), E('a', 'end')]))).toContain('child-flow');
    expect(codes(wf(base, [E('s', 'a'), D('a', 'b', { condition: { equals: 'x' } }), E('a', 'end')]))).toContain('delegate-modifiers');
  });
  it('a child with no path to a stopper of its own is fine (it reports to its manager); a childless dead end is not', () => {
    const D = (a: string, b: string) => E(a, b, { kind: 'delegate' });
    expect(codes(wf([S, A('a'), A('b'), END], [E('s', 'a'), D('a', 'b'), E('a', 'end')]))).toEqual([]);
    expect(codes(wf([S, A('a'), A('b'), END], [E('s', 'a'), E('a', 'b'), E('s', 'end')]))).toContain('dead-end');
  });
  it('nothing connects into Start or out of a Stopper', () => {
    expect(codes(wf([S, A('a'), END], [E('s', 'a'), E('a', 's'), E('a', 'end')]))).toContain('into-start');
    expect(codes(wf([S, A('a'), END], [E('s', 'a'), E('a', 'end'), E('end', 'a')]))).toContain('out-of-end');
  });
});

import { modelLabel, modelOptions } from '../../src/shared/models';
describe('model labels', () => {
  it('shows family and version for aliases and ids', () => {
    expect(modelLabel('sonnet')).toBe('Sonnet 5.6');
    expect(modelLabel('opus')).toBe('Opus 5.6');
    expect(modelLabel('claude-haiku-5-5')).toBe('Haiku 5.5');
    expect(modelLabel('claude-opus-4-1-20250805')).toBe('Opus 4.1');
    expect(modelLabel('claude-sonnet-4')).toBe('Sonnet 4');
    expect(modelLabel('sonnet[1m]')).toBe('sonnet[1m]');
    expect(modelLabel('my-custom-model')).toBe('my-custom-model');
    expect(modelLabel(undefined)).toBe('');
  });
  it('offers latest and pinned options per model', () => {
    const o = modelOptions();
    expect(o.find((x) => x.value === 'sonnet')!.label).toContain('Sonnet 5.6');
    expect(o.find((x) => x.value === 'claude-fable-5-2')).toBeTruthy();
  });
});

describe('node ids', () => {
  it('rejects ids that are unsafe as path segments', () => {
    const mk = (id: string) => ({ id: 'w', name: 'W', nodes: [{ id, type: 'start', position: { x: 0, y: 0 } }], edges: [] });
    for (const bad of ['../x', 'a/b', 'a\\b', '.hidden', '']) expect(WorkflowSchema.safeParse(mk(bad)).success).toBe(false);
    for (const ok of ['n1', 'start', 'n_2.v-3']) expect(WorkflowSchema.safeParse(mk(ok)).success).toBe(true);
  });
});
