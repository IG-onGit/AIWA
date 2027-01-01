import { useEffect, useRef, useState } from 'react';
import { call } from '../../bridge';
import { errMsg, useHost } from '../../hooks';
import { Icon } from '../../components/ui';
import { RecordSchemas } from '../../../../src/schema/profile';
import type { ProfileRecord, RecordKind } from '../../../../src/schema/profile';
import { VIEWS } from './RecordsView';
import type { Field, Values } from './RecordsView';

/** Add and Edit form of a record. Closes with ×, Escape or a click outside. */
export function RecordDialog({ kind, record, onClose }: { kind: RecordKind; record?: ProfileRecord; onClose: () => void }) {
  const view = VIEWS[kind];
  const dialog = useRef<HTMLDialogElement>(null);
  const [values, setValues] = useState<Values>(() =>
    Object.fromEntries(
      view.fields.map((f) => [
        f.key,
        record ? String((record as Record<string, unknown>)[f.key] ?? '') : (f.initial ?? f.options?.[0] ?? ''),
      ]),
    ),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const pressedOutside = useRef(false);
  const close = () => dialog.current?.close();

  useEffect(() => {
    const d = dialog.current!;
    if (!d.open) d.showModal();
    d.querySelector<HTMLElement>('.field input, .field select')?.focus();
  }, []);

  const set = (key: string, v: string) => {
    setValues((o) => ({ ...o, [key]: v }));
    setErrors(({ [key]: _, form: _form, ...rest }) => rest);
  };
  const submit = async () => {
    const data = Object.fromEntries(
      view.fields.map((f) => {
        const v = values[f.key];
        return [f.key, f.type !== 'number' ? v : v.trim() === '' ? undefined : Number(v)];
      }),
    );
    const r = RecordSchemas[kind].safeParse(data);
    if (!r.success) {
      const next: Record<string, string> = { ...view.check?.(values) };
      for (const i of r.error.issues) next[String(i.path[0])] ??= i.message;
      setErrors(next);
      const first = view.fields.find((f) => next[f.key]);
      dialog.current?.querySelector<HTMLElement>(`#f-${first?.key}`)?.focus();
      return;
    }
    setBusy(true);
    try {
      await call('profile.saveRecord', { kind, id: record?.id ?? null, data: r.data });
      close();
    } catch (e) {
      setErrors({ form: errMsg(e) });
      setBusy(false);
    }
  };

  return (
    <dialog
      ref={dialog}
      className="record-dialog"
      aria-labelledby="record-title"
      onClose={onClose}
      onMouseDown={(e) => (pressedOutside.current = e.target === dialog.current)}
      onClick={(e) => {
        // Only a click that also began outside: selecting text and letting go outside must not close the form.
        if (e.target === dialog.current && pressedOutside.current) close();
      }}
    >
      <form
        className="form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void submit();
        }}
      >
        <div className="row between">
          <h2 id="record-title">{record ? `Edit ${view.one}` : `Add ${view.one}`}</h2>
          <button type="button" className="icon-btn" aria-label="Close" title="Close" onClick={close}>
            <Icon name="close" />
          </button>
        </div>
        <div className="fields">
          {view.fields
            .filter((f) => f.show?.(values) ?? true)
            .map((f) => (
              <div key={f.key} className={f.half ? 'field half' : 'field'}>
                <label htmlFor={`f-${f.key}`}>
                  <span>
                    {f.label}
                    {f.required && (
                      <span className="muted" aria-hidden="true">
                        {' '}
                        *
                      </span>
                    )}
                  </span>
                </label>
                <Control
                  field={f}
                  value={values[f.key]}
                  error={errors[f.key]}
                  set={(v) => set(f.key, v)}
                  fail={(m) => setErrors({ form: m })}
                />
                {errors[f.key] && (
                  <span id={`e-${f.key}`} className="err small">
                    {errors[f.key]}
                  </span>
                )}
                {f.hint && <span className="muted small">{f.hint}</span>}
              </div>
            ))}
        </div>
        {errors.form && (
          <p className="err small" role="alert">
            {errors.form}
          </p>
        )}
        <div className="row dialog-actions">
          <button type="submit" className="primary" disabled={busy}>
            {record ? 'Save Changes' : `Add ${view.one}`}
          </button>
        </div>
      </form>
    </dialog>
  );
}

interface ControlProps {
  field: Field;
  value: string;
  error?: string;
  set: (v: string) => void;
  fail: (message: string) => void;
}
function Control({ field: f, value, error, set, fail }: ControlProps) {
  const common = {
    id: `f-${f.key}`,
    value,
    'aria-required': f.required,
    'aria-invalid': !!error,
    'aria-describedby': error ? `e-${f.key}` : undefined,
    onChange: (e: { target: { value: string } }) => set(e.target.value),
  };
  switch (f.type) {
    case 'textarea':
      return <textarea rows={5} maxLength={f.max} {...common} />;
    case 'select':
      return (
        <select {...common}>
          {f.options!.map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
      );
    case 'company':
      return <CompanySelect common={common} value={value} />;
    case 'folder':
      return (
        <div className="row folder-field">
          <input spellCheck={false} maxLength={f.max} {...common} />
          {value && (
            <button type="button" className="icon-btn" aria-label="Clear folder" title="Clear" onClick={() => set('')}>
              <Icon name="close" />
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              void call('profile.browseFolder', { current: value || undefined }).then(
                (p) => p && set(p),
                (e) => fail(errMsg(e)),
              )
            }
          >
            <Icon name="folder-opened" /> Browse
          </button>
        </div>
      );
    case 'number':
      return <input type="number" min={f.min} step={f.step} {...common} />;
    default:
      return <input type={f.type} maxLength={f.max} max={f.type === 'date' ? '9999-12-31' : undefined} {...common} />;
  }
}

/** The companies of the Jobs view, plus the record's own one when its job is gone. */
function CompanySelect({ common, value }: { common: object; value: string }) {
  const { data, error } = useHost('profile.records', { kind: 'jobs' }, ['profile']);
  const companies = [...new Set((data?.records ?? []).map((r) => (r as ProfileRecord<'jobs'>).company))].sort((a, b) => a.localeCompare(b));
  if (value && !companies.includes(value)) companies.unshift(value);
  return (
    <>
      <select {...common}>
        <option value="">Choose a company</option>
        {companies.map((c) => (
          <option key={c}>{c}</option>
        ))}
      </select>
      {error ? (
        <span className="err small">{error}</span>
      ) : (
        data && !companies.length && <span className="muted small">Add a job in the Jobs view first.</span>
      )}
    </>
  );
}
