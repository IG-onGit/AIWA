import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { capabilitiesFromHelp, NO_CAPABILITIES, MIN_SUPPORTED_VERSION, versionAtLeast } from './Capabilities';
import type { Capabilities } from './Capabilities';

export interface CliStatus {
  found: boolean;
  path?: string;
  version?: string;
  supported: boolean;
  signedIn: boolean;
  authMethod?: string;
  error?: string;
  capabilities: Capabilities;
}

export const UNKNOWN_STATUS: CliStatus = { found: false, supported: false, signedIn: false, capabilities: NO_CAPABILITIES };

const isFile = (p: string) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

export function candidatePaths(configured: string, env = process.env, platform = process.platform): string[] {
  const out: string[] = [];
  if (configured) out.push(configured);
  const names = platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude'];
  for (const dir of (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean)) for (const n of names) out.push(path.join(dir, n));
  const home = os.homedir();
  if (platform === 'win32') {
    out.push(path.join(home, '.local', 'bin', 'claude.exe'));
    if (env.APPDATA) out.push(path.join(env.APPDATA, 'npm', 'claude.cmd'));
  } else {
    out.push(
      path.join(home, '.local', 'bin', 'claude'),
      path.join(home, '.claude', 'local', 'claude'),
      '/usr/local/bin/claude',
      '/opt/homebrew/bin/claude',
    );
  }
  return out;
}

export function resolveClaude(configured: string): string | undefined {
  return candidatePaths(configured).find(isFile);
}

function exec(exe: string, args: string[], timeout = 15000): Promise<{ code: number; stdout: string; stderr: string }> {
  const isCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(exe);
  return new Promise((resolve) => {
    execFile(
      isCmd ? process.env.ComSpec || 'cmd.exe' : exe,
      isCmd ? ['/d', '/c', exe, ...args] : args,
      { timeout, windowsHide: true, maxBuffer: 4_000_000 },
      (err, stdout, stderr) => {
        resolve({
          code: err ? ((err as any).code && typeof (err as any).code === 'number' ? (err as any).code : 1) : 0,
          stdout: String(stdout),
          stderr: String(stderr),
        });
      },
    );
  });
}

export async function detectCli(configured: string): Promise<CliStatus> {
  const exe = resolveClaude(configured);
  if (!exe)
    return {
      ...UNKNOWN_STATUS,
      error: 'Claude Code CLI not found. Install it and make sure `claude` is on your PATH, or set aiwa.claudePath.',
    };
  const v = await exec(exe, ['--version']);
  if (v.code !== 0)
    return { ...UNKNOWN_STATUS, path: exe, found: true, error: `\`claude --version\` failed: ${v.stderr.trim() || v.stdout.trim()}` };
  const version = /(\d+\.\d+\.\d+)/.exec(v.stdout)?.[1] ?? null;
  const [help, auth] = await Promise.all([exec(exe, ['--help']), exec(exe, ['auth', 'status'])]);
  let signedIn = auth.code === 0;
  let authMethod: string | undefined;
  try {
    const j = JSON.parse(auth.stdout);
    authMethod = j.authMethod;
    signedIn = auth.code === 0 && j.loggedIn !== false && j.authMethod !== 'none';
  } catch {
    /* non-JSON: rely on exit code */
  }
  return {
    found: true,
    path: exe,
    version: version ?? undefined,
    supported: versionAtLeast(version, MIN_SUPPORTED_VERSION),
    signedIn,
    authMethod,
    error: signedIn ? undefined : 'Not signed in. Run `claude` in a terminal and log in.',
    capabilities: capabilitiesFromHelp(help.stdout + help.stderr, version),
  };
}

/** Claude Code's sandbox is available on macOS, Linux and WSL, not native Windows. */
export function sandboxSupported(platform = process.platform): boolean {
  return platform === 'darwin' || platform === 'linux';
}
