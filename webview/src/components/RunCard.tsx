import { useEffect, useState } from 'react';
import { Markdown } from './Markdown';
import { call } from '../bridge';
import { errMsg } from '../hooks';
import { Icon } from './ui';
import { modelLabel } from '../../../src/shared/models';
import type { NodeState, RunState } from '../../../src/schema/run';
import type { NormalizedEvent } from '../../../src/claude/StreamParser';
import type { DecisionParams } from '../../../src/shared/protocol';

export type LiveEvents = Record<string, NormalizedEvent[]>;

const STATUS_ICON: Record<string, string> = {
  pending: 'circle-outline',
  queued: 'clock',
  delegating: 'organization',
  running: 'loading',
  waiting_approval: 'shield',
  succeeded: 'pass-filled',
  failed: 'error',
  skipped: 'debug-step-over',
  cancelled: 'circle-slash',
};
const fmtMs = (ms?: number) =>
  ms === undefined
    ? ''
    : ms < 1000
      ? `${ms} ms`
      : ms < 60000
        ? `${(ms / 1000).toFixed(1)} s`
        : `${Math.floor(ms / 60000)} m ${Math.round((ms % 60000) / 1000)} s`;
const nodeMs = (n: NodeState) =>
  n.usage?.durationMs ?? (n.startedAt && n.endedAt ? Date.parse(n.endedAt) - Date.parse(n.startedAt) : undefined);

function MiniGraph({ run }: { run: RunState }) {
  const ns = run.workflow.nodes;
  const xs = ns.map((n) => n.position.x),
    ys = ns.map((n) => n.position.y);
  const minX = Math.min(...xs),
    minY = Math.min(...ys);
  const W = Math.max(...xs) - minX + 150,
    H = Math.max(...ys) - minY + 60;
  const width = (type: string) => (type === 'agent' ? 120 : 50); // Start and Stopper nodes are narrower
  const p = (id: string) => {
    const n = ns.find((x) => x.id === id)!;
    return { x: n.position.x - minX + 10, y: n.position.y - minY + 10, w: width(n.type) };
  };
  return (
    // Natural size (1 unit = 1 px), shrunk only when the card is narrower: a small graph must not blow its blocks up.
    <svg className="mini" viewBox={`0 0 ${W + 20} ${H + 20}`} style={{ width: W + 20 }} role="img" aria-label="Run graph">
      {run.workflow.edges.map((e) => {
        const a = p(e.source),
          b = p(e.target);
        const d = e.kind === 'delegate';
        return (
          <line
            key={e.id}
            x1={d ? a.x + a.w / 2 : a.x + a.w}
            y1={d ? a.y + 32 : a.y + 16}
            x2={d ? b.x + b.w / 2 : b.x}
            y2={d ? b.y : b.y + 16}
            className={`medge ${run.edges[e.id]}`}
            strokeDasharray={e.loop ? '4 3' : undefined}
          />
        );
      })}
      {ns.map((n) => {
        const q = p(n.id);
        return (
          <g key={n.id} className={`mnode st-${run.nodes[n.id]?.status}`}>
            <rect x={q.x} y={q.y} width={q.w} height={32} rx={7} />
            <text x={q.x + q.w / 2} y={q.y + 20} textAnchor="middle">
              {n.type === 'agent' ? run.agents[n.agentId]?.frontmatter.name.slice(0, 16) : n.type === 'end' ? 'Stop' : 'Start'}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function Output({ run, chatId, nodeId }: { run: RunState; chatId: string; nodeId: string }) {
  const [text, setText] = useState<string | undefined>();
  useEffect(() => {
    void call('runs.readOutput', { chatId, runId: run.id, nodeId }).then(setText, (e) => setText(errMsg(e)));
  }, [chatId, run.id, nodeId, run.nodes[nodeId].iteration, run.nodes[nodeId].status]);
  return <div className="md out">{text === undefined ? 'Loading…' : text ? <Markdown>{text}</Markdown> : <em>No output.md</em>}</div>;
}

function Approval({ run, chatId, nodeId, onError }: { run: RunState; chatId: string; nodeId: string; onError: (m: string) => void }) {
  const [feedback, setFeedback] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [editing, setEditing] = useState(false);
  const base = { chatId, runId: run.id, nodeId };
  const go = (p: DecisionParams) => call('runs.decide', p).catch((e) => onError(errMsg(e)));
  return (
    <div className="approval" role="group" aria-label="Approval required">
      <strong>
        <Icon name="shield" /> Approval required
      </strong>
      <Output run={run} chatId={chatId} nodeId={nodeId} />
      {rejecting ? (
        <>
          <textarea rows={3} autoFocus placeholder="What should change?" value={feedback} onChange={(e) => setFeedback(e.target.value)} />
          <div className="row">
            <button className="primary" disabled={!feedback.trim()} onClick={() => void go({ ...base, kind: 'reject', feedback })}>
              Re-run with feedback
            </button>
            <button onClick={() => setRejecting(false)}>Cancel</button>
          </div>
        </>
      ) : (
        <div className="row">
          {editing ? (
            <button className="primary" onClick={() => void go({ ...base, kind: 'approve' })}>
              <Icon name="check" /> Done - approve
            </button>
          ) : (
            <button className="primary" onClick={() => void go({ ...base, kind: 'approve' })}>
              <Icon name="check" /> Approve
            </button>
          )}
          <button
            onClick={() => {
              setEditing(true);
              void call('runs.openOutput', base).catch((e) => onError(errMsg(e)));
            }}
          >
            <Icon name="edit" /> Edit then approve
          </button>
          <button onClick={() => setRejecting(true)}>
            <Icon name="comment" /> Reject with feedback
          </button>
          <button className="danger" onClick={() => void call('runs.cancel', { chatId, runId: run.id })}>
            <Icon name="debug-stop" /> Stop run
          </button>
        </div>
      )}
    </div>
  );
}

function NodeRow({
  run,
  chatId,
  nodeId,
  events,
  onError,
  go,
}: {
  run: RunState;
  chatId: string;
  nodeId: string;
  events: NormalizedEvent[];
  onError: (m: string) => void;
  go: (r: string) => void;
}) {
  const node = run.workflow.nodes.find((n) => n.id === nodeId)!;
  const ns = run.nodes[nodeId];
  const [open, setOpen] = useState(false);
  const [rerun, setRerun] = useState<string | undefined>();
  if (node.type !== 'agent') return null;
  const a = run.agents[node.agentId].frontmatter;
  const finished = run.status !== 'running';
  const lines = events
    .filter((e) => e.kind !== 'unknown' && e.kind !== 'init' && !(e.kind === 'text' && e.partial) && e.kind !== 'result')
    .slice(-60);
  return (
    <li className={`nrow st-${ns.status}`}>
      <div
        className="nhead"
        onClick={() => setOpen(!open)}
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onKeyDown={(e) => e.key === 'Enter' && setOpen(!open)}
      >
        <Icon name={STATUS_ICON[ns.status]} spin={ns.status === 'running'} />
        <span className="dot" style={{ background: a.color }} />
        <strong>{a.name}</strong>
        <span className="badge" title={ns.modelUsed ? `Used: ${ns.modelUsed}` : `Configured: ${node.overrides?.model || a.model}`}>
          {modelLabel(ns.modelUsed || node.overrides?.model || a.model)}
        </span>
        <span className="muted small">
          {nodeId}
          {ns.iteration > 1 ? ` · iteration ${ns.iteration}` : ''}
          {ns.verdict ? ` · verdict: ${ns.verdict}` : ''}
        </span>
        {ns.warning && (
          <span className="badge yellow" title={ns.warning}>
            warning
          </span>
        )}
        <span className="spacer" />
        <span className="muted small">
          {fmtMs(nodeMs(ns))}
          {ns.usage?.numTurns ? ` · ${ns.usage.numTurns} turns` : ''}
        </span>
        <Icon name={open ? 'chevron-down' : 'chevron-right'} />
      </div>
      {ns.error && !ns.report && <div className="err small">{ns.error}</div>}
      {ns.status === 'delegating' && <div className="small muted">Waiting for child agents to report back…</div>}
      {ns.report && (
        <div className="small report" title="Handed back to its manager">
          ↩ Reported to manager: {ns.report.slice(0, 300)}
        </div>
      )}
      {ns.assignment && <div className="small muted">Assignment: {ns.assignment.slice(0, 240)}</div>}
      {ns.delegations && (
        <div className="small muted">
          👥 Delegated:{' '}
          {Object.entries(ns.delegations)
            .map(([k, v]) => `${k} - ${v.slice(0, 80)}`)
            .join(' · ') || 'nothing'}
          {ns.escalations ? ` · re-planned ${ns.escalations}×` : ''}
        </div>
      )}
      {ns.status === 'waiting_approval' && <Approval run={run} chatId={chatId} nodeId={nodeId} onError={onError} />}
      {open && (
        <div className="ndetail">
          <ul className="timeline">
            {lines.length ? (
              lines.map((e, i) => (
                <li key={i} className={e.kind}>
                  {e.kind === 'tool_use' ? (
                    <>
                      <Icon name="tools" /> <code>{e.name}</code> {e.summary}
                    </>
                  ) : e.kind === 'tool_result' ? (
                    <span className={e.ok ? 'muted' : 'err'}>
                      {e.ok ? '↳ ok' : '↳ error'} {e.summary}
                    </span>
                  ) : e.kind === 'text' ? (
                    <span>{e.text.slice(0, 400)}</span>
                  ) : null}
                </li>
              ))
            ) : (
              <li className="muted small">Live events are shown while the agent runs.</li>
            )}
          </ul>
          {(ns.status === 'succeeded' || ns.status === 'failed') && <Output run={run} chatId={chatId} nodeId={nodeId} />}
          <div className="row">
            <button onClick={() => void call('runs.openFolder', { chatId, runId: run.id, nodeId })}>
              <Icon name="folder-opened" /> Folder
            </button>
            <button onClick={() => void call('runs.openOutput', { chatId, runId: run.id, nodeId }).catch((e) => onError(errMsg(e)))}>
              <Icon name="go-to-file" /> output.md
            </button>
            <button onClick={() => go(`/agents/${node.agentId}`)}>
              <Icon name="robot" /> Agent
            </button>
            {finished && ns.status !== 'pending' && (
              <button onClick={() => setRerun(rerun === undefined ? '' : undefined)}>
                <Icon name="debug-restart" /> Re-run from here
              </button>
            )}
          </div>
          {rerun !== undefined && (
            <div className="row">
              <input
                autoFocus
                placeholder="Optional instructions for this agent…"
                value={rerun}
                onChange={(e) => setRerun(e.target.value)}
              />
              <button
                className="primary"
                onClick={() =>
                  void call('runs.rerun', { chatId, runId: run.id, nodeId, instructions: rerun || undefined }).then(
                    () => setRerun(undefined),
                    (e) => onError(errMsg(e)),
                  )
                }
              >
                Run
              </button>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

export function RunCard({
  run,
  chatId,
  live,
  onError,
  go,
}: {
  run: RunState;
  chatId: string;
  live: LiveEvents;
  onError: (m: string) => void;
  go: (r: string) => void;
}) {
  const total = Object.values(run.nodes).reduce(
    (s, n) => ({ ms: s.ms + (nodeMs(n) ?? 0), turns: s.turns + (n.usage?.numTurns ?? 0), cost: s.cost + (n.usage?.totalCostUsd ?? 0) }),
    { ms: 0, turns: 0, cost: 0 },
  );
  const order = run.workflow.nodes.map((n) => n.id);
  // A finished run folds into one row. The user's own toggle wins over that default, so it also folds when it ends.
  const finished = run.status === 'succeeded' || run.status === 'failed' || run.status === 'cancelled';
  const [userOpen, setUserOpen] = useState<boolean | undefined>(undefined);
  const open = userOpen ?? !finished;
  return (
    <section className={`runcard st-${run.status}${open ? '' : ' folded'}`} aria-label={`Run ${run.id}`}>
      <div className="row between">
        <h3>
          <Icon name="type-hierarchy" /> {run.workflow.name} <span className={`badge st-${run.status}`}>{run.status}</span>
          {run.rerunOf && <span className="muted small"> · re-run of {run.rerunOf.split('_')[0]}</span>}
        </h3>
        <div className="row">
          {(run.status === 'paused' || run.status === 'interrupted') && (
            <button
              className="primary"
              onClick={() => void call('runs.resume', { chatId, runId: run.id }).catch((e) => onError(errMsg(e)))}
            >
              <Icon name="debug-continue" /> {run.status === 'paused' ? 'Retry now' : 'Resume'}
            </button>
          )}
          {run.status === 'running' && (
            <button className="danger" onClick={() => void call('runs.cancel', { chatId, runId: run.id })}>
              <Icon name="debug-stop" /> Stop run
            </button>
          )}
          <button onClick={() => void call('runs.openFolder', { chatId, runId: run.id })}>
            <Icon name="folder-opened" /> Open run folder
          </button>
          <button
            className="icon-btn"
            aria-expanded={open}
            aria-label={open ? 'Collapse run' : 'Expand run'}
            title={open ? 'Collapse' : 'Expand'}
            onClick={() => setUserOpen(!open)}
          >
            <Icon name={open ? 'chevron-up' : 'chevron-down'} />
          </button>
        </div>
      </div>
      {run.error && <div className="err small">{run.error}</div>}
      {open && (
        <>
          <MiniGraph run={run} />
          <ul className="nlist">
            {order.map((id) => (
              <NodeRow key={id} run={run} chatId={chatId} nodeId={id} events={live[`${run.id}:${id}`] ?? []} onError={onError} go={go} />
            ))}
          </ul>
          <div className="muted small">
            {run.totalAgentRuns} agent invocation(s) · {fmtMs(total.ms)} · {total.turns} turns
            {total.cost ? ` · est. $${total.cost.toFixed(3)} (CLI estimate, not a bill)` : ''}
          </div>
        </>
      )}
    </section>
  );
}
