# 1. Overview

## 1.1 Purpose

AIWA lets a developer design a team of Claude agents inside VS Code and run it against a task:

1. Each **agent** is a Markdown file (`agents/<id>.md` in the global data folder) with YAML front matter and five mandatory instruction sections.
2. A **workflow** is a JSON graph (`workflows/<id>.json` in the data folder) that wires agents together on a canvas.
3. A **chat** (`.aiwa/sessions/<chatId>/` in the open project) is where a workflow is launched from a message box and where its progress is streamed.
4. A **run** is one execution of a workflow. A deterministic engine decides what runs next; Claude is never asked to orchestrate.

Everything executes through the user's own `claude` binary, so AIWA has no API key, no backend and no telemetry.

## 1.2 Core concepts

| Concept         | Definition                                                                                                                                                                                                           | Code                                                            |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Agent           | Name, description, model, effort, permissions, limits, colour, optional JSON output schema, plus a Markdown body with `ROLE`, `RESOURCES`, `TASK`, `RULES`, `OUTPUT`                                                 | [src/schema/agent.ts](../src/schema/agent.ts)                   |
| Workflow        | Nodes (`start`, `agent`, `end`) and edges (`flow`, `delegate`) with optional conditions and bounded loops                                                                                                            | [src/schema/workflow.ts](../src/schema/workflow.ts)             |
| Start node      | Exactly one per workflow. The chat message enters the workflow here                                                                                                                                                  |                                                                 |
| Stopper (`end`) | One or more per workflow. Reaching one marks the run as having an end. May carry an `outputFormat` that triggers one final reformatting call                                                                         | [src/engine/WorkflowEngine.ts](../src/engine/WorkflowEngine.ts) |
| Ports           | Left/top receive input, right passes the result on, bottom connects child agents                                                                                                                                     | edge `kind` and `targetPort`                                    |
| Manager / child | An agent with anything on its bottom port is a manager. It plans, delegates, receives child reports (including "blocked"), then summarizes                                                                           | [src/engine/graph.ts](../src/engine/graph.ts)                   |
| Routing         | An agent declares `routing: { field, values, condition? }` (the editor shows `condition` as free text and `values` as "Options"); it must answer with one of the options and outgoing edges carry `condition.equals` |                                                                 |
| Loop edge       | An edge with `loop: { maxIterations, onExhausted, resume }` that points backwards. Cycles are only legal through loop edges                                                                                          |                                                                 |
| Approval gate   | A flag on an agent node. After the agent succeeds the run waits for approve / reject-with-feedback                                                                                                                   |                                                                 |
| Run             | A persisted `RunState` (`runs/<runId>/run.json`) containing a frozen copy of the workflow and the agents as they were at launch                                                                                      | [src/schema/run.ts](../src/schema/run.ts)                       |
| Free chat       | A plain conversation with Claude in the same chat, using a read-only view of the chat's own run folders and attachments                                                                                              | [src/chat/ChatService.ts](../src/chat/ChatService.ts)           |

## 1.3 Technology stack

| Layer              | Technology                                                                                                                  |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| Extension host     | TypeScript 5, VS Code API ^1.90, bundled with esbuild to `dist/extension.js` (CJS, target node18)                           |
| Validation         | `zod` for agent, workflow, chat schemas and for every webview request                                                       |
| Front matter       | `yaml`                                                                                                                      |
| Process management | Node `child_process.spawn` with argument arrays, `tree-kill` for hard kills                                                 |
| Webview            | React 18, Vite 5 (single `index.js` + `index.css`), `@xyflow/react` canvas, `dagre` auto-layout, `react-markdown`, codicons |
| Tests              | Vitest (unit), Mocha + `@vscode/test-electron` (integration), Playwright + axe-core (accessibility)                         |
| Quality            | ESLint 10 + typescript-eslint, Prettier, Husky, lint-staged, commitlint (Conventional Commits)                              |
| CI/CD              | GitHub Actions: CI matrix (Linux/macOS/Windows), CodeQL, OpenSSF Scorecard, nightly real-CLI, tag-driven release            |

## 1.4 Repository layout

```text
AIWA/
├─ package.json            Extension manifest, scripts, settings, commands, views
├─ package.nls.json        Localizable manifest strings
├─ esbuild.mjs             Host bundler
├─ src/                    Extension host (Node)
│  ├─ extension.ts         Activation, commands, file watchers
│  ├─ Services.ts          Per-workspace service container, settings, CLI status
│  ├─ chat/                ChatService: chats, runs, attachments, free chat
│  ├─ engine/              WorkflowEngine, graph helpers, prompt builders
│  ├─ claude/              CLI detection, capabilities, argv, runner, stream parser
│  ├─ permissions/         PermissionMapper: agent permissions → CLI flags/settings
│  ├─ schema/              zod schemas + workflow validation (shared with webview)
│  ├─ shared/              RPC contract (protocol.ts) and model catalogue (shared with webview)
│  ├─ store/               ProjectStore, AgentRepo, WorkflowRepo, data folder, examples, sample
│  ├─ panel/               Webview panel host, RPC handlers, request schemas
│  └─ sidebar/             Chats tree view
├─ webview/                React app (Vite)
│  └─ src/                 App, routes/, components/, bridge, hooks, i18n, styles
├─ test/
│  ├─ unit/                Vitest suites + FakeRunner helpers
│  ├─ integration/         VS Code extension-host tests (Mocha)
│  ├─ real-cli/            Opt-in suite against the real Claude Code CLI
│  └─ webview/             Mock-host harness, axe audit, screenshot generator
├─ examples/               Generated example agents + workflows (from src/store/examples.ts)
├─ scripts/                build-integration, gen-examples, run-real-cli
├─ media/, branding/       Icons and logos
└─ .github/, .husky/       CI, templates, git hooks
```

Two source folders are compiled into **both** the host and the webview, so they must stay free of Node and `vscode` imports: `src/schema/**` and `src/shared/**`. The webview also imports `src/claude/StreamParser.ts` (types), `src/claude/Capabilities.ts` and `src/engine/graph.ts`. See [webview/tsconfig.json](../webview/tsconfig.json).

## 1.5 Design principles visible in the code

- **Deterministic orchestration.** Control flow is TypeScript, not model output. Claude is only asked for structured answers where the graph needs one: a routing verdict or a delegation map.
- **Everything is a file.** Agents, workflows, chats, messages, runs, logs and outputs are plain files. Writes are atomic (temp file + rename) via `writeAtomic` and the run persister.
- **Tolerant readers, strict writers.** Files that fail validation are shown as "invalid" in the UI rather than hidden; saves are validated with zod first.
- **Capability-driven CLI use.** Flags are only passed when `claude --help` documents them, so the extension degrades instead of failing on CLI changes ([chapter 5](05-claude-cli-integration.md)).
- **Least privilege by default.** Each agent runs in its own folder, with no shell, and with read-only access to upstream folders ([chapter 6](06-permissions-and-security.md)).
- **Frozen runs.** A run stores a snapshot of the workflow and of every agent, so editing files afterwards never changes a run in flight or its history.
