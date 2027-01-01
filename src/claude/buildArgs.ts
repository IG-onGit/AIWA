import type { AgentInvocation, ChatInvocation } from './types';
import type { Capabilities } from './Capabilities';
import { nearestEffort } from '../shared/models';
import type { Effort } from '../shared/models';

export interface BuiltArgs {
  args: string[];
  /** Files that must be written before spawning (path → content) when inline JSON is risky (long / Windows). */
  tempFiles: { path: string; content: string }[];
}

/** Pure: assemble the argv array (never a shell string) for one `claude -p` invocation. */
export function buildArgs(inv: AgentInvocation, caps: Capabilities, opts: { tmpDir: string; platform: NodeJS.Platform }): BuiltArgs {
  const a: string[] = ['-p', '--output-format', 'stream-json', '--verbose'];
  const tempFiles: BuiltArgs['tempFiles'] = [];
  if (caps.includePartialMessages) a.push('--include-partial-messages');

  a.push('--model', inv.model);
  if (caps.effort) a.push('--effort', nearestEffort(inv.model, inv.effort as Effort));
  a.push(inv.resume ? '--resume' : '--session-id', inv.sessionId);
  if (inv.systemPromptFile && caps.appendSystemPromptFile) a.push('--append-system-prompt-file', inv.systemPromptFile);
  if (caps.name) a.push('--name', inv.label);

  const p = inv.plan;
  if (caps.addDir && p.addDirs.length) a.push('--add-dir', ...p.addDirs);
  a.push('--permission-mode', p.permissionMode);
  // No `--tools` allow-list: the agent keeps Claude Code's full toolset (sub-agents included). What the agent's
  // permissions turn off is in `--disallowedTools`, and sub-agents inherit those rules.
  if (p.allowedTools.length) a.push('--allowedTools', ...p.allowedTools);
  if (p.disallowedTools.length) a.push('--disallowedTools', ...p.disallowedTools);
  if (caps.restricted && p.restricted) a.push('--restricted');
  if (caps.permissionPrompts) a.push('--permission-prompts', 'none');

  if (caps.settings) {
    const json = JSON.stringify(p.settings);
    if (json.length > 3500 || opts.platform === 'win32') {
      const file = `${opts.tmpDir}/${inv.label.replace(/[^\w.-]+/g, '_')}.settings.json`;
      tempFiles.push({ path: file, content: json });
      a.push('--settings', file);
    } else a.push('--settings', json);
  }
  if (inv.jsonSchema && caps.jsonSchema) a.push('--json-schema', JSON.stringify(inv.jsonSchema));
  if (inv.maxTurns && caps.maxTurns) a.push('--max-turns', String(inv.maxTurns));

  if (!inv.loadUserConfig) {
    if (caps.settingSources) a.push('--setting-sources', 'user');
    if (caps.strictMcpConfig) a.push('--strict-mcp-config');
    if (caps.disableSlashCommands) a.push('--disable-slash-commands');
  }
  return { args: a, tempFiles };
}

/**
 * Pure: argv for one interactive chat turn. Messages go in as stream-json on stdin, and `--permission-prompt-tool stdio`
 * makes the CLI ask the host (control requests on stdout) instead of refusing what the permission mode does not allow.
 * User/project settings and CLAUDE.md are loaded, as in a normal Claude Code session.
 */
export function buildChatArgs(inv: ChatInvocation, caps: Capabilities): string[] {
  const a = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'];
  if (caps.includePartialMessages) a.push('--include-partial-messages');
  a.push('--model', inv.model);
  if (caps.effort) a.push('--effort', nearestEffort(inv.model, inv.effort as Effort));
  a.push('--permission-mode', inv.permissionMode, '--permission-prompt-tool', 'stdio');
  a.push(inv.resume ? '--resume' : '--session-id', inv.sessionId);
  if (caps.name) a.push('--name', inv.label);
  if (caps.addDir && inv.addDirs.length) a.push('--add-dir', ...inv.addDirs);
  if (inv.deny?.length) a.push('--disallowedTools', ...inv.deny);
  return a;
}
