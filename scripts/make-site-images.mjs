// Renders the GitHub social preview (docs/assets/github-preview.png), the link preview (docs/assets/og-image.png)
// and the LinkedIn poster (docs/assets/social.png)
// from scripts/site-images/cards.html. The poster shows the site address from docs/CNAME (or the github.io address),
// so run `npm run site:images` again after you add a domain. Needs Playwright: npm install --no-save playwright
import { createRequire } from 'module';
import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { resolveBase } from './build-site.mjs';

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  console.error('Playwright is not installed. Run: npm install --no-save playwright   (and: npx playwright install chromium)');
  process.exit(1);
}

const url = resolveBase('docs')
  .replace(/^https:\/\//, '')
  .replace(/\/$/, '');
const html = fs.readFileSync('scripts/site-images/cards.html', 'utf8').replace('__URL__', url);
const tmp = path.resolve('_site-images.html');
fs.writeFileSync(tmp, html);
let browser;
try {
  browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }));
  const page = await browser.newPage({ viewport: { width: 1400, height: 1500 } });
  await page.goto(pathToFileURL(tmp).href);
  await page.waitForTimeout(300);
  for (const [id, file] of [
    ['github', 'docs/assets/github-preview.png'],
    ['social', 'docs/assets/social.png'],
  ]) {
    await page.locator(`#${id}`).screenshot({ path: file });
    console.log(`wrote ${file}`);
  }
  // Link preview (og:image, 1200x630): the GitHub card at the Open Graph size.
  await page.locator('#github').evaluate((el) => {
    el.style.width = '1200px';
    el.style.height = '630px';
  });
  await page.locator('#github').screenshot({ path: 'docs/assets/og-image.png' });
  console.log('wrote docs/assets/og-image.png');
} finally {
  await browser?.close();
  fs.rmSync(tmp, { force: true });
}
console.log(`address on the poster: ${url}`);
