import { describe, expect, it } from 'vitest';
import { buildRecapPrompt, fallbackRecap, freeChatNote, transcriptLine } from '../../src/chat/recap';
import type { ChatMessage } from '../../src/schema/chat';

const m = (id: string, type: ChatMessage['type'], extra: Record<string, unknown> = {}): ChatMessage => ({ id, ts: 't', type, ...extra });

describe('recap helpers', () => {
  it('keeps the conversation and drops the noise', () => {
    expect(transcriptLine(m('1', 'user_message', { text: 'hello' }))).toBe('User: hello');
    expect(transcriptLine(m('2', 'assistant_message', { text: 'hi' }))).toBe('Claude: hi');
    expect(transcriptLine(m('3', 'assistant_message', { text: 'boom', error: true }))).toBeUndefined();
    expect(transcriptLine(m('4', 'run_event'))).toBeUndefined();
    expect(transcriptLine(m('5', 'run_started', { agentId: 'w', agentName: 'Writer', task: 'x' }))).toContain('agent "Writer"');
    expect(transcriptLine(m('6', 'run_finished', { status: 'succeeded' }))).toBeUndefined();
    expect(transcriptLine(m('7', 'run_finished', { status: 'failed', error: 'no output' }))).toContain('failed: no output');
    expect(transcriptLine(m('8', 'user_message', { text: 'x'.repeat(5000) }))!.length).toBeLessThan(1600);
  });

  it('the recap prompt starts from the earlier recap and keeps the newest part of a very long transcript', () => {
    expect(buildRecapPrompt(undefined, 'User: a')).toContain('Conversation:');
    const p = buildRecapPrompt('OLD RECAP', 'User: new');
    expect(p).toContain('OLD RECAP');
    expect(p).toContain('New messages:');
    const long = buildRecapPrompt(undefined, 'OLDEST ' + 'x'.repeat(40000) + ' NEWEST');
    expect(long).toContain('NEWEST');
    expect(long).not.toContain('OLDEST');
    expect(long.length).toBeLessThan(31000);
  });

  it('the fallback is cut to size from the old end', () => {
    const out = fallbackRecap('prev', ['a'.repeat(5000), 'END'], 100);
    expect(out.length).toBeLessThan(160);
    expect(out.endsWith('END')).toBe(true);
  });

  it('the free chat note lists only runs after the marker, with a pointer to the full result', () => {
    const msgs = [
      m('1', 'run_started', { runId: 'r1', workflowId: 'w', task: 'old task' }),
      m('2', 'run_output', { runId: 'r1', nodeId: 'end', text: 'old result' }),
      m('3', 'assistant_message', { text: 'talked' }),
      m('4', 'run_started', { runId: 'r2', agentId: 'a', agentName: 'Agent A', workflowId: 'single-agent-a', task: 'new task' }),
      m('5', 'run_output', { runId: 'r2', nodeId: 'end', text: 'new result' }),
      m('6', 'run_finished', { runId: 'r2', status: 'succeeded' }),
    ];
    const file = (r: string, n: string) => `/runs/${r}/final/${n}/output.md`;
    const all = freeChatNote(msgs, null, file)!;
    expect(all).toContain('old task');
    expect(all).toContain('new task');
    const since = freeChatNote(msgs, '3', file)!;
    expect(since).not.toContain('old');
    expect(since).toContain('agent "Agent A"');
    expect(since).toContain('Outcome: succeeded');
    expect(since).toContain('/runs/r2/final/end/output.md');
    expect(freeChatNote(msgs, '6', file)).toBeUndefined(); // nothing new
    expect(freeChatNote(msgs.slice(0, 3).concat(m('9', 'user_message', { text: 'hi' })), '3', file)).toBeUndefined();
  });

  it('the note is capped and keeps the newest runs', () => {
    const msgs: ChatMessage[] = [];
    for (let i = 0; i < 20; i++)
      msgs.push(m(`s${i}`, 'run_started', { runId: `r${i}`, workflowId: 'w', task: `task-${i} ` + 'z'.repeat(500) }));
    const note = freeChatNote(msgs, null, () => '/x', 2000)!;
    expect(note.length).toBeLessThan(2400);
    expect(note).toContain('task-19');
    expect(note).not.toContain('task-0 ');
  });
});
