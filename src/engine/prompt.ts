import * as fs from 'fs';
import * as path from 'path';
import type { RunState } from '../schema/run';
import type { AgentNode } from '../schema/workflow';

export const MAX_INPUT_BYTES = 12 * 1024;

export function readTruncated(file: string, max = MAX_INPUT_BYTES): string {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return '(no output.md)';
  }
  if (Buffer.byteLength(text) <= max) return text;
  return Buffer.from(text).subarray(0, max).toString('utf8') + `\n\n[… truncated, full file: ${file}]`;
}

export function agentDirName(nodeId: string, agentId: string) {
  return `${nodeId}_${agentId}`;
}

export interface PromptContext {
  state: RunState;
  node: AgentNode;
  runDir: string;
  agentDir: string;
  upstream: { nodeId: string; agentName: string; dir: string; file?: string; fromManager?: boolean }[];
  readDirs: string[];
  attachmentsDir?: string;
  projectReadable: boolean;
  projectRoot: string;
  verdictFile: boolean;
  /** Set when this node is a manager: its child agents. */
  children?: { id: string; name: string; description: string; model: string }[];
  /** Set when this node is delegated to by a manager. */
  managerName?: string;
  phase?: 'plan' | 'summarize';
  reports?: { id: string; name: string; status: string; assignment: string; text: string }[];
}

export function buildSystemPrompt(body: string, c: PromptContext): string {
  const reads = [
    ...c.upstream.map((u) => u.dir),
    ...(c.attachmentsDir ? [c.attachmentsDir] : []),
    ...(c.projectReadable ? [c.projectRoot] : []),
  ];
  const lines = [
    body.trim(),
    '',
    '---',
    '## AIWA runtime contract (auto-generated)',
    `- Your working folder: ${c.agentDir}. Write ALL files here.`,
    `- You may read: ${reads.length ? reads.join(', ') : '(only your working folder)'}.`,
    ...(c.phase === 'plan' ? [] : ['- You must finish by writing `output.md` in your working folder, following # OUTPUT.']),
    '- Do not attempt to access other paths.',
  ];
  if (c.children?.length) {
    if (c.phase === 'summarize')
      lines.push(
        '- You are a MANAGER and your child agents have reported back. Your `output.md` is the final output for the next agent: summarize their reports together with your own notes.md; resolve contradictions; state clearly anything that is still unresolved.',
      );
    else
      lines.push(
        '- You are a MANAGER: do your own part of the task now and write your results to `notes.md` (NOT output.md). You will be asked for the final `output.md` after your child agents report back.',
      );
    if (c.verdictFile && c.phase === 'plan')
      lines.push(
        '- Also write `delegation.json` in your working folder: {"assignments": {"<childNodeId>": "<task text>", …}} (omit a child or use "" if it is not needed).',
      );
  }
  if (c.managerName) {
    lines.push(
      `- Your manager is "${c.managerName}". If you cannot complete your assignment (you found nothing, lack access, or hit a problem you cannot work around), do NOT guess or pad the result: write \`blocked.md\` in your working folder describing what you tried, what went wrong and what you need. It is delivered to your manager automatically.`,
    );
  }
  if (c.verdictFile && c.node.routing && c.phase !== 'plan') {
    lines.push(
      `- Also write \`verdict.json\` in your working folder: {"${c.node.routing.field}": one of ${JSON.stringify(c.node.routing.values)}, "reason": "..."}.`,
    );
  }
  return lines.join('\n') + '\n';
}

export function buildUserPrompt(
  c: PromptContext,
  nodeState: { iteration: number; feedback?: string; extraInstructions?: string; assignment?: string },
): string {
  const parts: string[] = ['# Task', c.state.task.trim() || '(no task text)'];
  if (nodeState.assignment && c.managerName)
    parts.push('', `# Assignment from your manager "${c.managerName}"`, nodeState.assignment.trim(), '');
  if (c.phase === 'summarize' && c.reports) {
    parts.push('', '# Reports from your child agents');
    for (const r of c.reports)
      parts.push(`## ${r.name} (${r.id}) - ${r.status}`, r.assignment ? `Assignment: ${r.assignment}` : '', r.text, '');
    parts.push(
      '# Your job now',
      'Write `output.md`: a summary of these reports combined with your own notes.md - the final output handed to the next agent.',
      '',
    );
  } else if (c.children?.length) {
    parts.push(
      '',
      '# You are a manager',
      'You received the task above. Do your own part of it yourself (save your results in notes.md) AND delegate the relevant parts to your child agents:',
    );
    for (const k of c.children) parts.push(`- \`${k.id}\` - ${k.name} (${k.model})${k.description ? `: ${k.description}` : ''}`);
    parts.push(
      'Give each child you need a self-contained assignment (it only sees its assignment, your output.md and the task). Leave out (or use "") children that are not needed.',
      'Return the assignments as structured output: {"assignments": {"<childNodeId>": "<task>"}}.',
      '',
    );
  }
  if (c.upstream.length) {
    parts.push('', '# Inputs from upstream agents');
    for (const u of c.upstream)
      parts.push(
        `## ${u.fromManager ? `Your manager: ${u.agentName}` : u.agentName} (${u.nodeId}) - folder: ${u.dir}`,
        readTruncated(path.join(u.dir, u.file ?? 'output.md')),
        '',
      );
  }
  if (c.state.attachments.length) {
    parts.push('# Attachments');
    for (const a of c.state.attachments) {
      let size = '';
      try {
        size = ` (${fs.statSync(a).size} bytes)`;
      } catch {
        /* missing */
      }
      parts.push(`- ${a}${size}`);
    }
    parts.push('');
  }
  if (nodeState.feedback) parts.push(`# Feedback (iteration ${nodeState.iteration})`, nodeState.feedback.trim(), '');
  if (nodeState.extraInstructions) parts.push('# Additional instructions from the user', nodeState.extraInstructions.trim(), '');
  return parts.join('\n');
}
