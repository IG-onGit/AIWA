import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { z } from 'zod';
import type { AgentRunner } from '../claude/types';
import { mapPermissions } from '../permissions/PermissionMapper';
import { REQUIRED_SECTIONS } from '../schema/agent';
import { DEFAULT_EFFORT, DEFAULT_MODEL, EFFORT_LEVELS, modelOptions } from '../shared/models';

/** The generator always runs on this model, whatever the user's defaults are. */
export const GENERATOR_MODEL = 'claude-sonnet-5-5';

export const GeneratedAgentSchema = z.object({
  name: z.string().min(1).max(80),
  description: z.string().default(''),
  model: z.string().default(DEFAULT_MODEL),
  effort: z.enum(EFFORT_LEVELS).default(DEFAULT_EFFORT),
  tags: z.array(z.string()).default([]),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default('#4F7DF3'),
  maxTurns: z.number().int().positive().default(40),
  timeoutMinutes: z.number().positive().default(30),
  permissions: z
    .object({
      readProject: z.boolean().default(false),
      editProject: z.boolean().default(false),
      shell: z.boolean().default(false),
      web: z.boolean().default(true),
    })
    .default({}),
  instructions: z.string().min(1),
});
export type GeneratedAgent = z.infer<typeof GeneratedAgentSchema>;

export function buildGeneratorPrompt(description: string, current?: GeneratedAgent): string {
  const models = modelOptions()
    .map((o) => o.value)
    .join(', ');
  const task = current
    ? `The agent below already exists. Apply the requested changes to it and return the COMPLETE updated agent. Keep every field and every part of the instructions that the request does not touch (including the name, unless a rename is requested).

Current agent:
${JSON.stringify(current)}

Requested changes:`
    : 'Agent description:';
  return `You design AI agents for AIWA, a tool that runs Claude Code agents. ${current ? 'Update the agent below as requested' : "From the description below, produce the agent's configuration"}.

Reply with ONE JSON object and nothing else (no prose, no code fence) with exactly these keys:
- "name": short title, 2-4 words
- "description": one sentence
- "model": one of: ${models}
- "effort": one of: ${EFFORT_LEVELS.join(', ')}  (low = simple, max = very hard tasks)
- "tags": array of 1-4 short lowercase tags
- "color": hex colour like "#4F7DF3"
- "maxTurns": integer, 10-100
- "timeoutMinutes": integer, 5-120
- "permissions": {"readProject": bool, "editProject": bool, "shell": bool, "web": bool} - grant only what the task needs
- "instructions": Markdown system instructions with exactly these H1 sections in this order, each non-empty: ${REQUIRED_SECTIONS.map((s) => `# ${s}`).join(', ')}. ROLE = who the agent is; RESOURCES = what it can use (the task brief in its prompt, files under "Inputs" and "Attachments"); TASK = exactly what it must do; RULES = constraints; OUTPUT = it writes \`output.md\` in its working folder.

${task}
"""
${description}
"""`;
}

/** Pulls the first balanced JSON object out of the model's reply. */
export function extractJson(text: string): unknown {
  const start = text.indexOf('{');
  if (start < 0) throw new Error('Claude did not return a JSON object.');
  let depth = 0;
  let inStr = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (c === '\\') i++;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return JSON.parse(text.slice(start, i + 1));
  }
  throw new Error('Claude returned incomplete JSON.');
}

export function parseGenerated(text: string): GeneratedAgent {
  const res = GeneratedAgentSchema.safeParse(extractJson(text));
  if (!res.success)
    throw new Error('Generated agent is invalid: ' + res.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  return res.data;
}

export interface OneShotOptions {
  projectRoot: string;
  sandbox: 'auto' | 'required' | 'off';
  sandboxAvailable: boolean;
  loadUserConfig: boolean;
}

/** One single-shot `claude -p` call in an empty temp folder with no project, shell or web access; returns the reply text. */
export async function runOneShot(
  runner: AgentRunner,
  prompt: string,
  o: OneShotOptions & { label: string; model: string; effort: string },
): Promise<string> {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'aiwa-gen-'));
  try {
    const plan = mapPermissions(
      { preset: 'isolated', projectAccess: 'none', shell: false, network: 'denied' },
      {
        agentDir: cwd,
        upstreamDirs: [],
        projectRoot: o.projectRoot,
        platform: process.platform,
        sandbox: o.sandbox,
        sandboxAvailable: o.sandboxAvailable,
        restrictedFlag: runner.capabilities.restricted,
      },
    );
    const res = await runner.run(
      {
        label: o.label,
        cwd,
        userPrompt: prompt,
        model: o.model,
        effort: o.effort,
        sessionId: randomUUID(),
        resume: false,
        plan,
        maxTurns: 3,
        timeoutMs: 5 * 60_000,
        loadUserConfig: o.loadUserConfig,
      },
      () => undefined,
      new AbortController().signal,
    );
    if (!res.ok) throw new Error(res.error?.message ?? 'Claude failed.');
    return res.text;
  } finally {
    await fs.rm(cwd, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Single-shot call (Sonnet 5.5, medium effort) that returns agent fields from a plain description. */
export async function generateAgent(
  runner: AgentRunner,
  description: string,
  o: OneShotOptions,
  current?: GeneratedAgent,
): Promise<GeneratedAgent> {
  const text = await runOneShot(runner, buildGeneratorPrompt(description, current), {
    ...o,
    label: 'aiwa:generate-agent',
    model: GENERATOR_MODEL,
    effort: 'medium',
  });
  return parseGenerated(text);
}
