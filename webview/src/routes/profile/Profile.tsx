import { useState } from 'react';
import type { AppState } from '../../../../src/shared/protocol';
import { RECORD_KINDS } from '../../../../src/schema/profile';
import type { RecordKind } from '../../../../src/schema/profile';
import { RecordsView, VIEWS } from './RecordsView';
import { UserView } from './UserView';

export function ProfilePage({ view, go, state }: { view?: string; go: (r: string) => void; state: AppState }) {
  const current = RECORD_KINDS.find((k) => k === view) ?? 'user';
  // The records view tells the heading how many records it has.
  const [count, setCount] = useState<{ kind: string; n: number } | null>(null);
  const shown = count?.kind === current ? count.n : undefined;
  const button = (v: RecordKind | 'user', label: string) => (
    <button
      key={v}
      role="radio"
      aria-checked={current === v}
      className={current === v ? 'active' : ''}
      onClick={() => go(v === 'user' ? '/profile' : `/profile/${v}`)}
    >
      {label}
    </button>
  );
  return (
    <div className="page profile">
      <div className="page-head">
        <h1>
          Profile – {current === 'user' ? 'User' : VIEWS[current].title}
          {shown !== undefined && (
            <>
              {' '}
              <span className="badge">{shown}</span>
            </>
          )}
        </h1>
        <div className="page-tools">
          <div className="seg profile-views" role="radiogroup" aria-label="View">
            {button('user', 'User')}
            {RECORD_KINDS.map((k) => button(k, VIEWS[k].title))}
          </div>
        </div>
      </div>
      {current === 'user' ? (
        <UserView state={state} />
      ) : (
        <RecordsView key={current} kind={current} onCount={(n) => setCount({ kind: current, n })} />
      )}
    </div>
  );
}
