# 5. Claude Code CLI integration

Source: [src/claude/](../src/claude) and [src/permissions/PermissionMapper.ts](../src/permissions/PermissionMapper.ts).

AIWA never calls an HTTP API. For every agent invocation it starts one non-interactive Claude Code process (`claude -p`), writes the user prompt to its stdin, and reads newline-delimited JSON from stdout.

## 5.1 Module map

| File                                                          | Role                                                                                                              |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| [Detect.ts](../src/claude/Detect.ts)                          | Finds the executable, runs `--version`, `--help`, `auth status`; returns `CliStatus`                              |
| [Capabilities.ts](../src/claude/Capabilities.ts)              | Turns `--help` text into a feature matrix; version comparison; user-facing hints                                  |
| [buildArgs.ts](../src/claude/buildArgs.ts)                    | Pure function: `AgentInvocation` + capabilities → argv array (+ temp files)                                       |
| [ClaudeRunner.ts](../src/claude/ClaudeRunner.ts)              | Spawns the process, streams events, enforces timeout/cancel, classifies the outcome                               |
| [StreamParser.ts](../src/claude/StreamParser.ts)              | Line buffering and normalization of `stream-json` objects                                                         |
| [types.ts](../src/claude/types.ts)                            | `AgentInvocation`, `AgentResult`, `AgentRunner`, `FailureKind`                                                    |
| [PermissionMapper.ts](../src/permissions/PermissionMapper.ts) | Agent permissions → `--tools`, rules, `--add-dir`, sandbox settings ([chapter 6](06-permissions-and-security.md)) |

## 5.2 Detecting the CLI

`detectCli(configuredPath)` ([Detect.ts](../src/claude/Detect.ts)):

1. **Locate** the first existing file among, in order:
   - `aiwa.claudePath` if set;
   - every `PATH` entry joined with `claude.exe`/`claude.cmd` (Windows) or `claude`;
   - Windows: `~/.local/bin/claude.exe`, `%APPDATA%/npm/claude.cmd`;
   - macOS/Linux: `~/.local/bin/claude`, `~/.claude/local/claude`, `/usr/local/bin/claude`, `/opt/homebrew/bin/claude`.
2. Run `claude --version` (15 s timeout). A non-zero exit gives `found: true` with an error.
3. In parallel run `claude --help` and `claude auth status`.
   - `signedIn` = exit code 0, and if stdout is JSON: `loggedIn !== false` and `authMethod !== 'none'`.
   - `.cmd`/`.bat` shims are executed through `cmd.exe /d /c`.
4. Build `CliStatus { found, path, version, supported, signedIn, authMethod, error, capabilities }`.
   `supported` means version ≥ `MIN_SUPPORTED_VERSION` (2.0.0).

`Services.refreshCli()` stores the result, logs one line, and emits a `cli` event. It runs at activation, on `aiwa.claudePath` changes, from **AIWA: Refresh**, from **AIWA: Show Diagnostics**, from the CLI pill and from **Re-check CLI** in Settings.

`DynamicRunner` refuses to run when the CLI is **not found**, **not signed in**, or lacks `--settings` or `--append-system-prompt-file` (without them permissions and agent instructions could not be applied). An unsupported (too old) version is flagged in the UI but does not block runs.

## 5.3 Capability detection

`capabilitiesFromHelp(helpText, version)` marks a feature available when its flag appears in `--help` (matching `--flag` at a word boundary; the compact form `--append-system-prompt[-file]` is also recognized).

| Capability               | Flag                          | Used for                                                  | If absent                                                             |
| ------------------------ | ----------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------- |
| `jsonSchema`             | `--json-schema`               | Routing verdicts, delegation, `outputSchema`              | Falls back to `verdict.json` / `delegation.json` written by the agent |
| `restricted`             | `--restricted`                | Confine file tools when shell is off                      | Not passed; deny/allow rules and `--add-dir` are the only confinement |
| `permissionPrompts`      | `--permission-prompts`        | `none`: never wait for an answer                          | Not passed; an unanswerable prompt may block a run                    |
| `appendSystemPromptFile` | `--append-system-prompt-file` | Delivers the agent's body and runtime contract            | Run refused by `DynamicRunner`                                        |
| `maxTurns`               | `--max-turns`                 | `limits.maxTurns`                                         | Per-agent turn limits are not enforced                                |
| `settings`               | `--settings`                  | Folder write rules and sandbox config                     | Run refused by `DynamicRunner`                                        |
| `dontAsk`                | `--permission-mode dontAsk`   | Refuse everything not explicitly allowed                  | Run refused by `DynamicRunner`                                        |
| `settingSources`         | `--setting-sources`           | Isolation from project/local settings                     | Not passed                                                            |
| `strictMcpConfig`        | `--strict-mcp-config`         | No MCP servers unless the user opts in                    | Not passed                                                            |
| `disableSlashCommands`   | `--disable-slash-commands`    | No skills/commands unless the user opts in                | Not passed                                                            |
| `addDir`                 | `--add-dir`                   | Read access to upstream, attachments, project             | Not passed                                                            |
| `tools`                  | `--tools`                     | Not passed for agents (full toolset, deny rules limit it) | n/a                                                                   |
| `effort`                 | `--effort`                    | Reasoning effort                                          | Ignored                                                               |
| `name`                   | `--name`                      | Session label `aiwa:<run>:<node>`                         | Omitted                                                               |
| `includePartialMessages` | `--include-partial-messages`  | Token-level streaming text                                | Only whole assistant messages stream                                  |

`FEATURE_HINTS` (shown in **Settings → Claude Code CLI**) covers only `jsonSchema`, `restricted`, `permissionPrompts` and `maxTurns`.

**Checked on a real CLI:** with Claude Code 2.1.332, detection returned `true` for every capability except `maxTurns`; that version's `--help` has no `--max-turns`, so `limits.maxTurns` has no effect there.

## 5.4 Building the command line

`buildArgs(inv, caps, { tmpDir, platform })` is pure and unit-tested. It always produces an **argument array**, never a shell string. Order:

```text
claude -p --output-format stream-json --verbose
       [--include-partial-messages]
       --model <model>
       [--effort <nearest supported level>]
       (--resume | --session-id) <uuid>
       [--append-system-prompt-file <prompts/<node>.system.md>]
       [--name aiwa:<runId>:<nodeId>]
       [--add-dir <dir>…]
       --permission-mode dontAsk
       [--allowedTools <…>]  [--disallowedTools <…>]
       [--restricted]
       [--permission-prompts none]
       [--settings <json | file>]
       [--json-schema <json>]
       [--max-turns <n>]
       [--setting-sources user] [--strict-mcp-config] [--disable-slash-commands]   (only when loadUserClaudeConfig is false)
```

Details:

- **Model and effort.** `--model` receives the node override, else the agent's model. `effort` is passed through `nearestEffort(model, effort)`: opus/fable support all five levels, sonnet skips `xhigh`, haiku supports `low`-`high`; unknown model ids accept all levels.
- **Sessions.** `--session-id` for a first call, `--resume` when the engine asks to continue a session (loops, rejections, verdict retries, manager summarize).
- **Permission mode** is always `dontAsk`: whatever is not explicitly allowed is refused, without a prompt. `--dangerously-skip-permissions` is never used (asserted by tests).
- **`--settings`** carries `{ permissions: { allow: [...], deny: [...] }, sandbox?: {...} }`. On Windows, or when the JSON exceeds 3500 characters, it is written to `<agentDir>/.aiwa-tmp/<label>.settings.json` and the path is passed instead.
- **User configuration.** When `aiwa.loadUserClaudeConfig` is `false` (default) the three isolation flags are added. When it is `true` they are omitted so the agent inherits what the CLI would load normally. Note that `--setting-sources user` still loads _user-level_ settings; `--restricted` (passed to agents without shell) additionally makes the CLI ignore user, project and local settings files. How this combines with the setting's wording ("inherit my user CLAUDE.md, hooks and MCP servers") was not tested against a CLI.

## 5.5 Process lifecycle

`ClaudeRunner.run(invocation, onEvent, signal)`:

1. Create `<cwd>/.aiwa-tmp/`, write temp files, build argv, and log one line `spawn <label>: <exe> <args…>` (arguments starting with `{` are omitted, output cut at 300 chars).
2. `spawn(cmd, args, { cwd: agentDir, stdio: pipe, windowsHide: true, env: { ...process.env } })`. The child **inherits the extension host's whole environment**. On Windows a `.cmd`/`.bat` executable is started as `cmd.exe /d /s /c "<quoted exe and args>"` with `windowsVerbatimArguments`; `quoteForCmd` escapes quotes, trailing backslashes and `%`.
3. Write the user prompt to stdin and close it.
4. Feed stdout into `StreamParser`; each raw line is appended to `logs/<nodeId>.jsonl`. stderr is kept (last 20 000 chars) and logged as a warning on exit.
5. **Timeout and cancel** share one kill ladder: `SIGINT` immediately; `SIGTERM` after 5 s; `tree-kill` with `SIGKILL` after 10 s if still alive. The reason (`timeout` or `cancelled`) is remembered.
6. On `close`: clear timers, end the log stream, delete `.aiwa-tmp`, and classify:

| Condition                                | `AgentResult`                                                                                                                                                                      |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Killed for timeout / cancel              | `ok: false`, `error.kind` = `timeout` / `cancelled`                                                                                                                                |
| `spawn` emitted an error (e.g. ENOENT)   | `ok: false`, kind `crash`, `Could not start claude: …`                                                                                                                             |
| `result` event with `ok` and exit code 0 | `ok: true`                                                                                                                                                                         |
| Otherwise                                | message = result error text, else stderr, else `claude exited with code N`; kind `usage-limit` if it matches the limit regex, `other` if a `result` event was seen, `crash` if not |

`AgentResult` always carries `text`, `structured`, `usage` and `sessionId` (falling back to the id the engine requested).

Platform caveat: on Windows `child.kill()` terminates immediately regardless of the signal name. When the executable is a `.cmd` shim the tracked child is `cmd.exe`; the final `tree-kill` step only runs if that process is still alive. Whether this can leave an orphaned `claude` process after a cancel was not tested.

## 5.6 Stream parsing and normalized events

`StreamParser` buffers stdout, splits on `\n`, strips a trailing `\r`, ignores blank lines, and calls back with `(raw, parsedObject | undefined, events)`. A line that is not valid JSON is still passed to the callback (so it is logged) but yields no events.

`normalizeEvent(obj)` maps Claude Code's stream objects to a small union and never throws:

| Source object                               | `NormalizedEvent`                                                                                                                                                   |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `system` / `init`                           | `{ kind: 'init', sessionId, model }`                                                                                                                                |
| other `system` subtypes, any unknown `type` | `{ kind: 'unknown', type }`                                                                                                                                         |
| `stream_event` with a `text_delta`          | `{ kind: 'text', text, partial: true }`                                                                                                                             |
| `assistant` content `text`                  | `{ kind: 'text', text, partial: false }`                                                                                                                            |
| `assistant` content `tool_use`              | `{ kind: 'tool_use', id, name, summary }` (summary: first of `file_path`, `path`, `pattern`, `command`, `url`, `query`, `description`, cut at 140 chars; else JSON) |
| `user` content `tool_result`                | `{ kind: 'tool_result', id, ok, summary }` (cut at 160 chars)                                                                                                       |
| `result`                                    | `{ kind: 'result', ok, text, structured, usage, sessionId, errorText, stopReason }`                                                                                 |

Result rules:

- `ok = !is_error && (subtype === undefined || subtype === 'success')`.
- `structured` = `structured_output` if present; otherwise, if `result` text parses as a JSON **object**, that object. So any agent whose final message is a JSON object is also reported as structured.
- `usage` = `{ durationMs: duration_ms, numTurns: num_turns, totalCostUsd: total_cost_usd, inputTokens, outputTokens }`.
- Usage-limit detection: `/(usage limit|rate limit|limit reached|too many requests|429|overloaded|quota)/i` against the error text.

The webview receives `tool_use`, `tool_result` and non-partial `text` events live and keeps the last 200 per node; the node timeline shows the last 60.

## 5.7 The `AgentRunner` seam

```ts
interface AgentRunner {
  capabilities: Capabilities;
  run(inv: AgentInvocation, onEvent: (e: NormalizedEvent) => void, signal: AbortSignal): Promise<AgentResult>;
}
```

Both `WorkflowEngine` and free chat depend only on this interface. Production uses `DynamicRunner` → `ClaudeRunner`; unit tests use `FakeRunner` ([test/unit/helpers.ts](../test/unit/helpers.ts)), which writes `output.md` and returns scripted results without any process. A new transport (another CLI version, an SDK) only needs to implement this interface.

## 5.8 Diagnostics

**AIWA: Show Diagnostics** re-detects the CLI and prints to the `AIWA` output channel: platform and architecture, Node and VS Code versions, workspace trust, CLI path and version, sign-in state and auth method, whether the sandbox is supported, every capability flag, and the last detection problem. It contains no file contents or credentials. Issue templates ask for this output.
