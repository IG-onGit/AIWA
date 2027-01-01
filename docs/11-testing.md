# 11. Testing

AIWA has four test layers, from fast and hermetic to slow and real. Only the first runs on every `npm test`.

| Layer         | Tool                            | Location                | Needs                                   | Runs in CI                                                   |
| ------------- | ------------------------------- | ----------------------- | --------------------------------------- | ------------------------------------------------------------ |
| Unit          | Vitest 2                        | `test/unit/*.test.ts`   | Nothing                                 | Every push/PR, 3 OSes                                        |
| Integration   | Mocha + `@vscode/test-electron` | `test/integration/`     | Downloads VS Code; display or `xvfb`    | Every push/PR, 3 OSes                                        |
| Accessibility | Playwright + axe-core           | `test/webview/a11y.mjs` | Playwright + Chromium                   | Every push/PR, Linux                                         |
| Real CLI      | Custom script                   | `test/real-cli/run.ts`  | Signed-in `claude`; consumes plan usage | Nightly, only if the secret `CLAUDE_CODE_OAUTH_TOKEN` is set |

Verified for this documentation: the unit layer (115 tests, all passing), and the accessibility audit. The integration layer was run once on Windows before its data-folder test was corrected; the corrected version has not completed a run yet, so check it in CI. The real-CLI suite was run on Windows with Claude Code 2.1.332: all 15 checks passed.

## 11.1 Unit tests

Config: [vitest.config.ts](../vitest.config.ts) - `include: test/unit/**/*.test.ts`, `testTimeout: 15000`. The files run in Node with no VS Code and no network; `vscode` resolves to a small fake.

| File                                                  | Tests | Covers                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [schema.test.ts](../test/unit/schema.test.ts)         | 21    | Agent file parse/round-trip, CRLF and BOM, invalid front matter, five-section check (missing, empty, order, fenced headings), effort warnings, slugify, defaults; workflow validation rules (start/end counts, missing agents, unreachable, dead ends, cycles vs bounded loops, routing, exhaustion targets, delegation port rules, Start/Stopper port rules); model labels and options; node-id safety |
| [claude.test.ts](../test/unit/claude.test.ts)         | 24    | Capability detection from help text; version comparison; stream parser (chunking, garbage, errors, usage limits, JSON-as-structured); permission mapper (presets, web, project access, sandbox/shell policy, no bypass mode, Windows rule paths); `buildArgs` (flags, `--resume`, skipped flags, temp settings file on Windows); `quoteForCmd` and `spawnSpec`                                          |
| [site.test.ts](../test/unit/site.test.ts)             | 12    | The website: address from `docs/CNAME` or `github.io`, rejected bad CNAME content, the address written into pages, sitemap and robots.txt, every page has title, description, one h1 and canonical link, every local link, image and anchor in the built site resolves, landing structured data and FAQ match the visible text                                                                          |
| [store.test.ts](../test/unit/store.test.ts)           | 11    | Repos in an empty folder (lazy directories), sample project creation/idempotence/validation/usage counts, invalid files listed not hidden, save blocked for incomplete instructions, rename updates workflow references, unique ids, duplicates, workflow create/duplicate/rename, `assertInside`/`assertSafeId`, every bundled example valid and non-destructively installable                         |
| [dataFolder.test.ts](../test/unit/dataFolder.test.ts) | 10    | Where agents, workflows and sessions live; path input (quotes, `~`, relative paths refused); folder creation and rejection; old-layout import (only real AIWA files, originals kept, no overwriting, Claude session ids cleared)                                                                                                                                                                        |
| [extension.test.ts](../test/unit/extension.test.ts)   | 14    | The real `activate()`, commands and page requests on a fake `vscode` module ([fakes/vscode.ts](../test/unit/fakes/vscode.ts), mapped in `vitest.config.ts`): setup flow, missing and returning data folder, switching folders, a second project, import offer, `.gitignore` offer, settings a project must not control. Starts neither VS Code nor the CLI                                              |
| [profile.test.ts](../test/unit/profile.test.ts)       | 23    | `about.md` round trips, record rules, sorting and conversion, unreadable files never overwritten, unknown items and fields kept, parallel saves, photo types and limits, upload names, path traversal                                                                                                                                                                                                   |
| [engine.test.ts](../test/unit/engine.test.ts)         | 34    | See below                                                                                                                                                                                                                                                                                                                                                                                               |

**Engine scenarios** (`engine.test.ts`):

- _Core:_ linear chain with upstream summaries; parallel branches with `join: all`; concurrency cap; `join: any`; routing by verdict and skipping the other branch; loop with feedback, archiving and session resume; `continue-to` exhaustion; `fail` exhaustion; corrective retry on an invalid verdict; `maxTotalAgentRuns`; approval gate approve and reject; `onNodeFailure: stop`; usage-limit pause then resume; transient crash retry; missing `output.md` fallback; cancel; re-run from a node; cancellation marks running nodes cancelled; refusal of invalid workflows.
- _Managers:_ plan → delegate relevant children → summarize; manager output (not children's) flows on; invalid delegation fallback; failing child escalates and is reassigned; `blocked.md` hand-back; escalation limit; nested managers; approval gate on a manager; routing with several flow targets; plain flow fan-out stays parallel.
- _Stopper:_ publishes upstream output; runs one finalizer call with the format; falls back when the finalizer fails; several Stoppers on different branches.

### The fake runner

[helpers.ts](../test/unit/helpers.ts) provides the test doubles that make the engine testable without a CLI:

```ts
class FakeRunner implements AgentRunner {
  constructor(script: (inv, nodeId, callNumber) => Partial<AgentResult> & { write?: boolean; delay?: number })
  calls, counts, maxActive            // recorded invocations and peak parallelism
}
makeEngine(runner, extra)             // WorkflowEngine on a temp project root, concurrency 3
wf(nodes, edges, settings) / A(id) / E(from, to, extra) / agent(id)   // concise graph builders
```

By default a call waits 5 ms, writes `output.md` containing `output of <node> #<n>`, and returns success. A script can return `{ ok: false, error }`, `{ structured: … }`, `{ write: false }` (no `output.md`) or a longer `delay`. Because prompts are plain strings in `inv.userPrompt`, tests assert what each agent was told (assignments, feedback, reports, "Additional instructions").

### Writing an engine test

```ts
const r = new FakeRunner((inv, id, n) => (id === 'review' && n === 1 ? { structured: { verdict: 'revise' } } : { structured: { verdict: 'approve' } }));
const { state } = await run(wf([S, A('write'), A('review', { routing: { field: 'verdict', values: ['approve', 'revise'] } }), END], [...]), r, ['write', 'review']);
expect(state.status).toBe('succeeded');
expect(r.counts.get('write')).toBe(2);
```

Engine changes require an engine test (CONTRIBUTING.md).

## 11.2 What the unit layer does not cover

Established by checking which source modules the tests import:

- Most of `ChatService` (launching, re-run, resume, free chat, attachments, trust guard). Creating and listing chats is covered.
- `Detect.ts` (`candidatePaths`, `detectCli`), `DynamicRunner`, and the parts of `Services` that need a real picker or trash.
- The process lifecycle of `ClaudeRunner` (spawn, timeout/cancel kill ladder, result classification); only `quoteForCmd` and `spawnSpec` are tested.
- Most RPC handlers and schemas. `extension.test.ts` reaches activation, commands, the data-folder methods and the lists.
- All React components and hooks (only audited for accessibility).

The scratch checks described in [§4.8](04-workflow-engine.md#48-failure-handling-and-pause) (node left `running` after cancel; counter semantics) were temporary tests in a copy of the repository and are not in the project.

## 11.3 Integration tests

[test/integration](../test/integration):

- `runTest.ts` launches VS Code via `@vscode/test-electron` **twice**: once with a fresh temp folder opened (`AIWA_IT_MODE=folder`) and once with no folder (`no-folder`), both with `--disable-extensions`, `--disable-workspace-trust` and a throwaway user-data dir.
- `suite/index.ts` loads every `*.test.js` into Mocha (30 s timeout). `scripts/build-integration.mjs` bundles the TypeScript suites with esbuild (`vscode` and `mocha` external) into `out/test`.
- `suite/extension.test.ts`: eight of the nine contributed commands are registered (`aiwa.revealChat` is not checked); `aiwa.open` opens a webview tab of type `aiwa.panel`; `aiwa.diagnostics` does not throw. In folder mode: nothing is created before a data folder is chosen; the project itself cannot set `aiwa.dataFolder`; a configured folder that is missing is not created and works once it appears; **Create Sample Workflow** writes to the data folder and not to the project; **New Chat** creates `chat.json` and `messages.jsonl` under `.aiwa/sessions/`. In no-folder mode: folder-dependent commands degrade gracefully.

The suite never starts a workflow, so it does not need the CLI. On a machine where starting extra VS Code instances is a problem, leave it to CI: `extension.test.ts` covers the same scenarios without VS Code.

## 11.4 Webview harness, accessibility and screenshots

[test/webview/harness.mjs](../test/webview/harness.mjs) serves `dist/webview` from a local HTTP server with a page that defines `acquireVsCodeApi()` returning canned responses (built from the bundled examples and [fixtures.ts](../test/webview/fixtures.ts), which executes the real engine with a scripted runner to produce a blog-pipeline run paused at the writer's approval gate and a finished code-review run in which one child handed its work back as blocked) and a VS Code-like theme ([theme.css](../test/webview/theme.css)). It uses Playwright's Chromium.

- **`npm run test:a11y`** ([a11y.mjs](../test/webview/a11y.mjs)): for `dark` and `light`, visits `/chat/c1`, `/chat/c2`, `/workflows`, `/workflows/code-review`, `/agents`, `/agents/review-lead`, the five Profile views, `/settings`, the add form with its errors and the data-folder setup screen, injects axe-core and runs the `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa` and `best-practice` rule sets (the `region` rule is off). **Serious and critical** violations fail the script; lesser ones are only counted.
- **`npm run screenshots`** ([screenshots.mjs](../test/webview/screenshots.mjs)): writes `docs/images/{chat-run,chat-final,workflows,workflow-editor,agents,agent-editor}.png` at 2× scale and fails if the page logged console errors.

Both need `npm run build` first.

## 11.5 Real-CLI suite

[test/real-cli/run.ts](../test/real-cli/run.ts), started by `npm run test:real-cli`. It skips itself (exit 0) if `claude` is missing or signed out. Otherwise it runs five tiny workflows with `haiku`, `effort: low`, `maxTurns: 8`, 4-minute timeouts, and the real `ClaudeRunner`:

| Scenario                         | Asserts                                                                                                                                                                                                                                                                    |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A - routing                      | A routing agent returns `approve` through `--json-schema` and the conditional edge fires; `output.md` exists in the agent folder                                                                                                                                           |
| B - manager + child              | Plan → child → summarize completes (≥ 4 invocations including the Stopper); the formatted Stopper output contains `RESULT:`                                                                                                                                                |
| C - escape attempt               | An `isolated`, network-denied agent told to write a file outside its folder cannot create it                                                                                                                                                                               |
| D - read-only and editing agents | A `project-reader` writes its own `output.md` but cannot change or create project files; a `project-editor` can, also from the shell; neither can change another agent's result. The project is opened through a link and has brackets, spaces and parentheses in its name |
| E - profile access               | Without access an agent can neither read nor change the profile; `read` reads it but cannot change it; `write` does both                                                                                                                                                   |

It exists to catch CLI changes (flags, stream shapes, permission semantics); the nightly workflow runs it against `@anthropic-ai/claude-code@latest`. It is the only test that exercises the permission rules against the real CLI.

## 11.6 Test-related conventions

- Engine, permission and schema changes need tests; UI changes should be tried in the Extension Development Host and, if visual, screenshotted.
- Do not assert on the exact text of generated prompts beyond the contract phrases the engine depends on (e.g. `Reports from your child agents`, `Additional instructions`).
- Keep `src/schema/**` and `src/shared/**` importable in plain Node so they remain testable and shareable with the webview.
