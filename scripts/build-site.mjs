// Builds the GitHub Pages site from docs/ into _site/ (run by .github/workflows/pages.yml; try it with `npm run site`).
//  - the site address comes from docs/CNAME when that file exists, otherwise from the repository's github.io address;
//  - every Markdown chapter becomes a real, pre-rendered page (docs/<chapter>/) for search engines and link previews;
//  - sitemap.xml and robots.txt are generated, and the canonical address is written into every page.
import { execFileSync } from 'child_process';
import { createRequire } from 'module';
import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { AUTHOR, DESCRIPTIONS, PAGES, articleHtml, esc, pageHref, pagerHtml, renderMarkdown, sidebarHtml } from '../docs/assets/render.mjs';

/** The address written into the source files. It is replaced by the real one when the site is built. */
export const DEFAULT_BASE = 'https://ig-ongit.github.io/AIWA/';
const require = createRequire(import.meta.url);

/** The domain in docs/CNAME, or undefined while the file is missing, empty or only comments. */
export function readDomain(srcDir) {
  const file = path.join(srcDir, 'CNAME');
  if (!fs.existsSync(file)) return undefined;
  const domain = fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('#'));
  if (domain && !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(domain))
    throw new Error(`docs/CNAME must contain only a domain name such as docs.example.com (found "${domain}").`);
  return domain?.toLowerCase();
}

/** docs/CNAME > the repository's github.io address (in CI) > the default. Always ends with a slash. */
export function resolveBase(srcDir, env = process.env) {
  const domain = readDomain(srcDir);
  if (domain) return `https://${domain}/`;
  const [owner, repo] = (env.GITHUB_REPOSITORY ?? '').split('/');
  if (owner && repo) return `https://${owner.toLowerCase()}.github.io/${repo}/`;
  return DEFAULT_BASE;
}

const json = (o) => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, '\\u003c')}</script>`;
const lastmod = (file) => {
  try {
    return (
      execFileSync('git', ['log', '-1', '--format=%cs', '--', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() ||
      undefined
    );
  } catch {
    return undefined;
  }
};

function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    if (e.isDirectory()) copyTree(path.join(from, e.name), path.join(to, e.name));
    else if (!e.name.endsWith('.md') && !e.name.includes(' ')) fs.copyFileSync(path.join(from, e.name), path.join(to, e.name)); // chapters are rebuilt as pages
  }
}

/** Replaces the first match. `replacement` is a string, or a function of the regex groups; `$` has no special meaning. */
function swap(text, find, replacement, what) {
  const next = text.replace(find, typeof replacement === 'function' ? replacement : () => replacement);
  if (next === text) throw new Error(`build-site: could not find ${what} in docs/docs/index.html`);
  return next;
}

function docPage(template, base, slug, page) {
  const first = slug === 'README';
  const up = first ? '' : '../';
  const url = `${base}docs/${first ? '' : slug + '/'}`;
  const title = first ? `${page.title} · AIWA` : `${page.title} · AIWA documentation`;
  const description = page.description || 'Technical documentation for AIWA, the multi-agent workflow extension for VS Code.';
  const image = `${base}assets/og-image.png`;
  const seo = [
    `<title>${esc(title)}</title>`,
    `<meta name="description" content="${esc(description)}" />`,
    `<link rel="canonical" href="${url}" />`,
    `<meta name="robots" content="index, follow, max-image-preview:large" />`,
    `<meta name="author" content="${AUTHOR.name}" />`,
    `<meta property="og:type" content="article" />`,
    `<meta property="og:locale" content="en_US" />`,
    `<meta property="og:site_name" content="AIWA" />`,
    `<meta property="og:title" content="${esc(title)}" />`,
    `<meta property="og:description" content="${esc(description)}" />`,
    `<meta property="og:url" content="${url}" />`,
    `<meta property="og:image" content="${image}" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:alt" content="AIWA: multi-agent workflows for VS Code" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:creator" content="@IG_onX" />`,
    `<meta name="twitter:title" content="${esc(title)}" />`,
    `<meta name="twitter:description" content="${esc(description)}" />`,
    `<meta name="twitter:image" content="${image}" />`,
    json({
      '@context': 'https://schema.org',
      '@graph': [
        slug === 'author'
          ? {
              '@type': 'ProfilePage',
              name: page.title,
              description,
              url,
              inLanguage: 'en',
              isPartOf: { '@type': 'WebSite', name: 'AIWA', url: base },
              mainEntity: {
                '@type': 'Person',
                name: AUTHOR.name,
                jobTitle: 'Full-Stack Software Engineer',
                image: `${base}assets/author.png`,
                url,
                sameAs: AUTHOR.links.map((l) => l[2]),
              },
            }
          : {
              '@type': 'TechArticle',
              headline: page.title,
              description,
              url,
              inLanguage: 'en',
              image,
              isPartOf: { '@type': 'WebSite', name: 'AIWA', url: base },
              about: { '@type': 'SoftwareApplication', name: 'AIWA' },
            },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'AIWA', item: base },
            { '@type': 'ListItem', position: 2, name: 'Documentation', item: `${base}docs/` },
            ...(first ? [] : [{ '@type': 'ListItem', position: 3, name: page.title, item: url }]),
          ],
        },
      ],
    }),
  ].join('\n    ');

  let t = template.replaceAll('"../', `"${up}../`);
  t = t.replace('href="viewer.css"', `href="${up}viewer.css"`).replace('src="viewer.js"', `src="${up}viewer.js"`);
  t = swap(t, /<title>[\s\S]*?<\/title>\s*<meta name="description"[^>]*>/, seo, 'the title and description');
  t = swap(t, '<body>', `<body data-slug="${slug}">`, '<body>');
  t = swap(
    t,
    '<a href="#/README" aria-current="page">Docs</a>',
    `<a href="${pageHref('static', slug, 'README')}" aria-current="page">Docs</a>`,
    'the Docs link',
  );
  t = swap(
    t,
    /(<nav class="sidebar" id="sidebar"[^>]*>)<\/nav>/,
    (_, open) => `${open}${sidebarHtml(slug, 'static')}</nav>`,
    'the sidebar',
  );
  const { main, edit } = articleHtml(slug, page);
  t = swap(
    t,
    /(<main id="content"[^>]*>)[\s\S]*?<\/main>/,
    (_, open) => `${open}${main}${pagerHtml(slug, 'static')}${edit}</main>`,
    'the content area',
  );
  t = t.replace(/\s*<script src="[^"]*marked\.umd\.js"><\/script>/, '').replace(/\s*<noscript[\s\S]*?<\/noscript\s*>/, '');
  return t;
}

export function buildSite({ srcDir = 'docs', outDir = '_site', base = resolveBase(srcDir) } = {}) {
  const marked = require(path.resolve(srcDir, 'assets/marked.umd.js'));
  fs.rmSync(outDir, { recursive: true, force: true });
  copyTree(srcDir, outDir);

  // Files that only work at the root of a host (so, once a domain is attached) carry the real address and date.
  const expires = new Date(Date.now() + 364 * 864e5).toISOString().replace(/\.\d+Z$/, 'Z');
  for (const f of ['robots.txt', '.well-known/security.txt']) {
    const p = path.join(outDir, f);
    if (fs.existsSync(p))
      fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replaceAll(DEFAULT_BASE, base).replace('Expires: BUILD', `Expires: ${expires}`));
  }
  if (!readDomain(srcDir)) fs.rmSync(path.join(outDir, 'CNAME'), { force: true }); // nothing to publish yet
  for (const f of ['index.html', '404.html']) {
    const p = path.join(outDir, f);
    if (fs.existsSync(p)) fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replaceAll(DEFAULT_BASE, base));
  }

  const template = fs.readFileSync(path.join(srcDir, 'docs', 'index.html'), 'utf8').replaceAll(DEFAULT_BASE, base);
  const urls = [{ loc: base, file: path.join(srcDir, 'index.html') }];
  for (const { slug } of PAGES) {
    const md = fs.readFileSync(path.join(srcDir, `${slug}.md`), 'utf8');
    const page = renderMarkdown(marked, md, { slug, mode: 'static' });
    if (!page.title || page.html.length < 200) throw new Error(`build-site: ${slug}.md rendered empty`);
    const dir = slug === 'README' ? path.join(outDir, 'docs') : path.join(outDir, 'docs', slug);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), docPage(template, base, slug, page));
    urls.push({ loc: `${base}docs/${slug === 'README' ? '' : slug + '/'}`, file: path.join(srcDir, `${slug}.md`) });
  }

  const entries = urls.map(({ loc, file }) => {
    const d = lastmod(file);
    return `  <url><loc>${loc}</loc>${d ? `<lastmod>${d}</lastmod>` : ''}</url>`;
  });
  fs.writeFileSync(
    path.join(outDir, 'sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.join('\n')}\n</urlset>\n`,
  );
  if (!fs.existsSync(path.join(outDir, 'robots.txt')))
    fs.writeFileSync(path.join(outDir, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${base}sitemap.xml\n`);
  // A short guide for AI search tools: what the site is and where the documentation is.
  const guide = PAGES.filter((p) => p.slug !== 'author').map(
    (p) => `- [${p.title}](${base}docs/${p.slug === 'README' ? '' : p.slug + '/'}): ${DESCRIPTIONS[p.slug]}`,
  );
  fs.writeFileSync(
    path.join(outDir, 'llms.txt'),
    `# AIWA\n\n> AIWA is an open-source VS Code extension for designing and running multi-agent workflows on top of the Claude Code CLI: agents as Markdown files, workflows on a canvas, runs from a chat box, scheduled by a deterministic engine.\n\n## Documentation\n\n${guide.join('\n')}\n\n## Project\n\n- [Home page](${base})\n- [Source code and issues](https://github.com/IG-onGit/AIWA)\n- [About the author](${base}docs/author/)\n`,
  );
  return { base, pages: urls.length };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const r = buildSite({ outDir: process.argv[2] ?? '_site' });
  console.log(`Built ${r.pages} pages for ${r.base}`);
}
