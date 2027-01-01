import { describe, expect, it } from 'vitest';
import { capabilitiesFromHelp, NO_CAPABILITIES, versionAtLeast } from '../../src/claude/Capabilities';
import { StreamParser, normalizeEvent, isUsageLimit } from '../../src/claude/StreamParser';
import type { NormalizedEvent } from '../../src/claude/StreamParser';
import { buildArgs } from '../../src/claude/buildArgs';
import { quoteForCmd, spawnSpec } from '../../src/claude/ClaudeRunner';
import { mapPermissions, ruleDir } from '../../src/permissions/PermissionMapper';
import { AgentFrontmatterSchema } from '../../src/schema/agent';
import type { AgentInvocation } from '../../src/claude/types';

const HELP = `  --json-schema <schema>   JSON\n  --restricted   Restricted\n  --append-system-prompt[-file], --add-dir  x\n  --effort <level>\n  --settings <file-or-json>\n  --tools <tools...>\n  --permission-prompts <target>\n  --permission-mode <mode> (choices: "manual",\n "dontAsk")\n  --max-turns-not-this`;

describe('capabilities', () => {
  it('detects flags from help text, including compact -file forms', () => {
    const c = capabilitiesFromHelp(HELP, '2.1.0');
    expect(c).toMatchObject({
      jsonSchema: true,
      restricted: true,
      appendSystemPromptFile: true,
      effort: true,
      settings: true,
      dontAsk: true,
      tools: true,
      permissionPrompts: true,
    });
    expect(capabilitiesFromHelp('--permission-mode <mode>', '2.0.0').dontAsk).toBe(false);
    expect(c.maxTurns).toBe(false);
    expect(c.addDir).toBe(true);
  });
  it('compares versions', () => {
    expect(versionAtLeast('2.1.3', '2.0.0')).toBe(true);
    expect(versionAtLeast('1.9.9', '2.0.0')).toBe(false);
    expect(versionAtLeast(null, '1.0.0')).toBe(false);
  });
});

describe('stream parser', () => {
  const lines = [
    { type: 'system', subtype: 'init', session_id: 's1', model: 'm' },
    { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'hel' } } },
    {
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: 'hello' },
          { type: 'tool_use', id: 't1', name: 'Write', input: { file_path: '/a/b.md' } },
        ],
      },
    },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok', is_error: false }] } },
    { type: 'weird', x: 1 },
    {
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'done',
      structured_output: { verdict: 'approve' },
      duration_ms: 5,
      num_turns: 2,
      total_cost_usd: 0.01,
      usage: { input_tokens: 3, output_tokens: 4 },
      session_id: 's1',
    },
  ];
  it('splits chunked input into lines, normalizes and tolerates garbage', () => {
    const got: NormalizedEvent[] = [];
    const raws: string[] = [];
    const p = new StreamParser((raw, _o, ev) => {
      raws.push(raw);
      got.push(...ev);
    });
    const text = lines.map((l) => JSON.stringify(l)).join('\n') + '\nnot json\n';
    for (let i = 0; i < text.length; i += 7) p.push(text.slice(i, i + 7)); // arbitrary chunk boundaries
    p.end();
    expect(raws.length).toBe(lines.length + 1);
    expect(got.map((e) => e.kind)).toEqual(['init', 'text', 'text', 'tool_use', 'tool_result', 'unknown', 'result']);
    const r = got[got.length - 1] as Extract<NormalizedEvent, { kind: 'result' }>;
    expect(r).toMatchObject({ ok: true, structured: { verdict: 'approve' }, usage: { numTurns: 2, totalCostUsd: 0.01, outputTokens: 4 } });
    expect((got[3] as any).summary).toBe('/a/b.md');
  });
  it('flags errors and usage limits', () => {
    const [e] = normalizeEvent({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      result: 'Claude usage limit reached',
    }) as any;
    expect(e.ok).toBe(false);
    expect(isUsageLimit(e.errorText)).toBe(true);
  });
  it('parses JSON result text as structured output fallback', () => {
    const [e] = normalizeEvent({ type: 'result', subtype: 'success', result: '{"verdict":"x"}' }) as any;
    expect(e.structured).toEqual({ verdict: 'x' });
  });
});

const fm = (permissions: object) => AgentFrontmatterSchema.parse({ name: 'a', model: 'sonnet', effort: 'low', permissions });
const ctx = {
  agentDir: '/run/agents/n2_a',
  upstreamDirs: ['/run/agents/n1_r'],
  attachmentsDir: '/s/attachments',
  projectRoot: '/proj',
  platform: 'linux' as const,
  sandbox: 'auto' as const,
  sandboxAvailable: true,
  restrictedFlag: true,
};

describe('permission mapper', () => {
  it('session-reader: file tools + web, no bash, restricted, may write only its own folder', () => {
    const p = mapPermissions(fm({}).permissions, ctx);
    expect(p.tools.sort()).toEqual(['Edit', 'Glob', 'Grep', 'Read', 'WebFetch', 'WebSearch', 'Write']);
    expect(p.disallowedTools).toContain('Bash');
    expect(p.restricted).toBe(true);
    expect(p.addDirs).toEqual(['/run/agents/n1_r', '/s/attachments']);
    expect(p.settings.permissions).toEqual({
      allow: ['Edit(./**)', `Edit(//${ctx.agentDir.slice(1)}/**)`],
      deny: ['Edit(//run/agents/n1_r/**)', 'Edit(//s/attachments/**)'],
    });
    for (const t of ['Write', 'Edit']) expect(p.allowedTools).not.toContain(t); // by name = everywhere
    expect(p.settings.sandbox).toBeUndefined();
  });
  it('isolated with network denied removes web tools', () => {
    const p = mapPermissions(fm({ preset: 'isolated', network: 'denied' }).permissions, ctx);
    expect(p.tools).not.toContain('WebSearch');
    expect(p.disallowedTools).toEqual(expect.arrayContaining(['WebFetch', 'WebSearch']));
  });
  it('project-reader adds project read-only; project-editor makes it writable', () => {
    const r = mapPermissions(fm({ preset: 'project-reader' }).permissions, ctx);
    expect(r.addDirs).toContain('/proj');
    expect((r.settings.permissions as any).allow).not.toContain('Edit(//proj/**)');
    const e = mapPermissions(fm({ preset: 'project-editor' }).permissions, ctx);
    expect(e.addDirs).toContain('/proj');
    expect((e.settings.permissions as any).allow).toContain('Edit(//proj/**)');
    expect((e.settings.permissions as any).deny).toContain('Edit(//run/agents/n1_r/**)');
  });
  it("never denies a folder that holds the agent's own folder or another writable one", () => {
    const inProject = { ...ctx, agentDir: '/proj/.aiwa/me', upstreamDirs: ['/proj/.aiwa/up'] };
    const r = mapPermissions(fm({ preset: 'project-reader' }).permissions, inProject);
    expect((r.settings.permissions as any).deny).toEqual(['Edit(//proj/.aiwa/up/**)', 'Edit(//s/attachments/**)']);
    const c = mapPermissions(fm({ preset: 'custom', projectAccess: 'read', writeDirs: ['docs'] }).permissions, inProject);
    expect((c.settings.permissions as any).allow.join()).toMatch(/proj\/docs\/\*\*/);
    expect((c.settings.permissions as any).deny).not.toContain('Edit(//proj/**)');
  });
  it('tools.allow cannot widen editing beyond the allowed folders', () => {
    const p = mapPermissions(fm({ tools: { allow: ['Write', 'NotebookEdit', 'TodoWrite'] } }).permissions, ctx);
    expect(p.allowedTools).toContain('TodoWrite');
    for (const t of ['Write', 'NotebookEdit']) expect(p.allowedTools).not.toContain(t);
  });
  it('shell: enables sandbox when available, warns or refuses otherwise, never uses --restricted', () => {
    const perm = fm({ preset: 'project-reader', shell: true }).permissions;
    const ok = mapPermissions(perm, ctx);
    expect(ok.tools).toContain('Bash');
    expect(ok.restricted).toBe(false);
    expect((ok.settings.sandbox as any).enabled).toBe(true);
    const warn = mapPermissions(perm, { ...ctx, sandboxAvailable: false });
    expect(warn.warnings.join()).toMatch(/sandbox/);
    expect(warn.refuse).toBeUndefined();
    expect(mapPermissions(perm, { ...ctx, sandboxAvailable: false, sandbox: 'required' }).refuse).toMatch(/sandbox/);
  });
  it('the default sandbox policy never takes shell or project access away from an agent that has it', () => {
    const perm = fm({ preset: 'project-editor', shell: true }).permissions;
    for (const sandbox of ['auto', 'off'] as const)
      for (const sandboxAvailable of [true, false]) {
        const p = mapPermissions(perm, { ...ctx, sandbox, sandboxAvailable });
        expect(p.refuse).toBeUndefined();
        expect(p.allowedTools).toEqual(expect.arrayContaining(['Bash', 'Read', 'Glob', 'Grep']));
        expect(p.tools).toEqual(expect.arrayContaining(['Write', 'Edit']));
        expect((p.settings.permissions as any).allow).toContain('Edit(//proj/**)');
        expect(p.addDirs).toContain('/proj');
        expect((p.settings.permissions as any).deny).not.toContain('Edit(//proj/**)');
      }
  });
  it('approves sub-agents and session helpers for every agent, and tools.deny switches them off', () => {
    const p = mapPermissions(fm({}).permissions, ctx);
    expect(p.allowedTools).toEqual(expect.arrayContaining(['Task', 'Agent', 'TodoWrite', 'Skill']));
    // sub-agents inherit these: shell and web stay denied when the permissions turn them off
    const off = mapPermissions(fm({ network: 'denied' }).permissions, ctx);
    expect(off.disallowedTools).toEqual(expect.arrayContaining(['Bash', 'WebFetch', 'WebSearch']));
    const no = mapPermissions(fm({ tools: { deny: ['Task', 'Agent'] } }).permissions, ctx);
    expect(no.allowedTools).not.toContain('Task');
    expect(no.allowedTools).not.toContain('Agent');
  });
  describe('profile folder', () => {
    const profileDir = '/data/profile';
    const plan = (permissions: object, extra = {}) => mapPermissions(fm(permissions).permissions, { ...ctx, profileDir, ...extra });
    const deny = (p: ReturnType<typeof plan>) => (p.settings.permissions as any).deny as string[];
    const allow = (p: ReturnType<typeof plan>) => (p.settings.permissions as any).allow as string[];
    const blocked = ['Read(//data/profile/**)', 'Edit(//data/profile/**)'];

    it('is blocked for every preset without profile access, and nothing else changes', () => {
      for (const preset of ['isolated', 'session-reader', 'project-reader', 'project-editor', 'custom'])
        for (const extra of [{}, { shell: true }, { profileAccess: 'none' }]) {
          const p = plan({ preset, ...extra });
          const before = mapPermissions(fm({ preset, ...extra }).permissions, ctx);
          expect(deny(p)).toEqual([...deny(before), ...blocked]);
          expect({ ...p, settings: { ...p.settings, permissions: null } }).toEqual({
            ...before,
            settings: { ...before.settings, permissions: null },
          });
          expect(allow(p)).toEqual(allow(before));
        }
    });
    it('read: readable but not writable, also inside a project the agent may edit', () => {
      const p = plan({ profileAccess: 'read' });
      expect(p.addDirs).toContain(profileDir);
      expect(deny(p)).not.toContain(blocked[0]);
      expect(allow(p)).not.toContain(blocked[1]);
      expect(deny(plan({ preset: 'project-editor', profileAccess: 'read' }, { profileDir: '/proj/data/profile' }))).toContain(
        'Edit(//proj/data/profile/**)',
      );
    });
    it('write: editable, also for the sandboxed shell', () => {
      const p = plan({ preset: 'project-reader', shell: true, profileAccess: 'write' });
      expect(p.addDirs).toContain(profileDir);
      expect(allow(p)).toContain(blocked[1]);
      for (const b of blocked) expect(deny(p)).not.toContain(b);
      expect((p.settings.sandbox as any).filesystem.allowWrite).toContain(profileDir);
      expect((p.settings.permissions as any).allow).not.toContain('Edit(//proj/**)');
    });
    it('does not lock an agent out of its own folder when the profile folder is the open project', () => {
      const p = plan({}, { agentDir: '/data/profile/.aiwa/me', projectRoot: profileDir });
      for (const b of blocked) expect(deny(p)).not.toContain(b);
    });
  });
  it('refuses whatever is not explicitly allowed', () => {
    expect(mapPermissions(fm({}).permissions, ctx).permissionMode).toBe('dontAsk');
  });
  it('formats rule paths the way Claude Code matches them', () => {
    expect(ruleDir('C:\\proj\\run')).toBe('//c/proj/run');
    expect(ruleDir('/home/me/my [app] (1)')).toBe('//home/me/my \\[app\\] (1)');
  });
});

describe('buildArgs', () => {
  const caps = {
    ...NO_CAPABILITIES,
    jsonSchema: true,
    restricted: true,
    permissionPrompts: true,
    appendSystemPromptFile: true,
    settings: true,
    addDir: true,
    tools: true,
    effort: true,
    name: true,
    maxTurns: true,
    settingSources: true,
    strictMcpConfig: true,
    disableSlashCommands: true,
  };
  const inv = (over: Partial<AgentInvocation> = {}): AgentInvocation => ({
    label: 'aiwa:r1:n1',
    cwd: '/w',
    userPrompt: 'hi',
    systemPromptFile: '/w/sys.md',
    model: 'haiku',
    effort: 'max',
    sessionId: 'u-1',
    resume: false,
    plan: mapPermissions(fm({}).permissions, ctx),
    jsonSchema: { type: 'object' },
    maxTurns: 7,
    timeoutMs: 1000,
    loadUserConfig: false,
    ...over,
  });
  it('builds an args array with the expected flags', () => {
    const { args } = buildArgs(inv(), caps, { tmpDir: '/t', platform: 'linux' });
    expect(args.slice(0, 4)).toEqual(['-p', '--output-format', 'stream-json', '--verbose']);
    const at = (f: string) => args[args.indexOf(f) + 1];
    expect(at('--model')).toBe('haiku');
    expect(at('--effort')).toBe('high'); // max → nearest supported for haiku
    expect(at('--session-id')).toBe('u-1');
    expect(at('--append-system-prompt-file')).toBe('/w/sys.md');
    expect(at('--permission-prompts')).toBe('none');
    expect(at('--max-turns')).toBe('7');
    expect(at('--setting-sources')).toBe('user');
    expect(args).toContain('--restricted');
    expect(args).toContain('--strict-mcp-config');
    expect(args).not.toContain('--dangerously-skip-permissions');
    expect(args).not.toContain('--tools'); // full Claude Code toolset; restrictions are deny rules
    expect(args).toContain('--disallowedTools');
    expect(JSON.parse(at('--json-schema'))).toEqual({ type: 'object' });
  });
  it('uses --resume, skips unsupported flags and loads user config when asked', () => {
    const { args } = buildArgs(
      inv({ resume: true, loadUserConfig: true }),
      { ...caps, jsonSchema: false, maxTurns: false },
      { tmpDir: '/t', platform: 'linux' },
    );
    expect(args).toContain('--resume');
    expect(args).not.toContain('--session-id');
    expect(args).not.toContain('--json-schema');
    expect(args).not.toContain('--max-turns');
    expect(args).not.toContain('--setting-sources');
  });
  it('writes settings to a temp file on Windows', () => {
    const b = buildArgs(inv(), caps, { tmpDir: 'C:/t', platform: 'win32' });
    expect(b.tempFiles).toHaveLength(1);
    expect(b.args[b.args.indexOf('--settings') + 1]).toMatch(/settings\.json$/);
  });
});

describe('windows spawning', () => {
  it('quotes cmd.exe arguments', () => {
    expect(quoteForCmd('plain')).toBe('plain');
    expect(quoteForCmd('a b')).toBe('"a b"');
    expect(quoteForCmd('say "hi"')).toBe('"say \\"hi\\""');
    expect(quoteForCmd('')).toBe('""');
  });
  it('wraps .cmd shims via cmd.exe and leaves exes alone', () => {
    expect(spawnSpec('C:\\npm\\claude.cmd', ['-p'], 'win32')).toMatchObject({
      args: ['/d', '/s', '/c', expect.stringContaining('claude.cmd')],
      verbatim: true,
    });
    expect(spawnSpec('C:\\claude.exe', ['-p'], 'win32')).toEqual({ cmd: 'C:\\claude.exe', args: ['-p'], verbatim: false });
  });
});
