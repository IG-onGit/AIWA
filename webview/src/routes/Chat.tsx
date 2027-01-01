import { useEffect, useRef, useState } from 'react';
import { Markdown } from '../components/Markdown';
import { call } from '../bridge';
import { errMsg, useEvent, useHost, useToast } from '../hooks';
import { CopyButton, Empty, Icon, ModelSelect, SpeakButton, Toast } from '../components/ui';
import { RunCard } from '../components/RunCard';
import { AskCard } from '../components/AskCard';
import type { LiveEvents } from '../components/RunCard';
import type { AppState, ChatDetail } from '../../../src/shared/protocol';
import type { RunState } from '../../../src/schema/run';
import { supportedEfforts } from '../../../src/shared/models';

const MODES = [
  { value: 'manual', label: 'Manual', hint: 'Asks before edits and most commands' },
  { value: 'acceptEdits', label: 'Accept edits', hint: 'Edits and deletes project files without asking' },
  { value: 'plan', label: 'Plan', hint: 'Explores and presents a plan before editing' },
  { value: 'auto', label: 'Auto', hint: 'Runs what it judges lower-risk, blocks the rest, rarely asks' },
] as const;

export function ChatPage({ chatId, go, state }: { chatId?: string; go: (r: string) => void; state: AppState }) {
  const list = useHost('chats.list', undefined, ['chats']);
  useEffect(() => {
    if (!chatId && list.data?.length) go(`/chat/${list.data[0].id}`);
  }, [chatId, list.data]); // eslint-disable-line react-hooks/exhaustive-deps
  // '/chat' opens the latest chat; '/chat/new' is the "Start a chat" page (for example after the open chat was deleted).
  if (!chatId || chatId === 'new') {
    if (!chatId && list.loading) return <div className="center muted">Loading…</div>;
    return (
      <Empty icon="comment-discussion" title="Start a chat">
        <p className="muted">Chat with Claude, or launch one of your workflows from the chat box.</p>
        <button className="primary" onClick={() => void call('chats.create').then((c) => go(`/chat/${c.id}`))}>
          <Icon name="add" /> New chat
        </button>
      </Empty>
    );
  }
  return <Chat id={chatId} go={go} state={state} />;
}

/** A checkbox of the composer: remembered for each chat, off in a new one. */
function useChatFlag(key: string): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem(key) === '1';
    } catch {
      return false;
    }
  });
  return [
    on,
    (next) => {
      setOn(next);
      try {
        localStorage.setItem(key, next ? '1' : '0');
      } catch {
        /* the choice is just not remembered */
      }
    },
  ];
}

function Chat({ id, go, state }: { id: string; go: (r: string) => void; state: AppState }) {
  const { data, error, setData, reload } = useHost('chats.get', { id }, ['chats'], [id]);
  const workflows = useHost('workflows.list', undefined, ['workflows', 'agents']);
  const agentList = useHost('agents.list', undefined, ['agents']);
  const [live, setLive] = useState<LiveEvents>({});
  const [stream, setStream] = useState('');
  const [activity, setActivity] = useState('');
  const [mode, setMode] = useState<'run' | 'agent' | 'chat'>(() => (sessionStorage.getItem(`wf:${id}`) ? 'run' : 'chat'));
  const [wfId, setWfId] = useState<string>(() => sessionStorage.getItem(`wf:${id}`) ?? '');
  const [agentId, setAgentId] = useState('');
  const [recap, setRecap] = useChatFlag(`aiwa-recap:${id}`);
  const [profile, setProfile] = useChatFlag(`aiwa-profile:${id}`);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState<string | undefined>();
  const toast = useToast();
  const end = useRef<HTMLDivElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const following = useRef(true); // false while the reader has scrolled up
  // While a workflow runs, the chat is locked. When it finishes the composer goes back to chatting with Claude.
  const runActive = !!data?.runs.some((r) => r.status === 'running' || r.status === 'paused');
  const wasActive = useRef(false);
  useEffect(() => {
    if (wasActive.current && !runActive) setMode('chat');
    wasActive.current = runActive;
  }, [runActive]);

  const patch = (fn: (d: ChatDetail) => ChatDetail) => setData((d) => (d ? fn(d) : d));
  useEvent((e) => {
    if (e.name === 'chatMessage' && e.data.chatId === id)
      patch((d) => (d.messages.some((m) => m.id === e.data.message.id) ? d : { ...d, messages: [...d.messages, e.data.message] }));
    else if (e.name === 'run' && e.data.chatId === id)
      patch((d) => ({
        ...d,
        runs: d.runs.some((r) => r.id === e.data.id) ? d.runs.map((r) => (r.id === e.data.id ? e.data : r)) : [...d.runs, e.data],
      }));
    else if (e.name === 'nodeEvent')
      setLive((l) => {
        const k = `${e.data.runId}:${e.data.nodeId}`;
        return { ...l, [k]: [...(l[k] ?? []).slice(-200), e.data.event] };
      });
    else if (e.name === 'freeStream' && e.data.chatId === id) {
      setStream(e.data.done ? '' : e.data.text);
      setActivity(e.data.done ? '' : (e.data.activity ?? ''));
      patch((d) => ({ ...d, freeRunning: !e.data.done }));
    } else if (e.name === 'chatAsk' && e.data.request.chatId === id)
      patch((d) => (d.pending.some((p) => p.id === e.data.request.id) ? d : { ...d, pending: [...d.pending, e.data.request] }));
    else if (e.name === 'chatDeleted' && e.data.chatId === id) go('/chat/new');
    else if (e.name === 'chatAskDone' && e.data.chatId === id)
      patch((d) => ({ ...d, pending: d.pending.filter((p) => p.id !== e.data.id) }));
  });
  // A new message always comes into view: the end of it, or its beginning when it is taller than the window.
  const lastId = data?.messages[data.messages.length - 1]?.id;
  useEffect(() => {
    if (!lastId) return;
    following.current = true;
    const frame = requestAnimationFrame(() => {
      const box = transcript.current;
      const el = box?.querySelector(`[data-mid="${CSS.escape(lastId)}"]`);
      if (!box || !el) return void end.current?.scrollIntoView({ block: 'end' });
      el.scrollIntoView({ block: el.getBoundingClientRect().height > box.clientHeight * 0.9 ? 'start' : 'end' });
    });
    return () => cancelAnimationFrame(frame);
  }, [lastId]);
  // Live changes (streaming text, run progress, questions) keep following the bottom unless the reader scrolled up.
  useEffect(() => {
    if (following.current) end.current?.scrollIntoView({ block: 'end' });
  }, [stream, data?.runs, data?.pending.length]);
  useEffect(() => {
    if (!wfId && workflows.data?.length) setWfId(workflows.data.find((w) => w.valid)?.id ?? '');
  }, [workflows.data, wfId]);
  const agents = agentList.data?.filter((a) => a.valid) ?? [];
  useEffect(() => {
    if (!agents.some((a) => a.id === agentId)) setAgentId(agents[0]?.id ?? '');
  }, [agentList.data]); // eslint-disable-line react-hooks/exhaustive-deps

  // A chat that no longer exists (deleted while this page was closed, for example): back to "Start a chat".
  useEffect(() => {
    if (error && !data) go('/chat/new');
  }, [error, data]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!data) return <div className="center muted">{error ?? 'Loading…'}</div>;
  const runs = new Map<string, RunState>(data.runs.map((r) => [r.id, r]));
  const freeBusy = data.freeRunning;
  const wf = workflows.data?.find((w) => w.id === wfId);

  const send = async () => {
    if (!text.trim() || runActive) return;
    setBusy(true);
    try {
      await call('chats.send', {
        chatId: id,
        mode,
        workflowId: mode === 'run' ? wfId : undefined,
        agentId: mode === 'agent' ? agentId : undefined,
        recap: mode !== 'chat' && recap ? true : undefined,
        profile: mode === 'chat' && profile ? true : undefined,
        text,
      });
      setText('');
      sessionStorage.removeItem(`wf:${id}`);
      reload();
    } catch (e) {
      toast.show(errMsg(e), true);
    } finally {
      setBusy(false);
    }
  };
  const attach = async (paths?: string[]) => {
    try {
      await call('chats.attach', { chatId: id, paths });
      reload();
    } catch (e) {
      toast.show(errMsg(e), true);
    }
  };
  const onDrop = (ev: React.DragEvent) => {
    const uris = (ev.dataTransfer.getData('text/uri-list') || ev.dataTransfer.getData('application/vnd.code.uri-list') || '')
      .split(/\r?\n/)
      .filter((u) => u.startsWith('file://'));
    if (!uris.length) return;
    ev.preventDefault();
    void attach(uris.map((u) => decodeURIComponent(new URL(u).pathname.replace(/^\/([A-Za-z]:)/, '$1'))));
  };
  const workflowReady = mode === 'run' ? !!wf?.valid && wf.issueCount === 0 : true;
  const runnable = mode === 'run' ? !!wfId : mode === 'agent' ? !!agentId : true;
  const recapBox = (
    <label
      className="check inline"
      title="Gives the first agents a summary of this chat so far. It is written with the model and effort selected at the top of the chat, and only brought up to date with what is new."
    >
      <input type="checkbox" checked={recap} disabled={runActive || busy} onChange={(e) => setRecap(e.target.checked)} /> Pass chat recap
    </label>
  );

  return (
    <div className="chat" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      <div className="page-head">
        <input
          className="title-input"
          aria-label="Chat title"
          value={title ?? data.chat.title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => {
            if (title !== undefined && title !== data.chat.title) void call('chats.rename', { id, title }).then(() => setTitle(undefined));
          }}
        />
        <div className="spacer" />
        <div className="inline">
          <ModelSelect
            label="Free chat model"
            value={data.chat.freeChat.model}
            onChange={(m) => {
              patch((d) => ({ ...d, chat: { ...d.chat, freeChat: { ...d.chat.freeChat, model: m } } }));
              if (m) void call('chats.setFree', { chatId: id, model: m, effort: data.chat.freeChat.effort });
            }}
          />
          <select
            aria-label="Free chat effort"
            value={data.chat.freeChat.effort}
            onChange={(e) => {
              patch((d) => ({ ...d, chat: { ...d.chat, freeChat: { ...d.chat.freeChat, effort: e.target.value as 'low' } } }));
              void call('chats.setFree', { chatId: id, model: data.chat.freeChat.model, effort: e.target.value });
            }}
          >
            {supportedEfforts(data.chat.freeChat.model).map((l) => (
              <option key={l}>{l}</option>
            ))}
          </select>
        </div>
      </div>
      {!state.trusted && <div className="banner">Restricted Mode: workflows and chat cannot run until you trust this workspace.</div>}
      <div
        className="transcript"
        role="log"
        aria-live="polite"
        ref={transcript}
        onScroll={(e) => {
          const t = e.currentTarget;
          following.current = t.scrollHeight - t.scrollTop - t.clientHeight < 160;
        }}
      >
        {!data.messages.length && <p className="muted center">Pick a workflow and describe the task - or just chat with Claude.</p>}
        {data.messages.map((m) => {
          switch (m.type) {
            case 'user_message':
              return (
                <div key={m.id} data-mid={m.id} className="msg user has-speak">
                  <SpeakButton text={String(m.text)} />
                  <CopyButton text={String(m.text)} />
                  <Markdown>{String(m.text)}</Markdown>
                </div>
              );
            case 'assistant_message':
              return (
                <div key={m.id} data-mid={m.id} className={`msg assistant has-speak ${m.error ? 'err' : ''}`}>
                  <SpeakButton text={String(m.text)} />
                  <CopyButton text={String(m.text)} />
                  <Markdown>{String(m.text)}</Markdown>
                </div>
              );
            case 'run_output':
              return (
                <div key={m.id} data-mid={m.id} className="msg assistant result">
                  <CopyButton text={String(m.text)} />
                  <div className="muted small">
                    <Icon name="pass-filled" /> Result of {m.agentId ? 'agent ' : ''}
                    <code>{String(m.agentName ?? m.workflowId)}</code>
                    {m.warning ? (
                      <span className="badge yellow" title={String(m.warning)}>
                        warning
                      </span>
                    ) : null}
                  </div>
                  <Markdown>{String(m.text)}</Markdown>
                </div>
              );
            case 'run_started': {
              const r = runs.get(String(m.runId));
              return (
                <div key={m.id} data-mid={m.id} className="turn">
                  <div className="msg user">
                    <CopyButton text={String(m.task ?? '')} />
                    <div className="muted small">
                      {m.agentId ? 'Run Agent' : 'Run Workflow'} <code>{String(m.agentName ?? m.workflowId)}</code>
                      {m.recap ? ' · with chat recap' : ''}
                    </div>
                    <Markdown>{String(m.task ?? '')}</Markdown>
                  </div>
                  {r ? (
                    <RunCard run={r} chatId={id} live={live} onError={(t) => toast.show(t, true)} go={go} />
                  ) : (
                    <p className="muted small">Run {String(m.runId)} (not loaded)</p>
                  )}
                </div>
              );
            }
            case 'ask_decision':
              return (
                <div key={m.id} className="muted small note-row">
                  <Icon name={m.allow ? 'check' : 'close'} /> <span>{String(m.text)}</span>
                </div>
              );
            case 'attachment_added':
              if (!data.attachments.includes(String(m.name))) return null;
              return (
                <div key={m.id} className="muted small note-row">
                  <Icon name="attach" /> <span>Attached {String(m.name)}</span>
                </div>
              );
            default:
              return null;
          }
        })}
        {stream && (
          <div className="msg assistant streaming">
            <CopyButton text={stream} />
            <Markdown>{stream}</Markdown>
          </div>
        )}
        {data.pending.map((r) => (
          <AskCard
            key={r.id}
            req={r}
            onAnswer={(answer) => {
              patch((d) => ({ ...d, pending: d.pending.filter((p) => p.id !== r.id) }));
              void call('chats.answer', { chatId: id, id: r.id, answer }).catch((e) => toast.show(errMsg(e), true));
            }}
          />
        ))}
        {freeBusy && !data.pending.length && (
          <div className="muted small working note-row">
            <Icon name="loading" spin /> Claude is working…{activity ? ` ${activity}` : ''}
          </div>
        )}
        <div ref={end} />
      </div>
      <div className="composer">
        {data.attachments.length > 0 && (
          <div className="chips">
            {data.attachments.map((a) => (
              <span key={a} className="chip">
                <Icon name="file" /> {a}
                <button
                  className="chip-x"
                  aria-label={`Remove attachment ${a}`}
                  title="Remove attachment"
                  onClick={() => {
                    patch((d) => ({ ...d, attachments: d.attachments.filter((x) => x !== a) }));
                    void call('chats.detach', { chatId: id, name: a }).then(reload, (e) => toast.show(errMsg(e), true));
                  }}
                >
                  <Icon name="close" />
                </button>
              </span>
            ))}
          </div>
        )}
        <textarea
          rows={3}
          aria-label="Message"
          disabled={runActive}
          placeholder={
            runActive
              ? 'A workflow is running. You can write again when it finishes.'
              : mode === 'run'
                ? 'Describe the task for the workflow… (Ctrl/Cmd+Enter to run)'
                : mode === 'agent'
                  ? 'Describe the task for the agent… (Ctrl/Cmd+Enter to run)'
                  : 'Message Claude… (Ctrl/Cmd+Enter to send)'
          }
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') void send();
          }}
        />
        <div className="row between">
          <div className="row grow">
            {mode === 'agent' && (
              <>
                <select aria-label="Agent" value={agentId} disabled={runActive} onChange={(e) => setAgentId(e.target.value)}>
                  {!agents.length && <option value="">No agents</option>}
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
                {recapBox}
              </>
            )}
            {mode === 'run' && (
              <>
                <select aria-label="Workflow" value={wfId} disabled={runActive} onChange={(e) => setWfId(e.target.value)}>
                  {!workflows.data?.length && <option value="">No workflows</option>}
                  {workflows.data?.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                      {!w.valid || w.issueCount ? ' ⚠' : ''}
                    </option>
                  ))}
                </select>
                {recapBox}
                <span className="muted small">{wf && !workflowReady ? "Fix the workflow's validation errors before running." : ''}</span>
              </>
            )}
            {mode === 'chat' && (
              <>
                <select
                  aria-label="Permissions"
                  title={`What Claude may do in this project without asking: ${MODES.find((m) => m.value === data.chat.freeChat.permissionMode)?.hint ?? ''}`}
                  value={data.chat.freeChat.permissionMode}
                  onChange={(e) => {
                    const permissionMode = e.target.value as (typeof MODES)[number]['value'];
                    patch((d) => ({ ...d, chat: { ...d.chat, freeChat: { ...d.chat.freeChat, permissionMode } } }));
                    void call('chats.setFree', {
                      chatId: id,
                      model: data.chat.freeChat.model,
                      effort: data.chat.freeChat.effort,
                      permissionMode,
                    });
                  }}
                >
                  {MODES.map((m) => (
                    <option key={m.value} value={m.value} title={m.hint}>
                      {m.label}
                    </option>
                  ))}
                </select>
                <label
                  className="check inline"
                  title="Lets Claude read the files of your Profile page (not change them) for the messages you send while this is ticked."
                >
                  <input type="checkbox" checked={profile} disabled={runActive || busy} onChange={(e) => setProfile(e.target.checked)} />{' '}
                  Use my profile
                </label>
              </>
            )}
            {busy && recap && mode !== 'chat' && (
              <span className="muted small working note-row">
                <Icon name="loading" spin /> Summarising the chat…
              </span>
            )}
            {runActive && (
              <span className="muted small working">
                <Icon name="loading" spin /> Workflow running…
              </span>
            )}
          </div>
          <div className="row">
            {' '}
            <div className="seg" role="radiogroup" aria-label="Mode">
              <button
                role="radio"
                aria-checked={mode === 'agent'}
                className={mode === 'agent' ? 'active' : ''}
                disabled={runActive}
                onClick={() => setMode('agent')}
              >
                Run Agent
              </button>
              <button
                role="radio"
                aria-checked={mode === 'run'}
                className={mode === 'run' ? 'active' : ''}
                disabled={runActive}
                onClick={() => setMode('run')}
              >
                Run Workflow
              </button>
              <button
                role="radio"
                aria-checked={mode === 'chat'}
                className={mode === 'chat' ? 'active' : ''}
                disabled={runActive}
                onClick={() => setMode('chat')}
              >
                Run Message
              </button>
            </div>
            <button disabled={runActive} onClick={() => void attach()}>
              <Icon name="attach" /> Attach
            </button>
            {mode === 'chat' && freeBusy ? (
              <button className="danger" onClick={() => void call('chats.stopFree', { chatId: id })}>
                <Icon name="debug-stop" /> Stop
              </button>
            ) : (
              <button
                className="primary"
                disabled={runActive || busy || !text.trim() || !workflowReady || !runnable || (mode === 'chat' && freeBusy)}
                onClick={() => void send()}
              >
                <Icon name={mode === 'chat' ? 'send' : 'play'} /> {mode === 'chat' ? 'Send' : 'Run'}
              </button>
            )}
          </div>
        </div>
      </div>
      <Toast msg={toast.msg} />
    </div>
  );
}
