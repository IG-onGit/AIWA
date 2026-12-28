import { useEffect, useState } from 'react';
import { call } from '../bridge';
import { errMsg } from '../hooks';
import { t } from '../i18n';
import type { AppState } from '../../../src/shared/protocol';
import { Icon } from './ui';

/** Path field + Browse + submit for the global data folder. Used by the setup screen and by Settings. */
export function DataFolderForm({ state, onSaved }: { state: AppState; onSaved: () => void }) {
  const current = state.dataFolder ?? '';
  const [path, setPath] = useState(current);
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  useEffect(() => setPath(current), [current]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
    } catch (e) {
      setError(errMsg(e));
    }
    setBusy(false);
  };
  const browse = () =>
    run(async () => {
      const picked = await call('data.browse', { current: path || undefined });
      if (picked) setPath(picked);
    });
  const submit = () =>
    run(async () => {
      await call('data.set', { path });
      onSaved();
    });
  const unchanged = state.dataFolderReady && path.trim() === current;

  return (
    <form
      className="form data-folder"
      onSubmit={(e) => {
        e.preventDefault();
        if (path.trim() && !unchanged && !busy) void submit();
      }}
    >
      <label htmlFor="data-folder">{t('dataFolder.label')}</label>
      <div className="row">
        <input
          id="data-folder"
          value={path}
          spellCheck={false}
          placeholder={t(state.platform === 'win32' ? 'dataFolder.placeholderWindows' : 'dataFolder.placeholder')}
          aria-describedby="data-folder-help"
          aria-invalid={!!error}
          onChange={(e) => setPath(e.target.value)}
        />
        <button type="button" disabled={busy} onClick={() => void browse()}>
          <Icon name="folder-opened" /> {t('dataFolder.browse')}
        </button>
        <button type="submit" className="primary" disabled={busy || !path.trim() || unchanged}>
          {t(state.dataFolderReady ? 'dataFolder.change' : 'dataFolder.submit')}
        </button>
      </div>
      {error && (
        <p className="err small" role="alert">
          {error}
        </p>
      )}
      <p id="data-folder-help" className="muted small">
        {t('dataFolder.help')}
      </p>
    </form>
  );
}

/** Shown instead of every page except Settings until the data folder is set and reachable. */
export function SetupPage({ state, onSaved }: { state: AppState; onSaved: () => void }) {
  const missing = !!state.dataFolder;
  return (
    <div className="center empty setup">
      <Icon name={missing ? 'warning' : 'folder-library'} size={40} />
      <h2>{t(missing ? 'setup.missingTitle' : 'setup.title')}</h2>
      <p className="muted">{missing ? t('setup.missingBody', { path: state.dataFolder! }) : t('setup.body')}</p>
      {missing && <button onClick={onSaved}>{t('setup.retry')}</button>}
      <DataFolderForm state={state} onSaved={onSaved} />
      <p className="muted small">{t('setup.sessions', { path: state.folder ?? '' })}</p>
    </div>
  );
}
