// npm run test:a11y - runs axe-core against the real webview (mocked host) in dark and light themes.
import { createRequire } from 'module';
import * as fs from 'fs';
import { startHarness } from './harness.mjs';

const require = createRequire(import.meta.url);
const axeSource = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const routes = [
  '/chat/c1',
  '/chat/c2',
  '/workflows',
  '/workflows/code-review',
  '/agents',
  '/agents/review-lead',
  '/profile',
  '/profile/entities',
  '/profile/jobs',
  '/profile/projects',
  '/profile/subscriptions',
  '/settings',
];
let failures = 0;

for (const theme of ['dark', 'light']) {
  const h = await startHarness(theme);
  const p = await h.open();
  for (const route of [...routes, 'form', 'setup']) {
    if (route === 'setup') {
      await p.evaluate(() => {
        Object.assign(window.__MOCK.R['state.get'], { dataFolder: null, dataFolderReady: false });
        window.postMessage({ type: 'evt', name: 'changed', data: { scope: 'settings' } }, '*');
      });
      await p.route_('/chat');
      await p.waitForSelector('.setup');
    } else if (route === 'form') {
      // the add form with its error messages showing
      await p.route_('/profile/projects');
      await p.click('.add-btn');
      await p.selectOption('#f-type', 'Job');
      await p.click('.record-dialog [type=submit]');
      await p.waitForSelector('#e-name');
    } else await p.route_(route);
    await p.waitForTimeout(400);
    await p.evaluate(axeSource);
    const res = await p.evaluate(() =>
      // eslint-disable-next-line no-undef
      axe.run(document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] },
        rules: { region: { enabled: false } },
      }),
    );
    const bad = res.violations.filter((v) => ['serious', 'critical'].includes(v.impact));
    console.log(`${bad.length ? 'FAIL' : 'ok  '} ${theme} ${route} (${res.violations.length} total, ${bad.length} serious/critical)`);
    for (const v of bad) {
      failures++;
      console.log(`   - [${v.impact}] ${v.id}: ${v.help} (${v.nodes.length} nodes) e.g. ${v.nodes[0].target.join(' ')}`);
    }
  }
  await h.close();
}
process.exit(failures ? 1 : 0);
