# Changelog

## 0.2.0
- **Profile** page: photo, name, role, about, social links and files, plus tables of entities, jobs, projects and subscriptions, stored as plain files in `profile/` in the data folder. The User view saves automatically.
- Two new agent permissions, **Read profile files** and **Edit profile files**, off by default. Agents without them cannot read or change the profile (a deny rule on the folder), and they are not told it exists.
- **Use my profile** in the chat (Run Message): lets Claude read the profile for that message, read-only. Messages sent without it have the profile folder blocked.
- "Pass chat recap" gives a run's first agents a summary of the chat so far (written with the chat's model and effort, cached and updated incrementally), and the free chat is told what runs did since it last spoke. A chat can run a single agent ("Run Agent").
- Workflow editor: the agents in the left sidebar look like their nodes on the canvas, and a node keeps its agent's colour while the workflow has a problem at it (a small error icon shows the problem).

## 0.1.0
- Project website in `docs/` for GitHub Pages: a landing page and a documentation viewer (`docs/docs/`) that renders the Markdown chapters in the browser. The deployed site has a real, pre-rendered page per chapter, a sitemap, social-share cards and structured data, and takes its domain from `docs/CNAME`. The site includes `robots.txt`, `security.txt`, a favicon, a sitemap and an `llms.txt` guide that adapt to the domain in `docs/CNAME`. The website is responsive from phones to wide desktops; the documentation menu collapses (desktop) or slides in as a drawer (phones and tablets). Share images for GitHub and LinkedIn and the launch post text are in `docs/assets/`. The landing page has animated illustrations and a live workflow run, and the documentation has an "About the author" page.
- Initial release: agents (Markdown + YAML), drag-and-drop workflow editor, deterministic workflow engine (parallel branches, join all/any, conditional routing, bounded loops, approval gates, re-run from node, pause on usage limit, recovery), chats with live run cards, attachments and free chat - all executed through the locally installed Claude Code CLI.
- Agents and workflows live in one global data folder, chosen on first use; chats and runs live in `.aiwa/sessions` of each project. Files from the earlier layout (`agents/`, `workflows/`, `sessions/` in the project) can be copied over when AIWA offers it.
- `aiwa.claudePath`, `aiwa.sandbox` and `aiwa.loadUserClaudeConfig` are user-only settings, so an opened project cannot make AIWA run another program, turn off the sandbox or load your personal Claude configuration.
- Agents can edit files only in the folders they are allowed to write to. Read-only project access is now enforced on Windows, and no longer blocks an agent from writing its own result. Needs a Claude Code version with `--permission-mode dontAsk`.
