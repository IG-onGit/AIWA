/* Landing page behaviour. The page works without it: every section is plain HTML and the animated parts start in their
   finished state. With it, the hero plays a live workflow run and sections reveal as you scroll. */
(() => {
  const root = document.documentElement;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce) root.classList.add('reduce');

  // navigation panel on small screens
  const toggle = document.getElementById('navtoggle');
  const setMenu = (open) => {
    document.body.classList.toggle('menu-open', open);
    toggle?.setAttribute('aria-expanded', String(open));
    toggle?.setAttribute('aria-label', open ? 'Hide the menu' : 'Show the menu');
    toggle?.classList.toggle('is-x', open);
  };
  toggle?.addEventListener('click', () => setMenu(!document.body.classList.contains('menu-open')));
  document.getElementById('mainnav')?.addEventListener('click', (e) => e.target.closest('a') && setMenu(false));
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && document.body.classList.contains('menu-open')) {
      setMenu(false);
      toggle.focus();
    }
  });
  document.addEventListener('click', (e) => {
    if (document.body.classList.contains('menu-open') && !e.target.closest('.topbar')) setMenu(false);
  });
  matchMedia('(min-width: 901px)').addEventListener('change', () => setMenu(false));

  // scroll progress bar
  const bar = document.querySelector('.progress');
  const onScroll = () => {
    const max = root.scrollHeight - innerHeight;
    bar?.style.setProperty('--p', max > 0 ? Math.min(1, scrollY / max).toFixed(4) : 0);
  };
  addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  // reveal on scroll
  const revealables = document.querySelectorAll('[data-reveal]');
  if (!('IntersectionObserver' in window) || reduce) revealables.forEach((el) => el.classList.add('in'));
  else {
    const io = new IntersectionObserver(
      (entries) =>
        entries.forEach((e) => {
          if (e.isIntersecting) {
            e.target.classList.add('in');
            io.unobserve(e.target);
          }
        }),
      { threshold: 0.12, rootMargin: '0px 0px -40px 0px' },
    );
    revealables.forEach((el) => io.observe(el));
  }

  // numbers that count up
  const counters = document.querySelectorAll('[data-count]');
  if ('IntersectionObserver' in window && !reduce) {
    const co = new IntersectionObserver((entries) =>
      entries.forEach((e) => {
        if (!e.isIntersecting) return;
        co.unobserve(e.target);
        const el = e.target;
        const to = Number(el.dataset.count);
        const t0 = performance.now();
        const tick = (now) => {
          const k = Math.min(1, (now - t0) / 1100);
          el.textContent = String(Math.round(to * (1 - Math.pow(1 - k, 3))));
          if (k < 1) requestAnimationFrame(tick);
        };
        el.textContent = '0';
        requestAnimationFrame(tick);
      }),
    );
    counters.forEach((el) => co.observe(el));
  }

  // pointer effects (mouse only)
  if (!reduce && matchMedia('(hover: hover)').matches) {
    for (const card of document.querySelectorAll('.card')) {
      card.addEventListener('pointermove', (e) => {
        const r = card.getBoundingClientRect();
        card.style.setProperty('--mx', `${e.clientX - r.left}px`);
        card.style.setProperty('--my', `${e.clientY - r.top}px`);
      });
    }
    const stage = document.querySelector('.stage');
    const win = stage?.querySelector('.window');
    stage?.addEventListener('pointermove', (e) => {
      const r = stage.getBoundingClientRect();
      win.style.setProperty('--ry', `${(((e.clientX - r.left) / r.width - 0.5) * 6).toFixed(2)}deg`);
      win.style.setProperty('--rx', `${((0.5 - (e.clientY - r.top) / r.height) * 5).toFixed(2)}deg`);
    });
    stage?.addEventListener('pointerleave', () => {
      win.style.setProperty('--rx', '0deg');
      win.style.setProperty('--ry', '0deg');
    });
  }

  // copy buttons
  for (const btn of document.querySelectorAll('[data-copy]')) {
    btn.addEventListener('click', async () => {
      const label = btn.textContent;
      try {
        await navigator.clipboard.writeText(btn.dataset.copy);
        btn.textContent = 'Copied';
      } catch {
        btn.textContent = 'Press Ctrl+C';
      }
      setTimeout(() => (btn.textContent = label), 1500);
    });
  }

  // the live run in the hero
  const run = document.getElementById('run');
  if (!run || reduce) return;
  const nodes = Object.fromEntries([...run.querySelectorAll('.node')].map((n) => [n.dataset.id, n]));
  const edges = Object.fromEntries([...run.querySelectorAll('.edge')].map((e) => [e.dataset.id, e]));
  const packet = run.querySelector('.packet');
  const log = run.querySelector('.log');
  const status = run.querySelector('.status');
  const set = (id, s) => (nodes[id].dataset.state = s);
  const setStatus = (s, text) => {
    status.dataset.s = s;
    status.textContent = text;
  };
  let token = 0;
  let clock = 0; // simulated seconds, shown in the log
  const CANCELLED = Symbol('cancelled');
  const wait = async (ms, mine) => {
    await new Promise((r) => setTimeout(r, ms));
    clock += (ms / 1000) * 6;
    if (mine !== token) throw CANCELLED;
  };
  const stamp = () => `${String(Math.floor(clock / 60)).padStart(2, '0')}:${String(Math.floor(clock % 60)).padStart(2, '0')}`;
  const line = (who, text, cls = '') => {
    const li = document.createElement('li');
    const time = document.createElement('time');
    time.textContent = stamp();
    const b = document.createElement('b');
    b.textContent = who;
    const span = document.createElement('span');
    span.textContent = ' ' + text;
    if (cls) span.className = cls;
    li.append(time, b, span);
    log.append(li);
    while (log.children.length > 5) log.firstElementChild.remove();
  };
  const send = async (id, mine) => {
    const e = edges[id];
    e.classList.add('hot');
    packet.style.offsetPath = `path("${e.getAttribute('d')}")`;
    packet.classList.remove('go');
    void packet.getBoundingClientRect();
    packet.classList.add('go');
    await wait(750, mine);
    e.classList.remove('hot');
  };
  const reset = () => {
    for (const id in nodes) set(id, 'idle');
    log.replaceChildren();
    clock = 0;
  };

  async function play(mine) {
    reset();
    setStatus('running', 'Running');
    set('start', 'done');
    line('Start', 'task received: "Write a post about solar power"');
    await wait(900, mine);
    await send('e1', mine);
    set('res', 'running');
    line('Researcher', 'started');
    await wait(500, mine);
    await send('e5', mine);
    set('chk', 'running');
    line('Fact-checker', 'delegated by Researcher');
    await wait(1500, mine);
    set('chk', 'done');
    line('Fact-checker', 'reported back', 'ok');
    await wait(700, mine);
    set('res', 'done');
    line('Researcher', 'finished', 'ok');
    await send('e2', mine);
    set('wri', 'running');
    line('Writer', 'drafting');
    await wait(1700, mine);
    set('wri', 'waiting');
    setStatus('waiting', 'Waiting for approval');
    line('Writer', 'approval requested', 'warn');
    await wait(2200, mine);
    set('wri', 'done');
    setStatus('running', 'Running');
    line('You', 'approved the draft', 'ok');
    await send('e3', mine);
    set('rev', 'running');
    line('Reviewer', 'checking the draft');
    await wait(1500, mine);
    line('Reviewer', 'verdict: revise, 3 fixes', 'warn');
    await send('loop', mine);
    set('wri', 'running');
    line('Writer', 'revising (iteration 2)');
    await wait(1500, mine);
    set('wri', 'done');
    await send('e3', mine);
    line('Reviewer', 'checking again');
    await wait(1300, mine);
    set('rev', 'done');
    line('Reviewer', 'verdict: approve', 'ok');
    await send('e4', mine);
    set('stop', 'done');
    setStatus('done', 'Finished');
    line('Stopper', 'final post published', 'ok');
    await wait(4200, mine);
  }

  async function loop(mine) {
    try {
      while (mine === token) await play(mine);
    } catch (e) {
      if (e !== CANCELLED) throw e;
    }
  }
  const start = () => loop(++token);
  const stop = () => token++;
  new IntersectionObserver((entries) => entries.forEach((e) => (e.isIntersecting && !document.hidden ? start() : stop())), {
    threshold: 0.25,
  }).observe(run);
  document.addEventListener('visibilitychange', () => (document.hidden ? stop() : isOnScreen() && start()));
  const isOnScreen = () => {
    const r = run.getBoundingClientRect();
    return r.bottom > 0 && r.top < innerHeight;
  };
})();
