// Regenerates examples/ from src/store/examples.ts  →  npm run examples
import { build } from 'esbuild';
import { createRequire } from 'module';
import * as fs from 'fs';
import * as path from 'path';

const out = path.resolve('out/gen-examples.cjs');
await build({ entryPoints: ['src/store/examples.ts'], bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'error' });
const { EXAMPLES, renderExample } = createRequire(import.meta.url)(out);
fs.rmSync('examples', { recursive: true, force: true });
const index = [
  '# Examples',
  '',
  'Ready-made agents and workflows. Install one from VS Code with **AIWA: Add Example…**, or copy its `agents/` and `workflows/` into your data folder.',
  '',
];
for (const ex of EXAMPLES) {
  const dir = path.join('examples', ex.id);
  for (const [rel, content] of Object.entries(renderExample(ex))) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  const agents = Object.values(ex.agents)
    .map((a) => `- **${a.fm.name}** - ${a.fm.description}`)
    .join('\n');
  fs.writeFileSync(
    path.join(dir, 'README.md'),
    `# ${ex.title}\n\n${ex.description}\n\n## Agents\n\n${agents}\n\nCopy \`agents/\` and \`workflows/\` into your AIWA data folder (or use **AIWA: Add Example…**), open the **Workflows** tab and run it from a chat.\n`,
  );
  index.push(`- [${ex.title}](${ex.id}/README.md) - ${ex.description}`);
}
fs.writeFileSync('examples/README.md', index.join('\n') + '\n');
console.log(`wrote ${EXAMPLES.length} examples`);
