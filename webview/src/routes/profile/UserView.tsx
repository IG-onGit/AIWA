import { useState } from 'react';
import { call } from '../../bridge';
import { errMsg, useHost, useToast } from '../../hooks';
import { Icon, Toast } from '../../components/ui';
import { LinkSchema, PROFILE_LIMITS } from '../../../../src/schema/profile';
import type { AppState, ProfileDto } from '../../../../src/shared/protocol';
import { autosave, useAutoSave } from './autosave';

const fileSize = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;

type Show = (text: string, error?: boolean) => void;

function Photo({ version, show }: { version: string | null; show: Show }) {
  const { data } = useHost('profile.photo', undefined, [], [version]);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      show(errMsg(e), true);
    }
    setBusy(false);
  };
  return (
    <div className="photo-row">
      <div className="photo">{version && data ? <img src={data} alt="Profile" /> : <Icon name="account" size={56} />}</div>
      <div className="photo-tools">
        <div className="row">
          <button disabled={busy} onClick={() => void run(() => call('profile.setPhoto'))}>
            <Icon name="device-camera" /> {version ? 'Change image' : 'Upload image'}
          </button>
          {version && (
            <button disabled={busy} onClick={() => void run(() => call('profile.removePhoto'))}>
              <Icon name="trash" /> Remove
            </button>
          )}
        </div>
        <span className="muted small">JPG, PNG, WebP or GIF, up to {PROFILE_LIMITS.photoMB} MB</span>
      </div>
    </div>
  );
}

function Links({ profile }: { profile: ProfileDto }) {
  const [error, setError] = useState<string | undefined>();
  const links = autosave.value('links', profile);
  const { link } = autosave;
  const type = (patch: Partial<typeof link>) => {
    autosave.link = { ...link, ...patch };
    setError(undefined);
    autosave.notify();
  };
  const add = () => {
    const r = LinkSchema.safeParse(autosave.link);
    if (!r.success) {
      const i = r.error.issues[0];
      return setError(`${i.path[0] === 'url' ? 'URL' : 'Network name'}: ${i.message}`);
    }
    autosave.link = { network: '', url: '' };
    autosave.edit({ links: [...links, r.data] }, true);
  };
  if (profile.linksError)
    return (
      <p className="err" role="alert">
        {profile.linksError}
      </p>
    );
  return (
    <>
      <ul className="plain-list">
        {links.map((l, i) => (
          <li key={`${i}:${l.url}`} className="item-row">
            <span className="item-name">{l.network}</span>
            <span className="item-detail muted" title={l.url}>
              {l.url}
            </span>
            <button
              className="icon-btn"
              aria-label={`Remove ${l.network}`}
              title="Remove"
              onClick={() => autosave.edit({ links: links.filter((_, x) => x !== i) }, true)}
            >
              <Icon name="trash" />
            </button>
          </li>
        ))}
      </ul>
      {links.length >= PROFILE_LIMITS.links ? (
        <p className="muted small">{PROFILE_LIMITS.links} links is the maximum.</p>
      ) : (
        <div
          className="item-row new-link"
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            add();
          }}
          onBlur={(e) => {
            // A finished link counts even when "+" was not pressed; an unfinished one stays in the row.
            const { network, url } = autosave.link;
            if (!e.currentTarget.contains(e.relatedTarget) && network.trim() && url.trim()) add();
          }}
        >
          <input
            aria-label="Network name"
            placeholder="Network"
            maxLength={PROFILE_LIMITS.network}
            value={link.network}
            onChange={(e) => type({ network: e.target.value })}
          />
          <input
            aria-label="URL"
            placeholder="https://"
            spellCheck={false}
            maxLength={PROFILE_LIMITS.url}
            value={link.url}
            aria-invalid={!!error}
            onChange={(e) => type({ url: e.target.value })}
          />
          <button className="icon-btn" aria-label="Add link" title="Add link" onClick={add}>
            <Icon name="add" />
          </button>
        </div>
      )}
      {error && (
        <p className="err small" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

function Files({ profile, show }: { profile: ProfileDto; show: Show }) {
  const [busy, setBusy] = useState(false);
  const upload = async () => {
    setBusy(true);
    try {
      const { skipped } = await call('profile.addFiles');
      if (skipped.length) show(`Not uploaded: ${skipped.map((s) => `${s.name} (${s.reason})`).join(', ')}`, true);
    } catch (e) {
      show(errMsg(e), true);
    }
    setBusy(false);
  };
  return (
    <>
      <ul className="plain-list">
        {profile.files.map((f) => (
          <li key={f.name} className="item-row">
            <Icon name="file" />
            <span className="item-file" title={f.name}>
              {f.name}
            </span>
            <span className="muted small">{fileSize(f.size)}</span>
            <button
              className="icon-btn"
              aria-label={`Delete ${f.name}`}
              title="Delete"
              onClick={() => void call('profile.deleteFile', { name: f.name }).catch((e) => show(errMsg(e), true))}
            >
              <Icon name="trash" />
            </button>
          </li>
        ))}
      </ul>
      <button className="upload-row" disabled={busy} onClick={() => void upload()}>
        <Icon name={busy ? 'loading' : 'cloud-upload'} spin={busy} /> Upload files
        <span className="muted small">up to {PROFILE_LIMITS.fileMB} MB each</span>
      </button>
    </>
  );
}

export function UserView({ state }: { state: AppState }) {
  const save = useAutoSave(state.dataFolder);
  const { data, error } = useHost('profile.get', undefined, ['profile'], [state.dataFolder]);
  const [tab, setTab] = useState<'links' | 'files'>('links');
  const toast = useToast();
  if (!data) return <p className={error ? 'err' : 'muted'}>{error ?? 'Loading…'}</p>;

  const text = (k: 'name' | 'role' | 'about') => ({
    value: save.value(k, data),
    maxLength: PROFILE_LIMITS[k],
    onChange: (e: { target: { value: string } }) => save.edit({ [k]: e.target.value }),
    onBlur: () => void save.flush(),
  });
  const tabs = [
    ['links', 'Social Networks', save.value('links', data).length],
    ['files', 'Files', data.files.length],
  ] as const;

  return (
    <div className="profile-cols">
      <section className="form" aria-label="About you">
        <Photo version={data.photo} show={toast.show} />
        <label>
          Full name
          <input {...text('name')} />
        </label>
        <label>
          Role
          <input {...text('role')} />
        </label>
        <label>
          About
          <textarea className="about" aria-describedby="about-hint" {...text('about')} />
        </label>
        <div className="row between">
          <span id="about-hint" className="muted small">
            Markdown is fine
          </span>
          <span className="small" role="status">
            {save.error ? (
              <span className="err">Not saved: {save.error}</span>
            ) : (
              <span className="muted">
                {save.status === 'saving' ? 'Saving…' : save.status === 'saved' ? 'Saved' : 'Saves automatically'}
              </span>
            )}
          </span>
          {save.error && <button onClick={() => void save.flush()}>Try again</button>}
        </div>
      </section>
      <section>
        <div className="subtabs" role="tablist" aria-label="Links and files">
          {tabs.map(([id, label, count]) => (
            <button
              key={id}
              id={`tab-${id}`}
              role="tab"
              aria-selected={tab === id}
              aria-controls="profile-panel"
              className={tab === id ? 'tab active' : 'tab'}
              onClick={() => setTab(id)}
            >
              {label} <span className="badge">{count}</span>
            </button>
          ))}
        </div>
        <div id="profile-panel" className="subpanel" role="tabpanel" aria-labelledby={`tab-${tab}`}>
          {tab === 'links' ? <Links profile={data} /> : <Files profile={data} show={toast.show} />}
        </div>
      </section>
      <Toast msg={toast.msg} />
    </div>
  );
}
