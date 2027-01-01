import { useEffect, useReducer } from 'react';
import { call } from '../../bridge';
import { errMsg } from '../../hooks';
import type { ProfileDto } from '../../../../src/shared/protocol';

export type Fields = Pick<ProfileDto, 'name' | 'role' | 'about' | 'links'>;
type Key = keyof Fields;

const DELAY = 800;

/** The form in which the host stores a value, so that a trailing space or line does not look like someone else's change. */
const stored = (k: Key, v: unknown) =>
  JSON.stringify(typeof v !== 'string' ? v : k === 'about' ? v.replace(/\r\n/g, '\n').trim() : v.replace(/\s+/g, ' ').trim());

/**
 * Auto-save for the User view. It lives outside React, so text that is not saved yet (or could not be saved) survives
 * switching to another view or page and is still there when the view opens again.
 */
class AutoSave {
  /** Typed but not saved. */
  private dirty: Partial<Fields> = {};
  /** Saved from here, exactly as typed. */
  private saved: Partial<Fields> = {};
  /** The unfinished link in the blank row. */
  link = { network: '', url: '' };
  status: 'idle' | 'saving' | 'saved' = 'idle';
  error?: string;
  private folder?: string | null;
  private timer?: number;
  private listeners = new Set<() => void>();

  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }
  notify() {
    for (const l of this.listeners) l();
  }

  /** Unsaved text belongs to the data folder it was typed for. */
  open(folder: string | null) {
    if (this.folder === folder) return;
    window.clearTimeout(this.timer);
    this.folder = folder;
    this.dirty = {};
    this.saved = {};
    this.link = { network: '', url: '' };
    this.status = 'idle';
    this.error = undefined;
    this.notify();
  }

  value<K extends Key>(k: K, server: ProfileDto): Fields[K] {
    if (k in this.dirty) return this.dirty[k]!;
    // What was typed stays as typed, until the file says something else (changed by an agent or another window).
    if (k in this.saved && stored(k, this.saved[k]) === stored(k, server[k])) return this.saved[k]!;
    return server[k];
  }

  edit(patch: Partial<Fields>, now = false) {
    Object.assign(this.dirty, patch);
    window.clearTimeout(this.timer);
    if (now) void this.flush();
    else this.timer = window.setTimeout(() => void this.flush(), DELAY);
    this.notify();
  }

  async flush() {
    window.clearTimeout(this.timer);
    if (this.status === 'saving' || !Object.keys(this.dirty).length) return;
    const { folder } = this;
    const sent = { ...this.dirty };
    this.status = 'saving';
    this.error = undefined;
    this.notify();
    let error: string | undefined;
    try {
      await call('profile.save', sent);
    } catch (e) {
      error = errMsg(e).replace(/^Invalid request: /, '');
    }
    if (folder !== this.folder) return;
    this.status = error ? 'idle' : 'saved';
    this.error = error;
    if (!error) {
      Object.assign(this.saved, sent);
      for (const k of Object.keys(sent) as Key[]) if (this.dirty[k] === sent[k]) delete this.dirty[k];
    }
    this.notify();
    // Something was typed while saving. After an error the next change (or "Try again") retries.
    if (!error && Object.keys(this.dirty).length) void this.flush();
  }
}
export const autosave = new AutoSave();

/** Re-renders with the auto-save state, and saves at once when the view or the page goes away. */
export function useAutoSave(folder: string | null) {
  const [, render] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    autosave.open(folder);
    const off = autosave.subscribe(render);
    const flush = () => void autosave.flush();
    document.addEventListener('visibilitychange', flush);
    window.addEventListener('pagehide', flush);
    return () => {
      off();
      document.removeEventListener('visibilitychange', flush);
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [folder]);
  return autosave;
}
