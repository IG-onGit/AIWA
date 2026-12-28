/* Documentation viewer.
   - On the deployed site every chapter is already a real page (built by scripts/build-site.mjs); this script only adds
     copy buttons and draws diagrams.
   - Opened straight from the repository (docs/docs/index.html, no build), it loads the Markdown chapters from the parent
     folder and renders them in the browser. Routes look like #/03-data-model/32-agent-file. */
import { PAGES, articleHtml, esc, pageHref, pagerHtml, renderMarkdown, sidebarHtml } from '../assets/render.mjs';

const MERMAID_URL = 'https://cdn.jsdelivr.net/npm/mermaid@11.4.1/dist/mermaid.min.js';
const bySlug = new Map(PAGES.map((p) => [p.slug, p]));
const content = document.getElementById('content');
const sidebar = document.getElementById('sidebar');
const staticSlug = document.body.dataset.slug;

/* The menu button: collapses the sidebar on desktop (remembered), opens it as a drawer on tablets and phones. */
const menu = document.getElementById('menu');
const small = matchMedia('(max-width: 880px)');
const KEY = 'aiwa-docs-sidebar';
const remembered = {
  get: () => {
    try {
      return localStorage.getItem(KEY);
    } catch {
      return null;
    }
  },
  set: (v) => {
    try {
      localStorage.setItem(KEY, v);
    } catch {
      /* private mode: the choice just is not remembered */
    }
  },
};
function syncMenu() {
  const open = small.matches ? document.body.classList.contains('nav-open') : !document.body.classList.contains('nav-collapsed');
  menu.setAttribute('aria-expanded', String(open));
  menu.setAttribute('aria-label', open ? 'Hide the menu' : 'Show the menu');
  menu.classList.toggle('is-x', small.matches && open);
}
function closeDrawer() {
  document.body.classList.remove('nav-open');
  syncMenu();
}
if (remembered.get() === 'collapsed') document.body.classList.add('nav-collapsed');
menu.addEventListener('click', () => {
  if (small.matches) document.body.classList.toggle('nav-open');
  else remembered.set(document.body.classList.toggle('nav-collapsed') ? 'collapsed' : 'open');
  syncMenu();
});
document.getElementById('backdrop')?.addEventListener('click', () => {
  closeDrawer();
  menu.focus();
});
sidebar.addEventListener('click', (e) => e.target.closest('a') && closeDrawer());
addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.body.classList.contains('nav-open')) {
    closeDrawer();
    menu.focus();
  }
});
small.addEventListener('change', closeDrawer);
syncMenu();

let mermaidLoading;
function loadMermaid() {
  mermaidLoading ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = MERMAID_URL;
    s.onload = () => {
      const dark = matchMedia('(prefers-color-scheme: dark)').matches;
      window.mermaid.initialize({ startOnLoad: false, theme: dark ? 'dark' : 'default', securityLevel: 'strict' });
      resolve(window.mermaid);
    };
    s.onerror = () => reject(new Error('mermaid failed to load'));
    document.head.append(s);
  });
  return mermaidLoading;
}

/** Copy buttons on code blocks, and diagrams. Works on pre-rendered and browser-rendered pages alike. */
function enhance(root) {
  for (const wrap of root.querySelectorAll('.code:not(:has(.copy))')) {
    const copy = document.createElement('button');
    copy.className = 'btn small copy';
    copy.type = 'button';
    copy.textContent = 'Copy';
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(wrap.querySelector('pre').textContent);
        copy.textContent = 'Copied';
      } catch {
        copy.textContent = 'Press Ctrl+C';
      }
      setTimeout(() => (copy.textContent = 'Copy'), 1500);
    };
    wrap.append(copy);
  }
  const diagrams = [...root.querySelectorAll('.mermaid:not([data-processed])')];
  if (!diagrams.length) return;
  const sources = diagrams.map((d) => d.textContent);
  loadMermaid().then(
    (mermaid) => mermaid.run({ nodes: diagrams }).catch(() => undefined),
    () =>
      diagrams.forEach((box, i) => {
        const note = document.createElement('p');
        note.className = 'loading';
        note.textContent = 'The diagram needs an internet connection. Its source:';
        const pre = document.createElement('pre');
        const code = document.createElement('code');
        code.textContent = sources[i];
        pre.append(code);
        box.replaceChildren(note, pre);
      }),
  );
}

if (staticSlug) {
  // Pre-rendered page. Old shared links such as docs/#/03-data-model/32-agent-file move to the real page.
  const m = /^#\/([^/]+)(?:\/(.+))?$/.exec(location.hash);
  if (m && bySlug.has(m[1])) location.replace(pageHref('static', staticSlug, m[1], m[2] ?? ''));
  else if (m) location.replace(pageHref('static', staticSlug, 'README'));
  enhance(content);
} else {
  sidebar.innerHTML = sidebarHtml('', 'hash');
  const cache = new Map();
  async function load(slug) {
    if (!cache.has(slug)) {
      const res = await fetch(`../${slug}.md`);
      if (!res.ok) throw new Error(`${slug}.md: HTTP ${res.status}`);
      cache.set(slug, await res.text());
    }
    return cache.get(slug);
  }

  let shown;
  async function show(slug, anchor, focus) {
    if (slug !== shown) {
      shown = slug;
      for (const a of sidebar.querySelectorAll('a')) {
        if (a.dataset.slug === slug) a.setAttribute('aria-current', 'page');
        else a.removeAttribute('aria-current');
      }
      document.title = `${bySlug.get(slug).title} · AIWA documentation`;
      content.innerHTML = '<p class="loading">Loading…</p>';
      try {
        const md = await load(slug);
        if (shown !== slug) return; // the reader already moved on
        const page = renderMarkdown(window.marked, md, { slug, mode: 'hash' });
        const { main, edit } = articleHtml(slug, page);
        content.innerHTML = main + pagerHtml(slug, 'hash') + edit;
        enhance(content);
      } catch (e) {
        shown = undefined;
        const msg =
          location.protocol === 'file:'
            ? 'Browsers do not load Markdown files from a local file. Serve the docs folder, for example with: npx serve docs'
            : `Could not load this page (${e.message}).`;
        content.innerHTML = `<p class="problem" role="alert">${esc(msg)}</p>`;
        return;
      }
    }
    const target = anchor && document.getElementById(anchor);
    if (target) target.scrollIntoView({ behavior: 'instant' });
    else window.scrollTo({ top: 0, behavior: 'instant' });
    if (focus && !target) content.focus({ preventScroll: true });
  }

  function route(fromUser) {
    const m = /^#\/([^/]+)(?:\/(.+))?$/.exec(location.hash);
    let anchor;
    try {
      anchor = m?.[2] && decodeURIComponent(m[2]);
    } catch {
      anchor = undefined;
    }
    const slug = m && bySlug.has(m[1]) ? m[1] : 'README';
    closeDrawer();
    return show(slug, anchor, fromUser);
  }

  window.addEventListener('hashchange', () => void route(true));
  void route(false);
}
