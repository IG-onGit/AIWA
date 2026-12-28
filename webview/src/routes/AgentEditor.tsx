import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Markdown } from '../components/Markdown';
import { call } from '../bridge';
import { errMsg, useEvent, useHost, useToast } from '../hooks';
import { Icon, ModelSelect, Toast } from '../components/ui';
import { AGENT_BODY_TEMPLATE, checkSections } from '../../../src/schema/agent';
import type { AgentFrontmatter } from '../../../src/schema/agent';
import { DEFAULT_EFFORT, DEFAULT_MODEL, modelOptions, nearestEffort, supportedEfforts } from '../../../src/shared/models';
import type { AgentDetail, AppState } from '../../../src/shared/protocol';

const DIR = (s: string) =>
  s
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean);

export function AgentEditor({ id, go, state }: { id: string | null; go: (r: string) => void; state: AppState }) {
  const existing = useHost('agents.get', { id: id ?? '' }, [], [id]);
  const [fm, setFm] = useState<AgentFrontmatter | undefined>();
  const [body, setBody] = useState('');
  const [preview, setPreview] = useState(false);
  // A new agent starts in the Describe view; an existing one starts on its instructions.
  const [describing, setDescribing] = useState(id === null);
  const [desc, setDesc] = useState('');
  const [generating, setGenerating] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [conflict, setConflict] = useState<AgentDetail | undefined>();
  const mtime = useRef(0);
  const saving = useRef(false);
  const toast = useToast();

  const load = useCallback((d: AgentDetail) => {
    mtime.current = d.mtime;
    setFm(d.frontmatter);
    setBody(d.body);
    setDirty(false);
    setConflict(undefined);
  }, []);
  // Agents are shared by all projects, so another window may edit this file while it is open here.
  useEvent((e) => {
    if (e.name !== 'changed' || e.data.scope !== 'agents' || !id) return;
    call('agents.get', { id }).then(
      (d) => {
        if (saving.current || d.mtime <= mtime.current) return;
        if (dirty) setConflict(d);
        else load(d);
      },
      () => undefined,
    );
  });

  useEffect(() => {
    setDescribing(id === null);
    if (id === null) {
      setFm({
        schemaVersion: 1,
        name: '',
        description: '',
        model: state.settings.defaultModel || DEFAULT_MODEL,
        effort: (state.settings.defaultEffort || DEFAULT_EFFORT) as AgentFrontmatter['effort'],
        permissions: { preset: 'session-reader', projectAccess: 'none', shell: false, network: 'allowed' },
        limits: { maxTurns: 40, timeoutMinutes: 30 },
        outputSchema: null,
        tags: [],
        color: '#4F7DF3',
      });
      setBody(AGENT_BODY_TEMPLATE);
    } else if (existing.data) {
      load(existing.data);
    }
  }, [id, existing.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const checks = useMemo(() => checkSections(body), [body]);
  if (!fm) return <div className="center muted">{existing.error ? <span className="err">{existing.error}</span> : 'Loading…'}</div>;
  const set = (patch: Partial<AgentFrontmatter>) => {
    setFm({ ...fm, ...patch });
    setDirty(true);
  };
  const perm = (patch: Partial<AgentFrontmatter['permissions']>) => set({ permissions: { ...fm.permissions, ...patch } });
  const efforts = supportedEfforts(fm.model);
  const project = fm.permissions.projectAccess;
  /** Checkbox state → stored permissions. Shell needs a project preset (or `custom` when there is no project access). */
  const setAccess = (a: { project: 'none' | 'read' | 'write'; shell: boolean; web: boolean }) => {
    const preset =
      fm.permissions.preset === 'custom' || (a.shell && a.project === 'none')
        ? 'custom'
        : a.project === 'write'
          ? 'project-editor'
          : a.project === 'read'
            ? 'project-reader'
            : 'session-reader';
    perm({ preset, projectAccess: a.project, shell: a.shell, network: a.web ? 'allowed' : 'denied' });
  };
  const access = { project, shell: fm.permissions.shell, web: fm.permissions.network === 'allowed' };

  const editing = id !== null || !!fm.name.trim() || body.trim() !== AGENT_BODY_TEMPLATE.trim();
  const generate = async () => {
    if (!desc.trim()) return;
    setGenerating(true);
    try {
      // An agent that already has content is edited; an empty new one is generated from scratch.
      const current = editing
        ? {
            name: fm.name,
            description: fm.description,
            model: fm.model,
            effort: fm.effort,
            tags: fm.tags,
            color: fm.color,
            maxTurns: fm.limits.maxTurns ?? 40,
            timeoutMinutes: fm.limits.timeoutMinutes ?? 30,
            permissions: {
              readProject: fm.permissions.projectAccess !== 'none',
              editProject: fm.permissions.projectAccess === 'write',
              shell: fm.permissions.shell,
              web: fm.permissions.network === 'allowed',
            },
            instructions: body,
          }
        : undefined;
      const g = await call('agents.generate', { description: desc, current });
      const ids = modelOptions().map((o) => o.value);
      const model = ids.includes(g.model) ? g.model : DEFAULT_MODEL;
      const eff = nearestEffort(model, g.effort);
      const pr = g.permissions.editProject ? 'write' : g.permissions.readProject ? 'read' : 'none';
      setFm({
        ...fm,
        name: g.name,
        description: g.description,
        model,
        effort: eff,
        tags: g.tags,
        color: g.color,
        limits: { maxTurns: g.maxTurns, timeoutMinutes: g.timeoutMinutes },
        permissions: {
          ...fm.permissions,
          preset:
            fm.permissions.preset === 'custom' || (g.permissions.shell && pr === 'none')
              ? 'custom'
              : pr === 'write'
                ? 'project-editor'
                : pr === 'read'
                  ? 'project-reader'
                  : 'session-reader',
          projectAccess: pr,
          shell: g.permissions.shell,
          network: g.permissions.web ? 'allowed' : 'denied',
        },
      });
      setBody(g.instructions);
      setDirty(true);
      setDescribing(false);
      setDesc('');
      toast.show(editing ? 'Changes applied - review the fields, then save' : 'Agent generated - review the fields, then save');
    } catch (e) {
      toast.show(errMsg(e), true);
    }
    setGenerating(false);
  };
  const complete = checks.every((c) => c.present && c.nonEmpty && c.inOrder);

  const save = async () => {
    saving.current = true;
    try {
      const rename = !!id && !!fm.name && existing.data && existing.data.frontmatter.name !== fm.name;
      const r = await call('agents.save', {
        id,
        frontmatter: { ...fm, effort: efforts.includes(fm.effort) ? fm.effort : nearestEffort(fm.model, fm.effort) },
        body,
        rename: !!rename,
      });
      mtime.current = r.mtime;
      setConflict(undefined);
      setDirty(false);
      toast.show('Saved' + (r.warnings.length ? ` (${r.warnings.length} warning)` : ''));
      if (r.id !== id) go(`/agents/${r.id}`);
    } catch (e) {
      toast.show(errMsg(e), true);
    }
    saving.current = false;
  };

  return (
    <div
      className="page editor"
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 's') {
          e.preventDefault();
          void save();
        }
      }}
    >
      <div className="page-head">
        <button className="icon-btn" aria-label="Back" onClick={() => go('/agents')}>
          <Icon name="arrow-left" />
        </button>
        <h1>
          {id ? fm.name || id : 'New agent'}
          {dirty && <span title="Unsaved changes"> ●</span>}
        </h1>
        <div className="spacer" />
        {id && (
          <button onClick={() => void call('agents.openFile', { id })}>
            <Icon name="go-to-file" /> Open as file
          </button>
        )}
        <button
          className="primary"
          disabled={!fm.name || !complete}
          title={complete ? 'Save (Ctrl/Cmd+S)' : 'All five sections must be present and non-empty'}
          onClick={() => void save()}
        >
          <Icon name="save" /> Save
        </button>
      </div>
      {conflict && (
        <div className="banner" role="alert">
          This agent changed on disk. <button onClick={() => load(conflict)}>Reload</button>
          <button
            onClick={() => {
              mtime.current = conflict.mtime;
              setConflict(undefined);
            }}
          >
            Keep mine
          </button>
        </div>
      )}
      {existing.data && existing.data.usedBy.length > 0 && (
        <p className="muted small">
          Used in: {existing.data.usedBy.join(', ')}. Renaming the agent renames its file and updates these workflows.
        </p>
      )}
      <div className="split">
        <section className="form">
          <div className="row top">
            <label className="grow">
              Name
              <input value={fm.name} onChange={(e) => set({ name: e.target.value })} />
            </label>
            <label className="narrow">
              Color
              <input type="color" value={fm.color} onChange={(e) => set({ color: e.target.value })} />
            </label>
          </div>
          <label>
            Description
            <input value={fm.description} onChange={(e) => set({ description: e.target.value })} />
          </label>
          <div className="row top">
            <label className="grow">
              Model
              <ModelSelect value={fm.model} onChange={(m) => set({ model: m })} />
            </label>
            <label className="narrow">
              Effort
              <select value={fm.effort} onChange={(e) => set({ effort: e.target.value as AgentFrontmatter['effort'] })}>
                {(['low', 'medium', 'high', 'xhigh', 'max'] as const).map((l) => (
                  <option key={l} value={l} disabled={!efforts.includes(l)}>
                    {l}
                    {efforts.includes(l) ? '' : ' (unsupported)'}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="row">
            <label>
              Max turns
              <input
                type="number"
                min={1}
                value={fm.limits.maxTurns ?? ''}
                onChange={(e) => set({ limits: { ...fm.limits, maxTurns: e.target.value ? Number(e.target.value) : undefined } })}
              />
            </label>
            <label>
              Timeout (min)
              <input
                type="number"
                min={1}
                value={fm.limits.timeoutMinutes ?? ''}
                onChange={(e) => set({ limits: { ...fm.limits, timeoutMinutes: e.target.value ? Number(e.target.value) : undefined } })}
              />
            </label>
          </div>
          <label>
            Tags
            <input
              aria-describedby="tags-help"
              value={fm.tags.join(', ')}
              onChange={(e) =>
                set({
                  tags: e.target.value
                    .split(',')
                    .map((t) => t.trim())
                    .filter(Boolean),
                })
              }
            />
            <span id="tags-help" className="muted small">
              Short labels, separated by commas, that help you group and find agents (e.g. research, writing, review).
            </span>
          </label>
          <fieldset>
            <legend>Permissions</legend>
            <label className="check">
              <input
                type="checkbox"
                checked={project !== 'none'}
                disabled={project === 'write'}
                onChange={(e) => setAccess({ ...access, project: e.target.checked ? 'read' : 'none' })}
              />{' '}
              Read project files
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={project === 'write'}
                onChange={(e) => setAccess({ ...access, project: e.target.checked ? 'write' : 'read' })}
              />{' '}
              Edit project files
            </label>
            <label className="check">
              <input type="checkbox" checked={access.shell} onChange={(e) => setAccess({ ...access, shell: e.target.checked })} /> Shell
              (Bash)
              {!state.sandboxAvailable && fm.permissions.shell && <span className="badge yellow">no sandbox on this OS</span>}
            </label>
            <label className="check">
              <input type="checkbox" checked={access.web} onChange={(e) => setAccess({ ...access, web: e.target.checked })} /> Web access
              (WebFetch / WebSearch)
            </label>
            <p className="muted small">
              Every agent can always write its own folder and read its attachments and upstream agents' results.
              {project === 'read' && !access.shell ? ' Project is read-only.' : ''}
              {access.shell && !state.sandboxAvailable ? ' Without a sandbox (Windows) shell commands can still change files.' : ''}
            </p>
            {fm.permissions.preset === 'custom' && (
              <details>
                <summary>Advanced: directories and shell patterns</summary>
                <label>
                  Extra readable dirs (one per line, project-relative)
                  <textarea
                    rows={2}
                    value={(fm.permissions.readDirs ?? []).join('\n')}
                    onChange={(e) => perm({ readDirs: DIR(e.target.value) })}
                  />
                </label>
                <label>
                  Extra writable dirs
                  <textarea
                    rows={2}
                    value={(fm.permissions.writeDirs ?? []).join('\n')}
                    onChange={(e) => perm({ writeDirs: DIR(e.target.value) })}
                  />
                </label>
                <label>
                  Allowed shell patterns (e.g. <code>npm test:*</code>)
                  <textarea
                    rows={2}
                    value={(fm.permissions.shellAllow ?? []).join('\n')}
                    onChange={(e) => perm({ shellAllow: DIR(e.target.value) })}
                  />
                </label>
                <label>
                  Denied shell patterns
                  <textarea
                    rows={2}
                    value={(fm.permissions.shellDeny ?? []).join('\n')}
                    onChange={(e) => perm({ shellDeny: DIR(e.target.value) })}
                  />
                </label>
              </details>
            )}
            <label>
              Extra denied tools (comma separated)
              <input
                value={(fm.permissions.tools?.deny ?? []).join(', ')}
                onChange={(e) =>
                  perm({
                    tools: {
                      ...fm.permissions.tools,
                      deny: e.target.value
                        .split(',')
                        .map((t) => t.trim())
                        .filter(Boolean),
                    },
                  })
                }
              />
            </label>
          </fieldset>
        </section>
        <section className="instr">
          <div className="row between">
            <h3>Instructions</h3>
            <div className="row">
              <button onClick={() => setDescribing(!describing)} aria-pressed={describing} disabled={generating}>
                <Icon name="sparkle" /> {describing ? 'Back to instructions' : 'Describe'}
              </button>
              <button onClick={() => setPreview(!preview)} disabled={describing}>
                <Icon name={preview ? 'edit' : 'preview'} /> {preview ? 'Edit' : 'Preview'}
              </button>
            </div>
          </div>
          {describing ? (
            <div className="describe">
              <textarea
                className="code"
                autoFocus
                value={desc}
                disabled={generating}
                placeholder={
                  editing
                    ? 'Describe the changes you want, e.g. make it stricter about citing sources, add a rule about length, switch to Opus…'
                    : 'Describe the agent you want: what it does, what it reads and produces, any rules…'
                }
                onChange={(e) => setDesc(e.target.value)}
                aria-label="Agent description"
              />
              <div className="row between">
                <span className="muted small">
                  {editing
                    ? 'Claude (Sonnet 5.5, medium effort) applies your changes to the fields and instructions.'
                    : 'Claude (Sonnet 5.5, medium effort) fills in all the fields and the instructions.'}
                </span>
                <button className="primary" disabled={generating || !desc.trim()} onClick={() => void generate()}>
                  <Icon name={generating ? 'loading' : 'check'} spin={generating} /> {generating ? 'Generating…' : 'Submit'}
                </button>
              </div>
            </div>
          ) : (
            <>
              <ul className="checklist">
                {checks.map((c) => {
                  const ok = c.present && c.nonEmpty && c.inOrder;
                  return (
                    <li key={c.section} className={ok ? 'ok' : 'bad'}>
                      <Icon name={ok ? 'check' : 'close'} /> # {c.section}
                      {!c.present ? ' - missing' : !c.nonEmpty ? ' - empty' : !c.inOrder ? ' - out of order' : ''}
                    </li>
                  );
                })}
              </ul>
              {preview ? (
                <div className="md">
                  <Markdown>{body}</Markdown>
                </div>
              ) : (
                <textarea
                  className="code"
                  spellCheck={false}
                  value={body}
                  onChange={(e) => {
                    setBody(e.target.value);
                    setDirty(true);
                  }}
                  aria-label="Agent instructions (Markdown)"
                />
              )}
            </>
          )}
        </section>
      </div>
      <Toast msg={toast.msg} />
    </div>
  );
}
