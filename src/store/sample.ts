import { AgentFrontmatterSchema } from '../schema/agent';
import { WorkflowSchema } from '../schema/workflow';
import type { ProjectStore } from './ProjectStore';

export const body = (role: string, task: string, rules: string[], output: string) =>
  `# ROLE\n${role}\n\n# RESOURCES\n- The task brief in your prompt\n- Files listed under "Inputs" and "Attachments"\n\n# TASK\n${task}\n\n# RULES\n${rules.map((r) => `- ${r}`).join('\n')}\n\n# OUTPUT\n${output}\n`;

export const agent = (name: string, description: string, model: string, effort: string, color: string, b: string, perms: object = {}) => ({
  fm: AgentFrontmatterSchema.parse({ name, description, model, effort, color, permissions: { preset: 'session-reader', ...perms } }),
  body: b,
});

export const SAMPLE_AGENTS: Record<string, ReturnType<typeof agent>> = {
  researcher: agent(
    'Researcher',
    'Finds and summarizes sources for a topic.',
    'sonnet',
    'medium',
    '#4F7DF3',
    body(
      'You are a meticulous research analyst.',
      'Research the topic in the task. Collect the key facts, figures and sources.',
      ['Cite the source of every non-obvious claim.', 'Never invent facts; say when something is unknown.'],
      'Write `output.md` with: 1) key findings (bullets), 2) sources, 3) open questions. Max 600 words.',
    ),
  ),
  writer: agent(
    'Writer',
    'Turns research into a polished draft.',
    'sonnet',
    'medium',
    '#38A169',
    body(
      'You are a clear, engaging writer.',
      'Write a draft that answers the task using the research from upstream agents. If feedback is present, address every point.',
      ['Use only facts from the inputs.', 'Keep a consistent, friendly tone.'],
      'Write the draft to `draft.md` and a short summary of it (with any caveats) to `output.md`.',
    ),
  ),
  'fact-checker': agent(
    'Fact Checker',
    "Verifies the researcher's claims against sources.",
    'sonnet',
    'medium',
    '#9F7AEA',
    body(
      'You are a skeptical fact checker.',
      'Verify the specific claims or topics your manager assigns you. Look for primary sources.',
      ['If you cannot verify something, say so plainly - and if you find nothing at all, write blocked.md instead of guessing.'],
      'Write `output.md` with each claim, verdict (confirmed / disputed / unverifiable) and the evidence.',
    ),
  ),
  reviewer: agent(
    'Reviewer',
    'Reviews the draft and decides whether it ships.',
    'sonnet',
    'high',
    '#DD6B20',
    body(
      'You are a strict but fair editor.',
      'Review the writer\'s draft against the task. Decide "approve" or "revise". When revising, list concrete, numbered fixes.',
      ['Approve only if the draft is accurate, complete and well written.'],
      'Write `output.md` containing your verdict and the numbered feedback.',
    ),
  ),
};

export const SAMPLE_WORKFLOW = WorkflowSchema.parse({
  id: 'blog-pipeline',
  name: 'Blog pipeline',
  description: 'Research → draft → review loop → publish-ready post',
  nodes: [
    { id: 'n0', type: 'start', position: { x: 0, y: 80 } },
    { id: 'n1', type: 'agent', agentId: 'researcher', position: { x: 160, y: 80 } },
    { id: 'n2', type: 'agent', agentId: 'writer', position: { x: 400, y: 80 }, approvalGate: true },
    {
      id: 'n3',
      type: 'agent',
      agentId: 'reviewer',
      position: { x: 640, y: 80 },
      routing: { field: 'verdict', values: ['approve', 'revise'] },
    },
    { id: 'n4', type: 'agent', agentId: 'fact-checker', position: { x: 160, y: 250 } },
    {
      id: 'n9',
      type: 'end',
      position: { x: 880, y: 80 },
      outputFormat:
        'A Markdown blog post: an H1 title, a one-paragraph intro, 3–5 sections with H2 headings, and a short conclusion. No preamble.',
    },
  ],
  edges: [
    { id: 'e1', source: 'n0', target: 'n1', targetPort: 'left' },
    { id: 'e6', source: 'n1', target: 'n4', kind: 'delegate', targetPort: 'top' },
    { id: 'e2', source: 'n1', target: 'n2' },
    { id: 'e3', source: 'n2', target: 'n3' },
    { id: 'e4', source: 'n3', target: 'n9', condition: { equals: 'approve' } },
    {
      id: 'e5',
      source: 'n3',
      target: 'n2',
      condition: { equals: 'revise' },
      targetPort: 'top',
      loop: { maxIterations: 3, onExhausted: 'continue-to:n9', resume: true },
    },
  ],
});

/** Writes the sample agents + workflow without overwriting existing files. Returns created paths. */
export async function createSampleProject(store: ProjectStore): Promise<string[]> {
  const { installExample, EXAMPLES } = await import('./examples');
  return installExample(store, EXAMPLES[0]);
}
