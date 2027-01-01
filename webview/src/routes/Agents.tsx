import { useMemo, useState } from 'react';
import { call } from '../bridge';
import { errMsg, useHost, useToast } from '../hooks';
import { modelLabel } from '../../../src/shared/models';
import { Empty, Icon, Menu, Toast, ago } from '../components/ui';

export function AgentsPage({ go }: { go: (r: string) => void }) {
  const { data, reload, loading } = useHost('agents.list', undefined, ['agents', 'workflows']);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<'name' | 'modified' | 'usage'>('name');
  const toast = useToast();
  const rows = useMemo(() => {
    const f = (data ?? []).filter((a) => (a.name + a.id + a.model).toLowerCase().includes(q.toLowerCase()));
    return f.sort((a, b) =>
      sort === 'name' ? a.name.localeCompare(b.name) : sort === 'modified' ? b.mtime - a.mtime : b.usedBy.length - a.usedBy.length,
    );
  }, [data, q, sort]);
  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      reload();
    } catch (e) {
      toast.show(errMsg(e), true);
    }
  };

  return (
    <div className="page">
      <div className="page-head">
        <h1>Agents</h1>
        <div className="page-tools">
          <input
            className="search"
            placeholder="Search agents…"
            aria-label="Search agents"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <select aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
            <option value="name">Name</option>
            <option value="modified">Modified</option>
            <option value="usage">Used in workflows</option>
          </select>
          <button className="primary" onClick={() => go('/agents/new')}>
            <Icon name="add" /> New agent
          </button>
        </div>
      </div>
      {!loading && !data?.length ? (
        <Empty icon="robot" title="Create your first agent">
          <p className="muted">Agents are Markdown files in your data folder with a name, model, effort and five instruction sections.</p>
          <div className="row">
            <button className="primary" onClick={() => go('/agents/new')}>
              New agent
            </button>
            <button onClick={() => void run(() => call('project.createSample'))}>Create sample workflow</button>
            <button onClick={() => void call('project.addExample')}>Browse examples…</button>
          </div>
        </Empty>
      ) : (
        <table className="grid">
          <thead>
            <tr>
              <th>Name</th>
              <th>Model</th>
              <th>Effort</th>
              <th>Workflows</th>
              <th>Permissions</th>
              <th>Modified</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((a) => (
              <tr
                key={a.id}
                tabIndex={0}
                onClick={() => go(`/agents/${a.id}`)}
                onKeyDown={(e) => e.key === 'Enter' && go(`/agents/${a.id}`)}
              >
                <td>
                  <span className="dot" style={{ background: a.color }} /> <strong>{a.name}</strong>{' '}
                  {!a.valid && (
                    <span className="badge red" title={a.error}>
                      invalid
                    </span>
                  )}
                  {a.warnings.length > 0 && (
                    <span className="badge yellow" title={a.warnings.join('\n')}>
                      warning
                    </span>
                  )}
                  <div className="muted small">{a.description}</div>
                </td>
                <td title={a.model}>{modelLabel(a.model)}</td>
                <td>{a.effort}</td>
                <td title={a.usedBy.join(', ')}>{a.usedBy.length}</td>
                <td>{a.preset}</td>
                <td className="muted">{ago(a.mtime)}</td>
                <td onClick={(e) => e.stopPropagation()}>
                  <Menu
                    items={[
                      { label: 'Edit', onClick: () => go(`/agents/${a.id}`) },
                      { label: 'Duplicate', onClick: () => void run(() => call('agents.duplicate', { id: a.id })) },
                      { label: 'Open .md', onClick: () => void run(() => call('agents.openFile', { id: a.id })) },
                      { label: 'Delete', danger: true, onClick: () => void run(() => call('agents.delete', { id: a.id })) },
                    ]}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Toast msg={toast.msg} />
    </div>
  );
}
