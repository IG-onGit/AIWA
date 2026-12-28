# Contributing to AIWA

Thanks for helping! AIWA is a VS Code extension that runs multi-agent workflows on top of the Claude Code CLI.

## Quick start

```bash
git clone https://github.com/IG-onGit/AIWA && cd AIWA
npm install            # also installs git hooks (husky)
npm run build
code .                 # press F5 → "Run AIWA (Extension Development Host)"
```

Useful scripts

| Script                            | What it does                                                                          |
| --------------------------------- | ------------------------------------------------------------------------------------- |
| `npm test`                        | unit tests (engine tests use a fake runner: no Claude subscription needed)            |
| `npm run typecheck`               | host + webview type-check                                                             |
| `npm run lint` / `npm run format` | ESLint / Prettier                                                                     |
| `npm run test:integration`        | VS Code integration tests (downloads VS Code; needs a display or `xvfb-run` on Linux) |
| `npm run test:a11y`               | axe accessibility checks of the webview (needs Playwright + Chromium)                 |
| `npm run screenshots`             | regenerate `docs/images/*`                                                            |
| `npm run examples`                | regenerate `examples/` from `src/store/examples.ts`                                   |
| `npm run test:real-cli`           | opt-in: runs a tiny workflow against your real, signed-in `claude` (uses your plan)   |

## Project layout

`src/engine` scheduler & state machine · `src/claude` CLI detection/runner/stream parser · `src/permissions` agent permission → CLI flags · `src/store` file-backed repos · `src/schema` zod schemas + graph validation · `src/panel`, `src/sidebar` VS Code UI · `webview/` React + React Flow app · `test/` unit, integration, real-CLI, webview.

## Ground rules

- **Conventional Commits** (`feat:`, `fix:`, `docs:`, `chore:` …) - enforced by commitlint, keeps the history readable.
- Add or update tests with every behavior change. Engine changes need an engine test.
- Never use `--dangerously-skip-permissions` or shell strings to spawn processes (args arrays only).
- Keep the safety model intact: anything that widens an agent's permissions needs discussion in an issue first.
- UI text must be keyboard-accessible and use VS Code theme variables (no hard-coded colors for text/background).
- One topic per PR; fill in the PR template.

## Reporting bugs / proposing features

Use the issue forms. For security issues see [SECURITY.md](SECURITY.md) - do **not** open a public issue.
