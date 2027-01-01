import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { call } from '../../bridge';
import { errMsg, useHost, useToast } from '../../hooks';
import { Icon, Menu, Toast } from '../../components/ui';
import {
  CURRENCIES,
  ENTITY_TYPES,
  PERIODS,
  PROFILE_LIMITS as L,
  PROJECT_CODES,
  PROJECT_STATUSES,
  PROJECT_TYPES,
  formatDay,
  formatMonth,
} from '../../../../src/schema/profile';
import type { ProfileRecord, RecordKind } from '../../../../src/schema/profile';
import { RecordDialog } from './RecordDialog';

/** Form values are text until they are checked. */
export type Values = Record<string, string>;
export interface Field {
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'select' | 'date' | 'number' | 'company' | 'folder';
  required?: boolean;
  max?: number;
  min?: number;
  step?: string;
  options?: readonly string[];
  initial?: string;
  hint?: string;
  /** Takes half of the row. */
  half?: boolean;
  show?: (v: Values) => boolean;
}
interface Column<K extends RecordKind> {
  label: string;
  cell: (r: ProfileRecord<K>) => ReactNode;
  muted?: boolean;
}
interface View<K extends RecordKind> {
  title: string;
  /** One record, as in "Add Job". */
  one: string;
  icon: string;
  fields: Field[];
  /** The first column: the main text, with the description (and `extra`, if any) under it. */
  nameLabel: string;
  name: (r: ProfileRecord<K>) => string;
  extra?: (r: ProfileRecord<K>) => string | undefined;
  /** The other columns. */
  columns: Column<K>[];
  /** Rules that involve two fields; the schema checks them too, but only once every single field is right. */
  check?: (v: Values) => Record<string, string>;
}

const description = (max: number): Field => ({ key: 'description', label: 'Description', type: 'textarea', max });

/** Everything that differs between the four lists. */
export const VIEWS: { [K in RecordKind]: View<K> } = {
  entities: {
    title: 'Entities',
    one: 'Entity',
    icon: 'organization',
    fields: [
      { key: 'name', label: 'Name', type: 'text', required: true, max: L.text },
      { key: 'type', label: 'Type', type: 'select', options: ENTITY_TYPES, half: true },
      { key: 'country', label: 'Country', type: 'text', required: true, max: L.country, half: true },
      { key: 'creationDate', label: 'Creation date', type: 'date', required: true, half: true },
      description(L.description),
    ],
    nameLabel: 'Name',
    name: (r) => r.name,
    columns: [
      { label: 'Type', cell: (r) => r.type },
      { label: 'Country', cell: (r) => r.country },
      { label: 'Created', cell: (r) => formatDay(r.creationDate), muted: true },
    ],
  },
  jobs: {
    title: 'Jobs',
    one: 'Job',
    icon: 'briefcase',
    fields: [
      { key: 'role', label: 'Role', type: 'text', required: true, max: L.text },
      { key: 'company', label: 'Company', type: 'text', required: true, max: L.text },
      { key: 'startDate', label: 'Start date', type: 'date', required: true, half: true },
      { key: 'endDate', label: 'End date', type: 'date', hint: 'Empty means "Present"', half: true },
      description(L.description),
    ],
    nameLabel: 'Role',
    name: (r) => r.role,
    columns: [
      { label: 'Company', cell: (r) => r.company },
      { label: 'Started', cell: (r) => formatMonth(r.startDate), muted: true },
      { label: 'Ended', cell: (r) => (r.endDate ? formatMonth(r.endDate) : 'Present'), muted: true },
    ],
    check: (v): Record<string, string> =>
      v.startDate && v.endDate && v.endDate < v.startDate ? { endDate: 'Cannot be earlier than the start date' } : {},
  },
  projects: {
    title: 'Projects',
    one: 'Project',
    icon: 'project',
    fields: [
      { key: 'name', label: 'Project name', type: 'text', required: true, max: L.text },
      { key: 'status', label: 'Status', type: 'select', options: PROJECT_STATUSES, half: true },
      { key: 'type', label: 'Type', type: 'select', options: PROJECT_TYPES, half: true },
      { key: 'code', label: 'Code', type: 'select', options: PROJECT_CODES, half: true },
      { key: 'company', label: 'Company', type: 'company', required: true, half: true, show: (v) => v.type === 'Job' },
      description(L.projectDescription),
      { key: 'folder', label: 'Project folder', type: 'folder', max: L.folder },
    ],
    nameLabel: 'Name',
    name: (r) => r.name,
    extra: (r) => r.folder || undefined,
    columns: [
      { label: 'Status', cell: (r) => <span className={`badge ps-${r.status.toLowerCase()}`}>{r.status}</span> },
      { label: 'Type', cell: (r) => r.type },
      { label: 'Code', cell: (r) => r.code },
      { label: 'Company', cell: (r) => r.company },
    ],
    check: (v): Record<string, string> => (v.type === 'Job' && !v.company ? { company: 'Required' } : {}),
  },
  subscriptions: {
    title: 'Subscriptions',
    one: 'Subscription',
    icon: 'credit-card',
    fields: [
      { key: 'provider', label: 'Provider', type: 'text', required: true, max: L.text, half: true },
      { key: 'product', label: 'Product', type: 'text', required: true, max: L.text, half: true },
      { key: 'price', label: 'Price', type: 'number', required: true, min: 0, step: '0.01', half: true },
      { key: 'currency', label: 'Currency', type: 'select', options: CURRENCIES, half: true },
      { key: 'amount', label: 'Amount', type: 'number', min: 1, step: '1', initial: '1', half: true },
      { key: 'period', label: 'Period', type: 'select', options: PERIODS, initial: 'Monthly', half: true },
      { key: 'startDate', label: 'Start date', type: 'date', required: true, half: true },
      description(L.description),
    ],
    nameLabel: 'Product',
    name: (r) => r.product,
    columns: [
      { label: 'Provider', cell: (r) => r.provider },
      { label: 'Price', cell: (r) => `${r.price.toFixed(2)} ${r.currency}` },
      { label: 'Period', cell: (r) => (r.amount > 1 ? `${r.period} ×${r.amount}` : r.period) },
      { label: 'Since', cell: (r) => formatDay(r.startDate), muted: true },
    ],
  },
};

/** Every list is a table like the Agents page: the main text with its description under it, then plain columns. */
function RecordTable({
  kind,
  records,
  onEdit,
  onDelete,
}: {
  kind: RecordKind;
  records: ProfileRecord[];
  onEdit: (r: ProfileRecord) => void;
  onDelete: (r: ProfileRecord) => void;
}) {
  const view = VIEWS[kind] as unknown as View<RecordKind>;
  return (
    <table className="grid">
      <thead>
        <tr>
          <th>{view.nameLabel}</th>
          {view.columns.map((c) => (
            <th key={c.label}>{c.label}</th>
          ))}
          <th />
        </tr>
      </thead>
      <tbody>
        {records.map((r) => {
          const extra = view.extra?.(r);
          return (
            <tr
              key={r.id}
              tabIndex={0}
              onClick={() => onEdit(r)}
              onKeyDown={(e) => e.target === e.currentTarget && e.key === 'Enter' && onEdit(r)}
            >
              <td>
                <strong>{view.name(r)}</strong>
                {extra && (
                  <div className="muted small rec-path">
                    <Icon name="folder" /> {extra}
                  </div>
                )}
                {r.description && (
                  <div className="muted small clamp" title={r.description}>
                    {r.description}
                  </div>
                )}
              </td>
              {view.columns.map((c) => (
                <td key={c.label} className={c.muted ? 'muted' : undefined}>
                  {c.cell(r)}
                </td>
              ))}
              <td onClick={(e) => e.stopPropagation()}>
                <Menu
                  items={[
                    { label: 'Edit', onClick: () => onEdit(r) },
                    { label: 'Delete', danger: true, onClick: () => onDelete(r) },
                  ]}
                />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function RecordsView({ kind, onCount }: { kind: RecordKind; onCount?: (n: number) => void }) {
  const view = VIEWS[kind];
  const { data, error } = useHost('profile.records', { kind }, ['profile', 'settings']);
  const [form, setForm] = useState<{ record?: ProfileRecord } | null>(null);
  const toast = useToast();
  const records = data?.records ?? [];
  const total = data ? records.length : undefined;
  useEffect(() => {
    if (total !== undefined) onCount?.(total);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [total]);
  return (
    <section className="records">
      <div className="row">
        <div className="spacer" />
        <button
          className="primary add-btn"
          aria-label={`Add ${view.one}`}
          title={`Add ${view.one}`}
          disabled={!!error}
          onClick={() => setForm({})}
        >
          <Icon name="add" />
        </button>
      </div>
      {error ? (
        <p className="err" role="alert">
          {error}
        </p>
      ) : !data ? (
        <p className="muted">Loading…</p>
      ) : (
        <>
          {data.invalid > 0 && (
            <div className="banner">
              <Icon name="warning" /> {data.invalid === 1 ? '1 item' : `${data.invalid} items`} in profile/{kind}.json cannot be shown
              because something in {data.invalid === 1 ? 'it' : 'them'} is missing or wrong. Nothing was removed from the file.
            </div>
          )}
          {records.length ? (
            <RecordTable
              kind={kind}
              records={records}
              onEdit={(r) => setForm({ record: r })}
              onDelete={(r) => void call('profile.deleteRecord', { kind, id: r.id }).catch((e) => toast.show(errMsg(e), true))}
            />
          ) : (
            <div className="center empty">
              <Icon name={view.icon} size={36} />
              <h3>No {view.title.toLowerCase()} yet</h3>
              <p className="muted">
                Use <strong>+</strong> to add your first one.
              </p>
            </div>
          )}
        </>
      )}
      {form && <RecordDialog kind={kind} record={form.record} onClose={() => setForm(null)} />}
      <Toast msg={toast.msg} />
    </section>
  );
}
