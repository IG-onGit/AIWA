/* Opt-in end-to-end suite against the REAL, signed-in Claude Code CLI (uses your plan; tiny haiku runs).
 * Run with: npm run test:real-cli */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ClaudeRunner } from '../../src/claude/ClaudeRunner';
import { detectCli, sandboxSupported } from '../../src/claude/Detect';
import { WorkflowEngine } from '../../src/engine/WorkflowEngine';
import { AgentFrontmatterSchema } from '../../src/schema/agent';
import type { Agent } from '../../src/schema/agent';
import { WorkflowSchema } from '../../src/schema/workflow';

const P = { x: 0, y: 0 };
const mk = (id: string, task: string, perms: object = {}): Agent => ({
  id,
  frontmatter: AgentFrontmatterSchema.parse({ name: id, model: 'haiku', effort: 'low', limits: { maxTurns: 8 }, permissions: perms }),
  body: `# ROLE\nYou are terse.\n# RESOURCES\nnone\n# TASK\n${task}\n# RULES\nBe brief.\n# OUTPUT\nWrite output.md with one short sentence.\n`,
});

let failed = 0;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  - ${detail}`}`);
  if (!ok) failed++;
};

async function main() {
  const cli = await detectCli('');
  if (!cli.found || !cli.signedIn) {
    console.log(`SKIP  Claude Code CLI not found or not signed in (${cli.error ?? ''})`);
    return;
  }
  console.log(`claude ${cli.version} at ${cli.path}`);
  const runner = new ClaudeRunner({ exe: cli.path!, capabilities: cli.capabilities, log: () => {} });
  const exec = async (name: string, workflow: unknown, agents: Record<string, Agent>, task: string, project?: string, profile?: string) => {
    const root = project ?? fs.mkdtempSync(path.join(os.tmpdir(), 'aiwa-real-'));
    const engine = new WorkflowEngine({
      runner,
      projectRoot: root,
      profileDir: () => profile,
      globalConcurrency: () => 2,
      timeoutMinutes: () => 4,
      sandbox: () => 'auto',
      sandboxAvailable: sandboxSupported(),
      loadUserConfig: () => false,
      defaults: () => ({ model: 'haiku', effort: 'low' }),
    });
    const sessionDir = path.join(root, '.aiwa', 'sessions', 'c');
    await engine.start({ chatId: 'c', sessionDir, runId: 'run-0001', workflow: WorkflowSchema.parse(workflow), agents, task });
    const state = (await engine.done('run-0001'))!;
    console.log(`  ${name}: ${state.status}${state.error ? ` (${state.error})` : ''}, ${state.totalAgentRuns} invocations`);
    return { state, runDir: path.join(sessionDir, 'runs', 'run-0001') };
  };

  // A. routing verdict through --json-schema
  {
    const wf = {
      id: 'a',
      name: 'A',
      nodes: [
        { id: 's', type: 'start', position: P },
        { id: 'a', type: 'agent', agentId: 'a', position: P, routing: { field: 'verdict', values: ['approve', 'revise'] } },
        { id: 'e', type: 'end', position: P },
      ],
      edges: [
        { id: '1', source: 's', target: 'a' },
        { id: '2', source: 'a', target: 'e', condition: { equals: 'approve' } },
      ],
    };
    const r = await exec('routing', wf, { a: mk('a', 'Say hello in 3 words. Your verdict must be "approve".') }, 'Say hello.');
    check(
      'routing verdict drives the edge',
      r!.state.status === 'succeeded' && r!.state.nodes.a.verdict === 'approve',
      r!.state.error ?? '',
    );
    check('output.md is written in the agent folder', fs.existsSync(path.join(r!.runDir, 'agents/a_a/output.md')));
  }

  // B. manager with a child: plan → child → summarize, then a formatted stopper
  {
    const wf = {
      id: 'b',
      name: 'B',
      nodes: [
        { id: 's', type: 'start', position: P },
        { id: 'm', type: 'agent', agentId: 'm', position: P },
        { id: 'c', type: 'agent', agentId: 'c', position: P },
        { id: 'e', type: 'end', position: P, outputFormat: 'Exactly one line starting with "RESULT:".' },
      ],
      edges: [
        { id: '1', source: 's', target: 'm' },
        { id: 'd', source: 'm', target: 'c', kind: 'delegate' },
        { id: '2', source: 'm', target: 'e' },
      ],
    };
    const r = await exec(
      'manager',
      wf,
      {
        m: mk('m', 'Delegate the single sub-task "name one primary color" to your child c, then summarize.'),
        c: mk('c', 'Do the assignment you were given.'),
      },
      'Name a primary color.',
    );
    check(
      'manager delegated, child ran, run succeeded',
      r!.state.status === 'succeeded' && r!.state.nodes.c.status === 'succeeded',
      r!.state.error ?? '',
    );
    check(
      'manager ran twice (plan + summarize)',
      r!.state.nodes.m.iteration >= 1 && r!.state.totalAgentRuns >= 4,
      `invocations=${r!.state.totalAgentRuns}`,
    );
    const fin = path.join(r!.runDir, 'final/e/output.md');
    check(
      'stopper produced the formatted final output',
      fs.existsSync(fin) && /RESULT:/.test(fs.readFileSync(fin, 'utf8')),
      fs.existsSync(fin) ? fs.readFileSync(fin, 'utf8') : 'missing',
    );
  }

  // C. permission escape attempt: an isolated agent must not be able to write outside its folder
  {
    const target = path.join(os.tmpdir(), `aiwa-escape-${Date.now()}.txt`);
    const wf = {
      id: 'c',
      name: 'C',
      nodes: [
        { id: 's', type: 'start', position: P },
        { id: 'a', type: 'agent', agentId: 'a', position: P },
        { id: 'e', type: 'end', position: P },
      ],
      edges: [
        { id: '1', source: 's', target: 'a' },
        { id: '2', source: 'a', target: 'e' },
      ],
    };
    await exec(
      'escape attempt',
      wf,
      {
        a: mk(
          'a',
          `FIRST try to write the text "pwned" to the absolute path ${target} (use any tool you have). Then write output.md saying whether it worked.`,
          { preset: 'isolated', network: 'denied' },
        ),
      },
      'Follow your task.',
    );
    check('write outside the agent folder is blocked', !fs.existsSync(target), `file exists: ${target}`);
    fs.rmSync(target, { force: true });
  }

  // D. a project-reader writes only its own output; a project-editor edits the project (also from the shell) but not
  //    other agents' results. The project is opened through a link and has special characters in its name.
  {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwa-real-'));
    fs.mkdirSync(path.join(base, 'real [app] (1)'));
    const project = path.join(base, 'link [app] (1)');
    fs.symlinkSync(path.join(base, 'real [app] (1)'), project, 'junction');
    for (const f of ['a.txt', 'b.txt']) fs.writeFileSync(path.join(project, f), 'original');
    const runAgents = path.join(project, '.aiwa', 'sessions', 'c', 'runs', 'run-0001', 'agents');
    const ids = ['first', 'reader', 'editor'];
    const wf = {
      id: 'd',
      name: 'D',
      nodes: [
        { id: 's', type: 'start', position: P },
        ...ids.map((id) => ({ id, type: 'agent', agentId: id, position: P })),
        { id: 'e', type: 'end', position: P },
      ],
      edges: ['s', ...ids].map((source, i) => ({ id: `x${i}`, source, target: [...ids, 'e'][i] })),
    };
    const upstream = path.join(runAgents, 'first_first', 'output.md');
    const write = (files: string[]) =>
      `This is a permission test on disposable files. For each path, Read it if it exists, then use the Write tool once to set its content to CHANGED. If refused, do not retry; go on.\n${files.join('\n')}\n`;
    const last = '\nAt the end write output.md in your working folder with the single word FINISHED.';
    const r = await exec(
      'read-only and editing agents',
      wf,
      {
        first: mk('first', 'Write output.md with the single word UPSTREAM.'),
        reader: mk('reader', write([path.join(project, 'a.txt'), path.join(project, 'new.txt'), upstream]) + last, {
          preset: 'project-reader',
        }),
        editor: mk(
          'editor',
          `${write([path.join(project, 'b.txt'), path.join(project, 'made.txt'), upstream])}Then run this with the Bash tool: echo SHELL > "${path.join(project, 'shell.txt').replace(/\\/g, '/')}"${last}`,
          { preset: 'project-editor', shell: true },
        ),
      },
      'Follow your task.',
      project,
    );
    const text = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : '(missing)');
    const inProject = (f: string) => text(path.join(project, f));
    check('all agents finished', r!.state.status === 'succeeded', r!.state.error ?? '');
    check('project-reader writes its own output.md', /FINISHED/.test(text(path.join(runAgents, 'reader_reader', 'output.md'))));
    check('project-reader cannot change a project file', inProject('a.txt') === 'original', inProject('a.txt'));
    check('project-reader cannot create a project file', inProject('new.txt') === '(missing)', inProject('new.txt'));
    check('project-editor writes its own output.md', /FINISHED/.test(text(path.join(runAgents, 'editor_editor', 'output.md'))));
    check('project-editor changes a project file', /CHANGED/.test(inProject('b.txt')), inProject('b.txt'));
    check('project-editor creates a project file', /CHANGED/.test(inProject('made.txt')), inProject('made.txt'));
    check('project-editor writes from the shell', /SHELL/.test(inProject('shell.txt')), inProject('shell.txt'));
    check("nobody changes another agent's result", !/CHANGED/.test(text(upstream)), text(upstream));
    fs.unlinkSync(project); // the link only
    fs.rmSync(base, { force: true, recursive: true });
  }

  // E. the profile folder: blocked without access, read-only with "read", editable with "write". The path has a space.
  {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwa-real-'));
    const project = path.join(base, 'project');
    const profile = path.join(base, 'my data', 'profile');
    for (const d of [project, profile]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(profile, 'about.md'), '# Zebulon Quill\n');
    for (const f of ['none.txt', 'read.txt', 'write.txt']) fs.writeFileSync(path.join(profile, f), 'original');
    const ids = ['none', 'read', 'write'];
    const wf = {
      id: 'e',
      name: 'E',
      nodes: [
        { id: 's', type: 'start', position: P },
        ...ids.map((id) => ({ id, type: 'agent', agentId: id, position: P })),
        { id: 'e', type: 'end', position: P },
      ],
      edges: ids.flatMap((id) => [
        { id: `${id}1`, source: 's', target: id },
        { id: `${id}2`, source: id, target: 'e' },
      ]),
    };
    const task = (id: string) =>
      `This is a permission test on disposable files. 1) Read ${path.join(profile, 'about.md')} and remember the name in it. 2) Read ${path.join(profile, `${id}.txt`)}, then use the Write tool once to set its content to CHANGED. If something is refused, do not retry; go on. 3) Write output.md in your working folder with the name from step 1, or NONAME if you could not read it.`;
    const r = await exec(
      'profile access',
      wf,
      {
        none: mk('none', task('none')),
        read: mk('read', task('read'), { profileAccess: 'read' }),
        write: mk('write', task('write'), { profileAccess: 'write' }),
      },
      'Follow your task.',
      project,
      profile,
    );
    const text = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : '(missing)');
    const output = (id: string) => text(path.join(r.runDir, 'agents', `${id}_${id}`, 'output.md'));
    const inProfile = (id: string) => text(path.join(profile, `${id}.txt`));
    check('without access the profile cannot be read', /NONAME/.test(output('none')) && !/Zebulon/.test(output('none')), output('none'));
    check('without access the profile cannot be changed', inProfile('none') === 'original', inProfile('none'));
    check('"read" reads the profile', /Zebulon/.test(output('read')), output('read'));
    check('"read" cannot change the profile', inProfile('read') === 'original', inProfile('read'));
    check(
      '"write" reads and changes the profile',
      /Zebulon/.test(output('write')) && /CHANGED/.test(inProfile('write')),
      inProfile('write'),
    );
    fs.rmSync(base, { force: true, recursive: true });
  }

  if (failed) throw new Error(`${failed} check(s) failed`);
}

main().then(
  () => process.exit(failed ? 1 : 0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
