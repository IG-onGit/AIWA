import { z } from 'zod';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { EFFORT_LEVELS, supportedEfforts } from '../shared/models';

export const PRESETS = ['isolated', 'session-reader', 'project-reader', 'project-editor', 'custom'] as const;
export type Preset = (typeof PRESETS)[number];

export const REQUIRED_SECTIONS = ['ROLE', 'RESOURCES', 'TASK', 'RULES', 'OUTPUT'] as const;

export const AgentPermissionsSchema = z
  .object({
    preset: z.enum(PRESETS).default('session-reader'),
    projectAccess: z.enum(['none', 'read', 'write']).default('none'),
    /** The user's profile folder; missing = none. Independent of the preset. */
    profileAccess: z.enum(['none', 'read', 'write']).optional(),
    /** Allow the Bash tool (subject to preset + sandbox policy). */
    shell: z.boolean().default(false),
    tools: z.object({ allow: z.array(z.string()).optional(), deny: z.array(z.string()).optional() }).optional(),
    network: z.enum(['allowed', 'denied']).default('allowed'),
    /** Custom preset only: extra project-relative directories. */
    readDirs: z.array(z.string()).optional(),
    writeDirs: z.array(z.string()).optional(),
    /** Custom preset only: Bash command patterns, e.g. "npm test:*". */
    shellAllow: z.array(z.string()).optional(),
    shellDeny: z.array(z.string()).optional(),
  })
  .default({});

export const AgentFrontmatterSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  name: z.string().min(1),
  description: z.string().default(''),
  model: z.string().min(1),
  effort: z.enum(EFFORT_LEVELS),
  permissions: AgentPermissionsSchema,
  limits: z
    .object({
      maxTurns: z.number().int().positive().optional(),
      timeoutMinutes: z.number().positive().optional(),
    })
    .default({}),
  outputSchema: z.record(z.unknown()).nullable().default(null),
  color: z.string().default('#4F7DF3'),
});
export type AgentFrontmatter = z.infer<typeof AgentFrontmatterSchema>;

export interface Agent {
  id: string;
  frontmatter: AgentFrontmatter;
  body: string;
}

export interface SectionCheck {
  section: string;
  present: boolean;
  nonEmpty: boolean;
  inOrder: boolean;
}

const FM_RE = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

export function splitFrontmatter(text: string): { yaml: string; body: string } {
  const m = FM_RE.exec(text);
  if (!m) throw new Error('Missing YAML frontmatter (--- … ---).');
  return { yaml: m[1], body: text.slice(m[0].length).replace(/^\r?\n/, '') };
}

/** Checks the five mandatory H1 sections: present, non-empty and in order. */
export function checkSections(body: string): SectionCheck[] {
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const found: { name: string; start: number }[] = [];
  let inFence = false;
  lines.forEach((l, i) => {
    if (/^\s*```/.test(l)) inFence = !inFence;
    if (inFence) return;
    const m = /^#\s+(.+?)\s*$/.exec(l);
    if (m) found.push({ name: m[1].trim().toUpperCase(), start: i });
  });
  let lastIdx = -1;
  return REQUIRED_SECTIONS.map((section) => {
    const idx = found.findIndex((f) => f.name === section);
    if (idx < 0) return { section, present: false, nonEmpty: false, inOrder: false };
    const end = idx + 1 < found.length ? found[idx + 1].start : lines.length;
    const content = lines
      .slice(found[idx].start + 1, end)
      .join('\n')
      .trim();
    const inOrder = idx > lastIdx;
    lastIdx = Math.max(lastIdx, idx);
    return { section, present: true, nonEmpty: content.length > 0, inOrder };
  });
}

export function sectionProblems(body: string): string[] {
  const out: string[] = [];
  for (const c of checkSections(body)) {
    if (!c.present) out.push(`Missing section "# ${c.section}".`);
    else if (!c.nonEmpty) out.push(`Section "# ${c.section}" is empty.`);
    else if (!c.inOrder) out.push(`Section "# ${c.section}" is out of order.`);
  }
  return out;
}

export interface ParsedAgent {
  agent?: Agent;
  error?: string;
  warnings: string[];
}

export function parseAgent(id: string, text: string): ParsedAgent {
  try {
    const { yaml, body } = splitFrontmatter(text);
    const raw = parseYaml(yaml) ?? {};
    const res = AgentFrontmatterSchema.safeParse(raw);
    if (!res.success) {
      return { error: res.error.issues.map((i) => `${i.path.join('.') || 'frontmatter'}: ${i.message}`).join('; '), warnings: [] };
    }
    const fm = res.data;
    const warnings = sectionProblems(body);
    if (!supportedEfforts(fm.model).includes(fm.effort)) {
      warnings.push(`Effort "${fm.effort}" is not supported by model "${fm.model}"; the nearest supported level is used at run time.`);
    }
    return { agent: { id, frontmatter: fm, body }, warnings };
  } catch (e) {
    return { error: (e as Error).message, warnings: [] };
  }
}

export function serializeAgent(fm: AgentFrontmatter, body: string): string {
  const yaml = stringifyYaml(fm, { lineWidth: 0 }).trimEnd();
  return `---\n${yaml}\n---\n\n${body.replace(/\r\n/g, '\n').trim()}\n`;
}

export const AGENT_BODY_TEMPLATE = `# ROLE
You are a … (describe who this agent is and its expertise).

# RESOURCES
- The task brief in your prompt
- Files listed under "Inputs" and "Attachments"

# TASK
Describe exactly what this agent must do.

# RULES
- Stay inside your working folder.
- Do not invent facts; cite sources when you use them.

# OUTPUT
Write \`output.md\` in your working folder with a concise summary of your result.
`;

export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'untitled'
  );
}
