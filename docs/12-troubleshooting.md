# 12. Troubleshooting

## 12.1 Where to look first

| Evidence                    | How to get it                                                                                  | Tells you                                                                                           |
| --------------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Diagnostics                 | Command **AIWA: Show Diagnostics**                                                             | OS, Node and VS Code versions, trust, CLI path/version/sign-in, sandbox support, all capabilities   |
| `AIWA` output channel       | _View → Output → AIWA_                                                                         | CLI detection lines, one `spawn` line per invocation, CLI stderr, engine errors, persist errors     |
| Run state                   | `.aiwa/sessions/<chat>/runs/<run>/run.json`                                                    | Run and per-node status, `error`, `errorKind`, `warning`, verdicts, iterations, usage, delegations  |
| System prompt actually sent | `…/runs/<run>/prompts/<nodeId>.system.md`                                                      | Agent body + runtime contract; the user prompt is reconstructible from `task.md` and upstream files |
| Raw CLI stream              | `…/runs/<run>/logs/<nodeId>.jsonl`                                                             | Every `stream-json` line, including tool calls and the final `result`                               |
| What the agent produced     | `…/runs/<run>/agents/<nodeId>_<agentId>/` (`output.md`, `notes.md`, `blocked.md`, `.history/`) | Results and earlier iterations                                                                      |
| Webview console             | _Developer: Open Webview Developer Tools_                                                      | UI exceptions, failed RPC calls                                                                     |

The node row in the run card shows the same `error`/`warning` text that is in `run.json`; hover the yellow **warning** badge to read it.

## 12.2 Setup and environment

| Symptom                                              | Likely cause                                                                                                              | Fix                                                                                                              |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Red pill: _Claude Code CLI not found…_               | `claude` not on the PATH seen by the extension host; with Remote-SSH/WSL the host is on the remote side                   | Install Claude Code where the workspace runs, or set `aiwa.claudePath`; click the pill to re-check               |
| Red pill: _Not signed in…_                           | `claude auth status` reports no login                                                                                     | Run `claude` in a terminal and log in; re-check                                                                  |
| Settings shows **unsupported - run `claude update`** | CLI older than 2.0.0                                                                                                      | `claude update`. Runs are not blocked by this badge, but flags may be missing                                    |
| A feature row in the capability table has ✗          | The CLI's `--help` lacks that flag                                                                                        | Update the CLI. See what each missing flag costs in [§5.3](05-claude-cli-integration.md#53-capability-detection) |
| "Open a folder to use AIWA" / empty page             | No workspace folder; only the first folder of a multi-root workspace is used                                              | Open a folder                                                                                                    |
| "Choose your data folder"                            | `aiwa.dataFolder` is empty (or not an absolute path)                                                                      | Browse to a folder or type a new path, then **Use this folder**                                                  |
| "Data folder not available"                          | The configured folder was deleted, renamed, or is on a disconnected drive                                                 | Reconnect it and press **Try again**, or choose another folder                                                   |
| Agents or workflows are missing in WSL / SSH         | Each machine has its own data folder                                                                                      | Choose one on the remote; copy or sync files yourself if you want the same agents                                |
| Workflow cannot run: _Restricted Mode_               | Workspace not trusted                                                                                                     | Trust the workspace                                                                                              |
| Chat list not updating after manual file edits       | Only `.aiwa/sessions/*/chat.json` and the files in the data folder are watched; some network drives send no change events | Run **AIWA: Refresh**                                                                                            |
| `format:check` fails on every file (Windows)         | CRLF working tree vs Prettier's LF default                                                                                | See the Windows note in [§10.3](10-development-guide.md#103-scripts)                                             |
| F5 opens an empty window or errors about the folder  | `launch.json` expects `../aiwa-playground`                                                                                | Create that sibling folder or edit the launch args                                                               |

## 12.3 Before and when starting a run

| Symptom                                                              | Cause                                                                        | Fix                                                                                                                |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| **Run** disabled, hint "Fix the workflow's validation errors"        | `validateWorkflow` reports errors (red bar in the editor)                    | Open the workflow; the bar lists problems; codes are in [§3.3](03-data-model.md#validation-rules-validateworkflow) |
| Workflow shows `invalid` in the list                                 | JSON or schema error                                                         | Open JSON; the tooltip shows the zod error path                                                                    |
| Agent shows `invalid` / won't save                                   | Bad front matter, or sections missing/empty/out of order                     | Use the checklist in the agent editor; all five `# ROLE` … `# OUTPUT` headings are required                        |
| Run refused: _Workflow is invalid: …_                                | Engine re-validates against the agents that exist now (e.g. a deleted agent) | Fix the named problem                                                                                              |
| Run cancelled right after a modal                                    | You declined the elevated-permission confirmation                            | Re-run and choose **Run**                                                                                          |
| Node fails at once: _Shell access requires the Claude Code sandbox…_ | `aiwa.sandbox = required` on a platform without sandbox (native Windows)     | Use WSL/macOS/Linux, switch to `auto`, or disable shell for that agent                                             |

## 12.4 While and after a run

| Symptom                                                                  | Cause                                                                                                                         | What to do                                                                                                            |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Run **paused**, _Usage limit reached. Retry later._                      | CLI error text matched the limit pattern (`usage limit`, `rate limit`, `429`, `overloaded`, `quota`, …)                       | Wait, then **Retry now**. If the text was not really a limit, check `errorKind` and the node's log                    |
| Run **interrupted**                                                      | VS Code or the extension host restarted during the run                                                                        | **Resume**: interrupted nodes restart from their prompt                                                               |
| Run **failed**: _finished without reaching an End node_                  | No Stopper succeeded: a routing value had no edge, all paths were skipped, or failures on `continue` mode starved the Stopper | Inspect node statuses (`skipped`, `failed`); add edges for every routing value (the editor warns `routing-uncovered`) |
| Run **failed**: _Reached the limit of N agent runs_                      | `maxTotalAgentRuns` exceeded, often by loops                                                                                  | Lower loop iterations, or raise the cap in workflow settings. The counter counts node executions, not CLI calls       |
| Run **failed**: _Loop … exhausted after N iterations_                    | `onExhausted: fail`                                                                                                           | Use `continue-to:<node>` or raise `maxIterations`                                                                     |
| Node error _Agent did not produce a valid routing verdict_               | Answer was not one of `routing.values` twice                                                                                  | Make the agent's `# OUTPUT`/`# RULES` name the exact values; check the CLI supports `--json-schema`                   |
| Manager warning _no valid delegation; the task was given to every child_ | Plan phase returned no usable `assignments` twice                                                                             | Tell the manager (in `# OUTPUT`) to delegate by child id; check the `--json-schema` capability                        |
| Node warning _output.md was missing; the final answer was used_          | The agent finished without writing `output.md`                                                                                | Strengthen `# OUTPUT`; update Claude Code if it keeps happening                                                       |
| Child shows "↩ Reported to manager"                                      | Child failed or wrote `blocked.md`; its manager is re-planning (max 3 times)                                                  | Read the report; adjust the child's instructions or the manager's `# RULES`                                           |
| Node _Agent timed out._                                                  | Exceeded `limits.timeoutMinutes` or `aiwa.agentTimeoutMinutes` (30)                                                           | Raise the limit or split the task                                                                                     |
| Node `crash`: _claude exited with code N_ / _Could not start claude_     | Process died with no `result` event, or the executable vanished                                                               | Check the AIWA output channel (stderr is logged); one automatic retry already happened                                |
| Agent ignores its instructions                                           | CLI lacks `--append-system-prompt-file`, so the agent body is not delivered                                                   | Check the capability table; update the CLI                                                                            |
| `maxTurns` has no effect                                                 | CLI lacks `--max-turns` (true for 2.1.332)                                                                                    | Use timeouts; no workaround in AIWA                                                                                   |
| Web research returns nothing                                             | `network: denied` on the agent                                                                                                | Enable web access for the agent; a child can write `blocked.md` instead of guessing                                   |
| Agent's edit was refused                                                 | The file is outside the folders the agent may write to                                                                        | Use `project-editor`, or `custom` with `writeDirs`                                                                    |
| Agent cannot see the project                                             | Preset `isolated` / `session-reader`                                                                                          | Use `project-reader` or `project-editor`                                                                              |
| Stopper output not in the requested format                               | The formatting call failed; node has a warning                                                                                | Read the warning; the unformatted text was used                                                                       |

## 12.5 Cost and usage

- Every agent invocation, every corrective retry, each manager phase and each formatting Stopper is a separate Claude Code run against your plan.
- The cost figure on the run card is the CLI's own estimate and is labelled as such.
- To reduce usage: lower `aiwa.maxConcurrency`, use `haiku` for simple agents, reduce loop iterations, set per-agent `timeoutMinutes`, and avoid unnecessary managers.

## 12.6 Resetting and cleaning

| Goal                                | How                                                                                                      |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Delete one chat and its runs        | Tree item → **Delete Chat** (moves `.aiwa/sessions/<chat>/` to the trash; refused while a run is active) |
| Wipe all history                    | Delete the project's `.aiwa/` folder; agents and workflows are untouched                                 |
| Remove stray temp folders           | `.aiwa-tmp` inside an agent folder is deleted when its process ends; a crash can leave one behind        |
| Keep chats and runs out of git      | Accept the one-time `.gitignore` offer, or add `.aiwa/` yourself                                         |
| Move agents and workflows elsewhere | Copy the folder yourself, then **Settings → Data folder → Change folder**                                |
| Start from examples                 | **AIWA: Add Example…** (never overwrites existing files)                                                 |

## 12.7 Reporting a bug

Open an issue with the _Bug report_ form and paste the **AIWA: Show Diagnostics** output (it contains no file contents). For vulnerabilities use the private advisory link in [SECURITY.md](../SECURITY.md); do not open a public issue.
