# Security Policy

## Supported versions

Only the latest published release receives security fixes.

## Reporting a vulnerability

Please **do not** open a public issue, discussion or pull request. Report privately through GitHub's private vulnerability reporting:
<https://github.com/IG-onGit/AIWA/security/advisories/new>

These reports are visible **only to the repository maintainer** (Irakli Gzirishvili) and to people the maintainer explicitly invites. Nothing is published until a fix is ready and the maintainer agrees to disclosure.

Include the AIWA version, your OS, steps to reproduce and the impact. You will get an acknowledgement within a few days and we will coordinate a fix and disclosure with you.

## Scope - what matters most for AIWA

AIWA launches the local Claude Code CLI with constrained permissions, so we especially care about:

- an agent escaping its working folder or permission preset (file writes outside allowed dirs, shell use when disabled);
- path traversal or injection through webview messages, agent/workflow files from an untrusted repository, or run folders;
- use of a shell string / unsafe argument handling when spawning `claude`;
- bypassing Workspace Trust (running workflows in Restricted Mode);
- leaking credentials (AIWA must never read or store Claude credentials).

Out of scope: vulnerabilities in Claude Code itself (report those to Anthropic) and issues that require an already-compromised machine.
