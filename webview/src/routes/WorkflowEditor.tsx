import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  useReactFlow,
} from '@xyflow/react';
import type { Connection, Edge, EdgeChange, Node, NodeChange, NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import dagre from 'dagre';
import { call } from '../bridge';
import { errMsg, useEvent, useHost, useToast } from '../hooks';
import { Icon, ModelSelect, Toast } from '../components/ui';
import { modelLabel } from '../../../src/shared/models';
import { WorkflowSchema, validateWorkflow } from '../../../src/schema/workflow';
import { isManager, managerChildren } from '../../../src/engine/graph';
import type { Workflow, WorkflowEdge, WorkflowNode } from '../../../src/schema/workflow';
import type { WorkflowDetail } from '../../../src/shared/protocol';

type AgentInfo = WorkflowDetail['agents'];
type NData = { node: WorkflowNode; agents: AgentInfo; issue?: string; manager?: boolean };
type RFNode = Node<NData>;
type RFEdge = Edge<{ edge: WorkflowEdge }>;

const toRF = (wf: Workflow, agents: AgentInfo): { nodes: RFNode[]; edges: RFEdge[] } => ({
  nodes: wf.nodes.map((n) => ({ id: n.id, type: n.type, position: n.position, data: { node: n, agents } })),
  edges: wf.edges.map((e) => edgeToRF(e)),
});
const edgeToRF = (e: WorkflowEdge): RFEdge => ({
  id: e.id,
  source: e.source,
  target: e.target,
  data: { edge: e },
  label:
    e.kind === 'delegate'
      ? 'delegates'
      : [e.condition ? `= ${e.condition.equals}` : '', e.loop ? `↻ ≤${e.loop.maxIterations}` : ''].filter(Boolean).join('  ') || undefined,
  style: e.kind === 'delegate' ? { stroke: 'var(--delegate)', strokeWidth: 2 } : e.loop ? { strokeDasharray: '6 4' } : undefined,
  animated: !!e.loop,
  type: e.loop || e.kind === 'delegate' ? 'smoothstep' : 'default',
  // Ports: flow leaves the right port, delegation leaves the bottom port; both arrive at the left or top port.
  sourceHandle: e.kind === 'delegate' ? 'delegate' : 'out',
  targetHandle: (e.targetPort ?? (e.loop || e.kind === 'delegate' ? 'top' : 'left')) === 'top' ? 'in-t' : 'in-l',
  markerEnd: { type: MarkerType.ArrowClosed },
});
const fromRF = (base: Workflow, nodes: RFNode[], edges: RFEdge[]): Workflow => ({
  ...base,
  nodes: nodes.map((n) => ({ ...n.data.node, position: { x: Math.round(n.position.x), y: Math.round(n.position.y) } }) as WorkflowNode),
  edges: edges.map((e) => ({ ...e.data!.edge, source: e.source, target: e.target })),
});

function AgentCard({ data, selected }: NodeProps<RFNode>) {
  const n = data.node;
  if (n.type !== 'agent') return null;
  const a = data.agents[n.agentId];
  return (
    <div
      className={`fnode agent ${selected ? 'sel' : ''} ${!a ? 'missing' : ''} ${data.issue ? 'issue' : ''}`}
      style={
        {
          // An agent keeps the colour it was given, also while the workflow has a problem at this node (shown by the icon).
          borderColor: a ? a.color : 'var(--vscode-errorForeground)',
          '--node-color': a ? a.color : 'var(--vscode-errorForeground)',
        } as CSSProperties
      }
    >
      <Handle id="in-l" type="target" position={Position.Left} title="Input (left): output of the previous agent or Start" />
      <Handle
        id="in-t"
        type="target"
        position={Position.Top}
        title="Input (top): output of the previous agent, Start, or tasks from a manager"
      />
      <div className="fname">
        {a ? a.name : `missing: ${n.agentId}`}
        {data.issue && (
          <span role="img" className="fissue" title={data.issue} aria-label={`Problem: ${data.issue}`}>
            {' '}
            <Icon name="error" />
          </span>
        )}
        {data.manager && (
          <span role="img" title="Manager: delegates to its child agents; children report problems back to it" aria-label="Manager">
            {' '}
            <Icon name="mortar-board" />
          </span>
        )}
        {n.approvalGate && (
          <span title="Approve result: waits for your approval of this agent's result before the next agents start"> 🛡</span>
        )}
        {n.routing && <span title={`Routing on "${n.routing.field}"`}> ⑂</span>}
      </div>
      {a && (
        <div className="fbadges">
          <span className="fmodel muted" title={n.overrides?.model || a.model}>
            {modelLabel(n.overrides?.model || a.model)} - {n.overrides?.effort || a.effort}
          </span>
          {n.join === 'any' && <span className="badge">any</span>}
        </div>
      )}
      <Handle id="out" type="source" position={Position.Right} title="Output (right): result passed to the next agent or Stop" />
      <Handle
        id="delegate"
        type="source"
        position={Position.Bottom}
        className="dh"
        title="Delegate (bottom): connect child agents. They report back to this agent."
      />
    </div>
  );
}
const Terminal = ({ data, selected }: NodeProps<RFNode>) => (
  <div className={`fnode term ${data.node.type} ${selected ? 'sel' : ''}`}>
    {data.node.type === 'end' && (
      <>
        <Handle id="in-l" type="target" position={Position.Left} />
        <Handle id="in-t" type="target" position={Position.Top} />
      </>
    )}
    {data.node.type === 'start' ? (
      <>
        <Icon name="play" /> Start
      </>
    ) : (
      <>
        <svg
          className="stop-icon"
          viewBox="0 0 16 16"
          width="1em"
          height="1em"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.2"
          aria-hidden="true"
        >
          <rect x="3" y="3" width="10" height="10" rx="1" />
        </svg>{' '}
        Stop
      </>
    )}
    {data.node.type === 'end' && data.node.outputFormat?.trim() && (
      <div className="fbadges" title={data.node.outputFormat}>
        <span className="badge">formatted output</span>
      </div>
    )}
    {data.node.type === 'start' && (
      <Handle id="out" type="source" position={Position.Right} title="Output: the chat box message starts the workflow here" />
    )}
  </div>
);
const nodeTypes = { agent: AgentCard, start: Terminal, end: Terminal };

export function WorkflowEditor(props: { id: string; go: (r: string) => void }) {
  return (
    <ReactFlowProvider>
      <Editor {...props} />
    </ReactFlowProvider>
  );
}

function Editor({ id, go }: { id: string; go: (r: string) => void }) {
  const detail = useHost('workflows.get', { id }, [], [id]);
  const agentsList = useHost('agents.list', undefined, ['agents']);
  const [base, setBase] = useState<Workflow | undefined>();
  const [nodes, setNodes] = useState<RFNode[]>([]);
  const [edges, setEdges] = useState<RFEdge[]>([]);
  const [agents, setAgents] = useState<AgentInfo>({});
  const [dirty, setDirty] = useState(false);
  const [conflict, setConflict] = useState<WorkflowDetail | undefined>();
  const [search, setSearch] = useState('');
  /** Generate view: undefined until the workflow is loaded; open by default for a brand-new (empty) workflow. */
  const [genOpen, setGenOpen] = useState<boolean | undefined>();
  const [genText, setGenText] = useState('');
  const [generating, setGenerating] = useState(false);
  const [relayout, setRelayout] = useState(0);
  const hist = useRef<{ past: string[]; future: string[] }>({ past: [], future: [] });
  const mtime = useRef(0);
  const clip = useRef<RFNode[]>([]);
  const toast = useToast();
  const rf = useReactFlow();

  const load = useCallback((d: WorkflowDetail) => {
    setBase(d.workflow);
    setGenOpen((o) => o ?? (!d.workflow.nodes.some((n) => n.type === 'agent') && d.workflow.edges.length === 0));
    setAgents(d.agents);
    mtime.current = d.mtime;
    const g = toRF(d.workflow, d.agents);
    setNodes(g.nodes);
    setEdges(g.edges);
    setDirty(false);
    setConflict(undefined);
    hist.current = { past: [], future: [] };
  }, []);
  useEffect(() => {
    if (detail.data) load(detail.data);
  }, [detail.data, load]);
  useEffect(() => {
    if (agentsList.data) {
      const m: AgentInfo = {};
      for (const a of agentsList.data) if (a.valid) m[a.id] = { name: a.name, model: a.model, effort: a.effort, color: a.color };
      setAgents(m);
      setNodes((ns) => ns.map((n) => ({ ...n, data: { ...n.data, agents: m } })));
    }
  }, [agentsList.data]);

  useEvent((e) => {
    if (e.name !== 'changed' || e.data.scope !== 'workflows') return;
    call('workflows.get', { id }).then(
      (d) => {
        if (d.mtime <= mtime.current) return;
        if (dirty) setConflict(d);
        else load(d);
      },
      () => undefined,
    );
  });

  const pushHistory = () => {
    hist.current.past.push(JSON.stringify({ nodes, edges }));
    hist.current.future = [];
    if (hist.current.past.length > 100) hist.current.past.shift();
    setDirty(true);
  };
  const undo = () => {
    const p = hist.current.past.pop();
    if (!p) return;
    hist.current.future.push(JSON.stringify({ nodes, edges }));
    const s = JSON.parse(p);
    setNodes(s.nodes.map((n: RFNode) => ({ ...n, data: { ...n.data, agents } })));
    setEdges(s.edges);
    setDirty(true);
  };
  const redo = () => {
    const p = hist.current.future.pop();
    if (!p) return;
    hist.current.past.push(JSON.stringify({ nodes, edges }));
    const s = JSON.parse(p);
    setNodes(s.nodes.map((n: RFNode) => ({ ...n, data: { ...n.data, agents } })));
    setEdges(s.edges);
    setDirty(true);
  };

  const wf = useMemo(() => (base ? fromRF(base, nodes, edges) : undefined), [base, nodes, edges]);
  const issues = useMemo(() => (wf ? validateWorkflow(wf, new Set(Object.keys(agents))) : []), [wf, agents]);
  useEffect(() => {
    if (!wf) return;
    setNodes((ns) => {
      let ch = false;
      const next = ns.map((n) => {
        const iss = issues.find((i) => i.nodeId === n.id && i.level === 'error')?.message;
        const man = isManager(wf, n.data.node);
        if (iss !== n.data.issue || man !== !!n.data.manager) {
          ch = true;
          return { ...n, data: { ...n.data, issue: iss, manager: man } };
        }
        return n;
      });
      return ch ? next : ns;
    });
  }, [issues, wf]);

  /** Delegation lines (and their arrowheads) take the colour of the manager agent that was configured for it. */
  const shownEdges = useMemo(
    () =>
      edges.map((e) => {
        if (e.data?.edge.kind !== 'delegate') return e;
        const src = nodes.find((n) => n.id === e.source)?.data.node;
        const color = src?.type === 'agent' ? agents[src.agentId]?.color : undefined;
        if (!color) return e;
        return {
          ...e,
          style: { ...e.style, stroke: color },
          markerEnd: { type: MarkerType.ArrowClosed, color },
        };
      }),
    [edges, nodes, agents],
  );

  const selNode = nodes.find((n) => n.selected);
  const selEdge = edges.find((e) => e.selected);

  const onNodesChange = (c: NodeChange<RFNode>[]) => {
    if (c.some((x) => x.type === 'remove' || (x.type === 'position' && x.dragging === false))) pushHistory();
    setNodes((ns) =>
      applyNodeChanges(
        c.filter((x) => !(x.type === 'remove' && ns.find((n) => n.id === x.id)?.data.node.type === 'start')),
        ns,
      ),
    );
  };
  const onEdgesChange = (c: EdgeChange<RFEdge>[]) => {
    if (c.some((x) => x.type === 'remove')) pushHistory();
    setEdges((es) => applyEdgeChanges(c, es));
  };
  const freeId = (prefix: string, used: Set<string>) => {
    let i = 1;
    while (used.has(`${prefix}${i}`)) i++;
    return `${prefix}${i}`;
  };

  const isValidConnection = (c: Connection | Edge) => {
    const dst = nodes.find((n) => n.id === c.target)?.data.node;
    if (!dst || c.source === c.target) return false;
    if (dst.type === 'start') return false;
    if ((c as Connection).sourceHandle === 'delegate' && dst.type !== 'agent') return false; // children are agents
    return true;
  };
  const onConnect = (c: Connection) => {
    if (!c.source || !c.target) return;
    pushHistory();
    const e: WorkflowEdge = {
      id: freeId('e', new Set(edges.map((x) => x.id))),
      source: c.source,
      target: c.target,
      kind: c.sourceHandle === 'delegate' ? 'delegate' : 'flow',
      targetPort: c.targetHandle === 'in-t' ? 'top' : 'left',
    };
    setEdges((es) => addEdge(edgeToRF(e), es));
  };

  const addNode = (n: Omit<WorkflowNode, 'id' | 'position'> & Record<string, unknown>, pos?: { x: number; y: number }) => {
    pushHistory();
    const nid = freeId('n', new Set(nodes.map((x) => x.id)));
    const position =
      pos ?? (genOpen ? { x: 200, y: 100 } : rf.screenToFlowPosition({ x: window.innerWidth / 2 - 100, y: window.innerHeight / 2 - 60 }));
    const node = { ...n, id: nid, position } as WorkflowNode;
    setNodes((ns) => [
      ...ns.map((x) => ({ ...x, selected: false })),
      { id: nid, type: node.type, position, data: { node, agents }, selected: true },
    ]);
  };
  const agentNode = (agentId: string) => ({ type: 'agent' as const, agentId, approvalGate: false, join: 'all' as const });
  const onDrop = (ev: React.DragEvent) => {
    const agentId = ev.dataTransfer.getData('application/aiwa-agent');
    if (!agentId) return;
    ev.preventDefault();
    addNode(agentNode(agentId), rf.screenToFlowPosition({ x: ev.clientX, y: ev.clientY }));
  };

  const patchNode = (id: string, patch: Partial<WorkflowNode> | Record<string, unknown>) => {
    pushHistory();
    setNodes((ns) => ns.map((n) => (n.id === id ? { ...n, data: { ...n.data, node: { ...n.data.node, ...patch } as WorkflowNode } } : n)));
  };
  const patchEdge = (id: string, fn: (e: WorkflowEdge) => WorkflowEdge) => {
    pushHistory();
    setEdges((es) => es.map((e) => (e.id === id ? { ...edgeToRF(fn(e.data!.edge)), selected: true } : e)));
  };

  const layout = () => {
    pushHistory();
    // Children (bottom-port targets) hang below their manager; everything else flows left → right via dagre.
    const kids = new Map<string, string[]>();
    for (const e of edges) if (e.data!.edge.kind === 'delegate') kids.set(e.source, [...(kids.get(e.source) ?? []), e.target]);
    const isChild = new Set([...kids.values()].flat());
    const widthOf = (id: string): number =>
      Math.max(
        190,
        (kids.get(id) ?? []).reduce((s, c) => s + widthOf(c), 0),
      );
    const g = new dagre.graphlib.Graph();
    g.setGraph({ rankdir: 'LR', nodesep: 40, ranksep: 70 });
    g.setDefaultEdgeLabel(() => ({}));
    nodes
      .filter((n) => !isChild.has(n.id))
      .forEach((n) => g.setNode(n.id, { width: widthOf(n.id), height: 60 + ((kids.get(n.id) ?? []).length ? 150 : 0) }));
    edges.filter((e) => !e.data!.edge.loop && e.data!.edge.kind !== 'delegate').forEach((e) => g.setEdge(e.source, e.target));
    dagre.layout(g);
    const pos = new Map<string, { x: number; y: number }>();
    const put = (id: string, cx: number, y: number) => {
      pos.set(id, { x: cx - 85, y });
      let x = cx - widthOf(id) / 2;
      for (const c of kids.get(id) ?? []) {
        put(c, x + widthOf(c) / 2, y + 150);
        x += widthOf(c);
      }
    };
    nodes
      .filter((n) => !isChild.has(n.id))
      .forEach((n) => {
        const p = g.node(n.id);
        if (p) put(n.id, p.x, p.y - (p.height - 60) / 2);
      });
    setNodes((ns) => ns.map((n) => (pos.has(n.id) ? { ...n, position: pos.get(n.id)! } : n)));
    setTimeout(() => rf.fitView({ duration: 200 }), 50);
  };

  // Runs after a generated graph has been rendered, so layout() sees the new nodes.
  useEffect(() => {
    if (relayout) layout();
  }, [relayout]); // eslint-disable-line react-hooks/exhaustive-deps

  const generate = async () => {
    if (!genText.trim() || !base) return;
    setGenerating(true);
    try {
      // With agents on the canvas the request edits the existing graph; otherwise a new one is generated.
      const editing = nodes.some((n) => n.data.node.type === 'agent');
      const g = await call('workflows.generate', { description: genText, current: editing && wf ? wf : undefined });
      pushHistory();
      const old = new Map(nodes.map((n) => [n.id, n.position]));
      const r = toRF(g.workflow, agents);
      // Keep the user's layout when an edit only rewires; lay out again when the graph is new or has new nodes.
      const keep = editing && r.nodes.every((n) => old.has(n.id));
      setNodes(keep ? r.nodes.map((n) => ({ ...n, position: old.get(n.id)! })) : r.nodes);
      setEdges(r.edges);
      setBase({
        ...base,
        name: base.name.startsWith('Untitled') ? g.name : base.name,
        description: g.description || base.description,
      });
      setGenOpen(false);
      setGenText('');
      if (!keep) setRelayout((n) => n + 1);
      toast.show(
        g.issues.some((i) => i.level === 'error')
          ? 'Workflow updated - fix the highlighted issues'
          : editing
            ? 'Changes applied - review them, then save'
            : 'Workflow generated - review it, then save',
      );
    } catch (e) {
      toast.show(errMsg(e), true);
    }
    setGenerating(false);
  };

  const save = async () => {
    if (!wf) return;
    try {
      const parsed = WorkflowSchema.parse(wf);
      const r = await call('workflows.save', { workflow: parsed });
      mtime.current = r.mtime;
      setBase(parsed);
      setDirty(false);
      toast.show(r.issues.some((i) => i.level === 'error') ? 'Saved as draft - fix errors before running' : 'Saved');
    } catch (e) {
      toast.show(errMsg(e), true);
    }
  };

  const copy = () => {
    clip.current = nodes.filter((n) => n.selected && n.data.node.type === 'agent');
  };
  const paste = () => {
    if (!clip.current.length) return;
    pushHistory();
    const used = new Set(nodes.map((n) => n.id));
    const added = clip.current.map((n) => {
      const nid = freeId('n', used);
      used.add(nid);
      return {
        ...n,
        id: nid,
        selected: true,
        position: { x: n.position.x + 40, y: n.position.y + 40 },
        data: { ...n.data, node: { ...n.data.node, id: nid } as WorkflowNode },
      };
    });
    setNodes((ns) => [...ns.map((n) => ({ ...n, selected: false })), ...added]);
  };
  const onKey = (e: React.KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName)) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key === 's') {
      e.preventDefault();
      void save();
    } else if (mod && e.key === 'z') {
      e.preventDefault();
      e.shiftKey ? redo() : undo();
    } else if (mod && e.key === 'y') {
      e.preventDefault();
      redo();
    } else if (mod && e.key === 'c') copy();
    else if (mod && e.key === 'v') paste();
    else if (e.key.startsWith('Arrow') && nodes.some((n) => n.selected)) {
      e.preventDefault();
      const d = e.shiftKey ? 20 : 5;
      const dx = e.key === 'ArrowLeft' ? -d : e.key === 'ArrowRight' ? d : 0;
      const dy = e.key === 'ArrowUp' ? -d : e.key === 'ArrowDown' ? d : 0;
      pushHistory();
      setNodes((ns) => ns.map((n) => (n.selected ? { ...n, position: { x: n.position.x + dx, y: n.position.y + dy } } : n)));
    }
  };

  if (!base || !wf) return <div className="center muted">{detail.error ? <span className="err">{detail.error}</span> : 'Loading…'}</div>;
  const errors = issues.filter((i) => i.level === 'error');
  const agentIds = Object.keys(agents);
  const hasAgents = nodes.some((n) => n.data.node.type === 'agent');
  const sn = selNode?.data.node;

  return (
    <div className="editor wf" onKeyDown={onKey} tabIndex={-1}>
      <div className="page-head">
        <button className="icon-btn" aria-label="Back" onClick={() => go('/workflows')}>
          <Icon name="arrow-left" />
        </button>
        <input
          className="title-input"
          aria-label="Workflow name"
          value={base.name}
          onChange={(e) => {
            setBase({ ...base, name: e.target.value });
            setDirty(true);
          }}
        />
        {dirty && <span title="Unsaved changes">●</span>}
        <div className="spacer" />
        <button onClick={undo} title="Undo (Ctrl/Cmd+Z)" aria-label="Undo">
          <Icon name="discard" />
        </button>
        <button onClick={redo} title="Redo (Ctrl/Cmd+Y)" aria-label="Redo">
          <Icon name="redo" />
        </button>
        <button onClick={layout}>
          <Icon name="layout" /> Auto-layout
        </button>
        <button onClick={() => void call('workflows.openFile', { id })}>
          <Icon name="json" /> JSON
        </button>
        <button className="primary" onClick={() => void save()}>
          <Icon name="save" /> Save
        </button>
      </div>
      {conflict && (
        <div className="banner">
          This file changed on disk. <button onClick={() => load(conflict)}>Reload</button>
          <button
            onClick={() => {
              mtime.current = conflict.mtime;
              setConflict(undefined);
            }}
          >
            Keep mine
          </button>
          <button onClick={() => void call('workflows.openFile', { id })}>Compare…</button>
        </div>
      )}
      <div className="wf-body">
        <aside className="palette" aria-label="Palette">
          <input placeholder="Search agents…" aria-label="Search agents" value={search} onChange={(e) => setSearch(e.target.value)} />
          <div className="plist">
            {Object.entries(agents)
              .filter(([k, a]) => (k + a.name).toLowerCase().includes(search.toLowerCase()))
              .map(([k, a]) => (
                <div
                  key={k}
                  className="pitem"
                  style={{ borderColor: a.color }}
                  draggable
                  onDragStart={(e) => e.dataTransfer.setData('application/aiwa-agent', k)}
                  onDoubleClick={() => addNode(agentNode(k))}
                  title="Drag onto the canvas (or double-click)"
                >
                  <div className="fname">{a.name}</div>
                  <div className="muted small pmeta">
                    {modelLabel(a.model)} · {a.effort}
                  </div>
                </div>
              ))}
            {!agentIds.length && <p className="muted small">No agents yet.</p>}
          </div>
          <button onClick={() => setGenOpen(!genOpen)} aria-pressed={!!genOpen}>
            <Icon name="sparkle" /> Describe
          </button>
          <button onClick={() => addNode({ type: 'end' })}>
            <Icon name="debug-stop" /> Stop node
          </button>
          <button onClick={() => go('/agents/new')}>
            <Icon name="add" /> New agent…
          </button>
        </aside>
        {genOpen ? (
          <div className="canvas gen" aria-label="Describe">
            <div className="gen-card">
              <div className="row between gen-head">
                <h3>Describe</h3>
                <button
                  className="icon-btn"
                  aria-label="Close describe view"
                  title="Close"
                  onClick={() => setGenOpen(false)}
                  disabled={generating}
                >
                  <Icon name="close" />
                </button>
              </div>
              <p className="muted small">
                {hasAgents
                  ? 'Describe the changes or fixes you want. Claude (Sonnet 5.5, low effort) applies them to the current workflow.'
                  : 'Describe what the workflow should achieve. Claude (Sonnet 5.5, low effort) builds the graph from your existing agents.'}
              </p>
              <textarea
                autoFocus
                aria-label="Workflow description"
                placeholder={
                  hasAgents
                    ? 'e.g. Add the Risk Analyst in parallel with the Editor, and make the Editor wait for both…'
                    : 'e.g. Research a market, assess the risks, then have an editor write the final report…'
                }
                value={genText}
                disabled={generating}
                onChange={(e) => setGenText(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') void generate();
                }}
              />
              <div className="row between">
                <span className="muted small">Ctrl/Cmd+Enter to submit</span>
                <button className="primary" disabled={generating || !genText.trim()} onClick={() => void generate()}>
                  <Icon name={generating ? 'loading' : 'check'} spin={generating} /> {generating ? 'Generating…' : 'Submit'}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="canvas" onDrop={onDrop} onDragOver={(e) => e.preventDefault()}>
            <ReactFlow
              nodes={nodes}
              edges={shownEdges}
              nodeTypes={nodeTypes}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={onConnect}
              isValidConnection={isValidConnection}
              snapToGrid
              snapGrid={[10, 10]}
              fitView
              deleteKeyCode={['Backspace', 'Delete']}
              multiSelectionKeyCode="Shift"
              proOptions={{ hideAttribution: true }}
              colorMode={document.body.classList.contains('vscode-light') ? 'light' : 'dark'}
            >
              <Background gap={20} />
              <Controls />
            </ReactFlow>
          </div>
        )}
        <aside className="inspector" aria-label="Inspector">
          {sn?.type === 'agent' ? (
            <>
              <h3>Agent node</h3>
              {wf && isManager(wf, sn) && (
                <p className="note">
                  <Icon name="mortar-board" /> <strong>Manager</strong> of {managerChildren(wf, sn.id).length} child agents. It receives the
                  task, does its own part and delegates the relevant parts to its children. A child that fails or can't find anything
                  reports back to it, and it re-plans.
                </p>
              )}
              <label>
                Agent
                <select value={sn.agentId} onChange={(e) => patchNode(sn.id, { agentId: e.target.value })}>
                  {!agents[sn.agentId] && <option>{sn.agentId} (missing)</option>}
                  {agentIds.map((k) => (
                    <option key={k} value={k}>
                      {agents[k].name}
                    </option>
                  ))}
                </select>
              </label>
              <button onClick={() => go(`/agents/${sn.agentId}`)}>Open agent</button>
              <label>
                Model override
                <ModelSelect
                  allowEmpty
                  emptyLabel={`(agent default: ${modelLabel(agents[sn.agentId]?.model)})`}
                  value={sn.overrides?.model ?? ''}
                  onChange={(m) => patchNode(sn.id, { overrides: { ...sn.overrides, model: m || null } })}
                />
              </label>
              <label>
                Effort override
                <select
                  value={sn.overrides?.effort ?? ''}
                  onChange={(e) => patchNode(sn.id, { overrides: { ...sn.overrides, effort: e.target.value || null } })}
                >
                  <option value="">(agent default)</option>
                  {['low', 'medium', 'high', 'xhigh', 'max'].map((l) => (
                    <option key={l}>{l}</option>
                  ))}
                </select>
              </label>
              <label>
                Start when
                <select value={sn.join} onChange={(e) => patchNode(sn.id, { join: e.target.value })}>
                  <option value="all">All active inputs are done</option>
                  <option value="any">First input arrives</option>
                </select>
              </label>
              <label className="check">
                <input type="checkbox" checked={sn.approvalGate} onChange={(e) => patchNode(sn.id, { approvalGate: e.target.checked })} /> 🛡
                Approve result
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={!!sn.routing}
                  onChange={(e) =>
                    patchNode(sn.id, { routing: e.target.checked ? { field: 'verdict', values: ['approve', 'revise'] } : undefined })
                  }
                />{' '}
                ⑂ Conditional routing
              </label>
              {sn.routing && (
                <>
                  <label>
                    Condition
                    <textarea
                      rows={3}
                      placeholder="Describe what the decision is based on, e.g. Is the draft good enough to publish?"
                      value={sn.routing.condition ?? ''}
                      onChange={(e) => patchNode(sn.id, { routing: { ...sn.routing!, condition: e.target.value } })}
                    />
                  </label>
                  <label>
                    Options (comma separated)
                    <input
                      value={sn.routing.values.join(', ')}
                      onChange={(e) =>
                        patchNode(sn.id, {
                          routing: {
                            ...sn.routing!,
                            values: e.target.value
                              .split(',')
                              .map((v) => v.trim())
                              .filter(Boolean),
                          },
                        })
                      }
                    />
                  </label>
                </>
              )}
            </>
          ) : sn?.type === 'end' ? (
            <>
              <h3>Stop</h3>
              <p className="note">Ends the execution. You can use several Stop nodes (for example one per routing outcome).</p>
              <label>
                Output format (optional)
                <textarea
                  rows={6}
                  placeholder='e.g. A JSON object {"title": string, "summary": string}, or: Markdown report with sections…'
                  value={sn.outputFormat ?? ''}
                  onChange={(e) => patchNode(sn.id, { outputFormat: e.target.value || undefined })}
                />
              </label>
              <p className="muted small">
                When set, one final Claude call reshapes the incoming result into this format. When empty, the incoming agent's output.md is
                the final output.
              </p>
            </>
          ) : sn?.type === 'start' ? (
            <>
              <h3>Start</h3>
              <p className="note">
                The only starter. The message typed in the chat box starts the workflow here. Connect its output to one or more agents (left
                or top port).
              </p>
            </>
          ) : selEdge ? (
            (() => {
              const e = selEdge.data!.edge;
              const src = nodes.find((n) => n.id === e.source)?.data.node;
              const vals = src?.type === 'agent' ? (src.routing?.values ?? []) : [];
              if (e.kind === 'delegate')
                return (
                  <>
                    <h3>
                      Delegation {e.source} → {e.target}
                    </h3>
                    <p className="note">
                      Bottom-port edge: <strong>{e.source}</strong> is the manager and <strong>{e.target}</strong> its child. The manager
                      assigns the child a task; the child reports back (including when it fails or finds nothing) and the manager summarizes
                      the reports for the next agent.
                    </p>
                  </>
                );
              return (
                <>
                  <h3>
                    Edge {e.source} → {e.target}
                  </h3>
                  <label>
                    Condition
                    <select
                      disabled={!vals.length}
                      value={e.condition?.equals ?? ''}
                      onChange={(ev) =>
                        patchEdge(e.id, (x) => ({ ...x, condition: ev.target.value ? { equals: ev.target.value } : undefined }))
                      }
                    >
                      <option value="">(always)</option>
                      {vals.map((v) => (
                        <option key={v}>{v}</option>
                      ))}
                    </select>
                  </label>
                  {!vals.length && <p className="muted small">Enable routing on the source node to add conditions.</p>}
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={!!e.loop}
                      onChange={(ev) =>
                        patchEdge(e.id, (x) => ({
                          ...x,
                          loop: ev.target.checked ? { maxIterations: 3, onExhausted: 'fail', resume: true } : undefined,
                        }))
                      }
                    />{' '}
                    ↻ Loop edge (bounded)
                  </label>
                  {e.loop && (
                    <>
                      <label>
                        Max iterations
                        <input
                          type="number"
                          min={1}
                          max={50}
                          value={e.loop.maxIterations}
                          onChange={(ev) =>
                            patchEdge(e.id, (x) => ({
                              ...x,
                              loop: { ...x.loop!, maxIterations: Math.max(1, Number(ev.target.value) || 1) },
                            }))
                          }
                        />
                      </label>
                      <label>
                        When exhausted
                        <select
                          value={e.loop.onExhausted}
                          onChange={(ev) => patchEdge(e.id, (x) => ({ ...x, loop: { ...x.loop!, onExhausted: ev.target.value } }))}
                        >
                          <option value="fail">fail the run</option>
                          {nodes
                            .filter((n) => n.id !== e.source)
                            .map((n) => (
                              <option key={n.id} value={`continue-to:${n.id}`}>
                                continue to {n.data.node.type === 'agent' ? (agents[n.data.node.agentId]?.name ?? n.id) : n.data.node.type}{' '}
                                ({n.id})
                              </option>
                            ))}
                        </select>
                      </label>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={e.loop.resume}
                          onChange={(ev) => patchEdge(e.id, (x) => ({ ...x, loop: { ...x.loop!, resume: ev.target.checked } }))}
                        />{' '}
                        Resume agent's Claude session
                      </label>
                    </>
                  )}
                </>
              );
            })()
          ) : (
            <>
              <h3>Workflow settings</h3>
              <label>
                Description
                <textarea
                  rows={2}
                  value={base.description}
                  onChange={(e) => {
                    setBase({ ...base, description: e.target.value });
                    setDirty(true);
                  }}
                />
              </label>
              <label>
                Max concurrency
                <input
                  type="number"
                  min={1}
                  value={base.settings.maxConcurrency}
                  onChange={(e) => {
                    setBase({ ...base, settings: { ...base.settings, maxConcurrency: Math.max(1, Number(e.target.value) || 1) } });
                    setDirty(true);
                  }}
                />
              </label>
              <label>
                Max total agent runs
                <input
                  type="number"
                  min={1}
                  value={base.settings.maxTotalAgentRuns}
                  onChange={(e) => {
                    setBase({ ...base, settings: { ...base.settings, maxTotalAgentRuns: Math.max(1, Number(e.target.value) || 1) } });
                    setDirty(true);
                  }}
                />
              </label>
              <label>
                On node failure
                <select
                  value={base.settings.onNodeFailure}
                  onChange={(e) => {
                    setBase({ ...base, settings: { ...base.settings, onNodeFailure: e.target.value as 'stop' | 'continue' } });
                    setDirty(true);
                  }}
                >
                  <option value="stop">stop the run</option>
                  <option value="continue">continue other branches</option>
                </select>
              </label>
              <p className="muted small">
                Ports: <strong>left/top</strong> receive input, <strong>right</strong> passes the result on, <strong>bottom</strong>{' '}
                connects child agents (the agent becomes their manager). Select a node or edge to edit it.
              </p>
            </>
          )}
        </aside>
      </div>
      <div className={`vbar ${errors.length ? 'bad' : 'ok'}`} role="status">
        {errors.length ? (
          <>
            <Icon name="error" /> {errors.length} error{errors.length > 1 ? 's' : ''}: {errors[0].message}
            {errors.length > 1 && ` (+${errors.length - 1} more)`}
          </>
        ) : (
          <>
            <Icon name="pass" /> Valid - ready to run{issues.length ? ` · ${issues.length} warning(s): ${issues[0].message}` : ''}
          </>
        )}
        {errors.length > 1 && (
          <details>
            <summary>All problems</summary>
            <ul>
              {issues.map((i, k) => (
                <li key={k} className={i.level}>
                  {i.message}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
      <Toast msg={toast.msg} />
    </div>
  );
}
