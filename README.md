<div align="center">

<h1><img src="branding/logo.png" alt="AIWA" height="72"></h1>

**The AI Workflow Admin for Claude Code.**<br>Design and run multi-agent workflows in VS Code - on top of the Claude Code CLI you already have.

Created by **[Irakli Gzirishvili](https://github.com/IG-onGit)**

<sub>**Disclaimer:** AIWA is an independent, community project. It is not made, endorsed, sponsored or owned by Anthropic or Claude AI. "Claude" and "Claude Code" are trademarks of Anthropic, PBC; AIWA only works with the Claude Code CLI you install yourself.</sub>

[![CI](https://github.com/IG-onGit/AIWA/actions/workflows/ci.yml/badge.svg)](https://github.com/IG-onGit/AIWA/actions/workflows/ci.yml)
[![CodeQL](https://github.com/IG-onGit/AIWA/actions/workflows/codeql.yml/badge.svg)](https://github.com/IG-onGit/AIWA/actions/workflows/codeql.yml)
[![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/IG-onGit/AIWA/badge)](https://securityscorecards.dev/viewer/?uri=github.com/IG-onGit/AIWA)
[![Marketplace](https://img.shields.io/visual-studio-marketplace/v/IrakliGzirishvili.aiwa?label=Marketplace)](https://marketplace.visualstudio.com/items?itemName=IrakliGzirishvili.aiwa)
[![Installs](https://img.shields.io/visual-studio-marketplace/i/IrakliGzirishvili.aiwa)](https://marketplace.visualstudio.com/items?itemName=IrakliGzirishvili.aiwa)
[![License: MIT](https://img.shields.io/github/license/IG-onGit/AIWA)](LICENSE)
[![Stars](https://img.shields.io/github/stars/IG-onGit/AIWA?style=flat)](https://github.com/IG-onGit/AIWA/stargazers)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

<img src="docs/images/workflow-editor.png" alt="AIWA workflow editor: a review lead delegating to three specialist agents" width="900">

</div>

AIWA is the AI Workflow Admin for Claude Code. Describe each **agent** in a Markdown file, wire agents together on a **canvas**, and launch the workflow from a **chat box**. A deterministic engine runs one `claude -p` process per agent - no LLM "orchestrator" deciding what happens next - and streams everything live into the chat.

- 🧩 **Agents are plain Markdown** (`agents/*.md`), shared by all your projects: name, model, effort, permissions and five mandatory sections. Git-friendly, hand-editable.
- 👤 **Your profile** (`profile/`): who you are, your entities, jobs, projects and subscriptions, as plain files. Off by default: you choose which agents and which chat messages may use it; otherwise it is blocked.
- 🕸️ **Visual workflows** (`workflows/*.json`): drag-and-drop canvas with parallel branches, conditional routing, bounded review loops and approval gates.
- 👥 **Managers & child agents:** hang agents under another agent's bottom port - it plans, delegates, collects their reports (including "I'm blocked"), re-plans, and passes a summary on.
- ■ **Stop nodes** end the run and can enforce an **output format** (e.g. strict JSON).
- 🔒 **Safe by default:** every agent is confined to its own folder, no shell unless you enable it (sandboxed where available), bypass-permissions mode is never used.
- 🔌 **Uses your Claude Code login** - AIWA never touches credentials.

> **Requirements:** [Claude Code](https://docs.claude.com/en/docs/claude-code) installed and signed in (`claude auth status`). Every agent run counts against your Claude plan's usage limits; costs shown are the CLI's own _estimates_. AIWA is an independent project that works with Claude Code; it is not affiliated with Anthropic.

## Screenshots

| Live run with approval gate                                | Finished run with final output                          |
| ---------------------------------------------------------- | ------------------------------------------------------- |
| ![Run card waiting for approval](docs/images/chat-run.png) | ![Finished code review run](docs/images/chat-final.png) |
| **Workflows**                                              | **Agent editor**                                        |
| ![Workflows](docs/images/workflows.png)                    | ![Agent editor](docs/images/agent-editor.png)           |

## Quick start

1. Install **AIWA** from the Marketplace / Open VSX (or `code --install-extension aiwa-<version>.vsix` from a [release](https://github.com/IG-onGit/AIWA/releases)).
2. Open a folder and click the **AIWA** icon in the activity bar - the full page opens next to the chat list.
3. The first time, choose a **data folder** for your agents, workflows and profile. All projects share it.
4. Run **AIWA: Add Example…** and pick one (see [`examples/`](examples/README.md)).
5. Start a chat → **Run Workflow** → describe the task → `Ctrl/Cmd+Enter`.

### Examples

| Example                                                   | Shows                                                                                       |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| [Blog pipeline](examples/blog-pipeline/README.md)         | fact-checking child agent, approval gate, review loop, formatted Stopper                    |
| [Code review team](examples/code-review/README.md)        | a lead delegating to security / performance / style reviewers with read-only project access |
| [Research team → brief](examples/research-team/README.md) | director + three researchers, editor, approval gate                                         |
| [Data report (JSON)](examples/data-report/README.md)      | attachments in, strict JSON out                                                             |

## How it works

```mermaid
flowchart LR
  Chat[Chat box] --> Start((Start))
  Start -->|left / top port| M[Manager agent]
  M -. bottom port: delegate .-> C1[Child agent]
  M -. delegate .-> C2[Child agent]
  C1 -. report .-> M
  C2 -. report / blocked .-> M
  M -->|right port: summary| N[Next agent]
  N --> S[[Stopper + output format]]
```

- **Ports.** Left/top receive input, right passes the result on, bottom connects child agents.
- **Manager lifecycle.** plan (delegate, notes in `notes.md`) → children run and report → manager is resumed to summarize into `output.md`. A child that fails or writes `blocked.md` hands work back; the manager reassigns, does it itself, or drops it (max 3 rounds).
- **Everything is files.** Agents, workflows and your profile live in one global data folder. Each run lives in the project's `.aiwa/sessions/<chat>/runs/<run>/` with a frozen snapshot of the workflow and agents, per-agent folders, raw logs and `final/` outputs.

## Safety model

|           |                                                                                                                                                                                                                    |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Never     | `--dangerously-skip-permissions` / bypass mode; shell strings (args arrays only)                                                                                                                                   |
| Per agent | working dir = its own run folder; `--add-dir` for allowed reads; file edits are refused outside the folders the agent may write to; `--restricted` when shell is off; `--permission-prompts none` so nothing hangs |
| Shell     | off by default; when enabled, Claude Code's sandbox is used where available (macOS/Linux/WSL). `aiwa.sandbox = required` refuses shell agents elsewhere                                                            |
| Workspace | Restricted Mode blocks runs; first run summarizes elevated agent permissions                                                                                                                                       |
| Webview   | nonce CSP; every request schema-validated; ids are safe file names                                                                                                                                                 |

Native Windows has no sandbox: an agent with Bash can change any of your files, even with a read-only preset. Keep Bash off or use a WSL remote. Report vulnerabilities privately - see [SECURITY.md](SECURITY.md).

## Settings

User settings only (a project cannot change them): `aiwa.dataFolder`, `aiwa.claudePath`, `aiwa.sandbox` (`auto|required|off`), `aiwa.loadUserClaudeConfig`.

User or project settings: `aiwa.autoOpenPanel`, `aiwa.maxConcurrency` (3), `aiwa.defaultModel` / `aiwa.defaultEffort`, `aiwa.agentTimeoutMinutes`, `aiwa.maxAttachmentMB`.

## FAQ

**Does AIWA need an API key?** No. It drives your locally installed, signed-in Claude Code CLI.

**Will it burn my usage limits?** Every agent invocation is a Claude Code run. Use the concurrency cap, per-workflow run caps and cheaper models (`haiku`) for simple agents. A usage-limit error pauses the run with a **Retry now** button instead of failing it.

**Which models are shown?** Aliases (`opus`, `sonnet`, `haiku`, `fable`) are labelled with the version they currently resolve to; run cards show the model the CLI actually used.

**Does it work on Windows / Remote-SSH / WSL?** Yes. The extension runs on the workspace side, so it uses the `claude` installed there.

**Where is my data?** In plain files: agents, workflows and your profile in the data folder you choose (the profile is not encrypted), chats and runs in the project's `.aiwa/` folder. AIWA offers to add `.aiwa/` to `.gitignore`. No telemetry.

**Can I still share agents through a project's repository?** Not automatically: AIWA only loads agents from your data folder, so a downloaded project cannot bring its own. You can keep the data folder itself in a Git repository.

## Develop

```bash
npm install            # also installs git hooks
npm run build && code .   # F5 → "Run AIWA (Extension Development Host)"
npm test               # engine tests use a fake runner - no subscription needed
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for all scripts (lint, integration, a11y, real-CLI nightly suite). Questions and ideas: [Discussions](https://github.com/IG-onGit/AIWA/discussions).

## Contributors

<a href="https://github.com/IG-onGit/AIWA/graphs/contributors"><img src="https://contrib.rocks/image?repo=IG-onGit/AIWA" alt="Contributors"></a>

## Star history

[![Star History Chart](https://api.star-history.com/svg?repos=IG-onGit/AIWA&type=Date)](https://star-history.com/#IG-onGit/AIWA&Date)

## License

© 2026 Irakli Gzirishvili
[MIT](LICENSE)
