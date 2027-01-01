# 8. Webview UI

Source: [webview/](../webview). A single-page React 18 app built by Vite into `dist/webview/index.js` + `index.css` (+ the codicon font) and loaded into one VS Code webview panel.

## 8.1 Structure

```text
webview/
├─ index.html                 Dev/entry HTML (the host generates its own HTML in production)
├─ vite.config.ts             Single-file output, no code splitting, no module preload
├─ tsconfig.json              Includes ../src/shared, ../src/schema, StreamParser, Capabilities
└─ src/
   ├─ main.tsx                Renders <App/>, imports codicons + styles, posts 'ready'
   ├─ App.tsx                 Top bar, tab routing, CLI pill, no-folder state, data-folder setup
   ├─ bridge.ts               acquireVsCodeApi wrapper: call(), onEvent(), ready()
   ├─ hooks.ts                useHost, useEvent, useToast, errMsg
   ├─ i18n.ts + locales/en.json  Minimal catalogue (see §8.7)
   ├─ styles.css              One stylesheet built on VS Code theme variables
   ├─ components/
   │  ├─ ui.tsx               Icon, Toast, Menu, Empty, CoverSvg, ModelSelect, ago()
   │  ├─ DataFolder.tsx       Data-folder form (setup screen and Settings)
   │  └─ RunCard.tsx          Live run view: mini graph, node rows, approval, final output
   └─ routes/
      ├─ Chat.tsx             Transcript, composer, run cards, free chat
      ├─ Workflows.tsx        Card grid of workflows
      ├─ WorkflowEditor.tsx   React Flow canvas + palette + inspector + validation bar
      ├─ Agents.tsx           Table of agents
      ├─ profile/             Profile page: view switch, User view with auto-save, record lists, form dialog
      ├─ AgentEditor.tsx      Form + instruction editor with section checklist
      └─ Settings.tsx         Settings and CLI capability table
```

The build uses `inlineDynamicImports`, fixed file names (`index.js`, `index.css`) and `modulePreload: false`, because the host references those exact names when it builds the HTML ([AiwaPanel.html()](../src/panel/AiwaPanel.ts)). The bundle is about 697 KB (222 KB gzip) in the verified build, dominated by React Flow and react-markdown.

## 8.2 Routing and shell

There is no router library. `useRoute()` keeps a string route such as `/chat/<id>`, `/workflows/<id>`, `/agents/new`, `/settings`, initialized from `vscode.getState()` (so the page survives a hidden/revealed panel) and persisted on every change. `navigate` events from the host call the same setter.

| Route                                    | Component                   | Notes                                                                           |
| ---------------------------------------- | --------------------------- | ------------------------------------------------------------------------------- |
| `/chat`                                  | `ChatPage`                  | Redirects to the most recent chat, or shows "Start a chat"                      |
| `/chat/<chatId>`                         | `Chat`                      | `key` = chat id so state resets per chat                                        |
| `/workflows`                             | `WorkflowsPage`             |                                                                                 |
| `/workflows/<id>`                        | `WorkflowEditor`            |                                                                                 |
| `/agents`, `/agents/<id>`, `/agents/new` | `AgentsPage`, `AgentEditor` | `new` maps to `id = null`                                                       |
| `/profile`, `/profile/<view>`            | `ProfilePage`               | `entities`, `jobs`, `projects`, `subscriptions`; anything else is the User view |
| `/settings`                              | `SettingsPage`              |                                                                                 |

`App` loads `state.get` once and renders the top bar (four tabs with `role="tab"`, a **CLI pill** and a settings button). When `folder` is null it shows an "Open a folder" call-to-action instead of any page. When `dataFolderReady` is false it shows `SetupPage` instead of every page except Settings: a path field, **Browse…** and **Use this folder**. If a folder was configured but cannot be reached (unplugged drive, deleted), the same screen says so, keeps the path filled in and offers **Try again**. The pill is green when the CLI is found, signed in and supported, red otherwise; clicking it calls `cli.refresh`.

`state.get` reloads on every `settings` event, so a changed data folder or newly granted workspace trust shows up without reopening the panel.

## 8.3 Data access pattern

`useHost(method, params, scopes, deps)` is the one data-fetching hook:

- calls the RPC on mount and when `method`, serialized `params` or `deps` change;
- ignores out-of-order responses with a sequence counter;
- re-fetches when a `changed` event arrives whose `scope` is in `scopes` (for example the agents table lists `['agents', 'workflows']`);
- returns `{ data, error, loading, reload, setData }` - `setData` lets a page patch the cached value optimistically (the chat uses it to merge live events).

Mutations are plain `await call(...)` followed by `reload()` or a toast; errors use `errMsg()` and appear in a toast that stays 7 s (errors) or 2.5 s (success).

## 8.4 Chat page

[Chat.tsx](../webview/src/routes/Chat.tsx) combines persisted history with live events.

- **History** comes from `chats.get` (messages + all runs). Live updates arrive as `chatMessage` (appended, deduplicated by id), `run` (replace the matching run) and `nodeEvent` (appended to a per-`runId:nodeId` buffer, last 200 kept).
- **Transcript** renders `user_message`, `assistant_message`, `run_started` (task bubble + `RunCard`) and `attachment_added`; other message types are persisted but not drawn. The log region is `role="log"` with `aria-live="polite"`.
- **Composer** has three modes (the two run modes have a **Pass chat recap** checkbox next to their selector, remembered for each chat in `localStorage`; Run agent and Run workflow also tell the chat when they are summarising): _Run Agent_ (agent selector; runs one agent on its own, with the same run card, permission confirmation and result message as a workflow), _Run Workflow_ (workflow selector; disabled until the selected workflow is valid and has no error-level issues) and _Run Message_ (disabled while a free-chat answer streams). `Ctrl/Cmd+Enter` sends. A workflow chosen from the Workflows page ("Run in new chat") is handed over through `sessionStorage['wf:<chatId>']`.
- **Use my profile** (Run Message only, remembered for each chat in `localStorage`) sends `profile: true`, which lets Claude read the profile folder for that message.
- **Attachments**: the Attach button calls `chats.attach` without paths (native picker); dropping files from the VS Code explorer reads `text/uri-list`, converts `file://` URIs to paths (including Windows drive letters) and sends them.
- **Free-chat controls** in the header: model (`ModelSelect`) and effort (restricted to levels the model supports).
- **Banner** when the workspace is untrusted.

### Run card

[RunCard.tsx](../webview/src/components/RunCard.tsx):

| Part           | Content                                                                                                                                                                                      |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Header         | Workflow name, run status badge, "re-run of …", buttons: **Retry now** (paused) / **Resume** (interrupted), **Stop run**, **Open run folder**                                                |
| `MiniGraph`    | SVG of the frozen workflow; nodes coloured by status class `st-<status>`, edges by `pending/active/dead`; delegation edges drawn bottom→top                                                  |
| Node rows      | One per agent node: status icon (spinner while running), agent colour, model actually used, node id, iteration, verdict, warning badge, duration and turns                                   |
| Row details    | Error, "waiting for child agents", "↩ Reported to manager: …", assignment, delegation summary with re-plan count                                                                             |
| Approval panel | Shown for `waiting_approval`: rendered `output.md`, **Approve**, **Edit then approve** (opens the file, then **Done - approve**), **Reject with feedback**, **Stop run**                     |
| Expanded row   | Live timeline (last 60 events: tool calls, results, text), rendered output, **Folder**, **output.md**, **Agent**, **Re-run from here** (+ optional instructions) when the run is not running |
| Final output   | For each succeeded Stopper: rendered `final/<id>/output.md`, with a warning badge if formatting failed                                                                                       |
| Footer         | Invocation count, summed duration, turns and the CLI's estimated cost labelled "CLI estimate, not a bill"                                                                                    |

Keyboard: node headers are `role="button"` with `tabIndex=0` and respond to Enter.

## 8.5 Workflow editor

[WorkflowEditor.tsx](../webview/src/routes/WorkflowEditor.tsx) wraps `@xyflow/react`.

**Model mapping.** `toRF()` converts the `Workflow` into React Flow nodes/edges and `fromRF()` converts back on save. Domain data stays in `data.node` / `data.edge`; the editor never stores React Flow-specific fields in the file. Edge handles: `out` (right), `in-l` (left), `in-t` (top), `delegate` (bottom). Delegation edges are drawn purple (`--delegate`) and labelled "delegates"; loop edges are dashed, animated and labelled `↻ ≤N`; conditions show as `= <value>`.

**Node components.** `AgentCard` shows the agent name (or `missing: <id>`), model label, effort, and markers: 👥 manager, 🛡 approval gate, ⑂ routing, `any` join. Start has only an output handle; Stopper only input handles.

**Canvas behaviour**

| Feature           | Detail                                                                                                                                                                                   |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Add agents        | Drag from the palette (MIME `application/aiwa-agent`) or double-click; **Stopper node** and **New agent…** buttons                                                                       |
| Connect           | Drag between handles; `isValidConnection` blocks self-loops, connections into Start, and bottom-port edges to non-agents                                                                 |
| Undo / redo       | Snapshot stacks of `{nodes, edges}` JSON, max 100; `Ctrl/Cmd+Z`, `Ctrl/Cmd+Shift+Z` / `Ctrl+Y`                                                                                           |
| Copy / paste      | Agent nodes only; pasted with +40 px offset and new ids                                                                                                                                  |
| Keyboard          | Arrow keys nudge selection by 5 px (20 with Shift); Delete/Backspace remove; Shift multi-selects; `Ctrl/Cmd+S` saves; snap grid 10 px                                                    |
| Auto-layout       | Children (bottom-port targets) are placed beneath their manager recursively (150 px per level); everything else is laid out left→right with `dagre` (loop and delegation edges excluded) |
| Start node        | Cannot be deleted                                                                                                                                                                        |
| Live validation   | `validateWorkflow` runs on every change using the same function as the host. Errors tag the node (red outline) and fill the bottom bar; warnings are listed                              |
| Conflict handling | `changed/workflows` events re-read the file; if it is newer: reload silently when clean, otherwise show **Reload / Keep mine / Compare…**                                                |
| Save              | `WorkflowSchema.parse` then `workflows.save`; saving with errors is allowed and reported as "Saved as draft - fix errors before running"                                                 |

**Inspector** (right panel) edits whichever item is selected:

- _Agent node_: agent selector, model override (`ModelSelect`), effort override, **Approve result** (the `approvalGate` setting), **Start when** (the `join` setting: _All active inputs are done_ / _First input arrives_), conditional routing (field + comma-separated values), and a manager explanation when applicable.
- _Edge_: condition (limited to the source's routing values), loop toggle with max iterations (1-50), "when exhausted" (`fail` or `continue to <node>`), and "resume agent's Claude session".
- _Delegation edge_: read-only explanation.
- _Stopper_: output-format textarea.
- _Nothing selected_: workflow description, `maxConcurrency`, `maxTotalAgentRuns`, `onNodeFailure`, and a port legend.

Theme: `colorMode` follows `body.vscode-light`; styles use `--vscode-*` variables.

## 8.6 Other pages

- **Workflows** - searchable, sortable (modified/name/agent count) card grid with `CoverSvg` thumbnails (graph drawn with agent colours), validity badges, and a menu: Open, Run in new chat, Duplicate, Open JSON, Delete. Empty state offers New workflow, Create sample workflow, Browse examples.
- **Agents** - searchable, sortable table: name + colour dot + description, model label, effort, number of workflows using it, preset, modified time; `invalid`/`warning` badges; menu: Edit, Duplicate, Open .md, Delete.
- **Agent editor** - two columns. Left: name, description, model, effort (unsupported levels disabled and adjusted on save), colour, limits, permissions fieldset (project access, profile access, shell, web access, custom-only directory and shell-pattern lists, extra denied tools). Right: a **five-section checklist** (✓ present, non-empty, in order), a Markdown editor and a preview. Save is disabled until a name exists and all five sections are valid; `Ctrl/Cmd+S` saves; renaming an agent renames the file and updates workflows. The editor cannot edit `outputSchema` (it always writes `null`), so use the file for that. If the file changes on disk (another window, a text editor), a clean editor reloads it and an editor with unsaved changes shows **Reload / Keep mine**.
- **Profile** - a switch at the top right chooses the view; `/profile` is the User view.
  - _User_: photo, name, role and About on the left, links and files on the right. Text saves itself 800 ms after typing stops, and at once when a field, the view or the page is left. [autosave.ts](../webview/src/routes/profile/autosave.ts) keeps unsaved text outside React, so it survives switching pages and a failed save. It sends only changed fields, and a change made elsewhere is shown unless that field has unsaved text. A complete link left in the blank row is added when the row loses focus.
  - _Entities, Jobs, Projects, Subscriptions_: one implementation ([RecordsView.tsx](../webview/src/routes/profile/RecordsView.tsx), [RecordDialog.tsx](../webview/src/routes/profile/RecordDialog.tsx)). `VIEWS` holds what differs: fields, table columns and two-field rules. All four are tables like the Agents page: the main text with its description under it, then the columns of that list, and a menu (Edit, Delete). A click on a row opens the form. Each `VIEWS` entry lists its columns. The form is a native `<dialog>`; it closes with ×, Escape or a click that began and ended outside.
- **Settings** - the data folder form, every other setting from [chapter 9](09-configuration-and-commands.md), the CLI path/version/auth rows, a table of capabilities with the hint for the four that have one, **Re-check CLI** and **Create sample workflow**.

## 8.7 Internationalization

`t(key, vars)` looks up `locales/<lang>.json` chosen from `navigator.language` (exact, then the base language) and falls back to `en.json`. Only the top bar, CLI pill and "no folder" screen currently use it; the rest of the UI strings are literals in the components. Adding a language means adding a catalogue file and moving the remaining literals into it. Extension-level strings (commands, settings) are localizable through `package.nls.json`.

## 8.8 Styling and accessibility

- One stylesheet, [styles.css](../webview/src/styles.css), using VS Code theme variables for foreground, background, borders, inputs, buttons and status colours; `--delegate` is the only custom colour variable besides agent colours.
- Codicons come from `@vscode/codicons` and are marked `aria-hidden`.
- Interactive rows use real buttons or `role="button"` with keyboard handlers; menus use `aria-haspopup`/`aria-expanded`; toasts use `role="status"`; the transcript is an `aria-live` log.
- CI runs axe-core against twelve routes, an open form and the setup screen in dark and light themes and fails on serious or critical violations ([chapter 11](11-testing.md)).

## 8.9 Working on the UI without VS Code

`test/webview/harness.mjs` serves `dist/webview` with a mocked `acquireVsCodeApi` and fixture data built from the bundled examples, so the real bundle can be driven by Playwright. It powers `npm run test:a11y` and `npm run screenshots` (which writes `docs/images/*.png`). The README references those images; the folder is generated and currently empty in the working tree.
