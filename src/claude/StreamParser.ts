import type { Usage } from '../schema/run';

export type NormalizedEvent =
  | { kind: 'init'; sessionId?: string; model?: string }
  | { kind: 'text'; text: string; partial: boolean }
  | { kind: 'tool_use'; id?: string; name: string; summary: string }
  | { kind: 'tool_result'; id?: string; ok: boolean; summary: string }
  | {
      kind: 'result';
      ok: boolean;
      text: string;
      structured?: unknown;
      usage: Usage;
      sessionId?: string;
      errorText?: string;
      stopReason?: string;
    }
  | { kind: 'unknown'; type: string };

export function summarizeInput(input: unknown): string {
  if (!input || typeof input !== 'object') return '';
  const o = input as Record<string, unknown>;
  const v = o.file_path ?? o.path ?? o.pattern ?? o.command ?? o.url ?? o.query ?? o.description;
  if (typeof v === 'string') return v.length > 140 ? v.slice(0, 137) + '…' : v;
  const s = JSON.stringify(o);
  return s.length > 140 ? s.slice(0, 137) + '…' : s;
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content))
    return content.map((c) => (c && typeof c === 'object' && typeof (c as any).text === 'string' ? (c as any).text : '')).join('');
  return '';
}

/** Tolerant normalizer for one stream-json object; unknown shapes yield `unknown` instead of throwing. */
export function normalizeEvent(obj: any): NormalizedEvent[] {
  if (!obj || typeof obj !== 'object') return [];
  const out: NormalizedEvent[] = [];
  switch (obj.type) {
    case 'system':
      if (obj.subtype === 'init') out.push({ kind: 'init', sessionId: obj.session_id, model: obj.model });
      else out.push({ kind: 'unknown', type: `system:${obj.subtype ?? ''}` });
      break;
    case 'stream_event': {
      const d = obj.event?.delta;
      if (obj.event?.type === 'content_block_delta' && d?.type === 'text_delta' && typeof d.text === 'string') {
        out.push({ kind: 'text', text: d.text, partial: true });
      }
      break;
    }
    case 'assistant': {
      const content = obj.message?.content;
      if (Array.isArray(content)) {
        for (const c of content) {
          if (c?.type === 'text' && c.text) out.push({ kind: 'text', text: c.text, partial: false });
          else if (c?.type === 'tool_use') out.push({ kind: 'tool_use', id: c.id, name: String(c.name), summary: summarizeInput(c.input) });
        }
      }
      break;
    }
    case 'user': {
      const content = obj.message?.content;
      if (Array.isArray(content)) {
        for (const c of content) {
          if (c?.type === 'tool_result') {
            const t = textOf(c.content);
            out.push({ kind: 'tool_result', id: c.tool_use_id, ok: !c.is_error, summary: t.length > 160 ? t.slice(0, 157) + '…' : t });
          }
        }
      }
      break;
    }
    case 'result': {
      const u = obj.usage ?? {};
      let structured = obj.structured_output;
      if (structured === undefined && typeof obj.result === 'string') {
        try {
          const p = JSON.parse(obj.result);
          if (p && typeof p === 'object') structured = p;
        } catch {
          /* plain text */
        }
      }
      const ok = !obj.is_error && (obj.subtype === undefined || obj.subtype === 'success');
      out.push({
        kind: 'result',
        ok,
        text: typeof obj.result === 'string' ? obj.result : '',
        structured,
        sessionId: obj.session_id,
        stopReason: obj.subtype,
        errorText: ok ? undefined : (typeof obj.result === 'string' && obj.result) || obj.subtype || 'error',
        usage: {
          durationMs: obj.duration_ms,
          numTurns: obj.num_turns,
          totalCostUsd: obj.total_cost_usd,
          inputTokens: u.input_tokens,
          outputTokens: u.output_tokens,
        },
      });
      break;
    }
    default:
      out.push({ kind: 'unknown', type: String(obj.type) });
  }
  return out;
}

/** Incremental line-buffered parser: feed chunks, receive raw objects + normalized events. */
export class StreamParser {
  private buf = '';
  constructor(private onLine: (raw: string, obj: unknown | undefined, events: NormalizedEvent[]) => void) {}
  push(chunk: string | Buffer) {
    this.buf += chunk.toString();
    let i: number;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      this.line(this.buf.slice(0, i));
      this.buf = this.buf.slice(i + 1);
    }
  }
  end() {
    if (this.buf.trim()) this.line(this.buf);
    this.buf = '';
  }
  private line(l: string) {
    const raw = l.replace(/\r$/, '');
    if (!raw.trim()) return;
    try {
      const obj = JSON.parse(raw);
      this.onLine(raw, obj, normalizeEvent(obj));
    } catch {
      this.onLine(raw, undefined, []);
    }
  }
}

const LIMIT_RE = /(usage limit|rate limit|limit reached|too many requests|429|overloaded|quota)/i;
export const isUsageLimit = (s: string | undefined) => !!s && LIMIT_RE.test(s);
