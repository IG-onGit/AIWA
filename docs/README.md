# AIWA technical documentation

AIWA is a VS Code extension (`IrakliGzirishvili.aiwa`, version 0.1.0) that runs multi-agent workflows on top of the locally installed [Claude Code](https://docs.claude.com/en/docs/claude-code) CLI. Agents are Markdown files, workflows are JSON graphs, and a deterministic TypeScript engine spawns one `claude -p` process per agent invocation.

This folder describes how the project is built and how it behaves. It is written from the source code; where behaviour was checked by running something, the page says so.

> **Disclaimer:** AIWA is an independent, community project. It is not made, endorsed, sponsored or owned by Anthropic or Claude AI. "Claude" and "Claude Code" are trademarks of Anthropic, PBC; AIWA only works with the Claude Code CLI you install yourself.

## Reading order

| #   | Document                                                     | Read it to learn                                                                      |
| --- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| 1   | [Overview](01-overview.md)                                   | What AIWA is, core concepts, tech stack, repository layout                            |
| 2   | [Architecture](02-architecture.md)                           | Layers, module responsibilities, activation, data flow, event flow                    |
| 3   | [Data model & on-disk format](03-data-model.md)              | Agent file, workflow JSON, validation rules, run state, chat files, folder layout     |
| 4   | [Workflow engine](04-workflow-engine.md)                     | Scheduling, node and edge states, managers, routing, loops, approvals, recovery       |
| 5   | [Claude CLI integration](05-claude-cli-integration.md)       | CLI detection, capability flags, argument building, process lifecycle, stream parsing |
| 6   | [Permissions & security](06-permissions-and-security.md)     | Permission presets → CLI flags, sandbox policy, trust model, known gaps               |
| 7   | [Host ↔ webview protocol](07-host-webview-protocol.md)       | Every RPC method and event, validation, message flow                                  |
| 8   | [Webview UI](08-webview-ui.md)                               | React app structure, pages, workflow editor, state handling, styling                  |
| 9   | [Configuration & commands](09-configuration-and-commands.md) | Settings, commands, views, menus, file watchers                                       |
| 10  | [Development guide](10-development-guide.md)                 | Build, scripts, tooling, CI/CD, release, how to extend                                |
| 11  | [Testing](11-testing.md)                                     | Test suites, the fake runner, what each layer covers and does not cover               |
| 12  | [Troubleshooting](12-troubleshooting.md)                     | Symptoms, causes and fixes; where to look in logs and run folders                     |

## Quick facts

| Item              | Value                                                                                              |
| ----------------- | -------------------------------------------------------------------------------------------------- |
| Language          | TypeScript (strict), host targets Node 18 / CommonJS; webview is React 18                          |
| VS Code engine    | `^1.90.0`; `extensionKind: workspace`; virtual workspaces unsupported                              |
| Activation        | `onStartupFinished`                                                                                |
| Runtime deps      | `zod`, `yaml`, `tree-kill` (bundled by esbuild)                                                    |
| UI deps (webview) | `react`, `react-dom`, `react-markdown`, `@xyflow/react`, `dagre`, `@vscode/codicons`               |
| Min. Claude Code  | 2.0.0 (`MIN_SUPPORTED_VERSION`)                                                                    |
| Persistence       | Plain files: `agents/` and `workflows/` in a global data folder, `.aiwa/sessions/` in each project |
| Network / secrets | None of its own. No telemetry, no API key; authentication belongs to the Claude Code CLI           |
| License           | MIT                                                                                                |

## Verification status of this documentation

The following was run in a scratch copy of the repository (nothing was installed into the project):

- `npm ci`, `vitest run` - **115 unit tests passed** (schema 20, claude 19, store 11, engine 34, data folder 10, extension host 13, website 8).
- `npm run typecheck` - passed; `npm run lint` - 0 errors, 5 warnings; `npm run build` - host and webview built.
- Capability detection was run against the Claude Code CLI installed on the author's machine (2.1.332): every capability was detected except `maxTurns`.

- `npm run test:real-cli` - all 15 checks passed on Windows (Claude Code 2.1.332, small `haiku` runs).
- `npm run test:a11y` - no serious or critical violations in 16 page/theme combinations (run with an installed Chrome).

Not completed: the VS Code integration tests in their current form ([§11.3](11-testing.md#113-integration-tests)). Not run: the screenshot script.

Items the code leaves unverified or unfinished are collected in [Permissions & security → Known gaps](06-permissions-and-security.md#68-known-gaps-and-hardening-candidates).
