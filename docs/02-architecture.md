# 2. Architecture

## 2.1 System context

```mermaid
flowchart LR
  subgraph VSCode["VS Code (workspace side)"]
    subgraph Host["Extension host · dist/extension.js"]
      EXT[extension.ts]
      SVC[Services]
      CHAT[ChatService]
      ENG[WorkflowEngine]
      RUN[ClaudeRunner]
      REPO[AgentRepo / WorkflowRepo]
      PANEL[AiwaPanel + handlers]
      TREE[ChatsTreeProvider]
    end
    WV["Webview · dist/webview<br/>React app"]
  end
  FS[("Open project<br/>.aiwa/sessions/")]
  DATA[("Global data folder<br/>agents/ workflows/ profile/")]
  CLI["claude -p … (one process per invocation)"]

  EXT --> SVC
  SVC --> CHAT & REPO
  CHAT --> ENG --> RUN --> CLI
  PANEL <-- "postMessage RPC + events" --> WV
  PANEL --> SVC
  TREE --> CHAT
  REPO <--> DATA
  CHAT <--> FS
  ENG <--> FS
  CLI <--> FS
```

AIWA has three process boundaries:

1. **Extension host ↔ webview** - `postMessage` with a typed request/response protocol ([chapter 7](07-host-webview-protocol.md)).
2. **Extension host ↔ Claude Code CLI** - one child process per agent invocation, prompt on stdin, `stream-json` on stdout ([chapter 5](05-claude-cli-integration.md)).
3. **Agents ↔ file system** - the only channel between agents is files in run folders; the engine copies nothing between agents, it only tells each agent which folders it may read.

## 2.2 Layers and responsibilities

| Layer         | Modules                                                                                 | Responsibility                                                                                                 | Knows about VS Code?     |
| ------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------ |
| UI shell      | [extension.ts](../src/extension.ts), [panel/](../src/panel), [sidebar/](../src/sidebar) | Commands, tree view, webview panel, RPC dispatch, file watching                                                | yes                      |
| Composition   | [Services.ts](../src/Services.ts)                                                       | Builds repos, `ChatService`, the CLI runner; reads settings; owns the event bus and CLI status                 | yes                      |
| Application   | [chat/ChatService.ts](../src/chat/ChatService.ts)                                       | Chat CRUD, message log, attachments, launching/re-running/resuming runs, trust and permission guard, free chat | no (via `HostUi`)        |
| Domain engine | [engine/](../src/engine)                                                                | Scheduling state machine, prompt assembly, graph queries                                                       | no                       |
| CLI adapter   | [claude/](../src/claude), [permissions/](../src/permissions)                            | Detect CLI, translate invocations to argv, run and parse                                                       | no                       |
| Persistence   | [store/](../src/store)                                                                  | Path rules, atomic writes, agent and workflow repositories, bundled examples                                   | no                       |
| Contracts     | [schema/](../src/schema), [shared/](../src/shared)                                      | zod schemas, validation, RPC types, model catalogue                                                            | no (shared with webview) |

`WorkflowEngine`, `ChatService`, the repos and the CLI adapter import nothing from `vscode`. `ChatService` receives UI capabilities through the small `HostUi` interface (`trash`, `pickFiles`, `confirmRun`, `isTrusted`), and the engine receives a runner through the `AgentRunner` interface. This is what lets the unit tests drive the whole engine with a fake runner ([chapter 11](11-testing.md)).

## 2.3 Composition root

[Services.ts](../src/Services.ts) is constructed once per workspace folder:

```mermaid
flowchart TD
  S[Services] --> PS["ProjectStore(root, dataRoot)"]
  S --> AR[AgentRepo]
  S --> WR[WorkflowRepo]
  AR <-. lazy refs .-> WR
  S --> CS[ChatService]
  CS --> E[WorkflowEngine]
  CS --> DR[DynamicRunner]
  DR -. latest CliStatus .-> S
  DR --> CR["new ClaudeRunner(exe, capabilities)"]
```

- `AgentRepo` and `WorkflowRepo` reference each other (agent usage lists, rename propagation, validation), so each receives a lazy getter for the other.
- `DynamicRunner` implements `AgentRunner` and builds a fresh `ClaudeRunner` per call from the latest `CliStatus`. If the CLI is missing or signed out it returns a failed `AgentResult` with a readable message instead of throwing.
- Only the **first** workspace folder is used (`workspaceFolders?.[0]`); multi-root workspaces are not modelled.
- `ProjectStore.dataRoot` is the global data folder (`aiwa.dataFolder`). It is mutable on purpose: choosing another folder updates it in place, so active runs (which use frozen copies) are not disturbed. While it is unset, `agentsDir`/`workflowsDir` throw.
- `Services` also owns a listener set (`onEvent` / `emit`). Everything that must reach the webview or the tree view goes through `emit`.

## 2.4 Activation sequence

[extension.ts](../src/extension.ts) `activate()`:

1. Create the `AIWA` output channel (`Logger`) and the `ChatsTreeProvider`.
2. `rebuild()` - dispose old watchers, create `Services` for the first folder (or `undefined`), rebind the panel, then:
   - create debounced (250 ms) file watchers for `.aiwa/sessions/*/chat.json` in the project and `agents/*.md`, `workflows/*.json`, `profile/*` in the data folder (re-created whenever a `settings` event is emitted); each fires a `changed` event with scope `agents`, `workflows` or `chats` (chats also refresh the tree);
   - run `chats.markInterrupted()` to repair runs left in `running` by a previous session;
   - run `refreshCli()` in the background (detects the CLI, emits a `cli` event);
   - run `offerLegacyImport()`, which offers once to copy files from the old layout ([§3.7](03-data-model.md#37-import-from-the-old-layout)).
3. Register the tree view, the webview serializer (restores the panel after a window reload), and workspace listeners (folder change → `rebuild`, trust granted → `settings` and `chats` events, `aiwa.claudePath` change → `refreshCli`, `aiwa.dataFolder` change → `applyDataFolder`).
4. Register all commands ([chapter 9](09-configuration-and-commands.md)).
5. When the AIWA tree view becomes visible and `aiwa.autoOpenPanel` is true, the full page opens in the editor area with `preserveFocus`.

`deactivate()` does nothing explicitly. Child processes die with the extension host, and the next start marks the affected runs `interrupted` ([§4.9](04-workflow-engine.md#49-recovery-after-restart)).

## 2.5 Data flow of one run

```mermaid
sequenceDiagram
  autonumber
  participant UI as Webview (Chat)
  participant P as AiwaPanel / handlers
  participant C as ChatService
  participant E as WorkflowEngine
  participant R as ClaudeRunner
  participant X as claude CLI
  participant F as Files

  UI->>P: req chats.send {mode:'run', workflowId, text}
  P->>P: zod-validate params
  P->>C: launchRun(chatId, workflowId, text)
  C->>C: trust check, permission summary (confirmRun)
  C->>F: write chat.json (runs[]), append run_started
  C->>E: start({workflow, agents snapshot, task, attachments})
  E->>E: validateWorkflow → create run folder → evaluate() → settle()
  loop per ready node (≤ concurrency)
    E->>R: run(AgentInvocation, onEvent, signal)
    R->>X: spawn, stdin = user prompt
    X-->>R: stream-json lines
    R-->>E: NormalizedEvent (text, tool_use, …)
    E-->>UI: nodeEvent (live timeline)
    R->>F: append logs/<node>.jsonl
    X->>F: agent writes output.md in its folder
    R-->>E: AgentResult
    E->>F: persist run.json (serialized write chain)
    E-->>C: onChange(RunState)
    C-->>UI: run event (coalesced, 80 ms) + chatMessage events
  end
  E-->>C: run settled (succeeded / failed / paused / cancelled)
```

Notes:

- `chats.send` returns as soon as the run has been started; progress arrives as events, not as the RPC result.
- `ChatService.onRunChange` turns status transitions into persistent chat messages (`run_event`, `run_finished`) and throttles whole-state `run` events to one per 80 ms per run.
- Live tool events (`nodeEvent`) are **not** persisted in `messages.jsonl`; the raw stream is in `logs/<nodeId>.jsonl`.

## 2.6 Concurrency model

- The engine is single-threaded JavaScript. Concurrency means "several child processes alive at once".
- Effective limit for a run = `min(workflow.settings.maxConcurrency, aiwa.maxConcurrency)`, at least 1 (`settle()`).
- `settle()` starts queued nodes while fewer than the limit are `running`; it is called after every state change.
- Per-node **tokens** (`Live.tokens`) are incremented when a node (re)starts or its closure is reset. Callbacks from an older invocation compare tokens and drop their results, so a node that was reset by a loop or cancelled cannot overwrite newer state.
- State persistence is a **write chain** (`Live.writeChain`): every `touch()` serializes the state immediately and appends an async write to a promise chain, so writes are ordered and never interleave.
- Free chat runs outside the engine and is limited to one in-flight message per chat (`freeBusy`).

## 2.7 Error-handling approach

| Situation                            | Handling                                                                                                     |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| Invalid agent/workflow file          | Listed as `valid: false` with the error; never throws into lists. Runs refuse invalid workflows              |
| Webview request fails validation     | Rejected with `Invalid request: <path>: <message>`; handler is not called                                    |
| Unhandled error in `runNode`         | `failNode` with kind `crash` and the stack in the message                                                    |
| Child process crash                  | One automatic retry (`transientRetries`, default 1), then node failure                                       |
| Usage / rate limit text from the CLI | Run becomes `paused`; the user can "Retry now" ([§4.8](04-workflow-engine.md#48-failure-handling-and-pause)) |
| Persist failure of `run.json`        | Logged (`persist failed`), engine continues in memory                                                        |
| Unexpected stream shapes             | Normalized to an `unknown` event; never throws                                                               |
