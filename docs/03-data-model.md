# 3. Data model and on-disk format

State lives in two places, both plain files:

- **Data folder** (global): agents, workflows and the user's profile, shared by every project. The user picks it once on the setup screen; the path is the user-level setting `aiwa.dataFolder`.
- **Open project**: `.aiwa/sessions/` holds the chats and runs of that project only.

VS Code's own storage holds only workspace-state flags ([§9.5](09-configuration-and-commands.md#95-persistent-flags-and-logs)).

## 3.1 Folder layout

```text
<data folder>/                          global, chosen by the user
├─ agents/
│  └─ <agentId>.md                      one file per agent
├─ workflows/
│  └─ <workflowId>.json                 one file per workflow
└─ profile/                             the Profile page (see §3.8)

<project>/                              the folder open in VS Code
└─ .aiwa/                               offered for .gitignore
   └─ sessions/                         chats and runs of this project
      └─ <chatId>/                        e.g. 2026-12-27_1307_a1b2c3
         ├─ chat.json                     title, free-chat settings, run ids
         ├─ recap.json                    cached chat recap (created on first use)
         ├─ messages.jsonl                append-only chat log (one JSON object per line)
         ├─ attachments/                  files attached to the chat
         ├─ free/                         working folder of the free chat
         └─ runs/
            └─ <runId>/                   e.g. run-0001_blog-pipeline
               ├─ run.json                full RunState (rewritten on every change)
               ├─ task.md                 the task text as launched
               ├─ prompts/<nodeId>.system.md   system prompt file given to the CLI
               ├─ logs/<nodeId>.jsonl     raw stream-json lines from the CLI (append)
               ├─ agents/<nodeId>_<agentId>/   the agent's working folder
               │  ├─ output.md            the agent's result (the contract)
               │  ├─ notes.md             manager's own work during the plan phase
               │  ├─ blocked.md           child hands work back to its manager
               │  ├─ verdict.json         routing fallback when --json-schema is unavailable
               │  ├─ delegation.json      delegation fallback when --json-schema is unavailable
               │  └─ .history/iter-N/     previous iterations' files after a loop or rejection
               └─ final/<stopperId>/output.md  result published by a Stopper
```

`agents/`, `workflows/` and `profile/` are created when the data folder is submitted (missing ones also when AIWA starts), and so is `.aiwa/sessions/` in the project that is open at that moment. In other projects `.aiwa/` appears with the first chat, so merely opening a folder leaves no trace. The submitted path must be absolute (quotes and `~` are accepted) and writable; it is created if it does not exist ([dataFolder.ts](../src/store/dataFolder.ts)).

Identifiers:

| Id          | Format                                                                                                                                   | Source                  |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| agent id    | file name without `.md`; `slugify(name)`, numbered on clash (`name-2`)                                                                   | `AgentRepo.save`        |
| workflow id | file name without `.json`; new ones are `untitled-N`                                                                                     | `WorkflowRepo.create`   |
| chat id     | `YYYY-MM-DD_HHmm_<6 hex>`                                                                                                                | `ChatService.create`    |
| run id      | `run-NNNN_<workflowId>` (NNNN = number of existing run folders + 1; a single agent run uses `single-agent-<agentId>` as the workflow id) | `ChatService.nextRunId` |
| node id     | free string; the editor generates `n1`, `n2`, …                                                                                          | workflow JSON           |

Path helpers in [ProjectStore.ts](../src/store/ProjectStore.ts) enforce `assertSafeId` (`^[A-Za-z0-9][A-Za-z0-9._-]*$`) for agent, workflow, chat and run ids before they become path segments. Node ids are constrained by the workflow schema to the same pattern (`NODE_ID_RE`), because they also become path segments.

## 3.2 Agent file

Example ([examples/blog-pipeline/agents/reviewer.md](../examples/blog-pipeline/agents/reviewer.md)):

```markdown
---
schemaVersion: 1
name: Reviewer
description: Reviews the draft and decides whether it ships.
model: sonnet
effort: high
permissions:
  preset: session-reader
  projectAccess: none
  shell: false
  network: allowed
limits: {}
outputSchema: null
color: '#DD6B20'
---

# ROLE

…

# RESOURCES

# TASK

# RULES

# OUTPUT
```

### Front matter ([agent.ts](../src/schema/agent.ts))

| Field                              | Type / values                                                          | Default          | Notes                                                                                                           |
| ---------------------------------- | ---------------------------------------------------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------- |
| `schemaVersion`                    | literal `1`                                                            | `1`              |                                                                                                                 |
| `name`                             | string, min 1                                                          | required         | Display name; its slug is the file id                                                                           |
| `description`                      | string                                                                 | `''`             | Shown to a manager when it chooses what to delegate                                                             |
| `model`                            | string, min 1                                                          | required         | Alias (`opus`, `sonnet`, `haiku`, `fable`) or a full id                                                         |
| `effort`                           | `low` `medium` `high` `xhigh` `max`                                    | required         | Adjusted to the nearest level the model supports at run time                                                    |
| `permissions.preset`               | `isolated` `session-reader` `project-reader` `project-editor` `custom` | `session-reader` | See [chapter 6](06-permissions-and-security.md)                                                                 |
| `permissions.projectAccess`        | `none` `read` `write`                                                  | `none`           | Only used by `custom`                                                                                           |
| `permissions.profileAccess`        | `none` `read` `write`                                                  | (absent)         | Access to the user's profile folder with any preset. Absent = `none`, and files without it are saved without it |
| `permissions.shell`                | boolean                                                                | `false`          | Ignored by `isolated` and `session-reader`                                                                      |
| `permissions.network`              | `allowed` `denied`                                                     | `allowed`        | `allowed` enables `WebFetch` and `WebSearch`                                                                    |
| `permissions.tools.allow/deny`     | string arrays                                                          | -                | Extra tools; deny always wins                                                                                   |
| `permissions.readDirs/writeDirs`   | string arrays (project-relative)                                       | -                | Documented as custom-only; the mapper applies them for any preset                                               |
| `permissions.shellAllow/shellDeny` | Bash patterns, e.g. `npm test:*`                                       | -                |                                                                                                                 |
| `limits.maxTurns`                  | positive int                                                           | unset            | Passed as `--max-turns` **only if the CLI documents it** (not the case for CLI 2.1.332)                         |
| `limits.timeoutMinutes`            | positive number                                                        | unset            | Overrides `aiwa.agentTimeoutMinutes` for this agent                                                             |
| `outputSchema`                     | JSON Schema object or `null`                                           | `null`           | Passed as `--json-schema` for plain agent nodes. Editable in the file only; the editor UI always writes `null`  |
| `color`                            | string                                                                 | `#4F7DF3`        | Used by the canvas, run card and covers                                                                         |

### Body

The body must contain five level-1 headings **in this order**, each non-empty: `# ROLE`, `# RESOURCES`, `# TASK`, `# RULES`, `# OUTPUT`. `checkSections` ignores headings inside fenced code blocks and compares names case-insensitively.

- Saving through `AgentRepo.save` **throws** if a section is missing, empty or out of order.
- Loading a hand-edited file with problems still works: the problems become `warnings` on the agent.
- A missing or malformed front matter block, or a front matter that fails the schema, makes the agent `valid: false` (listed with the error, excluded from `loadAll`).

Parsing tolerates a UTF-8 BOM and CRLF. Serialization (`serializeAgent`) writes LF, `yaml.stringify` with `lineWidth: 0`, and a trailing newline.

## 3.3 Workflow file ([workflow.ts](../src/schema/workflow.ts))

```jsonc
{
  "schemaVersion": 1,
  "id": "blog-pipeline",
  "name": "Blog pipeline",
  "description": "…",
  "cover": { "type": "auto" },
  "settings": { "maxConcurrency": 3, "maxTotalAgentRuns": 30, "onNodeFailure": "stop" },
  "nodes": [ … ],
  "edges": [ … ]
}
```

`id` is overwritten by the file name when a file is read, so renaming a file renames the workflow id. `cover` is part of the schema but only `auto` (a generated SVG thumbnail) is implemented.

### Settings

| Field               | Default | Meaning                                                                                    |
| ------------------- | ------- | ------------------------------------------------------------------------------------------ |
| `maxConcurrency`    | 3       | Per-workflow parallelism cap; combined with `aiwa.maxConcurrency` via `min`                |
| `maxTotalAgentRuns` | 30      | Hard cap on CLI invocations in one run; exceeding it fails the run                         |
| `onNodeFailure`     | `stop`  | `stop` fails the whole run; `continue` marks the node's outgoing edges dead and carries on |

### Nodes

| `type`  | Fields                                                                                                                                                       |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `start` | `id`, `position {x,y}`                                                                                                                                       |
| `end`   | `id`, `position`, optional `outputFormat` (free text)                                                                                                        |
| `agent` | `id`, `agentId`, `position`, `overrides {model?, effort?}`, `approvalGate` (default false), `join` `all`\|`any` (default `all`), `routing {field, values[]}` |

### Edges

| Field        | Meaning                                                                                                  |
| ------------ | -------------------------------------------------------------------------------------------------------- |
| `kind`       | `flow` (right port → left/top port, default) or `delegate` (bottom port → child)                         |
| `targetPort` | `left` or `top`; cosmetic                                                                                |
| `condition`  | `{ equals: string }`; edge is only taken if the source node's verdict equals it                          |
| `loop`       | `{ maxIterations 1..50, onExhausted: "fail" \| "continue-to:<nodeId>", resume: boolean (default true) }` |

### Validation rules (`validateWorkflow`)

Errors block running (the engine refuses to start; the UI disables **Run** and shows the count). Warnings do not.

| Code                     | Level   | Rule                                                                                             |
| ------------------------ | ------- | ------------------------------------------------------------------------------------------------ |
| `duplicate-node`         | error   | Node ids must be unique                                                                          |
| `start-count`            | error   | Exactly one Start node                                                                           |
| `end-count`              | error   | At least one Stopper                                                                             |
| `dangling-edge`          | error   | Edge refers to a missing node                                                                    |
| `self-edge`              | error   | Edge connects a node to itself                                                                   |
| `missing-agent`          | error   | `agentId` has no valid agent file                                                                |
| `into-start`             | error   | Nothing may connect into Start                                                                   |
| `out-of-end`             | error   | A Stopper has no output port                                                                     |
| `delegate-endpoints`     | error   | Delegation edges must connect agent → agent                                                      |
| `delegate-modifiers`     | error   | Delegation edges cannot have a condition or loop                                                 |
| `multi-manager`          | error   | An agent can have at most one manager                                                            |
| `child-flow`             | error   | A child cannot also be wired into the main flow with `flow` edges                                |
| `unbounded-cycle`        | error   | Removing loop edges must leave a DAG (Kahn's algorithm; delegation edges count as forward edges) |
| `loop-not-backward`      | error   | A loop edge's target must be able to reach its source via forward edges                          |
| `bad-exhausted`          | error   | `onExhausted` must be `fail` or `continue-to:<existing node id>`                                 |
| `unreachable`            | error   | Node not reachable from Start                                                                    |
| `dead-end`               | error   | Node cannot reach a Stopper (a child reaches the end through its manager)                        |
| `condition-on-non-agent` | error   | Only agent nodes may have conditional edges                                                      |
| `routing-missing`        | error   | Conditional edges but no `routing` on the node                                                   |
| `condition-value`        | error   | A condition value is not one of the routing values                                               |
| `routing-uncovered`      | warning | A routing value has no outgoing edge (the run ends there if chosen)                              |
| `routing-no-edges`       | warning | Routing declared but no outgoing flow edges                                                      |

## 3.4 Chat files ([chat.ts](../src/schema/chat.ts))

`chat.json`:

```json
{
  "schemaVersion": 1,
  "id": "2026-12-27_1307_a1b2c3",
  "title": "New chat",
  "createdAt": "2026-12-27T13:07:00.000Z",
  "freeChat": { "claudeSessionId": null, "model": "sonnet", "effort": "medium" },
  "runs": ["run-0001_blog-pipeline"]
}
```

`freeChat.syncedMessageId` is the last message the free chat's Claude session has been told about; runs after it are added to the next free-chat prompt as a short note (`ChatService.sendFree`, [recap.ts](../src/chat/recap.ts)). `recap.json` (next to `chat.json`) caches the chat recap: `{ upTo, text, model, effort }`, where `upTo` is the last message id it covers, so the next recap only summarises what is new. A run started with "Pass chat recap" stores the text it was given in `run.json` (`recap`).

The title starts as `New chat` and is replaced by the first six words of the first task or message (max 60 characters). `freeChat.claudeSessionId` is set after the first successful free-chat reply so the next message `--resume`s the same Claude session.

`messages.jsonl` holds one `ChatMessage` per line: `{ id, ts, type, …payload }`. Only the last 1000 lines are loaded by `ChatService.get`; unparsable lines are skipped.

| `type`              | Written when                                                               | Payload                                                |
| ------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------ |
| `user_message`      | Free-chat message sent                                                     | `text`                                                 |
| `assistant_message` | Free-chat answer (or a `⚠️` error text)                                    | `text`, `usage` or `error: true`                       |
| `run_started`       | Run launched or re-run                                                     | `runId`, `workflowId`, `task`, `rerunOf?`, `fromNode?` |
| `run_event`         | An agent node becomes running/delegating/succeeded/failed/waiting_approval | `runId`, `nodeId`, `status`, `iteration`, `error?`     |
| `approval_request`  | A node starts waiting for approval                                         | `runId`, `nodeId`                                      |
| `run_finished`      | Run becomes succeeded/failed/cancelled/paused                              | `runId`, `status`, `error?`                            |
| `attachment_added`  | File attached                                                              | `name`, `size`                                         |

`approval_decision` exists in the `MessageType` union but is never written.

## 3.5 Run state ([run.ts](../src/schema/run.ts))

`run.json` is the complete, self-contained `RunState`:

| Field                                                                                    | Meaning                                                           |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `schemaVersion`, `id`, `chatId`, `workflowId`, `task`, `startedAt`, `endedAt?`, `error?` | Identity and timing                                               |
| `status`                                                                                 | `running` `paused` `succeeded` `failed` `cancelled` `interrupted` |
| `workflow`                                                                               | Frozen copy of the workflow at launch                             |
| `agents`                                                                                 | Frozen copy `agentId → { frontmatter, body }`                     |
| `nodes`                                                                                  | `nodeId → NodeState`                                              |
| `edges`                                                                                  | `edgeId → pending \| active \| dead`                              |
| `loopCounts`                                                                             | `edgeId → times the loop edge fired`                              |
| `totalAgentRuns`                                                                         | CLI invocations so far (checked against `maxTotalAgentRuns`)      |
| `attachments`                                                                            | Absolute paths of attachments at launch                           |
| `endReached`                                                                             | A Stopper succeeded                                               |
| `rerunOf?`                                                                               | Run this one was seeded from                                      |

`NodeState` fields, grouped:

| Group    | Fields                                                                                                                                                              |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status   | `status` (`pending` `queued` `delegating` `waiting_approval` `running` `succeeded` `failed` `skipped` `cancelled`), `iteration`, `attempts`, `startedAt`, `endedAt` |
| Claude   | `claudeSessionId`, `modelUsed` (from the CLI's init event), `exitCode`, `usage {durationMs, numTurns, totalCostUsd, inputTokens, outputTokens}`                     |
| Outcome  | `verdict`, `warning`, `error`, `errorKind`                                                                                                                          |
| Feedback | `feedback` (from loops/rejections), `extraInstructions` (from re-run), `resumeNext`                                                                                 |
| Control  | `forced`, `feedFrom` (Stopper reached through loop exhaustion)                                                                                                      |
| Managers | `phase` (`plan` \| `summarize`), `delegations`, `pendingReports`, `escalations`                                                                                     |
| Children | `assignment`, `report`                                                                                                                                              |

`usage.totalCostUsd` is the CLI's own estimate; the UI labels it "CLI estimate, not a bill".

## 3.6 Bundled examples and sample

[examples.ts](../src/store/examples.ts) defines four examples (`blog-pipeline`, `code-review`, `research-team`, `data-report`) in code. `renderExample` turns each into files; `installExample` writes them to the data folder without overwriting existing files. The `examples/` folder in the repository is **generated** by `npm run examples` (`scripts/gen-examples.mjs`), so edit the TypeScript, not the generated Markdown/JSON.

"Create Sample Workflow" installs the first example (blog pipeline, defined in [sample.ts](../src/store/sample.ts)). The helper `body(role, task, rules, output)` produces a compliant five-section body.

## 3.7 Import from the old layout

Earlier versions kept `agents/`, `workflows/` and `sessions/` directly in the project. When such files exist and a data folder is set, AIWA offers once per workspace to copy them ([dataFolder.ts](../src/store/dataFolder.ts), `Services.offerLegacyImport`):

- Only real AIWA files count: agents must parse and contain all five sections, workflows must match the schema, chats need a valid `chat.json`. Other tools use the same folder names.
- Agents and workflows go to the data folder, chats to `.aiwa/sessions/`. Nothing is overwritten (existing names are skipped and listed) and the originals stay where they are.
- `claudeSessionId` is cleared in the copied chats and runs, because Claude Code finds sessions by working folder and the copies have a new one. Free chats and resumed nodes therefore start a fresh Claude session.
- **Copy** and **Don't copy** both settle the question; closing the notification asks again next time.

## 3.8 Profile

`<data folder>/profile/` holds what the Profile page shows. Everything is plain, unencrypted files. Schemas: [profile.ts](../src/schema/profile.ts); file handling: [ProfileRepo.ts](../src/store/ProfileRepo.ts).

| File                                  | Content                                                                                                                                                                              |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `about.md`                            | `# Name`, then `**Role**`, then the About text. Every part is optional                                                                                                               |
| `networks.json`                       | `[{ network, url }]`, at most 30; the URL starts with `http://` or `https://`                                                                                                        |
| `avatar.jpg`, `.png`, `.webp`, `.gif` | The photo, up to 5 MB, named after its real type (first bytes), whatever the chosen file was called                                                                                  |
| `entities.json`                       | `name`, `type` (LLC, IE, Corporation, Partnership, Other), `country`, `creationDate`, `description`                                                                                  |
| `jobs.json`                           | `role`, `company`, `startDate`, `endDate` (empty = present), `description`                                                                                                           |
| `projects.json`                       | `name`, `status` (Deployed, Suspended, Building, Announced), `type` (Job, Private, OpenSource), `code` (Manual, AI, Manual + AI), `company` (type Job only), `description`, `folder` |
| `subscriptions.json`                  | `provider`, `product`, `price`, `currency` (GEL, USD, EUR), `amount`, `period` (Daily, Weekly, Monthly, Quarterly, Yearly), `startDate`, `description`                               |
| anything else                         | Uploaded files, up to 25 MB each                                                                                                                                                     |

- The four lists are arrays of records; each also has an `id` (UUID) and `createdAt` (ISO time). Dates are `YYYY-MM-DD`.
- Entities are listed by creation date and jobs by start date, projects and subscriptions by `createdAt`, always newest first.
- Old project records are converted when read: status `Online` becomes `Deployed`, and upper/lower case does not matter. The file changes only when that record is saved.
- **Nothing is lost by accident.** A JSON file that cannot be parsed is reported and never overwritten. A single item that is invalid is counted on the page and stays in the file. Fields AIWA does not know survive an edit. Every change reads the file again first and replaces one record (or one field of the User view), and changes in one window run one after the other.
- **Uploads** keep their names. Only characters that are unsafe on some system become `_`. A clash, also one that differs only in case, gets a number: `cv (2).pdf`. The names of the files above are reserved, so an uploaded `jobs.json` becomes `jobs (2).json`.
- Deleted uploads and photos go to the trash. Deleted records do not: they are removed from their file.
