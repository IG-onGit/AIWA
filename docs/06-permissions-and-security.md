# 6. Permissions and security

Source: [PermissionMapper.ts](../src/permissions/PermissionMapper.ts), [ChatService.ts](../src/chat/ChatService.ts) (`guardRun`), [AiwaPanel.ts](../src/panel/AiwaPanel.ts), [rpcSchemas.ts](../src/panel/rpcSchemas.ts), [ProjectStore.ts](../src/store/ProjectStore.ts). The reporting policy is in [SECURITY.md](../SECURITY.md).

## 6.1 Security goals

1. An agent should only write inside its own run folder unless its preset explicitly grants more.
2. An agent should have no shell unless the author enabled it, and a sandboxed shell where the platform supports one.
3. No process is ever started through a shell string, and bypass-permissions mode is never used.
4. Untrusted workspaces must not be able to start agents.
5. The webview can only do what the typed, validated RPC surface allows.
6. AIWA never reads, stores or transmits Claude credentials.

Section 6.8 lists where the code falls short of these goals or leaves them unverified.

## 6.2 Permission presets

`effectivePermissions(permissions)` reduces an agent's `permissions` block to three facts: **shell**, **project access** and **web**.

| Preset           | Shell       | Project folder      | Web (`WebFetch`, `WebSearch`)   | Typical use                                      |
| ---------------- | ----------- | ------------------- | ------------------------------- | ------------------------------------------------ |
| `isolated`       | never       | none                | per `network` (default allowed) | Pure reasoning on the task and attachments       |
| `session-reader` | never       | none                | per `network`                   | **Default.** Also reads upstream agents' folders |
| `project-reader` | per `shell` | read-only           | per `network`                   | Code review, analysis                            |
| `project-editor` | per `shell` | read and write      | per `network`                   | Agents that change the repository                |
| `custom`         | per `shell` | per `projectAccess` | per `network`                   | Fine-grained: extra dirs, tools, shell patterns  |

Every preset can read: its own folder, the folders of **all upstream agents** (and its own children), and the chat's `attachments/` folder. Only the agent's own folder is writable unless the preset adds more.

**Profile.** `permissions.profileAccess` (the **Read profile files** and **Edit profile files** boxes) is separate from the preset and off unless ticked:

| `profileAccess`  | `<data folder>/profile`                                                                        |
| ---------------- | ---------------------------------------------------------------------------------------------- |
| absent or `none` | Blocked with `Read(...)` and `Edit(...)` deny rules                                            |
| `read`           | Readable; the agent is told what the files contain                                             |
| `write`          | Readable and editable; the agent is also told the formats, so that the page can read its edits |

## 6.3 From permissions to CLI arguments

`mapPermissions(permissions, context)` returns a `PermissionPlan`:

| Plan field        | Becomes                     | Content                                                                                                                                                                                                                                                                                                           |
| ----------------- | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tools`           | (not passed)                | No `--tools` allow-list: an agent is a normal Claude Code session with every built-in tool, sub-agents (`Task`/`Agent`) and skills included. Shell, web and edits are limited only by the deny and edit rules below, and sub-agents inherit them. `tools.deny: [Task, Agent]` turns sub-agents off for one agent. |
| `allowedTools`    | `--allowedTools …`          | File/web tools, the session helpers `Task Agent TodoWrite Skill` (`dontAsk` refuses what is not approved), minus tools that edit files (allowing them by name would allow them everywhere); Bash is either plain `Bash` or the `shellAllow` patterns as `Bash(pattern)`                                           |
| `disallowedTools` | `--disallowedTools …`       | `tools.deny`, plus `WebFetch`/`WebSearch` when web is off, plus `Bash` when shell is off                                                                                                                                                                                                                          |
| `permissionMode`  | `--permission-mode dontAsk` | Constant. Anything not explicitly allowed is refused                                                                                                                                                                                                                                                              |
| `restricted`      | `--restricted`              | True only when shell is off **and** the CLI supports the flag                                                                                                                                                                                                                                                     |
| `addDirs`         | `--add-dir …`               | Read-only dirs plus writable dirs other than the agent's own folder                                                                                                                                                                                                                                               |
| `settings`        | `--settings`                | `{ permissions: { allow: […], deny: […] }, sandbox? }`                                                                                                                                                                                                                                                            |

Rules worth knowing:

- **Deny always wins.** An explicit `tools.allow` can never re-enable `Bash` or the web tools that the preset/`network` setting turned off.
- **Writing is an allow-list.** An agent gets `Edit(./**)` for its own folder (its working directory) and `Edit(//<abs>/**)` for every other writable directory; these rules cover all editing tools. Everything else, including a read-only project, is refused because of `dontAsk`.
- **Reading is not an allow-list.** `Read`, `Glob` and `Grep` are approved by name, so they work on any path; the list of readable folders in the agent's prompt is an instruction. The profile is the exception: without access it has a real `Read(//<abs>/**)` deny rule. Claude Code documents that rule as best effort for `Grep` and `Glob`, and applies it to sandboxed shell commands.
- **Deny rules** for editing are added only for read-only directories that contain no writable one. They protect, for example, other agents' results inside a project that a `project-editor` may write. A deny rule on the whole project would also block the agent's own folder inside it, because deny always beats allow.
- **Paths.** `ruleDir()` writes `C:\proj\run` as `//c/proj/run` (the form Claude Code matches) and escapes `[`, `]`, `*` and `?`. A folder reached through a link gets a rule for its real path too. Network paths (`\\server\share`) were not tested.
- **The shell is not covered by these rules.** Without a sandbox, an agent with shell access can change any file your user account can change, even with a read-only preset (confirmed on Windows). Such an agent can also read the profile without having access to it. Keep shell off for agents that must not change files, or use WSL, macOS or Linux.
- **Shell patterns.** `shellAllow` entries become `Bash(<pattern>)` allow rules; `shellDeny` entries become `Bash(<pattern>)` deny rules.
- `readDirs` / `writeDirs` (project-relative) are resolved against the project root and added to the read-only / writable sets. The schema documents them as custom-only, but the mapper applies them for any preset.

Example (unit-tested): a `session-reader` agent with upstream folder `/run/agents/n1_r` and attachments `/s/attachments` gets tools `Read Glob Grep Write Edit WebFetch WebSearch`, `Bash` disallowed, `--restricted`, `--add-dir /run/agents/n1_r /s/attachments`, an allow rule for its own folder, and deny rules for editing under both.

## 6.4 Shell and sandbox policy

When the effective permissions include shell:

| `aiwa.sandbox` | Sandbox supported (macOS, Linux, WSL) | Result                                                                                                              |
| -------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `auto`         | yes                                   | `settings.sandbox = { enabled: true, autoAllowBashIfSandboxed: true, filesystem: { allowWrite: [writable dirs] } }` |
| `auto`         | no (native Windows)                   | Allowed, with a warning on the node: _commands are not contained_                                                   |
| `required`     | yes                                   | As `auto`                                                                                                           |
| `required`     | no                                    | **Run refused** for that node (`refuse` → node fails with an explanation)                                           |
| `off`          | any                                   | Allowed, with a warning: _the sandbox is off_                                                                       |

`sandboxSupported()` is simply `platform === 'darwin' || 'linux'` (WSL reports `linux`). Native Windows cannot sandbox; the README advises keeping Bash off or using a WSL remote. Warnings are logged and shown as the yellow **warning** badge on the node.

`aiwa.sandbox` and `aiwa.loadUserClaudeConfig` are machine-scoped, so only the user can set them. Neither grants or removes an agent's access to files or the shell: that comes from the agent's own `permissions`. The one exception is `required`, which refuses shell agents where no sandbox exists.

## 6.5 Workspace Trust and run confirmation

| Check                 | Where                              | Behaviour                                                                                                            |
| --------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Manifest declaration  | `capabilities.untrustedWorkspaces` | `limited`: agents and workflows are editable in Restricted Mode, nothing is run                                      |
| Launching a workflow  | `ChatService.guardRun`             | Throws `Workflows cannot run in Restricted Mode.` if the workspace is not trusted                                    |
| Free chat             | `ChatService.sendFree`             | Throws in Restricted Mode                                                                                            |
| Resuming a paused run | `ChatService.resumeRun`            | Throws in Restricted Mode                                                                                            |
| Elevated permissions  | `guardRun` → `HostUi.confirmRun`   | A modal summarizing the agents that request shell, project or profile access; **Run** or **Run and don't ask again** |

The confirmation summary is `"<n> agent(s) request shell access (<ids>); <m> request project file access (<ids>)."`, followed by which agents may read or edit the profile, if any. "Don't ask again" stores `aiwa.trust.<summary>` in `workspaceState`, so it only applies while that exact summary text (same agent ids) recurs. Shell counts when `permissions.shell` is true and the preset is not `isolated`/`session-reader`; project access counts for `project-reader`, `project-editor`, or `projectAccess: write`.

## 6.6 Webview boundary

- **CSP** (set in `AiwaPanel.html()`): `default-src 'none'`; `script-src 'nonce-<random 16 bytes, base64>'`; `style-src <webview cspSource> 'unsafe-inline'`; `font-src` and `img-src` limited to the webview source (+ `data:` for images). No network access from the page.
- **Resource roots:** only `<extension>/dist/webview`.
- **Validation:** every request with a schema in `paramSchemas` is parsed with zod before the handler runs; failures return `Invalid request: …`. Handlers exist only for methods in the `Api` contract; unknown methods are rejected. See [chapter 7](07-host-webview-protocol.md).
- **Identifiers:** ids used as file names pass `assertSafeId`. Chat/run/agent/workflow ids from the webview are length-limited by zod and character-checked when turned into paths.
- **Destructive actions** (delete chat, agent, workflow, profile record or file) show a modal confirmation host-side, and files go to the OS trash.
- **Profile files**: the page sends only file names, which must be in the list of uploads; photos arrive as `data:` URLs, so the data folder is not opened to the page.
- **Settings writes** use a strict schema and write to the _workspace_ configuration target, except the machine-scoped settings (`claudePath`, `sandbox`, `loadUserClaudeConfig`), which go to the _user_ target.

## 6.7 Process and data handling

- Processes are started with `spawn(file, argsArray)`. The only shell involved is `cmd.exe` for Windows `.cmd` shims, with every argument escaped by `quoteForCmd`.
- The child inherits the extension host's environment; AIWA adds no credentials and removes none.
- No telemetry and no network calls from AIWA itself. Prompts, outputs and logs live under `.aiwa/sessions/` in the project; the extension offers once per workspace to add `.aiwa/` to `.gitignore` (only if `.git` exists and the file lacks the entry).
- **Agents and workflows come from the user's data folder, never from the opened project.** `aiwa.dataFolder` has `scope: machine`, so VS Code ignores a value in a project's `.vscode/settings.json` and a downloaded repository cannot supply its own agents. Agents work on the open project only; the one part of the data folder they can be given is `profile/`, by ticking a box for that agent.
- **Profile data stays on the machine until you share it.** AIWA puts it in a prompt or opens the folder only for agents with profile access and for chat messages sent with **Use my profile** ticked. Then Claude reads the files it needs, and an agent that also has web access could pass on what it read. The agent generator never ticks the profile boxes.
- **Use my profile** in the chat is read-only: the folder is added with `--add-dir`, and an `Edit(...)` rule in `--disallowedTools` keeps **Accept edits** from covering it. Without the tick, the chat is not told about the folder, and `Read(...)` and `Edit(...)` deny rules close it, as for an agent without profile access. What Claude read in an earlier message stays in that chat. A shell command that Claude runs after you approve it can still reach the folder.
- Raw CLI streams are stored in `logs/<nodeId>.jsonl` and can contain whatever the agent read or printed.
- Deleting a chat moves the entire `.aiwa/sessions/<chat>/` folder to the trash and is refused while any of its runs is active.

## 6.8 Known gaps and hardening candidates

Each item says how it was established. "Read" means derived from the source without running it.

| #   | Observation                                                                                                                                                                                                                    | Established by                                                                   | Impact                                                                                                               |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 1   | **Re-run trust guard** - fixed: `ChatService.rerun` now calls `guardRun` (trust check + elevated-permission confirmation) using the frozen run's agents.                                                                       | Fixed; no unit test (`ChatService` is untested)                                  | Resolved.                                                                                                            |
| 2   | **Node ids** - fixed: the schema now requires `^[A-Za-z0-9][A-Za-z0-9._-]*$`, so ids are safe path segments. Existing workflows with other ids become `invalid` until renamed.                                                 | Fixed; unit-tested                                                               | Resolved.                                                                                                            |
| 3   | **`assertInside` is unused.** It is exported and tested but no source file calls it. Attachment paths from the webview (`chats.attach { paths }`) are copied from wherever they point, by design for drag-and-drop.            | Read (grep)                                                                      | The README's "paths confined to the workspace" holds for ids, not for attachment sources.                            |
| 4   | **Attachment size limit only warns.** Files above `aiwa.maxAttachmentMB` are still copied; a warning goes to the log.                                                                                                          | Read                                                                             | Setting name suggests a limit; behaviour is a log line.                                                              |
| 5   | **`project-reader` deny rule covered the run folder** - fixed: writing is now an allow-list, so no deny rule on the project is needed. Before, a rule that matched blocked the agent's own `output.md`.                        | Fixed; reproduced and re-tested with Claude Code 2.1.332 on Windows; unit-tested | Resolved. Not yet run on macOS or Linux; the nightly real-CLI suite covers Linux.                                    |
| 6   | **Missing `--settings` / `--append-system-prompt-file`** - fixed: `DynamicRunner` refuses to run, with an explanatory message, if the CLI lacks either.                                                                        | Fixed; no unit test (`DynamicRunner` lives in `Services.ts`)                     | Resolved.                                                                                                            |
| 7   | **Rule paths for Windows drives did not match** - fixed. Before, a `project-reader` on Windows could change project files and other agents' results.                                                                           | Fixed; reproduced and re-tested with Claude Code 2.1.332; unit-tested            | Resolved for the file tools. See [§6.3](#63-from-permissions-to-cli-arguments) for the shell.                        |
| 8   | **Cancel leaves a running node as `running`** - fixed: `cancel()` and `failRun()` now mark running nodes `cancelled`.                                                                                                          | Fixed; unit-tested                                                               | Resolved.                                                                                                            |
| 9   | **Usage-limit regex is broad** (`429`, `overloaded`, `quota`, …). Any matching error text pauses the run instead of failing it.                                                                                                | Read                                                                             | A genuine failure containing such text appears as a pause with a "Retry now" button.                                 |
| 10  | **Custom preset with `projectAccess: read` and no shell triggers no confirmation**; `projectAccess: write` on a non-custom preset prompts although the preset ignores it.                                                      | Read                                                                             | Minor inconsistency in the elevated-permission summary.                                                              |
| 11  | **Native Windows has no sandbox.** Shell-enabled agents run uncontained under `auto`/`off`.                                                                                                                                    | By design                                                                        | Documented in README and Settings; use `aiwa.sandbox = required` or WSL.                                             |
| 12  | **Windows `.cmd` kill path untested.** The tracked child is `cmd.exe`; `tree-kill` runs only if it is still alive after 10 s.                                                                                                  | Read                                                                             | Possible orphaned CLI process after cancel/timeout when `claude.cmd` is used. The native `claude.exe` is unaffected. |
| 13  | **`aiwa.claudePath` could be set by a project** - fixed: it now has `scope: machine`, so VS Code ignores a value in a project's settings. Before, opening a malicious folder could have made AIWA run a program of its choice. | Fixed; unit-tested on a fake that applies the same scope rule                    | Resolved. A path that an earlier version stored in a project's settings is ignored; set it again in Settings.        |
| 14  | **`readDirs` / `writeDirs` are not confined to the project** and are not part of the elevated-permission prompt.                                                                                                               | Read                                                                             | An agent file can grant itself other folders without a confirmation.                                                 |

No other path was found that bypasses the preset model.
