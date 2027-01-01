import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Workflow } from '../../../src/schema/workflow';

export const Icon = ({ name, size, spin }: { name: string; size?: number; spin?: boolean }) => (
  <i
    className={`codicon codicon-${name}${spin ? ' codicon-modifier-spin' : ''}`}
    style={size ? { fontSize: size } : undefined}
    aria-hidden="true"
  />
);

/** Copy button for a chat message, shown in its top-right corner. Falls back to the old copy command if the clipboard API is refused. */
export function CopyButton({ text, label = 'Copy message' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const t = document.createElement('textarea');
      t.value = text;
      document.body.append(t);
      t.select();
      document.execCommand('copy');
      t.remove();
    }
    setDone(true);
    setTimeout(() => setDone(false), 1500);
  };
  return (
    <button
      type="button"
      className="copy-msg"
      aria-label={done ? 'Copied' : label}
      title={done ? 'Copied' : label}
      onClick={() => void copy()}
    >
      <Icon name={done ? 'check' : 'copy'} />
    </button>
  );
}

/** Markdown → plain text for the speech engine: no code blocks, link targets, markers or table pipes read aloud. */
export function speechText(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, ' code block. ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/^\s*\|?[-:| ]{3,}\|?\s*$/gm, '')
    .replace(/[*_~|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Read-aloud button for a chat message, placed just left of the copy button. Click to read, click again to stop;
 * only one message is read at a time. Hidden when the webview has no speech engine.
 */
export function SpeakButton({ text }: { text: string }) {
  const [speaking, setSpeaking] = useState(false);
  const [failed, setFailed] = useState(false);
  const utter = useRef<SpeechSynthesisUtterance | null>(null);
  const supported = typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
  useEffect(
    () => () => {
      // leaving the page (or deleting the message) while it is being read must not leave it talking
      if (utter.current) window.speechSynthesis.cancel();
    },
    [],
  );
  const toggle = () => {
    if (!supported) return;
    const synth = window.speechSynthesis;
    if (speaking) {
      synth.cancel();
      return;
    }
    synth.cancel(); // stops another message that is being read
    setFailed(false);
    const u = new SpeechSynthesisUtterance(speechText(text));
    u.onend = () => {
      if (utter.current === u) utter.current = null;
      setSpeaking(false);
    };
    u.onerror = (e) => {
      if (utter.current === u) utter.current = null;
      setSpeaking(false);
      // 'canceled' / 'interrupted' are our own stop; anything else means the engine could not speak
      if (e.error !== 'canceled' && e.error !== 'interrupted') setFailed(true);
    };
    utter.current = u;
    setSpeaking(true);
    synth.speak(u);
  };
  const label = !supported
    ? 'Reading aloud is not available in this VS Code version'
    : failed
      ? 'The speech engine could not read this message'
      : speaking
        ? 'Stop reading'
        : 'Read message aloud';
  return (
    <button
      type="button"
      className="copy-msg speak-msg"
      aria-label={label}
      title={label}
      aria-pressed={speaking}
      disabled={!supported}
      onClick={toggle}
    >
      <Icon name={speaking ? 'debug-stop' : 'unmute'} />
    </button>
  );
}

export function Toast({ msg }: { msg: { text: string; error?: boolean } | null }) {
  return msg ? (
    <div className={`toast ${msg.error ? 'error' : ''}`} role="status">
      {msg.text}
    </div>
  ) : null;
}

export function Menu({ items }: { items: { label: string; onClick: () => void; danger?: boolean }[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', h);
    return () => window.removeEventListener('mousedown', h);
  }, [open]);
  return (
    <div className="menu" ref={ref}>
      <button
        className="icon-btn"
        aria-label="More actions"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen(!open);
        }}
      >
        <Icon name="kebab-vertical" />
      </button>
      {open && (
        <div className="menu-pop" role="menu">
          {items.map((i) => (
            <button
              key={i.label}
              role="menuitem"
              className={i.danger ? 'danger' : ''}
              onClick={(e) => {
                e.stopPropagation();
                setOpen(false);
                i.onClick();
              }}
            >
              {i.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function Empty({ icon, title, children }: { icon: string; title: string; children?: ReactNode }) {
  return (
    <div className="center empty">
      <Icon name={icon} size={36} />
      <h3>{title}</h3>
      {children}
    </div>
  );
}

/** Auto cover: SVG thumbnail of the graph using agent colours. */
export function CoverSvg({ workflow, colors }: { workflow: Workflow; colors: Record<string, string> }) {
  const ns = workflow.nodes;
  if (!ns.length) return <svg className="cover" />;
  const xs = ns.map((n) => n.position.x),
    ys = ns.map((n) => n.position.y);
  const minX = Math.min(...xs),
    minY = Math.min(...ys),
    w = Math.max(...xs) - minX + 160,
    h = Math.max(...ys) - minY + 70;
  const width = (type: string) => (type === 'agent' ? 120 : 60); // Start and Stopper nodes are narrower
  const pos = new Map(ns.map((n) => [n.id, { x: n.position.x - minX + 20, y: n.position.y - minY + 15, w: width(n.type) }]));
  const color = (n: Workflow['nodes'][number]) =>
    n.type === 'agent' ? (colors[n.agentId] ?? '#888') : n.type === 'start' ? '#38A169' : '#E53E3E';
  return (
    <svg className="cover" viewBox={`0 0 ${w + 20} ${h + 10}`} preserveAspectRatio="xMidYMid meet" role="img" aria-label="Workflow preview">
      {workflow.edges.map((e) => {
        const a = pos.get(e.source),
          b = pos.get(e.target);
        if (!a || !b) return null;
        const d = e.kind === 'delegate'; // manager to child: bottom edge to top edge
        return (
          <line
            key={e.id}
            x1={d ? a.x + a.w / 2 : a.x + a.w}
            y1={d ? a.y + 40 : a.y + 20}
            x2={d ? b.x + b.w / 2 : b.x}
            y2={d ? b.y : b.y + 20}
            stroke="currentColor"
            strokeOpacity=".5"
            strokeWidth="2"
            strokeDasharray={e.loop ? '5 4' : undefined}
          />
        );
      })}
      {ns.map((n) => (
        <rect
          key={n.id}
          x={pos.get(n.id)!.x}
          y={pos.get(n.id)!.y}
          width={pos.get(n.id)!.w}
          height={40}
          rx={9}
          fill={color(n)}
          fillOpacity=".9"
        />
      ))}
    </svg>
  );
}

export const ago = (ms: number) => {
  const s = (Date.now() - ms) / 1000;
  return s < 60
    ? 'just now'
    : s < 3600
      ? `${Math.floor(s / 60)} min ago`
      : s < 86400
        ? `${Math.floor(s / 3600)} h ago`
        : `${Math.floor(s / 86400)} d ago`;
};

import { modelLabel, modelOptions } from '../../../src/shared/models';

/** Model picker (family + version). A stored id that is not in the list is kept as an extra option. */
export function ModelSelect({
  value,
  onChange,
  allowEmpty,
  emptyLabel,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  allowEmpty?: boolean;
  emptyLabel?: string;
  label?: string;
}) {
  const opts = modelOptions();
  const known = opts.some((o) => o.value === value);
  return (
    <select aria-label={label ?? 'Model'} value={value} onChange={(e) => onChange(e.target.value)}>
      {allowEmpty && <option value="">{emptyLabel ?? '(default)'}</option>}
      {!known && value && <option value={value}>{modelLabel(value)}</option>}
      {opts.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}
