// npm run screenshots  →  docs/images/*.png (needs `npm run build` first and Playwright with Chromium)
import * as fs from 'fs';
import { startHarness } from './harness.mjs';

fs.mkdirSync('docs/images', { recursive: true });
const h = await startHarness('dark');
const p = await h.open({ scale: 2 });
const shot = async (route, name, wait) => {
  await p.route_(route);
  if (wait) await p.waitForSelector(wait, { timeout: 8000 });
  await p.waitForTimeout(600);
  await p.screenshot({ path: `docs/images/${name}.png` });
  console.log('wrote', name);
};
await shot('/chat/c1', 'chat-run', '.runcard');
await p.evaluate(() => document.querySelector('.nhead')?.click());
await shot('/chat/c2', 'chat-final', '.msg.result');
await shot('/workflows', 'workflows', '.card');
await shot('/workflows/code-review', 'workflow-editor', '.react-flow__node');
await shot('/agents', 'agents', 'table.grid');
await shot('/agents/review-lead', 'agent-editor', '.form');
if (p.errors.length) {
  console.error(p.errors);
  process.exitCode = 1;
}
await h.close();
