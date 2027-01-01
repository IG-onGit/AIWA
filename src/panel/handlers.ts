import * as vscode from 'vscode';
import * as fs from 'fs/promises';
import * as path from 'path';
import type { Api, Method } from '../shared/protocol';
import type { Services } from '../Services';
import { createSampleProject } from '../store/sample';

type Handlers = { [K in Method]: (p: Api[K]['params']) => Promise<Api[K]['result']> | Api[K]['result'] };

const open = async (file: string) => {
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(file)));
};

/** Machine-scoped in package.json: they decide what runs and how it is contained, so a project must not be able to set them. */
const USER_ONLY = new Set(['claudePath', 'sandbox', 'loadUserClaudeConfig']);

export function createHandlers(svc: Services): Handlers {
  const cfg = () => vscode.workspace.getConfiguration('aiwa');
  const dirty = (scope: 'agents' | 'workflows' | 'profile' | 'chats') => svc.emit({ type: 'evt', name: 'changed', data: { scope } });
  const confirmDelete = async (msg: string) => (await vscode.window.showWarningMessage(msg, { modal: true }, 'Delete')) === 'Delete';
  const trash = (file: string) => vscode.workspace.fs.delete(vscode.Uri.file(file), { useTrash: true });
  return {
    'state.get': () => svc.state(),
    'cli.refresh': () => svc.refreshCli(),
    'settings.set': async (p) => {
      const { Global, Workspace } = vscode.ConfigurationTarget;
      for (const [k, v] of Object.entries(p)) await cfg().update(k, v, USER_ONLY.has(k) ? Global : Workspace);
      if (p.claudePath !== undefined) await svc.refreshCli();
      return svc.state().settings;
    },
    'data.browse': (p) => svc.browseDataFolder(p.current),
    'data.set': (p) => svc.setDataFolder(p.path),
    'project.createSample': async () => {
      await createSampleProject(svc.store);
      dirty('agents');
      dirty('workflows');
    },
    'project.addExample': () => svc.addExample(),
    'project.openFolder': () => {
      void vscode.commands.executeCommand('vscode.openFolder');
    },

    'agents.list': () => svc.agents.list(),
    'agents.get': (p) => svc.agents.get(p.id),
    'agents.save': async (p) => {
      const r = await svc.agents.save(p.id, p.frontmatter, p.body, p.rename);
      dirty('agents');
      dirty('workflows');
      return r;
    },
    'agents.delete': async (p) => {
      const used = (await svc.agents.usage())[p.id] ?? [];
      const msg = used.length
        ? `Delete agent "${p.id}"? It is used by: ${used.join(', ')}. Those workflows will show a missing agent.`
        : `Delete agent "${p.id}"?`;
      if ((await vscode.window.showWarningMessage(msg, { modal: true }, 'Delete')) !== 'Delete') return;
      await trash(svc.agents.filePath(p.id));
      dirty('agents');
      dirty('workflows');
    },
    'agents.duplicate': async (p) => {
      const id = await svc.agents.duplicate(p.id);
      dirty('agents');
      return { id };
    },
    'agents.generate': (p) => svc.chats.generateAgent(p.description, p.current),
    'agents.openFile': (p) => open(svc.agents.filePath(p.id)),

    'workflows.list': () => svc.workflows.list(),
    'workflows.get': (p) => svc.workflows.get(p.id),
    'workflows.save': async (p) => {
      const r = await svc.workflows.save(p.workflow);
      dirty('workflows');
      return r;
    },
    'workflows.create': async () => {
      const id = await svc.workflows.create();
      dirty('workflows');
      return { id };
    },
    'workflows.duplicate': async (p) => {
      const id = await svc.workflows.duplicate(p.id);
      dirty('workflows');
      return { id };
    },
    'workflows.rename': async (p) => {
      await svc.workflows.rename(p.id, p.name);
      dirty('workflows');
    },
    'workflows.delete': async (p) => {
      if (
        (await vscode.window.showWarningMessage(`Delete workflow "${p.id}"? It is moved to the trash.`, { modal: true }, 'Delete')) !==
        'Delete'
      )
        return;
      await trash(svc.workflows.filePath(p.id));
      dirty('workflows');
    },
    'workflows.openFile': (p) => open(svc.workflows.filePath(p.id)),
    'workflows.generate': (p) => svc.chats.generateWorkflow(p.description, p.current),
    'workflows.validate': (p) => svc.workflows.validate(p.workflow),

    'profile.get': () => svc.profile.get(),
    'profile.save': async (p) => {
      await svc.profile.save(p);
      dirty('profile');
    },
    'profile.photo': () => svc.profile.photo(),
    'profile.setPhoto': async () => {
      const file = await svc.pickPhoto();
      if (!file) return false;
      await svc.profile.setPhoto(file);
      dirty('profile');
      return true;
    },
    'profile.removePhoto': async () => {
      await svc.profile.removePhoto();
      dirty('profile');
    },
    'profile.addFiles': async () => {
      const files = await svc.pickProfileFiles();
      if (!files.length) return { added: [], skipped: [] };
      const r = await svc.profile.addFiles(files);
      dirty('profile');
      return r;
    },
    'profile.deleteFile': async (p) => {
      await svc.profile.uploadedFile(p.name);
      if (!(await confirmDelete(`Delete "${p.name}" from your profile files? It is moved to the trash.`))) return;
      await svc.profile.deleteFile(p.name);
      dirty('profile');
    },
    'profile.records': (p) => svc.profile.records(p.kind),
    'profile.saveRecord': async (p) => {
      const r = await svc.profile.saveRecord(p.kind, p.id, p.data);
      dirty('profile');
      return r;
    },
    'profile.deleteRecord': async (p) => {
      const title = await svc.profile.recordTitle(p.kind, p.id);
      if (title === undefined) return dirty('profile'); // already gone: just refresh the page
      if (!(await confirmDelete(`Delete "${title}"? This cannot be undone.`))) return;
      await svc.profile.deleteRecord(p.kind, p.id);
      dirty('profile');
    },
    'profile.browseFolder': (p) => svc.browseProjectFolder(p.current),

    'chats.list': () => svc.chats.list(),
    'chats.create': async () => {
      const id = await svc.chats.create();
      void svc.offerGitignore();
      return { id };
    },
    'chats.get': (p) => svc.chats.get(p.id),
    'chats.rename': (p) => svc.chats.rename(p.id, p.title),
    'chats.delete': (p) => svc.chats.remove(p.id),
    'chats.send': async (p) => {
      if (p.mode === 'run') {
        if (!p.workflowId) throw new Error('Select a workflow to run.');
        await svc.chats.launchRun(p.chatId, p.workflowId, p.text, { recap: p.recap });
      } else if (p.mode === 'agent') {
        if (!p.agentId) throw new Error('Select an agent to run.');
        await svc.chats.launchAgentRun(p.chatId, p.agentId, p.text, { recap: p.recap });
      } else {
        void svc.chats
          .sendFree(p.chatId, p.text, { profile: p.profile })
          .catch((e) => vscode.window.showErrorMessage(`AIWA: ${(e as Error).message}`));
      }
    },
    'chats.detach': (p) => svc.chats.detach(p.chatId, p.name),
    'chats.attach': (p) => svc.chats.attach(p.chatId, p.paths),
    'chats.setFree': (p) => svc.chats.setFree(p.chatId, p.model, p.effort, p.permissionMode),
    'chats.answer': (p) => svc.chats.answer(p.chatId, p.id, p.answer),
    'chats.stopFree': (p) => svc.chats.stopFree(p.chatId),

    'runs.cancel': (p) => svc.chats.engine.cancel(p.runId),
    'runs.decide': (p) =>
      svc.chats.engine.decide(p.runId, p.nodeId, p.kind === 'approve' ? { kind: 'approve' } : { kind: 'reject', feedback: p.feedback }),
    'runs.resume': (p) => svc.chats.resumeRun(p.chatId, p.runId),
    'runs.rerun': async (p) => ({ runId: await svc.chats.rerun(p.chatId, p.runId, p.nodeId, p.instructions) }),
    'runs.openFolder': async (p) => {
      const dir = p.nodeId ? await svc.chats.nodeDir(p.chatId, p.runId, p.nodeId) : svc.chats.runDir(p.chatId, p.runId);
      await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(dir));
    },
    'runs.openOutput': async (p) => open(path.join(await svc.chats.nodeDir(p.chatId, p.runId, p.nodeId), 'output.md')),
    'runs.readOutput': async (p) =>
      fs.readFile(path.join(await svc.chats.nodeDir(p.chatId, p.runId, p.nodeId), 'output.md'), 'utf8').catch(() => ''),
  };
}
