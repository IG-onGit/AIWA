# 4. Workflow engine

Source: [src/engine/WorkflowEngine.ts](../src/engine/WorkflowEngine.ts) (scheduler and state machine), [graph.ts](../src/engine/graph.ts) (graph queries), [prompt.ts](../src/engine/prompt.ts) (prompt assembly).

The engine is a pure scheduler. It owns no VS Code API and talks to Claude only through the `AgentRunner` interface. It is driven by three entry points - `start`, `resume`, `decide` / `cancel` - and by completion callbacks from the runner.

## 4.1 The execution loop

Every state change ends with the same pair of calls:

```text
evaluate(l)   promote `pending` nodes → queued | skipped, wake managers whose children finished
settle(l)     start queued nodes up to the concurrency limit, persist, detect the end of the run
```

```mermaid
flowchart TD
  A[start / resume / completion / decision] --> B[evaluate]
  B --> C[settle]
  C -->|queued nodes and free slots| D["runNode → runAgent / runStopper"]
  D -->|result| A
  C -->|nothing queued, running, delegating or waiting| E{endReached?}
  E -->|yes| F[run succeeded]
  E -->|no| G["run failed: finished without reaching an End node"]
```

A run is finished when no node is `queued`, `running`, `delegating` or `waiting_approval`. It is `succeeded` only if a Stopper has succeeded (`endReached`); otherwise it fails with `The run finished without reaching an End node.` This means a workflow where every path was skipped or killed ends as failed rather than silently "succeeded".

## 4.2 States

### Node status

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> queued: incoming edges satisfied (or forced)
  pending --> skipped: no active incoming edge and none pending
  queued --> running: slot free
  running --> succeeded: output ok, no gate
  running --> waiting_approval: approvalGate
  waiting_approval --> succeeded: approve
  waiting_approval --> queued: reject + feedback (iteration + 1)
  running --> delegating: manager finished plan phase
  delegating --> queued: all children settled (summarize) or a child reported a problem (re-plan)
  running --> failed: error / timeout / blocked
  running --> queued: transient crash, retry once
  running --> cancelled: cancel
  failed --> pending: resume after usage limit or interruption
  succeeded --> pending: closure reset by a loop or a re-delegation
```

`NodeStatus` also appears in `ACTIVE_NODE` (`queued`, `running`, `delegating`, `waiting_approval`) in [run.ts](../src/schema/run.ts); the constant is not used anywhere yet.

### Edge status

| Status    | Meaning                                                                      |
| --------- | ---------------------------------------------------------------------------- |
| `pending` | Source has not finished (or was reset)                                       |
| `active`  | Source succeeded and the edge's condition (if any) matched                   |
| `dead`    | Source was skipped/failed, the condition did not match, or the loop is spent |

### Run status

`running` → `succeeded` / `failed` / `cancelled`; `paused` (usage limit); `interrupted` (extension host restarted mid-run).

## 4.3 Readiness: `evaluate()`

For every `pending` node (the Start node is skipped; it is created `succeeded`):

1. If the node is `forced` (loop exhaustion `continue-to`), it is ready.
2. Otherwise look at the **forward** incoming edges (loop edges are excluded):
   - none → the node never becomes ready (orphans are rejected earlier by `unreachable`);
   - `active` = at least one `active`; `waiting` = at least one `pending`;
   - **`join: all`** (shown as _All active inputs are done_ in the editor's **Start when** field; default, and always for Stoppers): ready when something is `active` and nothing is `waiting`;
   - **`join: any`** (_First input arrives_): ready as soon as something is `active`;
   - not `active` and not `waiting` → **skipped**, and all its outgoing edges become `dead` (so skipping cascades).
3. A ready agent that has delegate edges is a manager and enters `phase: 'plan'`.

The loop repeats until nothing changes. After the pass, any manager in `delegating` whose children are all in `succeeded`, `skipped`, `failed` or `cancelled` is re-queued with `phase: 'summarize'` and `resumeNext: true`.

A `join: any` node runs once; later arrivals on its other edges do not trigger it again.

## 4.4 Concurrency: `settle()`

`limit = max(1, min(workflow.settings.maxConcurrency, aiwa.maxConcurrency))`. `settle()` shifts nodes off the queue while fewer than `limit` are `running`, marks each `running` and starts `runNode` without awaiting it. Any exception escaping `runNode` is converted to a `crash` failure with the stack trace.

When the run is not `running` (paused, failed, cancelled) `settle()` returns immediately and starts nothing.

## 4.5 Executing an agent node

`runAgent` performs these steps:

1. **Budget check.** If `totalAgentRuns >= maxTotalAgentRuns` the whole run fails. Otherwise the counter is incremented. The counter counts node _executions_; the corrective retries described below call the runner again without incrementing it (verified: a verdict retry made 2 CLI calls and counted 1). Stopper finalizer calls are counted.
2. **Working folder.** `runs/<run>/agents/<nodeId>_<agentId>/` is created. If this is iteration ≥ 2 of the node (loop or rejection), the existing files are moved to `.history/iter-<n-1>/` first. The summarize phase of a manager does not archive, so `notes.md` survives into it.
3. **Upstream context.**
   - _Inputs shown in the prompt:_ direct forward predecessors that are `succeeded` or `delegating`. Their `output.md` is embedded, truncated to 12 KB with a pointer to the full file. If the predecessor is this node's manager, `notes.md` is embedded instead.
   - _Folders the agent may read:_ the whole upstream closure plus loop-edge sources targeting the node, plus the folders of its own children.
4. **Permissions.** `mapPermissions` turns the agent's permissions into CLI flags ([chapter 6](06-permissions-and-security.md)). A `refuse` result fails the node with kind `other`; warnings are stored on the node.
5. **Manager context.** Child names, descriptions and models are collected; reports queued by failing children (`pendingReports`) are appended to the feedback, together with the current delegation status and an instruction to reassign, do the work itself or drop the child.
6. **Prompts.** The system prompt (agent body + runtime contract) is written to `prompts/<nodeId>.system.md` and passed with `--append-system-prompt-file`; the user prompt goes to stdin ([§4.13](#413-prompt-construction)).
7. **Structured output schema** passed as `--json-schema`:
   - plan phase → `delegationSchema(children)`;
   - node with `routing` → `routingSchema(routing)` (`{ [field]: enum + condition as description, reason? }`);
   - otherwise the agent's own `outputSchema`, if any.
     When the CLI lacks `--json-schema`, the system prompt instead asks the agent to write `verdict.json` or `delegation.json`.
8. **Session.** If `resumeNext` is set and a Claude session exists, the call uses `--resume <sessionId>`; otherwise a new UUID is used with `--session-id`.
9. **Run** through the runner, streaming normalized events to `onNodeEvent`. Results from a stale invocation (token mismatch or run finished) are discarded.
10. **Verdict** (routing nodes, not in the plan phase): read from structured output, else `verdict.json`. If invalid, **one** corrective message is sent on the same session asking for exactly one of the allowed values. If still invalid the node fails: `Agent did not produce a valid routing verdict`.
11. **Delegation** (manager plan phase): read `assignments` (only known child ids with non-empty text). If invalid, one corrective retry; if still invalid the whole task text is assigned to **every** child and a warning is recorded.
12. **Usage** is summed into the node; `modelUsed` comes from the CLI's `init` event.
13. **Failure branch:** `cancelled` → node cancelled and return; `crash` with `attempts < transientRetries` (default 1) → re-queued at the front; anything else → `failNode` ([§4.8](#48-failure-handling-and-pause)).
14. **Plan phase success:** delegations are applied (§4.7) and the manager becomes `delegating`.
15. **`output.md` contract:** if the agent did not write it, the CLI's final text is written there and a warning is recorded.
16. **Blocked check:** if the node has a manager and wrote `blocked.md`, it fails with kind `blocked` and the file's text as message (so it is escalated, §4.7).
17. **Gate or complete:** `approvalGate` → `waiting_approval` and an `approval_request` chat message; otherwise `completeNode`.

## 4.6 Routing and loops

`completeNode` resolves the outgoing edges of a succeeded node:

- `delegate` edges are skipped (resolved when the manager planned).
- An edge **matches** if it has no `condition` or `condition.equals === node.verdict`.
- Non-loop edge: `active` if it matches, otherwise `dead`.
- Loop edge: if it does not match it is `dead`; if it matches it is collected.

For each matching loop edge:

| Situation                                   | Action                                                                                                                                                                                                               |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `loopCounts[edge] < maxIterations`          | Increment the counter, then **loop reset**: the source's `output.md` (≤ 12 KB) becomes `feedback` of the target; the target's forward closure is reset to `pending` with `iteration + 1`; `resumeNext = loop.resume` |
| count reached, `onExhausted: continue-to:X` | Edge `dead`; node X is **forced** (closure reset, `forced = true`, `feedFrom = [loop target]` so a Stopper uses that node's output)                                                                                  |
| count reached, `onExhausted: fail`          | The run fails: `Loop <edge> exhausted after N iterations.`                                                                                                                                                           |

A closure reset keeps each node's `claudeSessionId` and cumulative `usage`, aborts any running controller, removes it from the queue, bumps its token, and sets all edges leaving the closure to `pending`.

Example - the blog pipeline's review loop: Reviewer `revise` → loop edge to Writer (max 3, `continue-to:n9`, resume). Each iteration the writer sees the reviewer's numbered fixes as _Feedback (iteration N)_ and continues its previous Claude session; its previous files are archived in `.history/`.

## 4.7 Managers, children and escalation

Anything connected to an agent's **bottom port** makes that agent a manager. Validation guarantees each child has exactly one manager and no `flow` edges ([chapter 3](03-data-model.md#validation-rules-validateworkflow)). Managers can be nested.

```mermaid
sequenceDiagram
  participant M as Manager
  participant E as Engine
  participant C1 as Child A
  participant C2 as Child B
  E->>M: queued, phase = plan
  M-->>E: notes.md + {"assignments": {A: "…", B: ""}}
  E->>E: applyDelegations: A active, B dead → skipped
  E->>C1: run with Assignment + manager's notes.md
  C1-->>E: output.md (or blocked.md)
  E->>M: all children settled → phase = summarize (resume session)
  M-->>E: output.md (summary of reports + own notes)
```

**Plan phase.** The manager does its own part of the task, writes `notes.md` (not `output.md`) and returns assignments. Children it omits (or gives `""`) are not run; their edges become `dead` and they are `skipped`.

**Applying delegations.** For each child with a non-empty assignment: if it is already `running`/`queued`/`waiting_approval`/`succeeded` with the _same_ assignment it is kept; otherwise (and if it has already left `pending`) its closure is reset and it receives the new assignment. A child that is `failed` and gets no new assignment is `skipped` ("dropped by its manager").

**Summarize phase.** After all children settle the manager is resumed (same Claude session) with each child's report - their `output.md` if succeeded, else their error/report or `(not run)`. Its `output.md` is the result that flows through its right port. An approval gate on a manager applies to this final summary.

**Escalation.** If a child fails (any error kind except usage-limit, cancelled, interrupted) or writes `blocked.md`, `tryEscalate` looks for its manager in `delegating`, `queued` or `running` with fewer than `MAX_ESCALATIONS = 3` escalations. It stores the child's `report`, appends a message to the manager's `pendingReports`, and, if the manager is `delegating`, re-queues it for another plan phase (`iteration + 1`, `escalations + 1`). After three escalations the child's failure is handled like any other (§4.8).

## 4.8 Failure handling and pause

`failNode(node, error)`:

1. Mark the node `failed` with `error` and `errorKind`.
2. If the run is no longer `running`, only persist.
3. Try **escalation** (§4.7). On success the manager takes over; the run continues.
4. **Usage limit** (`errorKind: 'usage-limit'`): the run becomes `paused` with `Usage limit reached. Retry later.`; queued nodes go back to `pending` and are aborted; if nothing else is running the run concludes. The user presses **Retry now**, which calls `engine.resume` ([§4.9](#49-recovery-after-restart)).
5. Otherwise `onNodeFailure`:
   - `stop` → `failRun`: abort all controllers, mark `pending`/`queued`/`delegating`/`waiting_approval` nodes `cancelled`, run `failed`;
   - `continue` → outgoing edges become `dead`, evaluation continues.

What counts as a usage limit is decided by the runner's regex on the CLI's error text: `usage limit`, `rate limit`, `limit reached`, `too many requests`, `429`, `overloaded`, `quota` (case-insensitive). The pattern is broad: any failure message containing one of those strings pauses the run instead of failing it.

### Nodes interrupted by a cancel

`cancel()` and `failRun()` abort running child processes, mark every node that is `pending`, `queued`, `running`, `delegating` or `waiting_approval` as `cancelled` (setting `endedAt`), and conclude the run. Late results from the aborted invocations are discarded as stale. (Earlier versions left the interrupted node as `running`; fixed and covered by the `cancellation state` unit test.)

## 4.9 Recovery after restart

- **On activation** `ChatService.markInterrupted()` scans all chats; for each run whose status is `running` it sets the run to `interrupted` and every `running`/`queued` node to `failed` with `errorKind: 'interrupted'`, message `Interrupted by restart.`. (Despite a comment mentioning `paused`, paused runs are left alone.)
- **Resume** (`Resume` button for `interrupted`, **Retry now** for `paused`): `engine.resume(state, sessionDir)`:
  - if the run is live in memory it is returned unchanged;
  - nodes that are `running`, `queued`, or `failed` with kind `usage-limit`/`interrupted` become `pending` with `attempts: 0` and no error;
  - run status returns to `running`; `waiting_approval` nodes re-emit their approval request;
  - then `evaluate` + `settle`.
- Because each node keeps its `claudeSessionId`, an interrupted node is re-run from its prompt, not from the middle of the previous process.
- Resume requires a trusted workspace.

## 4.10 Approval gates

`decide(runId, nodeId, decision)` is only valid for a node in `waiting_approval`.

| Decision              | Effect                                                                                                |
| --------------------- | ----------------------------------------------------------------------------------------------------- |
| `approve`             | `completeNode` → outgoing edges resolve as for any succeeded node                                     |
| `reject` + `feedback` | `iteration + 1`, `attempts = 0`, `feedback` set, `resumeNext = true`, verdict cleared, node re-queued |

The UI's "Edit then approve" opens `output.md` in an editor tab; the user edits and saves it, then approves, and downstream agents read the edited file. "Stop run" calls `cancel`.

## 4.11 Re-run from a node

`ChatService.rerun` starts a **new** run (`rerunOf` = old id) from the old run's frozen workflow and agent snapshots. `StartOptions.seed = { state, fromNodeId, instructions }`:

- `R = downstreamClosure(fromNodeId)` (the node and everything forward-reachable);
- for nodes outside `R`: copy their state and (for agents) copy their working folder from the old run; copy the state of edges whose source is outside `R`;
- the target node gets `extraInstructions` (shown as _Additional instructions from the user_);
- `totalAgentRuns` and `loopCounts` restart at zero.

The old run must not be active. Like a fresh launch, a re-run is refused in Restricted Mode and shows the elevated-permission confirmation (`guardRun`, using the frozen run's agents). The new run re-uses the old task text and the chat's current attachments.

## 4.12 Stopper (end node)

`runStopper`:

1. Feeders = `feedFrom` if set (loop exhaustion), else the sources of `active` incoming edges that are agents. Their `output.md` files (each ≤ 40 KB) are concatenated, with `## <agent name>` headings when there is more than one. With no feeders the task text is used.
2. **Without `outputFormat`**: the text is written unchanged to `final/<stopperId>/output.md`.
3. **With `outputFormat`**: one extra Claude call (model and effort from `aiwa.defaultModel` / `aiwa.defaultEffort`, permissions `isolated`, no project access, no shell, network denied, `maxTurns: 10`, fresh session) rewrites the text into the requested format. If the call fails (other than usage-limit or cancel) the unformatted text is used and the node gets a warning. A usage-limit failure pauses the run.
4. The node becomes `succeeded` and `endReached = true`. Several Stoppers are allowed; the first one reached makes the run eligible to succeed, but other branches keep running until nothing is busy.

## 4.13 Prompt construction

### System prompt (`buildSystemPrompt`)

The agent body, then a generated section:

```text
---
## AIWA runtime contract (auto-generated)
- Your working folder: <agentDir>. Write ALL files here.
- You may read: <upstream dirs, attachments dir, project root if readable>.
- You must finish by writing `output.md` …      (omitted in a manager's plan phase)
- Do not attempt to access other paths.
```

plus, as applicable: manager instructions (plan: write `notes.md`, not `output.md`; summarize: write the final `output.md`), the `delegation.json` shape (when `--json-schema` is unavailable), the "write `blocked.md` instead of guessing" rule for children, and the `verdict.json` shape for routing nodes.

### User prompt (`buildUserPrompt`)

Sections in order, each only when relevant:

1. `# Task` - the chat message.
   - `# Chat recap (background)` - only when the run was started with "Pass chat recap", only for **entry agents** (agents fed directly by Start, not manager children), and only on a fresh Claude session (not when a loop resumes it). Marked as quoted data, not instructions.
2. `# Assignment from your manager "<name>"` - children only.
3. `# Reports from your child agents` + `# Your job now` (summarize) **or** `# You are a manager` with the child list (plan).
4. `# Inputs from upstream agents` - `## <agent> (<nodeId>) - folder: <dir>` followed by the truncated file.
5. `# Attachments` - absolute paths with sizes.
6. `# Feedback (iteration N)` - loop or rejection feedback.
7. `# Additional instructions from the user` - from a re-run.

### Size limits

| Item                                 | Limit                                                              |
| ------------------------------------ | ------------------------------------------------------------------ |
| Each upstream/child file in a prompt | 12 KB (`MAX_INPUT_BYTES`), then `[… truncated, full file: <path>]` |
| Each Stopper feeder                  | 40 KB                                                              |
| Loop feedback                        | 12 KB                                                              |
| Missing file                         | `(no output.md)`                                                   |

Agents can always read the complete file from the folder they were told about.

## 4.14 Limits and guards at a glance

| Guard                                    | Where                                                 | Default          | On breach                                       |
| ---------------------------------------- | ----------------------------------------------------- | ---------------- | ----------------------------------------------- |
| Concurrent agents                        | `aiwa.maxConcurrency`, workflow                       | 3                | Nodes wait in the queue                         |
| Total node executions per run            | `settings.maxTotalAgentRuns`                          | 30               | Run fails                                       |
| Loop iterations per edge                 | `loop.maxIterations`                                  | 1-50 (editor: 3) | `onExhausted`                                   |
| Manager escalations                      | `MAX_ESCALATIONS`                                     | 3                | Child failure handled normally                  |
| Transient crash retries                  | `transientRetries`                                    | 1                | Node fails                                      |
| Corrective retries (verdict, delegation) | in `runAgent`                                         | 1 each           | Node fails / task given to all children         |
| Per-invocation timeout                   | `limits.timeoutMinutes` or `aiwa.agentTimeoutMinutes` | 30 min           | Node fails with kind `timeout`                  |
| Turns per invocation                     | `limits.maxTurns`                                     | unset            | Only enforced if the CLI supports `--max-turns` |
