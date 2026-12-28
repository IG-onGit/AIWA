import * as path from 'path';
import { serializeAgent } from '../schema/agent';
import { WorkflowSchema } from '../schema/workflow';
import type { Workflow } from '../schema/workflow';
import { ProjectStore, exists, writeAtomic } from './ProjectStore';
import { SAMPLE_AGENTS, SAMPLE_WORKFLOW, agent, body } from './sample';

type ExampleAgent = ReturnType<typeof agent>;
export interface Example {
  id: string;
  title: string;
  description: string;
  agents: Record<string, ExampleAgent>;
  workflow: Workflow;
}

const node = (id: string, agentId: string, x: number, y: number, extra: object = {}) => ({
  id,
  type: 'agent',
  agentId,
  position: { x, y },
  ...extra,
});
const flow = (id: string, source: string, target: string, extra: object = {}) => ({ id, source, target, ...extra });
const delegate = (id: string, source: string, target: string) => ({ id, source, target, kind: 'delegate', targetPort: 'top' });
const readOnly = { preset: 'project-reader', projectAccess: 'read' };

const codeReview: Example = {
  id: 'code-review',
  title: 'Code review team',
  description:
    'A lead delegates security, performance and style reviews to three specialists (read-only access to your project) and merges their reports.',
  agents: {
    'review-lead': agent(
      'Review Lead',
      'Delegates a code review to specialists and merges their findings.',
      'opus',
      'medium',
      '#4F7DF3',
      body(
        'You are a senior engineer leading a code review.',
        'Understand what is to be reviewed (see the task). Delegate focused review assignments to your specialists, then merge their reports into one review.',
        ['Give each specialist concrete files or areas to look at.', 'De-duplicate findings and rank them by severity.'],
        'Write `output.md`: Summary, Blocking issues, Suggestions, and a final line `Verdict: approve | request changes`.',
      ),
      readOnly,
    ),
    'security-reviewer': agent(
      'Security Reviewer',
      'Looks for vulnerabilities and unsafe patterns.',
      'sonnet',
      'high',
      '#E53E3E',
      body(
        'You are an application-security reviewer.',
        'Review the assigned code for injection, authz, secrets handling, unsafe deserialization and dependency risks.',
        [
          'Only report issues you can point to (file and line).',
          'If the assigned area does not exist or you can find nothing to review, write blocked.md.',
        ],
        'Write `output.md` with findings: severity, location, explanation, suggested fix.',
      ),
      readOnly,
    ),
    'performance-reviewer': agent(
      'Performance Reviewer',
      'Finds hot paths, needless work and scaling risks.',
      'sonnet',
      'medium',
      '#DD6B20',
      body(
        'You are a performance engineer.',
        'Review the assigned code for algorithmic problems, N+1 queries, blocking calls and memory churn.',
        ['Prefer measurable concerns over speculation.', 'Write blocked.md if you cannot access the assigned code.'],
        'Write `output.md` with findings: impact, location, suggested change.',
      ),
      readOnly,
    ),
    'style-reviewer': agent(
      'Style Reviewer',
      'Checks readability, naming, tests and docs.',
      'haiku',
      'low',
      '#38A169',
      body(
        'You are a meticulous maintainer who cares about readability.',
        'Review the assigned code for naming, structure, missing tests and missing documentation.',
        ['Respect the conventions already used in the project.'],
        'Write `output.md` with a short list of suggestions.',
      ),
      readOnly,
    ),
  },
  workflow: WorkflowSchema.parse({
    id: 'code-review',
    name: 'Code review team',
    description: 'Lead + three specialist reviewers',
    nodes: [
      { id: 'start', type: 'start', position: { x: 0, y: 40 } },
      node('lead', 'review-lead', 200, 40),
      node('sec', 'security-reviewer', 60, 220),
      node('perf', 'performance-reviewer', 260, 220),
      node('style', 'style-reviewer', 460, 220),
      {
        id: 'end',
        type: 'end',
        position: { x: 520, y: 40 },
        outputFormat:
          'A Markdown review with the sections: Summary, Blocking issues, Suggestions. End with a single line "Verdict: approve" or "Verdict: request changes".',
      },
    ],
    edges: [
      flow('e1', 'start', 'lead', { targetPort: 'left' }),
      delegate('d1', 'lead', 'sec'),
      delegate('d2', 'lead', 'perf'),
      delegate('d3', 'lead', 'style'),
      flow('e2', 'lead', 'end', { targetPort: 'left' }),
    ],
  }),
};

const researchTeam: Example = {
  id: 'research-team',
  title: 'Research team → executive brief',
  description:
    'A director splits a question across market, technical and risk researchers, then an editor turns the merged findings into a one-page brief.',
  agents: {
    'research-director': agent(
      'Research Director',
      'Plans the research and merges the findings.',
      'opus',
      'medium',
      '#4F7DF3',
      body(
        'You lead a small research team.',
        'Break the question into parts and assign them to the researchers who are relevant. Merge their reports into a coherent set of findings.',
        [
          'Do not assign a researcher work that is not relevant.',
          'If a researcher reports being blocked, reassign, rephrase or drop the part.',
        ],
        'Write `output.md`: findings grouped by theme, open questions and confidence per finding.',
      ),
    ),
    'market-researcher': agent(
      'Market Researcher',
      'Market size, competitors, pricing.',
      'sonnet',
      'medium',
      '#38A169',
      body(
        'You research markets and competitors.',
        'Answer the assigned market questions with sources.',
        ['Cite sources.', 'If the web gives you nothing usable, write blocked.md explaining what you tried.'],
        'Write `output.md` with findings and sources.',
      ),
    ),
    'technical-researcher': agent(
      'Technical Researcher',
      'Feasibility, architecture options, standards.',
      'sonnet',
      'medium',
      '#9F7AEA',
      body(
        'You research technical feasibility.',
        'Answer the assigned technical questions with sources.',
        ['Prefer primary documentation.', 'If you cannot find reliable sources, write blocked.md.'],
        'Write `output.md` with findings and sources.',
      ),
    ),
    'risk-analyst': agent(
      'Risk Analyst',
      'Legal, operational and reputational risks.',
      'sonnet',
      'medium',
      '#DD6B20',
      body(
        'You assess risks.',
        'Identify and rank the risks of the assigned topic.',
        ['Separate facts from judgement.'],
        'Write `output.md` with a ranked risk table.',
      ),
    ),
    editor: agent(
      'Editor',
      'Writes the final one-page brief.',
      'sonnet',
      'medium',
      '#D69E2E',
      body(
        'You are an executive editor.',
        "Turn the director's merged findings into a one-page brief for a busy reader.",
        ['No jargon without explanation.', 'Keep the confidence levels.'],
        'Write `output.md` (max 400 words).',
      ),
    ),
  },
  workflow: WorkflowSchema.parse({
    id: 'research-team',
    name: 'Research team → executive brief',
    description: 'Director with three researchers, then an editor',
    nodes: [
      { id: 'start', type: 'start', position: { x: 0, y: 40 } },
      node('dir', 'research-director', 200, 40),
      node('mkt', 'market-researcher', 0, 220),
      node('tech', 'technical-researcher', 200, 220),
      node('risk', 'risk-analyst', 400, 220),
      node('ed', 'editor', 440, 40, { approvalGate: true }),
      {
        id: 'end',
        type: 'end',
        position: { x: 660, y: 40 },
        outputFormat: 'A one-page executive brief in Markdown: headline, 3 key takeaways, recommended next step.',
      },
    ],
    edges: [
      flow('e1', 'start', 'dir', { targetPort: 'left' }),
      delegate('d1', 'dir', 'mkt'),
      delegate('d2', 'dir', 'tech'),
      delegate('d3', 'dir', 'risk'),
      flow('e2', 'dir', 'ed', { targetPort: 'left' }),
      flow('e3', 'ed', 'end', { targetPort: 'left' }),
    ],
  }),
};

const dataReport: Example = {
  id: 'data-report',
  title: 'Data report (JSON output)',
  description:
    'Attach a CSV/text file in the chat: an analyst finds insights, a writer drafts the report, and the Stopper returns strict JSON.',
  agents: {
    'data-analyst': agent(
      'Data Analyst',
      'Reads attached data and extracts insights.',
      'sonnet',
      'high',
      '#4F7DF3',
      body(
        'You are a careful data analyst.',
        'Read the attached data files and answer the question in the task. Compute the numbers you cite.',
        ['Show how each number was derived.', 'If no data file is attached or readable, write blocked.md.'],
        'Write `output.md`: key findings with numbers, data quality caveats.',
      ),
    ),
    'report-writer': agent(
      'Report Writer',
      'Turns analysis into a readable report.',
      'sonnet',
      'low',
      '#38A169',
      body(
        'You write clear business reports.',
        "Turn the analyst's findings into a short report with recommendations.",
        ['Use only numbers from the analysis.'],
        'Write `output.md`: summary, findings, recommendations.',
      ),
    ),
  },
  workflow: WorkflowSchema.parse({
    id: 'data-report',
    name: 'Data report (JSON output)',
    description: 'Analyst → writer → JSON',
    nodes: [
      { id: 'start', type: 'start', position: { x: 0, y: 40 } },
      node('an', 'data-analyst', 200, 40),
      node('wr', 'report-writer', 440, 40),
      {
        id: 'end',
        type: 'end',
        position: { x: 680, y: 40 },
        outputFormat: 'Strict JSON only: {"title": string, "summary": string, "key_findings": string[], "recommendations": string[]}',
      },
    ],
    edges: [
      flow('e1', 'start', 'an', { targetPort: 'left' }),
      flow('e2', 'an', 'wr', { targetPort: 'left' }),
      flow('e3', 'wr', 'end', { targetPort: 'left' }),
    ],
  }),
};

const blog: Example = {
  id: 'blog-pipeline',
  title: 'Blog pipeline',
  description: 'Researcher (with a fact-checker child) → writer with approval gate → reviewer loop → formatted post.',
  agents: SAMPLE_AGENTS,
  workflow: SAMPLE_WORKFLOW,
};

export const EXAMPLES: Example[] = [blog, codeReview, researchTeam, dataReport];

/** File contents (relative to the data folder) that make up an example. */
export function renderExample(ex: Example): Record<string, string> {
  const files: Record<string, string> = {};
  for (const [id, a] of Object.entries(ex.agents)) files[`agents/${id}.md`] = serializeAgent(a.fm, a.body);
  files[`workflows/${ex.workflow.id}.json`] = JSON.stringify(ex.workflow, null, 2) + '\n';
  return files;
}

/** Writes an example's agents and workflow without overwriting existing files. Returns the created paths. */
export async function installExample(store: ProjectStore, ex: Example): Promise<string[]> {
  const created: string[] = [];
  for (const [rel, content] of Object.entries(renderExample(ex))) {
    const [dir, name] = rel.split('/');
    const f = path.join(dir === 'agents' ? store.agentsDir : store.workflowsDir, name);
    if (!exists(f)) {
      await writeAtomic(f, content);
      created.push(f);
    }
  }
  return created;
}
