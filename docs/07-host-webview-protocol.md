# 7. Host ↔ webview protocol

Source of truth: [src/shared/protocol.ts](../src/shared/protocol.ts) (types), [src/panel/rpcSchemas.ts](../src/panel/rpcSchemas.ts) (runtime validation), [src/panel/handlers.ts](../src/panel/handlers.ts) (implementations), [src/panel/AiwaPanel.ts](../src/panel/AiwaPanel.ts) (transport), [webview/src/bridge.ts](../webview/src/bridge.ts) (client).

The webview has no direct access to the file system, the CLI or VS Code. Everything goes through one of two message shapes over `postMessage`.

## 7.1 Message shapes

```text
Webview → Host   { type: 'ready' }
                 { type: 'req', id: number, method: Method, params: unknown }

Host → Webview   { type: 'res', id, ok: true,  result }
                 { type: 'res', id, ok: false, error: string }
                 { type: 'evt', name, data }                       (HostEvent)
```

- `call(method, params)` in the webview allocates an incrementing `id`, stores `{resolve, reject}` in a map and posts the request. There is **no client-side timeout**; a request that never gets a response stays pending until the panel reloads.
- `onEvent(fn)` registers a listener; React components use `useEvent` and `useHost`.
- `ready()` is posted after the first render ([main.tsx](../webview/src/main.tsx)).

## 7.2 Transport behaviour in `AiwaPanel`

| Aspect          | Behaviour                                                                                                                                         |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Single instance | `AiwaPanel.current`; `show()` reveals it (column One) and optionally sends a `navigate` event                                                     |
| Panel options   | `enableScripts`, `retainContextWhenHidden`, `localResourceRoots = dist/webview`                                                                   |
| Restore         | `registerWebviewPanelSerializer('aiwa.panel')` re-creates the panel after a window reload                                                         |
| Event queue     | Until the webview posts `ready`, **only `navigate` events are queued**; every other event is dropped. After `ready` the queue is flushed in order |
| Service binding | `bind()` creates handlers for the current `Services` and subscribes to its event bus; `rebind()` runs when the workspace folder changes           |
| No folder open  | `state.get` returns a stub (`folder: null`); `project.openFolder` works; every other method fails with `Open a folder first.`                     |
| Validation      | For methods present in `paramSchemas`, params are parsed with zod; the parsed value is what the handler receives                                  |
| Errors          | Zod issues → `Invalid request: <path>: <message>; …`; anything else → `error.message`. Always replied as `{ ok: false, error }`                   |

## 7.3 RPC methods

`Api` in `protocol.ts` defines `params` and `result` for each method. The webview's `call()` is typed from it, and `createHandlers()` must implement every key (compile-time check).

### App and project

| Method                 | Params                 | Result           | Notes                                                                                                                                                                                        |
| ---------------------- | ---------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `state.get`            | -                      | `AppState`       | `folder`, `dataFolder`, `dataFolderReady`, `trusted`, `platform`, `cli`, `settings`, `sandboxAvailable`                                                                                      |
| `cli.refresh`          | -                      | `CliStatusDto`   | Re-detects the CLI                                                                                                                                                                           |
| `settings.set`         | `Partial<SettingsDto>` | `SettingsDto`    | `.strict()` schema; writes each key to the **workspace** configuration, except `claudePath`, `sandbox` and `loadUserClaudeConfig` (**user** settings); refreshes CLI if `claudePath` changed |
| `data.browse`          | `{ current? }`         | `string \| null` | Native folder picker; returns the choice without saving it                                                                                                                                   |
| `data.set`             | `{ path }`             | `AppState`       | Validates and creates the data folder, saves `aiwa.dataFolder` to the **user** settings, creates `.aiwa/sessions` in the project; emits `settings`, `agents`, `workflows`                    |
| `project.createSample` | -                      | void             | Installs the blog-pipeline example; emits `changed` for agents and workflows                                                                                                                 |
| `project.addExample`   | -                      | `string \| null` | Quick pick of the four examples; returns the installed title or `null` if cancelled                                                                                                          |
| `project.openFolder`   | -                      | void             | Runs `vscode.openFolder`                                                                                                                                                                     |

### Agents

| Method             | Params                                       | Result                    | Notes                                                                                                                                                      |
| ------------------ | -------------------------------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agents.list`      | -                                            | `AgentSummary[]`          | Includes invalid files (with `error`), warnings and `usedBy`                                                                                               |
| `agents.get`       | `{ id }`                                     | `AgentDetail`             | Includes `mtime` for conflict detection; throws if the file is invalid                                                                                     |
| `agents.save`      | `{ id \| null, frontmatter, body, rename? }` | `{ id, mtime, warnings }` | Frontmatter is zod-validated; incomplete sections are rejected; `rename` renames the file and rewrites workflow references; emits `agents` and `workflows` |
| `agents.delete`    | `{ id }`                                     | void                      | Modal confirmation listing workflows that use it; file goes to the trash                                                                                   |
| `agents.duplicate` | `{ id }`                                     | `{ id }`                  | New name `<name> copy`                                                                                                                                     |
| `agents.openFile`  | `{ id }`                                     | void                      | Opens the `.md` in an editor tab                                                                                                                           |

### Workflows

| Method                | Params         | Result              | Notes                                                                         |
| --------------------- | -------------- | ------------------- | ----------------------------------------------------------------------------- |
| `workflows.list`      | -              | `WorkflowSummary[]` | Includes the workflow, agent colours, agent count and error-level issue count |
| `workflows.get`       | `{ id }`       | `WorkflowDetail`    | Workflow, `mtime`, and `agents` map (name, model, effort, colour)             |
| `workflows.save`      | `{ workflow }` | `{ mtime, issues }` | Saves even with validation errors (draft); returns the issues                 |
| `workflows.create`    | -              | `{ id }`            | `untitled-N` with Start and Stopper nodes                                     |
| `workflows.duplicate` | `{ id }`       | `{ id }`            |                                                                               |
| `workflows.rename`    | `{ id, name }` | void                | Changes the display name, not the file name                                   |
| `workflows.delete`    | `{ id }`       | void                | Modal confirmation; trash                                                     |
| `workflows.openFile`  | `{ id }`       | void                |                                                                               |
| `workflows.validate`  | `{ workflow }` | `Issue[]`           |                                                                               |

### Profile

| Method                 | Params                                | Result                 | Notes                                                                                              |
| ---------------------- | ------------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------- |
| `profile.get`          | -                                     | `ProfileDto`           | Name, role, about, links, uploaded files, and a photo version that changes with the photo          |
| `profile.save`         | any of `{ name, role, about, links }` | void                   | Saves only the given fields; strict schema                                                         |
| `profile.photo`        | -                                     | `string \| null`       | The photo as a `data:` URL                                                                         |
| `profile.setPhoto`     | -                                     | `boolean`              | Native picker; `false` if cancelled                                                                |
| `profile.removePhoto`  | -                                     | void                   | To the trash                                                                                       |
| `profile.addFiles`     | -                                     | `{ added, skipped }`   | Native picker, several files; `skipped` has a reason for each                                      |
| `profile.deleteFile`   | `{ name }`                            | void                   | Uploads only; modal confirmation; trash                                                            |
| `profile.records`      | `{ kind }`                            | `{ records, invalid }` | `kind`: `entities`, `jobs`, `projects`, `subscriptions`. Sorted; `invalid` counts unreadable items |
| `profile.saveRecord`   | `{ kind, id \| null, data }`          | `{ id }`               | `null` adds a record; `data` is validated with the schema of its kind                              |
| `profile.deleteRecord` | `{ kind, id }`                        | void                   | Modal confirmation                                                                                 |
| `profile.browseFolder` | `{ current? }`                        | `string \| null`       | Native folder picker for a project; saves nothing                                                  |

### Chats and runs

| Method            | Params                                                                            | Result          | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------- | --------------------------------------------------------------------------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `chats.list`      | -                                                                                 | `ChatSummary[]` | Status `idle` `running` `waiting` `done` `failed`, newest first                                                                                                                                                                                                                                                                                                                                                                                    |
| `chats.create`    | `{ workflowId? }` or none                                                         | `{ id }`        | `workflowId` is accepted by the schema but ignored; offers `.gitignore` once                                                                                                                                                                                                                                                                                                                                                                       |
| `chats.get`       | `{ id }`                                                                          | `ChatDetail`    | Chat, last 1000 messages, all runs (live state if active, else `run.json`), attachment names                                                                                                                                                                                                                                                                                                                                                       |
| `chats.rename`    | `{ id, title }`                                                                   | void            |                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `chats.delete`    | `{ id }`                                                                          | void            | Refused while a run is active; folder to trash                                                                                                                                                                                                                                                                                                                                                                                                     |
| `chats.send`      | `{ chatId, mode: 'run'\|'agent'\|'chat', workflowId?, agentId?, recap?, text }`   | void            | `run`: validates, launches and **returns once started**. With `recap: true` a summary of the chat is written first (`ChatService.buildRecap`, using the chat's model and effort) and handed to the entry agents. `agent`: runs one agent as a Start - agent - Stop workflow (run id `run-NNNN_single-agent-<agentId>`); its messages carry `agentId` and `agentName`. `chat`: fire-and-forget free chat; errors surface as a VS Code error message |
| `chats.attach`    | `{ chatId, paths? }`                                                              | `string[]`      | Without `paths` opens a native file picker; copies files into `attachments/`; renames clashes as `name (2).ext`                                                                                                                                                                                                                                                                                                                                    |
| `chats.setFree`   | `{ chatId, model, effort }`                                                       | void            | Free-chat model and effort                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `runs.cancel`     | `{ chatId, runId }`                                                               | void            |                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `runs.decide`     | `{ chatId, runId, nodeId, kind: 'approve' }` or `{ …, kind: 'reject', feedback }` | void            | Discriminated union; throws if the node is not waiting                                                                                                                                                                                                                                                                                                                                                                                             |
| `runs.resume`     | `{ chatId, runId }`                                                               | void            | For `paused` and `interrupted` runs                                                                                                                                                                                                                                                                                                                                                                                                                |
| `runs.rerun`      | `{ chatId, runId, nodeId, instructions? }`                                        | `{ runId }`     | Starts a new run seeded from the old one ([§4.11](04-workflow-engine.md#411-re-run-from-a-node))                                                                                                                                                                                                                                                                                                                                                   |
| `runs.openFolder` | `{ chatId, runId, nodeId? }`                                                      | void            | `revealFileInOS` on the run or node folder                                                                                                                                                                                                                                                                                                                                                                                                         |
| `runs.openOutput` | `{ chatId, runId, nodeId }`                                                       | void            | Opens `output.md` of that node in an editor                                                                                                                                                                                                                                                                                                                                                                                                        |
| `runs.readOutput` | `{ chatId, runId, nodeId }`                                                       | `string`        | Returns `''` if the file does not exist                                                                                                                                                                                                                                                                                                                                                                                                            |

Methods without an entry in `paramSchemas` (`state.get`, `cli.refresh`, `project.*`, `agents.list`, `workflows.list`, `workflows.create`, `profile.get`, `profile.photo`, `profile.setPhoto`, `profile.removePhoto`, `profile.addFiles`, `chats.list`) take no parameters and ignore whatever is sent.

Validation limits worth knowing: ids are `string(1..200)`; `settings.set.maxConcurrency` is 1-32; `chats.send.text` must be non-empty; `workflows.rename.name` non-empty; the `agents.save` and `workflows.save` payloads are validated with the same zod schemas used for files.

## 7.4 Events (host → webview)

Events are produced through `Services.emit(event)`; `AiwaPanel` forwards every event, and the tree view reacts to `changed` with scope `chats`.

| Event         | `data`                                      | Emitted by / when                                                                                                    | Webview consumer                                |
| ------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `changed`     | `{ scope }`                                 | File watchers (250 ms debounce), handlers after writes, chat create/rename/delete, trust granted                     | `useHost` reloads when `scope` is in its list   |
| `run`         | full `RunState`                             | `ChatService.onRunChange`, **coalesced to one per 80 ms per run**                                                    | Chat page replaces/adds the run                 |
| `nodeEvent`   | `{ runId, nodeId, event: NormalizedEvent }` | Every stream event from an engine node; also `tool_use` of free chat with `runId: 'free:<chatId>'`, `nodeId: 'free'` | Chat page keeps the last 200 per `runId:nodeId` |
| `chatMessage` | `{ chatId, message }`                       | Each appended line of `messages.jsonl`                                                                               | Chat page appends (deduplicated by id)          |
| `freeStream`  | `{ chatId, text, done? }`                   | Accumulated partial text of a free-chat answer; `done: true` clears it                                               | Chat page shows the streaming bubble            |
| `cli`         | `CliStatusDto`                              | `refreshCli`                                                                                                         | Top-bar pill in `App`                           |
| `navigate`    | `{ route }`                                 | `AiwaPanel.show(route)` (commands, tree item click)                                                                  | `useRoute` in `App`                             |

`changed` scopes are `agents`, `workflows`, `profile`, `chats` and `settings`. `settings` is emitted when the data folder changes, appears or disappears, and when workspace trust is granted; it makes `state.get` reload.

## 7.5 Example exchanges

Launching a workflow:

```text
→ { type:'req', id:12, method:'chats.send', params:{ chatId:'2026-12-27_1307_a1b2c3', mode:'run', workflowId:'code-review', text:'Review src/auth' } }
← { type:'evt', name:'chatMessage', data:{ chatId:'…', message:{ type:'run_started', runId:'run-0001_code-review', … } } }
← { type:'res', id:12, ok:true, result:null }
← { type:'evt', name:'nodeEvent', data:{ runId:'run-0001_code-review', nodeId:'lead', event:{ kind:'tool_use', name:'Read', summary:'src/auth/index.ts' } } }
← { type:'evt', name:'run', data:{ …RunState… } }
```

A rejected request:

```text
→ { type:'req', id:13, method:'chats.send', params:{ chatId:'x', mode:'run', text:'' } }
← { type:'res', id:13, ok:false, error:'Invalid request: text: String must contain at least 1 character(s)' }
```

## 7.6 Adding a new RPC method

1. Add the entry to `Api` in `protocol.ts` (params and result types).
2. Add a zod schema to `paramSchemas` if it takes parameters (strongly recommended).
3. Implement it in `createHandlers` - the object type is mapped over `Method`, so the build fails until you do.
4. Call it from the webview with `call('your.method', params)`.
5. If it changes files the UI shows, emit `changed` with the right scope (or rely on the watchers).
