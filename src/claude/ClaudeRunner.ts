import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import treeKill from 'tree-kill';
import type { AgentInvocation, AgentResult, AgentRunner, ChatHandlers, ChatInvocation, FailureKind, PermissionDecision } from './types';
import type { Capabilities } from './Capabilities';
import { StreamParser, isUsageLimit } from './StreamParser';
import type { NormalizedEvent } from './StreamParser';
import { buildArgs, buildChatArgs } from './buildArgs';

export interface ClaudeRunnerOptions {
  exe: string;
  capabilities: Capabilities;
  log: (level: 'info' | 'warn' | 'error', msg: string) => void;
}

/** Quote one argument for cmd.exe (only used for .cmd/.bat shims on Windows). */
export function quoteForCmd(arg: string): string {
  if (arg === '') return '""';
  const escaped = arg
    .replace(/(\\*)"/g, '$1$1\\"')
    .replace(/(\\+)$/, '$1$1')
    .replace(/%/g, '^%');
  return /[\s"&|<>^()%!]/.test(arg) ? `"${escaped}"` : escaped;
}

export function spawnSpec(exe: string, args: string[], platform = process.platform): { cmd: string; args: string[]; verbatim: boolean } {
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(exe)) {
    return {
      cmd: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', `"${[quoteForCmd(exe), ...args.map(quoteForCmd)].join(' ')}"`],
      verbatim: true,
    };
  }
  return { cmd: exe, args, verbatim: false };
}

export class ClaudeRunner implements AgentRunner {
  constructor(private o: ClaudeRunnerOptions) {}
  get capabilities() {
    return this.o.capabilities;
  }

  run(inv: AgentInvocation, onEvent: (e: NormalizedEvent) => void, signal: AbortSignal): Promise<AgentResult> {
    return new Promise<AgentResult>((resolve) => {
      const tmpDir = path.join(inv.cwd, '.aiwa-tmp');
      fs.mkdirSync(tmpDir, { recursive: true });
      const built = buildArgs(inv, this.o.capabilities, { tmpDir, platform: process.platform });
      for (const f of built.tempFiles) fs.writeFileSync(f.path, f.content, 'utf8');
      const spec = spawnSpec(this.o.exe, built.args);
      this.o.log(
        'info',
        `spawn ${inv.label}: ${this.o.exe} ${built.args
          .filter((x) => !x.startsWith('{'))
          .join(' ')
          .slice(0, 300)}`,
      );

      const logStream = inv.logFile ? fs.createWriteStream(inv.logFile, { flags: 'a' }) : undefined;
      const child = spawn(spec.cmd, spec.args, {
        cwd: inv.cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsVerbatimArguments: spec.verbatim,
        windowsHide: true,
        env: { ...process.env },
      });

      let result: Extract<NormalizedEvent, { kind: 'result' }> | undefined;
      let stderr = '';
      let killedFor: FailureKind | undefined;
      const timers: NodeJS.Timeout[] = [];

      const parser = new StreamParser((raw, _obj, events) => {
        logStream?.write(raw + '\n');
        for (const e of events) {
          if (e.kind === 'result') result = e;
          onEvent(e);
        }
      });
      child.stdout.on('data', (d) => parser.push(d));
      child.stderr.on('data', (d) => {
        stderr += d.toString();
        if (stderr.length > 20000) stderr = stderr.slice(-20000);
      });

      const kill = (why: FailureKind) => {
        if (killedFor || child.exitCode !== null) return;
        killedFor = why;
        try {
          child.kill('SIGINT');
        } catch {
          /* ignore */
        }
        timers.push(
          setTimeout(() => {
            try {
              child.kill('SIGTERM');
            } catch {
              /* ignore */
            }
          }, 5000),
        );
        timers.push(
          setTimeout(() => {
            if (child.pid && child.exitCode === null) treeKill(child.pid, 'SIGKILL');
          }, 10000),
        );
      };
      const onAbort = () => kill('cancelled');
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
      timers.push(setTimeout(() => kill('timeout'), inv.timeoutMs));

      child.on('error', (err) => finish(null, err));
      child.on('close', (code) => finish(code));

      child.stdin.on('error', () => {
        /* process may exit early */
      });
      child.stdin.end(inv.userPrompt);

      let done = false;
      const finish = (code: number | null, spawnErr?: Error) => {
        if (done) return;
        done = true;
        timers.forEach(clearTimeout);
        signal.removeEventListener('abort', onAbort);
        parser.end();
        logStream?.end();
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
        if (stderr.trim()) this.o.log('warn', `[${inv.label}] stderr: ${stderr.trim().slice(0, 2000)}`);

        const base = {
          exitCode: code,
          text: result?.text ?? '',
          structured: result?.structured,
          usage: result?.usage ?? {},
          sessionId: result?.sessionId ?? inv.sessionId,
        };
        if (killedFor)
          return resolve({
            ...base,
            ok: false,
            error: { kind: killedFor, message: killedFor === 'timeout' ? 'Agent timed out.' : 'Cancelled.' },
          });
        if (spawnErr)
          return resolve({ ...base, ok: false, error: { kind: 'crash', message: `Could not start claude: ${spawnErr.message}` } });
        if (result?.ok && code === 0) return resolve({ ...base, ok: true });
        const msg = result?.errorText || stderr.trim() || `claude exited with code ${code}`;
        resolve({
          ...base,
          ok: false,
          error: { kind: isUsageLimit(msg) ? 'usage-limit' : result ? 'other' : 'crash', message: msg.slice(0, 2000) },
        });
      };
    });
  }

  chat(inv: ChatInvocation, h: ChatHandlers, signal: AbortSignal): Promise<AgentResult> {
    return new Promise<AgentResult>((resolve) => {
      const args = buildChatArgs(inv, this.o.capabilities);
      const spec = spawnSpec(this.o.exe, args);
      this.o.log('info', `spawn ${inv.label}: ${this.o.exe} ${args.join(' ').slice(0, 300)}`);
      const child = spawn(spec.cmd, spec.args, {
        cwd: inv.cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsVerbatimArguments: spec.verbatim,
        windowsHide: true,
        env: { ...process.env },
      });
      let result: Extract<NormalizedEvent, { kind: 'result' }> | undefined;
      let stderr = '';
      let cancelled = false;
      const timers: NodeJS.Timeout[] = [];
      const send = (o: unknown) => {
        if (child.stdin.writable) child.stdin.write(JSON.stringify(o) + '\n');
      };

      const parser = new StreamParser((_raw, obj, events) => {
        const o = obj as { type?: string; request_id?: string; request?: Record<string, unknown> } | undefined;
        if (o?.type === 'control_request' && o.request?.subtype === 'can_use_tool' && o.request_id) {
          const rid = o.request_id;
          const r = o.request;
          void h
            .onPermission({
              requestId: rid,
              tool: String(r.tool_name ?? ''),
              input: (r.input as Record<string, unknown>) ?? {},
              description: typeof r.description === 'string' ? r.description : undefined,
              suggestions: Array.isArray(r.permission_suggestions) ? r.permission_suggestions : undefined,
              toolUseId: typeof r.tool_use_id === 'string' ? r.tool_use_id : undefined,
            })
            .catch((e): PermissionDecision => ({ behavior: 'deny', message: (e as Error).message }))
            .then((d) => {
              const response =
                d.behavior === 'allow'
                  ? {
                      behavior: 'allow',
                      updatedInput: d.updatedInput ?? r.input,
                      ...(d.updatedPermissions ? { updatedPermissions: d.updatedPermissions } : {}),
                    }
                  : { behavior: 'deny', message: d.message };
              send({ type: 'control_response', response: { subtype: 'success', request_id: rid, response } });
            });
          return;
        }
        if (o?.type === 'control_cancel_request' && o.request_id) return h.onCancel?.(o.request_id);
        for (const e of events) {
          if (e.kind === 'result') {
            result = e;
            child.stdin.end(); // the turn is over: let the process exit
          }
          h.onEvent(e);
        }
      });
      child.stdout.on('data', (d) => parser.push(d));
      child.stderr.on('data', (d) => {
        stderr += d.toString();
        if (stderr.length > 20000) stderr = stderr.slice(-20000);
      });
      child.stdin.on('error', () => undefined);

      const kill = () => {
        if (cancelled || child.exitCode !== null) return;
        cancelled = true;
        try {
          child.kill('SIGINT');
        } catch {
          /* ignore */
        }
        timers.push(setTimeout(() => child.pid && child.exitCode === null && treeKill(child.pid, 'SIGKILL'), 5000));
      };
      if (signal.aborted) kill();
      else signal.addEventListener('abort', kill, { once: true });

      let done = false;
      const finish = (code: number | null, spawnErr?: Error) => {
        if (done) return;
        done = true;
        timers.forEach(clearTimeout);
        signal.removeEventListener('abort', kill);
        parser.end();
        if (stderr.trim()) this.o.log('warn', `[${inv.label}] stderr: ${stderr.trim().slice(0, 2000)}`);
        const base = {
          exitCode: code,
          text: result?.text ?? '',
          usage: result?.usage ?? {},
          sessionId: result?.sessionId ?? inv.sessionId,
        };
        if (cancelled) return resolve({ ...base, ok: false, error: { kind: 'cancelled', message: 'Stopped.' } });
        if (spawnErr)
          return resolve({ ...base, ok: false, error: { kind: 'crash', message: `Could not start claude: ${spawnErr.message}` } });
        if (result?.ok) return resolve({ ...base, ok: true });
        const msg = result?.errorText || stderr.trim() || `claude exited with code ${code}`;
        resolve({
          ...base,
          ok: false,
          error: { kind: isUsageLimit(msg) ? 'usage-limit' : result ? 'other' : 'crash', message: msg.slice(0, 2000) },
        });
      };
      child.on('error', (err) => finish(null, err));
      child.on('close', (code) => finish(code));

      send({ type: 'user', message: { role: 'user', content: inv.prompt }, parent_tool_use_id: null, session_id: '' });
    });
  }
}
