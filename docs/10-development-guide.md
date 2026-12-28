# 10. Development guide

## 10.1 Prerequisites

| Need            | Notes                                                                                   |
| --------------- | --------------------------------------------------------------------------------------- |
| Node.js         | CI uses Node 22. Node 24 was used to verify these docs. The host bundle targets Node 18 |
| npm             | `package-lock.json` is committed; use `npm ci` for clean installs                       |
| VS Code ≥ 1.90  | To run the extension; integration tests download their own copy                         |
| Claude Code CLI | Only for manual end-to-end work and `test:real-cli`. Unit tests do not need it          |

## 10.2 First run

```bash
git clone https://github.com/IG-onGit/AIWA && cd AIWA
npm install              # also installs git hooks (husky)
npm run build            # host bundle + webview bundle into dist/
code .                   # F5 → "Run AIWA (Extension Development Host)"
```

[.vscode/launch.json](../.vscode/launch.json) opens the Extension Development Host on **`${workspaceFolder}/../aiwa-playground`**, a sibling folder. Create it first (an empty folder is fine) or edit the launch configuration. The pre-launch task runs `npm run build`. For a faster host loop use `npm run watch:host` (the webview must still be rebuilt with `npm run build:webview` after UI changes; there is no dev server wiring in the launch configuration).

Useful debugging aids:

- **AIWA output channel** - CLI detection, spawn lines, stderr, engine failures.
- **Developer: Open Webview Developer Tools** - console and DOM of the React app.
- **`.aiwa/sessions/<chat>/runs/<run>/`** (in the opened project) - `run.json`, `prompts/*.system.md`, `logs/*.jsonl` and each agent's folder show exactly what was sent and produced.
- **AIWA: Show Diagnostics** - environment and capability report.

## 10.3 Scripts

| Script                            | What it does                                                                                                     |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `npm run build`                   | `build:host` (esbuild → `dist/extension.js`, minified, sourcemap) then `build:webview` (Vite → `dist/webview/`)  |
| `npm run watch:host`              | esbuild in watch mode, unminified                                                                                |
| `npm run typecheck`               | `tsc -p tsconfig.json --noEmit` (host + tests) and `tsc -p webview/tsconfig.json --noEmit`                       |
| `npm test`                        | `vitest run` - unit tests in `test/unit/**`                                                                      |
| `npm run lint`                    | ESLint over the repo (ignores `dist`, `out`, `node_modules`, `docs/images`, `examples`)                          |
| `npm run format` / `format:check` | Prettier write / check                                                                                           |
| `npm run examples`                | Regenerates `examples/` from [src/store/examples.ts](../src/store/examples.ts) and formats it                    |
| `npm run site:images`             | Redraws `github-preview.png`, `og-image.png` and `social.png` in `docs/assets/` (needs Playwright)               |
| `npm run site`                    | Builds the website from `docs/` into `_site/` (see [§10.9](#109-the-website))                                    |
| `npm run test:integration`        | Bundles the Mocha suites into `out/test` and runs them in a downloaded VS Code twice (with and without a folder) |
| `npm run test:a11y`               | axe-core audit of the webview in dark and light themes (needs Playwright + Chromium)                             |
| `npm run screenshots`             | Writes `docs/images/*.png` from the mocked-host harness (needs a prior `npm run build`)                          |
| `npm run test:real-cli`           | Opt-in end-to-end suite against your signed-in `claude` (small `haiku` runs, uses plan usage)                    |
| `npm run package`                 | Build, then `vsce package --no-dependencies` → `.vsix`                                                           |

Verified in a clean checkout: `npm test` (115 passing), `npm run typecheck` (clean), `npm run lint` (0 errors, 5 warnings: `react-hooks/exhaustive-deps` in `webview/src/components/RunCard.tsx` and `webview/src/hooks.ts`, plus one unused `eslint-disable` directive in `hooks.ts`), `npm run build`.

**Windows note.** `format:check` fails on every file in a working tree checked out with `core.autocrlf=true` (CRLF endings) because Prettier's default is LF, while [.editorconfig](../.editorconfig) asks for LF and the repository has no `.gitattributes`. Confirmed in the scratch copy: `prettier --end-of-line crlf --check` passes for the same files. CI runs on LF checkouts. Either set `core.autocrlf=input`, add a `.gitattributes` with `* text=auto eol=lf`, or format with `--end-of-line auto` locally.

## 10.4 Build pipeline

```mermaid
flowchart LR
  TS["src/**/*.ts"] -->|esbuild bundle, cjs, node18, external: vscode| EXT[dist/extension.js]
  TSX["webview/src/**"] -->|Vite + React plugin| WV["dist/webview/index.js + index.css + assets/codicon.ttf"]
  EXT & WV & MEDIA[media/**] & PKG[package.json, nls, README, CHANGELOG, LICENSE] -->|vsce package --no-dependencies| VSIX[aiwa-x.y.z.vsix]
```

- esbuild bundles `zod`, `yaml` and `tree-kill` into `dist/extension.js`; `vsce --no-dependencies` therefore skips `node_modules`. [.vscodeignore](../.vscodeignore) is an allow-list (`**` excluded, then `dist/**`, `media/**`, manifest files, README, CHANGELOG, LICENSE and three `node_modules` folders). **`docs/` is not packaged.**
- Two TypeScript projects exist: the root one (`module: commonjs`, includes `src` and `test`) and the webview one (`module: ESNext`, `moduleResolution: Bundler`, DOM libs). Shared folders are compiled by both, so they must not import Node or `vscode` APIs.
- The `vscode` module is `external` in every esbuild invocation (host, integration tests, generators).

## 10.5 Code conventions

- **Formatting:** Prettier (`singleQuote`, `printWidth: 140`, `trailingComma: all`, `semi`), 2-space indent, LF, final newline (`.editorconfig`; Markdown keeps trailing whitespace).
- **Linting:** ESLint with `typescript-eslint` recommended rules; `no-explicit-any` is off, unused variables must be prefixed `_`, empty `catch {}` is allowed, `react-hooks/rules-of-hooks` is an error and `exhaustive-deps` a warning in `webview/`.
- **Commits:** Conventional Commits, enforced by commitlint in the `commit-msg` hook; the `pre-commit` hook runs `lint-staged` (Prettier on staged `ts, tsx, mjs, json, yml, yaml, md`; ESLint `--fix` on `ts, tsx, mjs`).
- **Ownership:** `.github/CODEOWNERS` assigns everything to the maintainer, and `src/permissions/`, `src/engine/`, `.github/` explicitly.
- **PR template** asks: typecheck + lint + tests pass, tests added, tried in the Extension Development Host, no widened permissions without prior discussion, docs updated.
- **Hard rules** from [CONTRIBUTING.md](../CONTRIBUTING.md): never use `--dangerously-skip-permissions`, never build shell strings to spawn processes, keep the safety model intact, make UI keyboard-accessible and theme-variable based.

## 10.6 Continuous integration and release

| Workflow               | Trigger                                 | What it does                                                                                                                                                                |
| ---------------------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ci.yml`               | push to `main`, pull requests           | Matrix Linux/macOS/Windows on Node 22: `format:check`, `lint`, `typecheck`, `test`, `build` (+ `vsce package` on Linux). Then `integration` (xvfb on Linux) and `a11y` jobs |
| `pages.yml`            | push to `main` touching `docs/`, manual | Builds the website with `scripts/build-site.mjs` and deploys it to GitHub Pages (Settings → Pages → Source: GitHub Actions)                                                 |
| `codeql.yml`           | push/PR to `main`, weekly               | CodeQL `security-extended` for JavaScript/TypeScript                                                                                                                        |
| `scorecard.yml`        | push, weekly, branch-protection changes | OpenSSF Scorecard, SARIF uploaded                                                                                                                                           |
| `nightly-real-cli.yml` | daily 03:17 UTC, manual                 | If secret `CLAUDE_CODE_OAUTH_TOKEN` exists: install the latest CLI and run `test:real-cli` to catch flag/stream changes; otherwise does nothing                             |
| `community.yml`        | PR/issue events, daily                  | Labeler (by path, see `.github/labeler.yml`), first-interaction welcome, stale policy (60 days + 14)                                                                        |
| `release.yml`          | push of a tag `v*`                      | `npm ci && npm test && npm run build`, package the `.vsix`, create a GitHub release, publish to the Marketplace (`VSCE_PAT`) and Open VSX (`OVSX_PAT`) if the secrets exist |

**Releasing:** bump `version` in `package.json`, update [CHANGELOG.md](../CHANGELOG.md), commit, then `git tag vX.Y.Z && git push origin vX.Y.Z`. No bot creates branches or pull requests.

## 10.7 Extension recipes

### Add a setting

1. Declare it under `contributes.configuration.properties` in `package.json` and its description in `package.nls.json`.
2. Add it to `SettingsDto` ([protocol.ts](../src/shared/protocol.ts)) and `readSettings()` ([Services.ts](../src/Services.ts)).
3. Add it to the strict `settings.set` schema in [rpcSchemas.ts](../src/panel/rpcSchemas.ts) (otherwise the webview cannot change it).
4. Use it through the `settings: () => …` getter in `ChatService`/`EngineConfig` so it is read at use time.
5. Add a control in [Settings.tsx](../webview/src/routes/Settings.tsx), and a row in [chapter 9](09-configuration-and-commands.md).

### Add an agent permission preset

1. Add the name to `PRESETS` in [schema/agent.ts](../src/schema/agent.ts).
2. Handle it in `effectivePermissions` (the `switch` is exhaustive over `Preset`).
3. Update `guardRun` in `ChatService` if the preset should trigger the elevated-permission confirmation.
4. Add its description to `PRESET_INFO` in [AgentEditor.tsx](../webview/src/routes/AgentEditor.tsx) and a unit test in `claude.test.ts`.
5. Have the security owner review it (`CODEOWNERS`).

### Add a node type

1. Extend `NodeSchema` and `validateWorkflow` (reachability, port rules).
2. Handle it in `WorkflowEngine.runNode` and in `evaluate`/`completeNode` if it affects edges.
3. Add a node component to `nodeTypes` and an inspector panel in `WorkflowEditor.tsx`; add it to `CoverSvg`, `MiniGraph` and `RunCard` rendering.
4. Add engine and schema tests.

### Support a new CLI flag

1. Add a field to `Capabilities` and `NO_CAPABILITIES`, detect it in `capabilitiesFromHelp`, and optionally add a `FEATURE_HINTS` entry (shown in Settings).
2. Pass the flag in `buildArgs` only when the capability is true; add a `buildArgs` test.
3. Decide the fallback when it is absent and document it in [§5.3](05-claude-cli-integration.md#53-capability-detection).

### Add a model alias or effort level

Edit `MODEL_ALIASES`, `MODEL_EFFORTS` and `KNOWN_MODELS` in [shared/models.ts](../src/shared/models.ts). `KNOWN_MODELS` is maintained by hand: it maps aliases to the version they currently resolve to, for display only. The version a run actually used is read from the CLI's `init` event.

### Add or change an example

Edit [src/store/examples.ts](../src/store/examples.ts) (and `sample.ts` for the blog pipeline), then run `npm run examples` to regenerate `examples/`. `store.test.ts` validates every example and checks installation is non-destructive.

### Add a language

Copy `webview/src/locales/en.json` to `<lang>.json`; it is discovered by `import.meta.glob`. Only a few strings use `t()` today (see [§8.7](08-webview-ui.md#87-internationalization)). Manifest strings are localized with additional `package.nls.<lang>.json` files, which `.vscodeignore` already allows (`package.nls*.json`).

## 10.8 Repository hygiene

- `.aiwa/` (chat and run data), `sessions/` (its old location), `dist/`, `out/`, `node_modules/`, `.vscode-test/` and `*.vsix` are git-ignored.
- `docs/images/` is generated by `npm run screenshots`, is excluded from Prettier and ESLint, and is referenced by the README; it does not exist in the current working tree until the script is run.
- At the time of writing the repository has no commits (all files are untracked), so history-based guidance (blame, changelog) does not apply yet.

## 10.9 The website

`docs/` is also a static website published with GitHub Pages: `docs/index.html` is the landing page and `docs/docs/index.html` the documentation viewer. The Markdown chapters in `docs/` are its content.

| Part                                                                                                                     | Role                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [docs/assets/render.mjs](../docs/assets/render.mjs)                                                                      | Markdown → HTML, the chapter list, link rewriting. Used by the browser **and** the build, so both render identically. Chapter titles and search descriptions live here                                                                                                              |
| [docs/assets/marked.umd.js](../docs/assets/marked.umd.js)                                                                | The Markdown library, copied in (MIT) so the site has no runtime dependency on a CDN. Excluded from Prettier and ESLint                                                                                                                                                             |
| [docs/assets/landing.css](../docs/assets/landing.css), [landing.js](../docs/assets/landing.js)                           | Styles and behaviour of the landing page: the animated run in the hero, scroll reveals, counters. The page works without the script, and visitors who ask for reduced motion get still illustrations                                                                                |
| [docs/assets/github-preview.png](../docs/assets/github-preview.png), `social.png`, [social.md](../docs/assets/social.md) | GitHub social preview (1280×640), LinkedIn poster (1080×1350) and the launch post text. `npm run site:images` ([scripts/make-site-images.mjs](../scripts/make-site-images.mjs), template `scripts/site-images/cards.html`) redraws both images, using the address from `docs/CNAME` |
| [docs/author.md](../docs/author.md), `docs/assets/author.png`                                                            | The "About the author" page. `render.mjs` adds the author card to it and the author block at the end of the documentation menu; the landing page links to it                                                                                                                        |
| [docs/docs/viewer.js](../docs/docs/viewer.js)                                                                            | Copy buttons and diagrams; when opened without a build it also renders chapters in the browser (`docs/docs/index.html#/03-data-model`)                                                                                                                                              |
| [scripts/build-site.mjs](../scripts/build-site.mjs)                                                                      | `npm run site`: writes every chapter as a real page (`docs/<chapter>/`), canonical and social tags, structured data, `sitemap.xml` and `robots.txt` into `_site/`                                                                                                                   |
| `docs/CNAME`                                                                                                             | The custom domain: one line with the domain name (comment lines start with `#`). With a domain, the build uses `https://<domain>/` everywhere; without one, the `github.io` address, and `CNAME` is left out of the site                                                            |
| `docs/robots.txt`, `docs/.well-known/security.txt`, `docs/favicon.ico`                                                   | Files that crawlers and tools look for at the root of a host, so they only take effect once a domain is attached. The build writes the real address into them (and a fresh `Expires` date into `security.txt`)                                                                      |
| `sitemap.xml`, `llms.txt` (generated)                                                                                    | Written by the build from the chapter list: the sitemap for search engines, `llms.txt` as a short guide for AI search tools                                                                                                                                                         |
| [test/unit/site.test.ts](../test/unit/site.test.ts)                                                                      | Address rules, and a check that every link, image and heading anchor in the built site resolves                                                                                                                                                                                     |

To add a chapter: create the Markdown file, add it to `GROUPS` and `DESCRIPTIONS` in `render.mjs`. Author details (name, roles, links) are the `AUTHOR` constant there; the landing page repeats the short version in its HTML and structured data. The source files contain the default address `https://ig-ongit.github.io/AIWA/`; the build replaces it. Source HTML in `docs/` must keep using relative links.
