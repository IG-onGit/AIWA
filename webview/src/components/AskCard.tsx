import { useState } from 'react';
import { Markdown } from './Markdown';
import { Icon } from './ui';
import type { AskAnswer, AskRequest } from '../../../src/shared/protocol';

/** A request from Claude: a question with options, an action to approve, or a plan to approve. */
export function AskCard({ req, onAnswer }: { req: AskRequest; onAnswer: (a: AskAnswer) => void }) {
  return (
    <div className="ask" role="group" aria-label={req.title}>
      <div className="ask-title">
        <Icon name={req.kind === 'question' ? 'question' : req.kind === 'plan' ? 'checklist' : 'shield'} /> {req.title}
      </div>
      {req.kind === 'question' ? <Questions req={req} onAnswer={onAnswer} /> : <Approval req={req} onAnswer={onAnswer} />}
    </div>
  );
}

function Approval({ req, onAnswer }: { req: AskRequest; onAnswer: (a: AskAnswer) => void }) {
  const [feedback, setFeedback] = useState('');
  const [asking, setAsking] = useState(false);
  return (
    <>
      {req.detail &&
        (req.kind === 'plan' ? (
          <div className="md ask-plan">
            <Markdown>{req.detail}</Markdown>
          </div>
        ) : (
          <pre className="ask-detail">{req.detail}</pre>
        ))}
      {asking && (
        <textarea
          autoFocus
          rows={2}
          aria-label="What should change?"
          placeholder={req.kind === 'plan' ? 'What should change in the plan?' : 'Tell Claude what to do instead (optional)'}
          value={feedback}
          onChange={(e) => setFeedback(e.target.value)}
        />
      )}
      <div className="row">
        {!asking && (
          <button className="primary" onClick={() => onAnswer({ allow: true })}>
            <Icon name="check" /> {req.kind === 'plan' ? 'Approve plan' : 'Allow'}
          </button>
        )}
        {!asking && req.canRemember && (
          <button onClick={() => onAnswer({ allow: true, remember: true })}>
            {req.kind === 'plan' ? 'Approve and accept edits' : "Allow, don't ask again this session"}
          </button>
        )}
        {asking ? (
          <button className="danger" onClick={() => onAnswer({ allow: false, message: feedback.trim() || undefined })}>
            <Icon name="close" /> Send
          </button>
        ) : (
          <button className="danger" onClick={() => (req.kind === 'plan' ? setAsking(true) : onAnswer({ allow: false }))}>
            <Icon name="close" /> {req.kind === 'plan' ? 'Keep planning…' : 'Deny'}
          </button>
        )}
      </div>
    </>
  );
}

function Questions({ req, onAnswer }: { req: AskRequest; onAnswer: (a: AskAnswer) => void }) {
  const qs = req.questions ?? [];
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const value = (q: string) => [...(picked[q] ?? []), ...(other[q]?.trim() ? [other[q].trim()] : [])];
  const ready = qs.every((q) => value(q.question).length > 0);
  const toggle = (q: string, label: string, multi: boolean) =>
    setPicked((p) => {
      const cur = p[q] ?? [];
      return { ...p, [q]: multi ? (cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label]) : [label] };
    });
  return (
    <>
      {qs.map((q, qi) => (
        <fieldset key={qi} className="ask-q">
          <legend>
            {q.header && <span className="badge">{q.header}</span>} {q.question}
          </legend>
          {q.options.map((o) => (
            <label key={o.label} className="check ask-opt">
              <input
                type={q.multiSelect ? 'checkbox' : 'radio'}
                name={`q${qi}`}
                checked={(picked[q.question] ?? []).includes(o.label)}
                onChange={() => {
                  toggle(q.question, o.label, q.multiSelect);
                  if (!q.multiSelect) setOther((x) => ({ ...x, [q.question]: '' }));
                }}
              />
              <span>
                <strong>{o.label}</strong>
                {o.description && <span className="muted small"> - {o.description}</span>}
              </span>
            </label>
          ))}
          <input
            aria-label={`Other answer for: ${q.question}`}
            placeholder="Other…"
            value={other[q.question] ?? ''}
            onChange={(e) => {
              setOther((x) => ({ ...x, [q.question]: e.target.value }));
              if (!q.multiSelect && e.target.value) setPicked((p) => ({ ...p, [q.question]: [] }));
            }}
          />
        </fieldset>
      ))}
      <div className="row ask-actions">
        <button onClick={() => onAnswer({ allow: false })}>Skip</button>
        <button
          className="primary"
          disabled={!ready}
          onClick={() => onAnswer({ allow: true, answers: Object.fromEntries(qs.map((q) => [q.question, value(q.question).join(', ')])) })}
        >
          <Icon name="check" /> Submit
        </button>
      </div>
    </>
  );
}
