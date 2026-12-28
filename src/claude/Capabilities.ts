export interface Capabilities {
  version: string | null;
  jsonSchema: boolean;
  restricted: boolean;
  permissionPrompts: boolean;
  appendSystemPromptFile: boolean;
  maxTurns: boolean;
  settings: boolean;
  /** `--permission-mode dontAsk`: refuse everything that is not explicitly allowed. */
  dontAsk: boolean;
  settingSources: boolean;
  strictMcpConfig: boolean;
  disableSlashCommands: boolean;
  addDir: boolean;
  tools: boolean;
  effort: boolean;
  name: boolean;
  includePartialMessages: boolean;
}

export const NO_CAPABILITIES: Capabilities = {
  version: null,
  jsonSchema: false,
  restricted: false,
  permissionPrompts: false,
  appendSystemPromptFile: false,
  maxTurns: false,
  settings: false,
  dontAsk: false,
  settingSources: false,
  strictMcpConfig: false,
  disableSlashCommands: false,
  addDir: false,
  tools: false,
  effort: false,
  name: false,
  includePartialMessages: false,
};

const has = (help: string, flag: string) => new RegExp(`(^|[\\s,\\[])${flag.replace(/[-]/g, '\\-')}(?![\\w-])`).test(help);

/**
 * Feature detection from `claude --help`. A feature is on when its flag is documented.
 * Handles compact forms such as `--append-system-prompt[-file]`.
 */
export function capabilitiesFromHelp(help: string, version: string | null): Capabilities {
  return {
    version,
    jsonSchema: has(help, '--json-schema'),
    restricted: has(help, '--restricted'),
    permissionPrompts: has(help, '--permission-prompts'),
    appendSystemPromptFile: has(help, '--append-system-prompt-file') || /append-system-prompt\[-file\]/.test(help),
    maxTurns: has(help, '--max-turns'),
    settings: has(help, '--settings'),
    dontAsk: /\bdontAsk\b/.test(help),
    settingSources: has(help, '--setting-sources'),
    strictMcpConfig: has(help, '--strict-mcp-config'),
    disableSlashCommands: has(help, '--disable-slash-commands'),
    addDir: has(help, '--add-dir'),
    tools: has(help, '--tools'),
    effort: has(help, '--effort'),
    name: has(help, '--name'),
    includePartialMessages: has(help, '--include-partial-messages'),
  };
}

export const MIN_SUPPORTED_VERSION = '2.0.0';

export function parseSemver(v: string): [number, number, number] | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function versionAtLeast(v: string | null, min: string): boolean {
  const a = v && parseSemver(v);
  const b = parseSemver(min)!;
  if (!a) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}

export const FEATURE_HINTS: Partial<Record<keyof Capabilities, string>> = {
  jsonSchema: 'Conditional routing falls back to a verdict.json file.',
  restricted: 'File tools cannot be confined with --restricted; permission rules are used instead.',
  permissionPrompts: 'Unanswerable prompts may block runs; update with `claude update`.',
  maxTurns: 'Per-agent turn limits are not enforced.',
};
