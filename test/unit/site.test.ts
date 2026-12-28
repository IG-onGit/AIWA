// The website in docs/: which address it uses (docs/CNAME), and that the built site is complete and consistent.
import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { tmp } from './helpers';

const load = async (): Promise<any> => import(pathToFileURL(path.resolve('scripts/build-site.mjs')).href);
const DEFAULT = 'https://ig-ongit.github.io/AIWA/';
const files = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));

/** The docs folder with an optional CNAME, so tests never touch the real one. */
function docsCopy(cname?: string) {
  const dir = tmp();
  fs.cpSync('docs', dir, { recursive: true });
  fs.rmSync(path.join(dir, 'CNAME'), { force: true });
  if (cname !== undefined) fs.writeFileSync(path.join(dir, 'CNAME'), cname);
  return dir;
}

describe('site address', () => {
  it('uses the github.io address until docs/CNAME exists', async () => {
    const { resolveBase } = await load();
    expect(resolveBase(docsCopy(), {})).toBe(DEFAULT);
    expect(resolveBase(docsCopy(), { GITHUB_REPOSITORY: 'Someone/Project' })).toBe('https://someone.github.io/Project/');
    expect(resolveBase(docsCopy(''), {})).toBe(DEFAULT); // an empty file means no domain yet
  });
  it('uses the domain written in docs/CNAME, whatever the line endings and case', async () => {
    const { resolveBase } = await load();
    expect(resolveBase(docsCopy('aiwa.dev\n'), {})).toBe('https://aiwa.dev/');
    expect(resolveBase(docsCopy('# my domain\r\nDocs.Example.COM\r\n'), { GITHUB_REPOSITORY: 'a/b' })).toBe('https://docs.example.com/');
  });
  it('refuses a CNAME that is not just a domain name', async () => {
    const { resolveBase } = await load();
    for (const bad of ['https://aiwa.dev', 'aiwa.dev/docs', 'two words.dev', 'localhost'])
      expect(() => resolveBase(docsCopy(bad), {}), bad).toThrow(/CNAME/);
  });
});

describe('built site', () => {
  const build = async (base: string, src = 'docs') => {
    const out = tmp();
    const r = (await load()).buildSite({ srcDir: src, outDir: out, base });
    return { out, ...r };
  };

  it('writes the chosen address into every page, the sitemap and robots.txt', async () => {
    const base = 'https://aiwa.example.org/';
    const { out } = await build(base);
    // Chapters may mention the old address in their text; what matters is that no tag, link or file still uses it.
    for (const f of files(out).filter((f) => /\.(html|xml|txt)$/.test(f))) {
      const markup = fs.readFileSync(f, 'utf8').replace(/<article class="md">[\s\S]*?<\/article>/, '');
      expect(markup, f).not.toContain(DEFAULT);
    }
    expect(fs.readFileSync(path.join(out, 'robots.txt'), 'utf8')).toContain(`Sitemap: ${base}sitemap.xml`);
    const urls = [...fs.readFileSync(path.join(out, 'sitemap.xml'), 'utf8').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    expect(urls).toHaveLength(15);
    expect(urls.every((u) => u.startsWith(base))).toBe(true);
    for (const u of urls) {
      const page = path.join(out, u.slice(base.length), 'index.html');
      expect(fs.readFileSync(page, 'utf8'), u).toContain(`<link rel="canonical" href="${u}"`);
    }
  });

  it('has the files that only work on a host root, with the right address and no stray CNAME', async () => {
    const base = 'https://aiwa.example.org/';
    const { out } = await build(base);
    const robots = fs.readFileSync(path.join(out, 'robots.txt'), 'utf8');
    expect(robots).toContain(`Sitemap: ${base}sitemap.xml`);
    expect(robots).toMatch(/^User-agent: \*\nAllow: \//);
    const sec = fs.readFileSync(path.join(out, '.well-known', 'security.txt'), 'utf8');
    expect(sec).toMatch(/^Contact: https:\/\/github\.com\//m);
    expect(sec).toMatch(/^Expires: \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/m); // a real date, not the placeholder
    expect(new Date(sec.match(/^Expires: (.+)$/m)![1]).getTime()).toBeGreaterThan(Date.now());
    expect(fs.existsSync(path.join(out, 'favicon.ico'))).toBe(true);
    expect(fs.existsSync(path.join(out, 'CNAME'))).toBe(false); // the shipped file has no domain yet
    // every address the AI guide points at is a real page of the site
    const guide = fs.readFileSync(path.join(out, 'llms.txt'), 'utf8');
    const own = [...guide.matchAll(/\((https:\/\/aiwa\.example\.org\/[^)]*)\)/g)].map((m) => m[1]);
    expect(own.length).toBeGreaterThan(14);
    for (const u of own) expect(fs.existsSync(path.join(out, u.slice(base.length), 'index.html')), u).toBe(true);
  });

  it('picks up a domain added to docs/CNAME on the next build', async () => {
    const { buildSite, resolveBase } = await load();
    const src = docsCopy('aiwa.dev');
    const out = tmp();
    buildSite({ srcDir: src, outDir: out });
    expect(resolveBase(src, {})).toBe('https://aiwa.dev/');
    expect(fs.readFileSync(path.join(out, 'index.html'), 'utf8')).toContain('<link rel="canonical" href="https://aiwa.dev/"');
    expect(fs.readFileSync(path.join(out, 'sitemap.xml'), 'utf8')).toContain('<loc>https://aiwa.dev/docs/12-troubleshooting/</loc>');
    expect(fs.readFileSync(path.join(out, 'CNAME'), 'utf8').trim()).toContain('aiwa.dev');
  });

  it('gives every page a title, description, one h1, content and no Markdown source files', async () => {
    const { out } = await build(DEFAULT);
    expect(files(out).filter((f) => f.endsWith('.md'))).toEqual([]);
    const pages = files(out).filter((f) => f.endsWith('index.html'));
    expect(pages).toHaveLength(15);
    for (const f of pages) {
      const html = fs.readFileSync(f, 'utf8');
      expect(html.match(/<title>[^<]{10,}<\/title>/), f).toBeTruthy();
      expect(html.match(/<meta\s+name="description"\s+content="[^"]{60,170}"/), f).toBeTruthy();
      expect(html.match(/<h1[ >]/g), f).toHaveLength(1);
      expect(html.match(/<link rel="canonical"/g), f).toHaveLength(1);
      expect(html.match(/application\/ld\+json/g)?.length, f).toBeGreaterThanOrEqual(1);
      expect(html, f).not.toMatch(/\$1|\[object /);
      expect(html.slice(0, html.indexOf('</head>')), f).not.toContain('undefined');
    }
  });

  it('every local link, image and anchor in the built site points at something that exists', async () => {
    const { out } = await build(DEFAULT);
    const ids = new Map<string, Set<string>>();
    const htmlFiles = files(out).filter((f) => f.endsWith('.html'));
    const idsOf = (f: string) => {
      if (!ids.has(f)) ids.set(f, new Set([...fs.readFileSync(f, 'utf8').matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])));
      return ids.get(f)!;
    };
    const problems: string[] = [];
    for (const f of htmlFiles.filter((f) => !f.endsWith('404.html'))) {
      const html = fs.readFileSync(f, 'utf8');
      const here = pathToFileURL(f);
      for (const [, attr, ref] of html.matchAll(/\s(href|src)="([^"]*)"/g)) {
        if (/^(https?:|mailto:|data:)/.test(ref) || ref === '') continue;
        const u = new URL(ref, here);
        let target = decodeURIComponent(u.pathname.replace(/^\/([A-Za-z]:)/, '$1'));
        if (fs.existsSync(target) && fs.statSync(target).isDirectory()) target = path.join(target, 'index.html');
        if (!fs.existsSync(target)) problems.push(`${path.relative(out, f)}: ${attr}="${ref}" -> missing`);
        else if (u.hash.length > 1 && target.endsWith('.html') && !idsOf(target).has(decodeURIComponent(u.hash.slice(1))))
          problems.push(`${path.relative(out, f)}: ${ref} -> no such heading`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('the share images exist at the sizes their platforms ask for', () => {
    const size = (f: string) => {
      const b = fs.readFileSync(path.join('docs/assets', f));
      expect(b.subarray(1, 4).toString()).toBe('PNG');
      return [b.readUInt32BE(16), b.readUInt32BE(20)];
    };
    expect(size('og-image.png')).toEqual([1200, 630]); // link previews
    expect(size('github-preview.png')).toEqual([1280, 640]); // GitHub: Settings → Social preview
    expect(size('social.png')).toEqual([1080, 1350]); // LinkedIn post poster
    expect(size('apple-touch-icon.png')).toEqual([180, 180]);
    expect(size('favicon-32.png')).toEqual([32, 32]);
  });

  it('uses only the plain hyphen: no em dash, en dash or other dash look-alikes in the site files', () => {
    const dashes = /[\u2010-\u2015\u2212\u00ad\ufe58\ufe63\uff0d]/;
    const bad: string[] = [];
    for (const dir of ['docs', 'scripts', 'test/unit'])
      for (const f of files(dir).filter((f) => /\.(html|css|js|mjs|md|txt|ts|svg|json|xml)$/.test(f) && !f.endsWith('marked.umd.js'))) {
        const text = fs.readFileSync(f, 'utf8');
        if (f.endsWith('site.test.ts')) continue; // this file names the characters on purpose
        if (dashes.test(text)) bad.push(f);
      }
    expect(bad).toEqual([]);
  });

  it('the launch post starts its hashtags with #newproject and fits LinkedIn', () => {
    const post = fs.readFileSync('docs/assets/social.md', 'utf8').split(/^---$/m)[0];
    expect(post.match(/#\w+/g)![0]).toBe('#newproject');
    expect(post).toContain('https://'); // the link to the website
    expect(post.length).toBeLessThan(3000);
  });

  it('the landing page has the SEO essentials, and its structured data is valid JSON', async () => {
    const html = fs.readFileSync('docs/index.html', 'utf8');
    for (const needle of [
      'rel="canonical"',
      'property="og:image"',
      'name="twitter:card"',
      'name="robots"',
      'name="author"',
      'og:locale',
      'application/ld+json',
    ])
      expect(html).toContain(needle);
    const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
    expect(blocks.map((b) => b['@type'])).toEqual(['SoftwareApplication', 'WebSite', 'FAQPage']);
    const visible = html
      .replace(/<script[\s\S]*?<\/script>/g, '')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ');
    for (const q of blocks[2].mainEntity) expect(visible).toContain(q.acceptedAnswer.text); // FAQ data must match the visible text
  });
});
