// Serves dist/webview with a mocked VS Code host so the real UI can be screenshotted and audited headlessly.
import { build } from 'esbuild';
import { createRequire } from 'module';
import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';

const require = createRequire(import.meta.url);
const dist = path.resolve('dist/webview');

export async function loadFixtures() {
  await build({
    entryPoints: ['test/webview/fixtures.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: 'out/fixtures.cjs',
    logLevel: 'error',
  });
  const { makeFixtures } = require(path.resolve('out/fixtures.cjs'));
  const { EXAMPLES } = await buildExamples();
  return { ...(await makeFixtures()), EXAMPLES };
}
async function buildExamples() {
  await build({
    entryPoints: ['src/store/examples.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: 'out/examples.cjs',
    logLevel: 'error',
  });
  return require(path.resolve('out/examples.cjs'));
}

function buildMock(fx) {
  const agents = [];
  const details = {};
  const used = {};
  for (const ex of fx.EXAMPLES) for (const n of ex.workflow.nodes) if (n.type === 'agent') (used[n.agentId] ??= []).push(ex.id);
  for (const ex of fx.EXAMPLES) {
    for (const [id, a] of Object.entries(ex.agents)) {
      if (details[id]) continue;
      agents.push({
        id,
        valid: true,
        warnings: [],
        mtime: Date.now() - agents.length * 3600e3,
        name: a.fm.name,
        model: a.fm.model,
        effort: a.fm.effort,
        preset: a.fm.permissions.preset,
        color: a.fm.color,
        description: a.fm.description,
        usedBy: used[id] ?? [],
      });
      details[id] = { id, mtime: 1, frontmatter: a.fm, body: a.body, warnings: [], usedBy: used[id] ?? [] };
    }
  }
  const colors = Object.fromEntries(agents.map((a) => [a.id, a.color]));
  const wfList = fx.EXAMPLES.map((ex, i) => ({
    id: ex.workflow.id,
    valid: true,
    mtime: Date.now() - i * 86400e3,
    name: ex.workflow.name,
    description: ex.workflow.description,
    agentCount: ex.workflow.nodes.filter((n) => n.type === 'agent').length,
    issueCount: 0,
    workflow: ex.workflow,
    agentColors: colors,
  }));
  return {
    R: {
      'state.get': {
        folder: '/home/me/project',
        dataFolder: '/home/me/aiwa-data',
        dataFolderReady: true,
        trusted: true,
        platform: 'linux',
        sandboxAvailable: true,
        settings: {
          claudePath: '',
          autoOpenPanel: true,
          maxConcurrency: 3,
          defaultModel: 'sonnet',
          defaultEffort: 'medium',
          sandbox: 'auto',
          agentTimeoutMinutes: 30,
          loadUserClaudeConfig: false,
          maxAttachmentMB: 25,
        },
        cli: {
          found: true,
          path: '/usr/local/bin/claude',
          supported: true,
          signedIn: true,
          version: '2.1.358',
          authMethod: 'claude.ai',
          capabilities: { version: '2.1.358', jsonSchema: true, restricted: true, permissionPrompts: true, maxTurns: false },
        },
      },
      'agents.list': agents,
      'workflows.list': wfList,
      'chats.list': [{ id: 'c1', title: 'Blog post about solar', createdAt: fx.now, updatedAt: Date.now(), status: 'waiting' }],
    },
  };
}

export async function startHarness(theme = 'dark') {
  const fx = await loadFixtures();
  const mock = buildMock(fx);
  const css = fs.readFileSync('test/webview/theme.css', 'utf8');
  const bootstrap = `window.__MOCK=${JSON.stringify({ R: mock.R })};window.__SENT=[];window.__ST=undefined;
window.acquireVsCodeApi=()=>({getState:()=>window.__ST,setState:s=>{window.__ST=s},postMessage:m=>{ if(m.type!=='req')return; window.__SENT.push(m.method); const r=window.__MOCK.R[m.method]; const f=window.__FN&&window.__FN[m.method]; let result=f?f(m.params):r; setTimeout(()=>window.postMessage({type:'res',id:m.id,ok:true,result:result===undefined?null:result},'*'),3);}});`;
  // Functions close over fixtures, so ship the fixture data and re-create the closures in the page.
  const page = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>AIWA</title><link rel="stylesheet" href="/index.css"><style>${css}</style></head><body class="vscode-${theme}"><div id="root"></div>
<script>window.__FX=${JSON.stringify({ EXAMPLES: fx.EXAMPLES, blog: fx.blog, review: fx.review, now: fx.now })};</script>
<script>${bootstrap}
(function(){const fx=window.__FX;const used={};
const agents=window.__MOCK.R['agents.list'];const info=Object.fromEntries(agents.map(a=>[a.id,{name:a.name,model:a.model,effort:a.effort,color:a.color}]));
const details={};for(const ex of fx.EXAMPLES)for(const [id,a] of Object.entries(ex.agents))details[id]={id,mtime:1,frontmatter:a.fm,body:a.body,warnings:[],usedBy:(agents.find(x=>x.id===id)||{}).usedBy||[]};
const chat=(run,title,task)=>({chat:{schemaVersion:1,id:'c1',title,createdAt:fx.now,freeChat:{claudeSessionId:null,model:'sonnet',effort:'medium'},runs:[run.state.id]},messages:[{id:'m1',ts:fx.now,type:'run_started',runId:run.state.id,workflowId:run.state.workflowId,task},...(run.state.status==='succeeded'?run.state.workflow.nodes.filter(n=>n.type==='end').map((n,i)=>({id:'o'+i,ts:fx.now,type:'run_output',runId:run.state.id,nodeId:n.id,workflowId:run.state.workflowId,text:run.outputs[run.state.id+':'+n.id]||''})).filter(m=>m.text):[])],runs:[run.state],attachments:[],pending:[],freeRunning:false});
window.__FN={'agents.get':p=>details[p.id],'workflows.get':p=>({workflow:fx.EXAMPLES.find(e=>e.workflow.id===p.id).workflow,mtime:1,agents:info}),
'chats.get':p=>p.id==='c2'?chat(fx.review,'Review auth module','${'Review the authentication module in src/auth for problems.'}'):chat(fx.blog,'Blog post about solar','${'Write a blog post about how small teams can adopt solar power.'}'),
'runs.readOutput':p=>(fx.blog.outputs[p.runId+':'+p.nodeId]||fx.review.outputs[p.runId+':'+p.nodeId]||'')};})();
</script><script type="module" src="/index.js"></script></body></html>`;
  const server = http
    .createServer((req, res) => {
      const u = req.url.split('?')[0];
      if (u === '/') {
        res.setHeader('content-type', 'text/html; charset=utf-8');
        return res.end(page);
      }
      const f = path.join(dist, u);
      if (f.startsWith(dist) && fs.existsSync(f) && fs.statSync(f).isFile()) {
        res.setHeader(
          'content-type',
          u.endsWith('.js') ? 'text/javascript; charset=utf-8' : u.endsWith('.css') ? 'text/css; charset=utf-8' : 'font/ttf',
        );
        return res.end(fs.readFileSync(f));
      }
      res.statusCode = 404;
      res.end();
    })
    .listen(0);
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  return {
    port: server.address().port,
    browser,
    async open(opts = {}) {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: opts.scale ?? 1 });
      const p = await ctx.newPage();
      const errors = [];
      p.on('pageerror', (e) => errors.push(e.message));
      p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
      await p.goto(`http://localhost:${server.address().port}/`);
      await p.waitForSelector('.topbar');
      p.errors = errors;
      p.route_ = async (route) => {
        await p.evaluate((r) => window.postMessage({ type: 'evt', name: 'navigate', data: { route: r } }, '*'), route);
        await p.waitForTimeout(350);
      };
      return p;
    },
    async close() {
      await browser.close();
      server.close();
    },
  };
}
