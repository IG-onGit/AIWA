import { describe, expect, it } from 'vitest';
import { buildGeneratorPrompt, extractJson, parseGenerated } from '../../src/chat/AgentGenerator';
import { checkSections } from '../../src/schema/agent';

describe('agent generator', () => {
  it('extracts JSON from a reply with surrounding prose and braces in strings', () => {
    const o = extractJson('Sure!\n```json\n{"a":"x } y","b":{"c":1}}\n```') as { a: string };
    expect(o.a).toBe('x } y');
  });

  it('applies defaults and accepts a complete reply', () => {
    const instructions = '# ROLE\nr\n# RESOURCES\nr\n# TASK\nt\n# RULES\nr\n# OUTPUT\no';
    const g = parseGenerated(JSON.stringify({ name: 'Researcher', instructions }));
    expect(g.model).toBe('claude-sonnet-5-5');
    expect(g.effort).toBe('medium');
    expect(g.permissions.web).toBe(true);
    expect(checkSections(g.instructions).every((c) => c.present && c.nonEmpty && c.inOrder)).toBe(true);
  });

  it('rejects replies without instructions or JSON', () => {
    expect(() => parseGenerated('{"name":"x"}')).toThrow(/invalid/);
    expect(() => parseGenerated('no json here')).toThrow(/JSON/);
  });

  it('puts the description in the prompt', () => {
    expect(buildGeneratorPrompt('Summarise PDFs')).toContain('Summarise PDFs');
  });

  it('sends the current agent when editing', () => {
    const cur = parseGenerated(JSON.stringify({ name: 'Researcher', instructions: '# ROLE\nr' }));
    const prompt = buildGeneratorPrompt('cite sources', cur);
    expect(prompt).toContain('already exists');
    expect(prompt).toContain('"name":"Researcher"');
    expect(prompt).toContain('cite sources');
  });
});
