import * as fs from 'fs';
import * as path from 'path';
import type { AgentFrontmatter, Preset } from '../schema/agent';

export interface PermissionContext {
  agentDir: string;
  upstreamDirs: string[];
  attachmentsDir?: string;
  projectRoot: string;
  /** The user's profile folder. Blocked unless the agent's `profileAccess` opens it. */
  profileDir?: string;
  /** Extra readable-but-not-writable directories (e.g. run folders for free chat). */
  extraReadDirs?: string[];
  platform: NodeJS.Platform;
  sandbox: 'auto' | 'required' | 'off';
  sandboxAvailable: boolean;
  restrictedFlag: boolean;
}

export interface PermissionPlan {
  tools: string[];
  allowedTools: string[];
  disallowedTools: string[];
  permissionMode: 'dontAsk';
  restricted: boolean;
  addDirs: string[];
  settings: Record<string, unknown>;
  warnings: string[];
  /** Set when the run must be refused (sandbox=required but unavailable for a shell agent). */
  refuse?: string;
}

const FILE_TOOLS = ['Read', 'Glob', 'Grep', 'Write', 'Edit'];
/** Session helpers every agent gets, sub-agents included (`Task` was renamed `Agent`). Deny either via `tools.deny`. */
const SESSION_TOOLS = ['Task', 'Agent', 'TodoWrite', 'Skill'];
/** Never allowed by name: that would allow them everywhere. `Edit(<folder>/**)` rules cover all of them. */
const EDIT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

/**
 * Permission rule path: `//` + absolute path with forward slashes. Claude Code matches Windows paths as `/c/dir`, not
 * `C:/dir`. Rules use gitignore syntax, so its special characters are escaped.
 */
export function ruleDir(dir: string): string {
  const p = dir
    .replace(/\\/g, '/')
    .replace(/^([A-Za-z]):/, (_, drive: string) => drive.toLowerCase())
    .replace(/^\/+/, '')
    .replace(/[[\]*?]/g, '\\$&');
  return `//${p}`;
}

/** Rules for everything in `dir`, also under its real path when it is reached through a link. */
function rules(tool: 'Read' | 'Edit', dir: string): string[] {
  let real = dir;
  try {
    real = fs.realpathSync.native(dir);
  } catch {
    /* does not exist (yet) */
  }
  return [...new Set([dir, real])].map((d) => `${tool}(${ruleDir(d)}/**)`);
}
export const editRules = (dir: string) => rules('Edit', dir);
/** Everything that keeps Claude from reading or changing `dir`. */
export const blockRules = (dir: string) => [...rules('Read', dir), ...rules('Edit', dir)];

const contains = (parent: string, child: string) => {
  const rel = path.relative(parent, child);
  return !path.isAbsolute(rel) && rel.split(path.sep)[0] !== '..';
};

interface Effective {
  shell: boolean;
  project: 'none' | 'read' | 'write';
  web: boolean;
}

export function effectivePermissions(p: AgentFrontmatter['permissions']): Effective {
  const preset: Preset = p.preset;
  const web = p.network === 'allowed';
  switch (preset) {
    case 'isolated':
    case 'session-reader':
      return { shell: false, project: 'none', web };
    case 'project-reader':
      return { shell: p.shell, project: 'read', web };
    case 'project-editor':
      return { shell: p.shell, project: 'write', web };
    case 'custom':
      return { shell: p.shell, project: p.projectAccess, web };
  }
}

export function mapPermissions(perm: AgentFrontmatter['permissions'], ctx: PermissionContext): PermissionPlan {
  const eff = effectivePermissions(perm);
  const warnings: string[] = [];
  let refuse: string | undefined;

  const tools = new Set(FILE_TOOLS);
  if (eff.web) {
    tools.add('WebFetch');
    tools.add('WebSearch');
  }
  if (eff.shell) tools.add('Bash');
  for (const t of perm.tools?.allow ?? []) tools.add(t);
  const denied = new Set(perm.tools?.deny ?? []);
  // Network denied always wins over an explicit allow list.
  if (!eff.web) {
    denied.add('WebFetch');
    denied.add('WebSearch');
  }
  if (!eff.shell) denied.add('Bash');
  for (const d of denied) tools.delete(d);

  // Directory sets
  const writable = new Set<string>([ctx.agentDir]);
  const readOnly = new Set<string>([...ctx.upstreamDirs, ...(ctx.extraReadDirs ?? [])]);
  if (ctx.attachmentsDir) readOnly.add(ctx.attachmentsDir);
  if (eff.project === 'read') readOnly.add(ctx.projectRoot);
  if (eff.project === 'write') writable.add(ctx.projectRoot);
  for (const d of perm.readDirs ?? []) readOnly.add(path.resolve(ctx.projectRoot, d));
  for (const d of perm.writeDirs ?? []) writable.add(path.resolve(ctx.projectRoot, d));

  const profile = perm.profileAccess ?? 'none';
  if (ctx.profileDir && profile === 'read') readOnly.add(ctx.profileDir);
  if (ctx.profileDir && profile === 'write') writable.add(ctx.profileDir);

  const addDirs = [...new Set([...readOnly, ...[...writable].filter((d) => d !== ctx.agentDir)])].filter((d) => d !== ctx.agentDir);

  // Writing is an allow-list: in `dontAsk` mode every edit outside these folders is refused, so a read-only project
  // needs no deny rule. (One would also cover the agent's own folder inside it, and deny always beats allow.)
  // `./` is the agent's own folder, which is always the working directory.
  const allow = ['Edit(./**)', ...[...writable].flatMap(editRules)];
  // Deny rules protect read-only folders inside a writable one, e.g. other agents' results from a project editor.
  const deny = [...readOnly].filter((d) => ![...writable].some((w) => contains(d, w))).flatMap(editRules);

  // Reading is otherwise approved everywhere, so without access the profile needs a real block. Claude Code applies
  // `Read` deny rules to sandboxed shell commands too. (Not when the agent works inside that folder: it is the open project.)
  if (ctx.profileDir && profile === 'none' && !contains(ctx.profileDir, ctx.agentDir))
    deny.push(...rules('Read', ctx.profileDir), ...editRules(ctx.profileDir));

  const settings: Record<string, unknown> = { permissions: { allow, deny } };
  let allowedBash: string[] = [];

  if (eff.shell) {
    if (ctx.sandbox === 'off') {
      warnings.push('Shell is enabled and the sandbox is off: commands are not contained.');
    } else if (ctx.sandboxAvailable) {
      settings.sandbox = {
        enabled: true,
        autoAllowBashIfSandboxed: true,
        filesystem: { allowWrite: [...writable] },
      };
    } else if (ctx.sandbox === 'required') {
      refuse =
        'Shell access requires the Claude Code sandbox (aiwa.sandbox = required), which is not available on this platform. Use WSL/macOS/Linux or disable shell for this agent.';
    } else {
      warnings.push('Shell is enabled but the sandbox is unavailable on this platform: commands are not contained. Consider WSL.');
    }
    const shellAllow = (perm.shellAllow ?? []).map((c) => `Bash(${c})`);
    allowedBash = shellAllow;
    for (const c of perm.shellDeny ?? []) deny.push(`Bash(${c})`);
  }

  const toolList = [...tools];
  // The agent is a normal Claude Code session: all built-in tools exist (no `--tools` allow-list). Only what the
  // permissions turn off is denied, and sub-agents inherit those deny rules, the sandbox and the folder rules.
  // `dontAsk` refuses anything not pre-approved, so the session helpers must be approved by name.
  const helpers = SESSION_TOOLS.filter((t) => !denied.has(t));
  const allowedTools = [
    ...new Set([...toolList, ...helpers].filter((t) => t !== 'Bash' && !EDIT_TOOLS.has(t))),
    ...(eff.shell ? (allowedBash.length ? allowedBash : ['Bash']) : []),
  ];

  return {
    tools: toolList,
    allowedTools,
    disallowedTools: [...denied],
    permissionMode: 'dontAsk',
    restricted: ctx.restrictedFlag && !eff.shell,
    addDirs,
    settings,
    warnings,
    refuse,
  };
}
