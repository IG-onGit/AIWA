import { useCallback, useEffect, useRef, useState } from 'react';
import { call, onEvent } from './bridge';
import type { Api, HostEvent, Method } from '../../src/shared/protocol';

/** Load data from the host and reload when matching change events arrive. */
export function useHost<M extends Method>(method: M, params: Api[M]['params'], scopes: string[] = [], deps: unknown[] = []) {
  const [data, setData] = useState<Api[M]['result'] | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  const load = useCallback(() => {
    const n = ++seq.current;
    (call as any)(method, params).then(
      (r: any) => {
        if (n === seq.current) {
          setData(r);
          setError(undefined);
          setLoading(false);
        }
      },
      (e: Error) => {
        if (n === seq.current) {
          setError(e.message);
          setLoading(false);
        }
      },
    );
  }, [method, JSON.stringify(params), ...deps]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    load();
  }, [load]);
  useEffect(
    () =>
      onEvent((e: HostEvent) => {
        if (e.name === 'changed' && scopes.includes(e.data.scope)) load();
      }),
    [load, scopes.join(',')],
  );
  return { data, error, loading, reload: load, setData };
}

export function useEvent(fn: (e: HostEvent) => void) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => onEvent((e) => ref.current(e)), []);
}

export function useToast() {
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const timer = useRef<number>();
  const show = useCallback((text: string, error = false) => {
    setMsg({ text, error });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setMsg(null), error ? 7000 : 2500);
  }, []);
  return { msg, show };
}

export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
