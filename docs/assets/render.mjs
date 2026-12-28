// Markdown → HTML for the documentation site. Used in the browser (docs/docs/viewer.js) and at build time
// (scripts/build-site.mjs), so a chapter renders identically in both. No DOM and no Node APIs in here.

export const REPO = 'https://github.com/IG-onGit/AIWA';
export const BRANCH = 'main';
export const GROUPS = [
  ['Start here', [['README', 'Documentation home']]],
  [
    'Technical documentation',
    [
      ['01-overview', '1. Overview'],
      ['02-architecture', '2. Architecture'],
      ['03-data-model', '3. Data model and files'],
      ['04-workflow-engine', '4. Workflow engine'],
      ['05-claude-cli-integration', '5. Claude CLI integration'],
      ['06-permissions-and-security', '6. Permissions and security'],
      ['07-host-webview-protocol', '7. Host-webview protocol'],
      ['08-webview-ui', '8. Webview UI'],
      ['09-configuration-and-commands', '9. Settings and commands'],
      ['10-development-guide', '10. Development guide'],
      ['11-testing', '11. Testing'],
      ['12-troubleshooting', '12. Troubleshooting'],
    ],
  ],
  ['', [['author', 'About the author']]], // shown as the author block at the end of the menu
];
export const PAGES = GROUPS.flatMap(([, items]) => items.map(([slug, title]) => ({ slug, title })));
const known = new Set(PAGES.map((p) => p.slug));

export const AUTHOR = {
  name: 'Irakli Gzirishvili',
  role: 'Full-Stack Software Engineer • MIT OSS Provider',
  place: 'Georgia',
  roles: ['AI & Cloud Engineer', 'AI Integration Manager', 'Full-Stack Software Engineer', 'MIT OSS Provider', 'DevOps Engineer'],
  links: [
    ['github', 'github.com/IG-onGit', 'https://github.com/IG-onGit'],
    ['linkedin', 'LinkedIn', 'https://www.linkedin.com/in/ig-link/'],
    ['x', 'X', 'https://x.com/IG_onX'],
    ['newsletter', 'CreaTron newsletter', 'https://www.linkedin.com/newsletters/creatron-7275978973124132864'],
  ],
};
const ICONS = {
  github:
    '<path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/>',
  linkedin:
    '<path fill="currentColor" d="M4.98 3.5a2.5 2.5 0 11-5 0 2.5 2.5 0 015 0zM.22 8h4.5v14h-4.5V8zm7.5 0h4.3v1.9h.06c.6-1.1 2.07-2.3 4.26-2.3 4.56 0 5.4 3 5.4 6.9V22h-4.5v-6.6c0-1.6 0-3.6-2.2-3.6s-2.5 1.7-2.5 3.5V22h-4.5V8z"/>',
  x: '<path fill="currentColor" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/>',
  newsletter:
    '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M5 4.5A1.5 1.5 0 016.5 3H19v15H6.5A1.5 1.5 0 005 19.5v-15zM5 19.5A1.5 1.5 0 006.5 21H19M9 7.5h6"/>',
};
const VIEWBOX = { github: '0 0 16 16', linkedin: '0 0 24 24', x: '0 0 24 24', newsletter: '0 0 24 24' };
/** Where the author photo is, relative to a page: docs/ (README, hash mode) or docs/<chapter>/. */
export const assetPrefix = (mode, from) => (mode === 'hash' || from === 'README' ? '../assets/' : '../../assets/');

/** The big author card shown on the "About the author" page. */
export function authorCardHtml(prefix) {
  const links = AUTHOR.links
    .map(
      ([id, label, href]) =>
        `<a class="chip-link" href="${href}" target="_blank" rel="noopener noreferrer"><svg viewBox="${VIEWBOX[id]}" width="18" height="18" aria-hidden="true">${ICONS[id]}</svg>${esc(label)}</a>`,
    )
    .join('');
  return (
    `<aside class="author-card" aria-label="Author">` +
    `<img class="avatar" src="${prefix}author.png" alt="Portrait of ${AUTHOR.name}" width="160" height="160" loading="lazy">` +
    `<div><p class="author-name"><strong>${AUTHOR.name}</strong> <span>- From ${AUTHOR.place}</span></p>` +
    `<ul class="author-roles">${AUTHOR.roles.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>` +
    `<p class="author-links">${links}</p></div></aside>\n`
  );
}

/** Search-result descriptions (about 150 characters each). */
export const DESCRIPTIONS = {
  README:
    'Technical documentation for AIWA: architecture, data model, workflow engine, Claude Code integration, security, testing and troubleshooting.',
  '01-overview':
    'What AIWA is, its core concepts (agents, workflows, chats, runs), the technology stack and how the source code is organised.',
  '02-architecture':
    'How the AIWA VS Code extension is built: layers, process boundaries, the composition root, activation sequence and the data flow of one run.',
  '03-data-model':
    'Where AIWA keeps agents, workflows, chats and runs, and the file formats: agent Markdown, workflow JSON, chat logs and run state.',
  '04-workflow-engine':
    'How the deterministic workflow engine schedules agents: parallel branches, routing, loops, approval gates, managers, failures, pausing and recovery.',
  '05-claude-cli-integration':
    'How AIWA drives the Claude Code CLI: detection, capability flags, argument building, process lifecycle and stream parsing.',
  '06-permissions-and-security':
    'The AIWA permission model: presets, file and shell access, sandbox policy, workspace trust, settings a project cannot change, and known gaps.',
  '07-host-webview-protocol':
    'The typed message protocol between the AIWA extension host and its webview: requests, responses, events and validation.',
  '08-webview-ui':
    'The AIWA webview interface: routing, the workflow canvas editor, the agent editor, chat and run cards, settings and the data folder setup.',
  '09-configuration-and-commands':
    'Every AIWA setting, command, view, file watcher and stored flag, with defaults and which settings only the user can change.',
  '10-development-guide':
    'Build, run, lint and test AIWA locally: scripts, repository layout, continuous integration, release flow and conventions.',
  '11-testing':
    'AIWA test layers: unit tests with a fake runner, extension-host tests, integration tests, accessibility audits and the real Claude Code suite.',
  '12-troubleshooting':
    'Fixes for common AIWA problems: setup, the data folder, starting and running workflows, usage limits, cost, and resetting data.',
  author: 'About Irakli Gzirishvili, the author and maintainer of AIWA, with links to GitHub, LinkedIn, X and the CreaTron newsletter.',
};
const DIRS = new Set(['.github', '.vscode', '.husky']);

/**
 * Two ways to address pages:
 *  - 'hash':   one page at docs/ that swaps content, e.g. docs/#/03-data-model/32-agent-file (works without a build);
 *  - 'static': a real page per chapter, e.g. docs/03-data-model/#32-agent-file (what the deployed site uses).
 */
export function pageHref(mode, from, to, anchor = '') {
  if (mode === 'hash') return `#/${to}${anchor ? '/' + anchor : ''}`;
  const up = from === 'README' ? '' : '../';
  return (to === 'README' ? up || './' : `${up}${to}/`) + (anchor ? '#' + anchor : '');
}

export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const plain = (html) =>
  html
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');

/** Where a link inside the Markdown should go: another page, GitHub (files outside docs/), or elsewhere. */
export function mapLink(href, current, mode) {
  if (/^(https?:|mailto:)/i.test(href)) return { href, external: true };
  if (href.startsWith('#')) return { href: mode === 'hash' ? pageHref(mode, current, current, href.slice(1)) : href };
  const [path, hash = ''] = href.split('#');
  const page = /^(?:\.\/)?([\w.-]+)\.md$/.exec(path);
  if (page && known.has(page[1])) return { href: pageHref(mode, current, page[1], hash) };
  const parts = [];
  for (const seg of ['docs', ...path.split('/')]) {
    if (seg === '..') parts.pop();
    else if (seg && seg !== '.') parts.push(seg);
  }
  const last = parts[parts.length - 1] ?? '';
  const isFile = /\.[A-Za-z0-9]+$/.test(last) && !DIRS.has(last);
  return { href: `${REPO}/${isFile ? 'blob' : 'tree'}/${BRANCH}/${parts.join('/')}${hash ? '#' + hash : ''}`, external: true };
}

/** `marked` is the library object (browser global or the vendored file loaded in Node). */
export function renderMarkdown(marked, md, { slug, mode }) {
  const seen = new Map();
  const out = { title: '', description: '' };
  const idFor = (text) => {
    const base =
      text
        .toLowerCase()
        .trim()
        .replace(/[^\p{L}\p{N}\s_-]/gu, '')
        .replace(/\s/g, '-') || 'section';
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n ? `${base}-${n}` : base;
  };
  const imgPrefix = mode === 'hash' || slug === 'README' ? '../' : '../../';
  const m = new marked.Marked({
    gfm: true,
    renderer: {
      // Raw HTML in the Markdown is shown as text, never executed.
      html: (t) => esc(typeof t === 'string' ? t : (t.text ?? '')),
      heading({ tokens, depth }) {
        const inner = this.parser.parseInline(tokens);
        const text = plain(inner);
        const id = idFor(text);
        if (depth === 1 && !out.title) out.title = text;
        const to = mode === 'hash' ? pageHref(mode, slug, slug, id) : `#${id}`;
        return `<h${depth} id="${esc(id)}"><a class="anchor" href="${esc(to)}" aria-label="Link to this section">#</a>${inner}</h${depth}>\n`;
      },
      paragraph({ tokens }) {
        const inner = this.parser.parseInline(tokens);
        // The first real sentence after the title: long enough to mean something, and not an introduction to a list.
        const text = plain(inner).replace(/\s+/g, ' ').trim();
        if (!out.description && out.title && text.length >= 60 && !text.endsWith(':')) out.description = text;
        return `<p>${inner}</p>\n`;
      },
      link({ href, title, tokens }) {
        const l = mapLink(href, slug, mode);
        const ext = l.external ? ' target="_blank" rel="noopener noreferrer"' : '';
        return `<a href="${esc(l.href)}"${title ? ` title="${esc(title)}"` : ''}${ext}>${this.parser.parseInline(tokens)}</a>`;
      },
      image({ href, title, text }) {
        const src = /^(https?:|data:)/i.test(href) ? href : imgPrefix + href;
        return `<img src="${esc(src)}" alt="${esc(text)}"${title ? ` title="${esc(title)}"` : ''} loading="lazy">`;
      },
      code({ text, lang }) {
        if (lang === 'mermaid') return `<div class="mermaid">${esc(text)}</div>\n`;
        const cls = lang ? ` class="language-${esc(lang.split(/\s/)[0])}"` : '';
        return `<div class="code"><pre><code${cls}>${esc(text)}\n</code></pre></div>\n`;
      },
      table(token) {
        return `<div class="table-wrap">${marked.Renderer.prototype.table.call(this, token)}</div>\n`;
      },
    },
  });
  const html = m.parse(md);
  if (out.description.length > 160) out.description = out.description.slice(0, 157).replace(/\s+\S*$/, '') + '…';
  return { html, mode, ...out, description: DESCRIPTIONS[slug] ?? out.description };
}

export function sidebarHtml(current, mode) {
  const prefix = assetPrefix(mode, current);
  return GROUPS.map(
    ([name, items]) =>
      (name ? `<h2>${esc(name)}</h2>` : '') +
      items
        .map(([slug, title]) => {
          const a = `href="${esc(pageHref(mode, current, slug))}" data-slug="${slug}"${slug === current ? ' aria-current="page"' : ''}`;
          return slug === 'author'
            ? `<a class="author-pill small" ${a}><img src="${prefix}author.png" alt="" width="40" height="40" loading="lazy"><span><small>CREATED BY</small><strong>${AUTHOR.name}</strong></span></a>`
            : `<a ${a}>${esc(title)}</a>`;
        })
        .join(''),
  ).join('');
}

export function pagerHtml(current, mode) {
  const i = PAGES.findIndex((p) => p.slug === current);
  const link = (p, cls, label) =>
    `<a href="${esc(pageHref(mode, current, p.slug))}" class="${cls}"><small>${label}</small>${esc(p.title)}</a>`;
  const prev = i > 0 ? link(PAGES[i - 1], 'prev', '← Previous') : '';
  const next = i < PAGES.length - 1 ? link(PAGES[i + 1], 'next', 'Next →') : '';
  return `<nav class="pager" aria-label="Previous and next page">${prev}${next}</nav>`;
}

export function articleHtml(slug, rendered) {
  if (slug === 'author')
    rendered = { ...rendered, html: rendered.html.replace('</h1>\n', () => '</h1>\n' + authorCardHtml(assetPrefix(rendered.mode, slug))) };
  const edit = `<p class="edit"><a href="${REPO}/blob/${BRANCH}/docs/${slug}.md" target="_blank" rel="noopener noreferrer">View this page on GitHub</a></p>`;
  return { main: `<article class="md">${rendered.html}</article>`, after: '', edit };
}
