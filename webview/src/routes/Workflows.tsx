import { useMemo, useState } from 'react';
import { call } from '../bridge';
import { errMsg, useHost, useToast } from '../hooks';
import { CoverSvg, Empty, Icon, Menu, Toast, ago } from '../components/ui';

export function WorkflowsPage({ go }: { go: (r: string) => void }) {
  const { data, reload, loading } = useHost('workflows.list', undefined, ['workflows', 'agents']);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<'name' | 'modified' | 'agents'>('modified');
  const toast = useToast();
  const rows = useMemo(
    () =>
      (data ?? [])
        .filter((w) => (w.name + w.id).toLowerCase().includes(q.toLowerCase()))
        .sort((a, b) =>
          sort === 'name' ? a.name.localeCompare(b.name) : sort === 'modified' ? b.mtime - a.mtime : b.agentCount - a.agentCount,
        ),
    [data, q, sort],
  );
  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      reload();
    } catch (e) {
      toast.show(errMsg(e), true);
    }
  };
  const create = () => act(async () => go(`/workflows/${(await call('workflows.create')).id}`));
  const runInChat = (id: string) =>
    act(async () => {
      const c = await call('chats.create', { workflowId: id });
      sessionStorage.setItem(`wf:${c.id}`, id);
      go(`/chat/${c.id}`);
    });

  return (
    <div className="page">
      <div className="page-head">
        <h1>Workflows</h1>
        <div className="page-tools">
          <input
            className="search"
            placeholder="Search workflows…"
            aria-label="Search workflows"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <select aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
            <option value="modified">Modified</option>
            <option value="name">Name</option>
            <option value="agents">Agent count</option>
          </select>
          <button className="primary" onClick={() => void create()}>
            <Icon name="add" /> New workflow
          </button>
        </div>
      </div>
      {!loading && !data?.length ? (
        <Empty icon="type-hierarchy" title="Create your first workflow">
          <p className="muted">Compose agents on a canvas; AIWA runs the graph deterministically, one Claude Code process per agent.</p>
          <div className="row">
            <button className="primary" onClick={() => void create()}>
              New workflow
            </button>
            <button onClick={() => void act(() => call('project.createSample'))}>Create sample workflow</button>
            <button onClick={() => void call('project.addExample')}>Browse examples…</button>
          </div>
        </Empty>
      ) : (
        <div className="cards">
          {rows.map((w) => (
            <article
              key={w.id}
              className="card"
              tabIndex={0}
              onClick={() => go(`/workflows/${w.id}`)}
              onKeyDown={(e) => e.key === 'Enter' && go(`/workflows/${w.id}`)}
            >
              <div className="cover-wrap">
                {w.workflow ? <CoverSvg workflow={w.workflow} colors={w.agentColors} /> : <div className="center muted">Invalid file</div>}
              </div>
              <div className="card-body">
                <div className="row between">
                  <strong>{w.name}</strong>
                  <div onClick={(e) => e.stopPropagation()}>
                    <Menu
                      items={[
                        { label: 'Open', onClick: () => go(`/workflows/${w.id}`) },
                        { label: 'Run in new chat', onClick: () => void runInChat(w.id) },
                        { label: 'Duplicate', onClick: () => void act(() => call('workflows.duplicate', { id: w.id })) },
                        { label: 'Open JSON', onClick: () => void act(() => call('workflows.openFile', { id: w.id })) },
                        { label: 'Delete', danger: true, onClick: () => void act(() => call('workflows.delete', { id: w.id })) },
                      ]}
                    />
                  </div>
                </div>
                <div className="muted small">
                  {w.agentCount} agent{w.agentCount === 1 ? '' : 's'} · {ago(w.mtime)}
                  {!w.valid && (
                    <span className="badge red" title={w.error}>
                      {' '}
                      invalid
                    </span>
                  )}
                  {w.valid && w.issueCount > 0 && (
                    <span className="badge yellow" title="Fix validation errors before running">
                      {' '}
                      {w.issueCount} issue{w.issueCount > 1 ? 's' : ''}
                    </span>
                  )}
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
      <Toast msg={toast.msg} />
    </div>
  );
}
