# 9. Configuration, commands and views

Everything here is declared in [package.json](../package.json) (`contributes`) with display strings in [package.nls.json](../package.nls.json), and implemented in [extension.ts](../src/extension.ts) and [Services.ts](../src/Services.ts).

## 9.1 Settings

All settings live under the `aiwa.` prefix and are read through `readSettings()` **at the moment they are needed**, so changes apply to the next agent invocation without a restart. The Settings page and `settings.set` write them to the **workspace** configuration target, except `aiwa.claudePath`, `aiwa.sandbox`, `aiwa.loadUserClaudeConfig` and `aiwa.dataFolder` (written by `data.set`), which go to the **user** settings.

| Setting                     | Type / values                       | Default  | Constraints                                                                           | Effect                                                                                                                                                       |
| --------------------------- | ----------------------------------- | -------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `aiwa.dataFolder`           | string                              | `""`     | absolute path; `scope: machine` (user settings only, one value per machine or remote) | Folder with the global `agents/` and `workflows/`. Empty = the setup screen asks for it. Changing it does not move files                                     |
| `aiwa.claudePath`           | string                              | `""`     | `scope: machine` (user settings only)                                                 | Path to the `claude` executable; empty = auto-detect. Changing it re-runs CLI detection                                                                      |
| `aiwa.autoOpenPanel`        | boolean                             | `true`   | -                                                                                     | Open the full AIWA page in the editor area when the sidebar view becomes visible                                                                             |
| `aiwa.maxConcurrency`       | number                              | `3`      | min 1 (the webview schema also caps at 32)                                            | Global cap on simultaneous agent processes; combined with each workflow's own cap via `min`                                                                  |
| `aiwa.defaultModel`         | string                              | `sonnet` | -                                                                                     | Default model for new agents, new chats' free chat, and Stopper output-format calls                                                                          |
| `aiwa.defaultEffort`        | `low` `medium` `high` `xhigh` `max` | `medium` | enum                                                                                  | Same scope as `defaultModel`                                                                                                                                 |
| `aiwa.sandbox`              | `auto` `required` `off`             | `auto`   | enum; `scope: machine` (user settings only)                                           | Policy for shell-enabled agents ([§6.4](06-permissions-and-security.md#64-shell-and-sandbox-policy))                                                         |
| `aiwa.agentTimeoutMinutes`  | number                              | `30`     | min 1                                                                                 | Kill an invocation after this long unless the agent sets `limits.timeoutMinutes`                                                                             |
| `aiwa.loadUserClaudeConfig` | boolean                             | `false`  | `scope: machine` (user settings only)                                                 | When false, passes `--setting-sources user --strict-mcp-config --disable-slash-commands` ([§5.4](05-claude-cli-integration.md#54-building-the-command-line)) |
| `aiwa.maxAttachmentMB`      | number                              | `25`     | -                                                                                     | Log a warning when an attachment is larger; the file is still copied                                                                                         |

Per-agent and per-workflow settings (model, effort, permissions, limits, concurrency, run cap, failure policy) live in the agent and workflow files; see [chapter 3](03-data-model.md).

Order of precedence for model and effort of one invocation: **node override** (workflow) → **agent front matter**. The settings above are only defaults for newly created agents/chats and for Stopper formatting.

## 9.2 Commands

| Command ID          | Title (from `package.nls.json`) | Where it appears                    | Behaviour                                                                                                          |
| ------------------- | ------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `aiwa.open`         | AIWA: Open                      | Palette; view title toolbar         | Opens or reveals the AIWA page (`$(layout)`)                                                                       |
| `aiwa.newChat`      | AIWA: New Chat                  | Palette; view title toolbar         | Creates a chat folder, offers `.gitignore`, opens `/chat/<id>`. Without a project or data folder it opens the page |
| `aiwa.refresh`      | AIWA: Refresh                   | Palette; view title toolbar         | Refreshes the tree and re-detects the CLI                                                                          |
| `aiwa.renameChat`   | Rename Chat                     | Chat item context menu              | Input box; needs the tree item (no-op from the palette)                                                            |
| `aiwa.deleteChat`   | Delete Chat                     | Chat item context menu (`2_danger`) | Modal confirmation with run/attachment counts; moves the folder to the trash                                       |
| `aiwa.revealChat`   | Reveal in Explorer              | Chat item context menu              | `revealFileInOS` on `.aiwa/sessions/<chat>`                                                                        |
| `aiwa.diagnostics`  | AIWA: Show Diagnostics          | Palette                             | Re-detects the CLI, prints the report to the `AIWA` output channel and shows it                                    |
| `aiwa.createSample` | AIWA: Create Sample Workflow    | Palette                             | Installs the blog-pipeline example into the data folder (no overwrite) and reports created files                   |
| `aiwa.addExample`   | AIWA: Add Example…              | Palette                             | Quick pick of the four examples; installs the chosen one without overwriting                                       |
| `aiwa.openChat`     | _(internal)_                    | Tree item click                     | Registered in code but not declared in the manifest; opens `/chat/<id>`                                            |

## 9.3 Views and menus

- **Activity bar container** `aiwa` ("AIWA", icon `media/icon.svg`) with one tree view, **`aiwa.chats`** ("Chats").
- **Welcome content** when empty: "No chats yet." with links to `aiwa.newChat` and `aiwa.open`.
- **Tree items** (`ChatItem`): label = chat title, description = relative time (`now`, `5m`, `3h`, `2d`), tooltip = title + status, `contextValue: 'chat'`, click runs `aiwa.openChat`. Icons by status: `idle` comment, `running` spinning sync, `waiting` yellow pause, `done` green check, `failed` red error.
- **Status** of a chat comes from its last run: running/paused → `running`, or `waiting` if any node awaits approval; succeeded → `done`; failed/interrupted → `failed`; otherwise `idle`.
- **View title toolbar** (navigation group): New Chat, Open, Refresh.
- **Item context menu**: Rename, Reveal (group `1_edit`); Delete (group `2_danger`).

## 9.4 File watchers

Created by `rebuild()`. The data-folder watchers use a flat glob on an absolute folder, because that folder is normally outside the workspace, and are re-created when it changes:

| Glob                                   | Scope       | Consumers                                                            |
| -------------------------------------- | ----------- | -------------------------------------------------------------------- |
| `<data folder>/agents/*.md`            | `agents`    | Webview lists, workflow editor palette, agent editor conflict banner |
| `<data folder>/workflows/*.json`       | `workflows` | Webview lists, workflow editor conflict banner                       |
| `<data folder>/profile/*`              | `profile`   | Profile page                                                         |
| `<project>/.aiwa/sessions/*/chat.json` | `chats`     | Webview chat lists; the tree view                                    |

Events for the same scope are debounced by 250 ms. Run folders are deliberately **not** watched; live run updates come from the engine. Changes made by the extension itself also pass through the watchers, which is why the editors compare `mtime` values before showing a conflict banner.

## 9.5 Persistent flags and logs

| Item                          | Storage                        | Purpose                                                                                                  |
| ----------------------------- | ------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `aiwa.gitignoreAsked.dotAiwa` | `workspaceState`               | Ask at most once per workspace whether to add `.aiwa/` to `.gitignore`                                   |
| `aiwa.legacyImportAsked`      | `workspaceState`               | Old-layout import was answered ([§3.7](03-data-model.md#37-import-from-the-old-layout))                  |
| `aiwa.trust.<summary>`        | `workspaceState`               | "Run and don't ask again" for a specific elevated-permission summary                                     |
| Output channel **AIWA**       | VS Code                        | Timestamped `INFO/WARN/ERROR` lines: CLI detection, spawn lines, stderr, engine failures, persist errors |
| Panel state                   | `vscode.getState()` in webview | Current route                                                                                            |
| Workflow selected for a chat  | `sessionStorage` in webview    | `wf:<chatId>` handoff from the Workflows page                                                            |

## 9.6 Workspace capabilities declared in the manifest

| Field                              | Value                                 | Meaning                                                                                                           |
| ---------------------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `engines.vscode`                   | `^1.90.0`                             | Minimum VS Code                                                                                                   |
| `extensionKind`                    | `["workspace"]`                       | Runs where the files and the `claude` binary are (Remote-SSH, WSL, containers)                                    |
| `capabilities.virtualWorkspaces`   | `false`                               | Needs a real file system and child processes                                                                      |
| `capabilities.untrustedWorkspaces` | `limited`                             | Editing allowed, running blocked ([§6.5](06-permissions-and-security.md#65-workspace-trust-and-run-confirmation)) |
| `activationEvents`                 | `onStartupFinished`                   | Activates after startup, not on first command                                                                     |
| `categories` / `keywords`          | AI, Other / claude, agents, workflow… | Marketplace metadata                                                                                              |
