import { z } from 'zod';

/* The profile: who the user is, and lists of records about their work. Shared by the host and the webview. */

export const PROFILE_LIMITS = {
  name: 120,
  role: 120,
  about: 20_000,
  network: 60,
  url: 500,
  links: 30,
  text: 120,
  country: 80,
  description: 4000,
  projectDescription: 20_000,
  folder: 500,
  photoMB: 5,
  fileMB: 25,
} as const;

export const PHOTO_TYPES = ['jpg', 'png', 'webp', 'gif'] as const;
export type PhotoType = (typeof PHOTO_TYPES)[number];

export const ENTITY_TYPES = ['LLC', 'IE', 'Corporation', 'Partnership', 'Other'] as const;
export const PROJECT_STATUSES = ['Deployed', 'Suspended', 'Building', 'Announced'] as const;
export const PROJECT_TYPES = ['Job', 'Private', 'OpenSource'] as const;
export const PROJECT_CODES = ['Manual', 'AI', 'Manual + AI'] as const;
export const CURRENCIES = ['GEL', 'USD', 'EUR'] as const;
export const PERIODS = ['Daily', 'Weekly', 'Monthly', 'Quarterly', 'Yearly'] as const;

/* ───────── field types ───────── */

const required = (max: number) => z.string().trim().min(1, 'Required').max(max, `At most ${max} characters`);
const optional = (max: number) =>
  z
    .string()
    .nullish()
    .transform((v) => v ?? '')
    .pipe(z.string().trim().max(max, `At most ${max} characters`));

/** A day that exists, written YYYY-MM-DD. */
export function isDay(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  // Day 0 of the next month is the last day of this one.
  return y > 0 && mo >= 1 && mo <= 12 && d >= 1 && d <= new Date(Date.UTC(2000 + (y % 400), mo, 0)).getUTCDate();
}
const day = z.string().refine(isDay, 'Enter a valid date');
const optionalDay = z
  .string()
  .nullish()
  .transform((v) => v ?? '')
  .refine((v) => v === '' || isDay(v), 'Enter a valid date');

/* ───────── user view ───────── */

export const LinkSchema = z.object({
  network: required(PROFILE_LIMITS.network),
  url: z
    .string()
    .trim()
    .max(PROFILE_LIMITS.url, `At most ${PROFILE_LIMITS.url} characters`)
    .refine((u) => {
      try {
        return /^https?:\/\//i.test(u) && !!new URL(u).hostname;
      } catch {
        return false;
      }
    }, 'Must start with http:// or https://'),
});
export type ProfileLink = z.infer<typeof LinkSchema>;

const oneLine = (max: number) =>
  z
    .string()
    .transform((s) => s.replace(/\s+/g, ' ').trim())
    .pipe(z.string().max(max, `At most ${max} characters`));

/** What the page sends: only the fields that changed. */
export const ProfilePatchSchema = z
  .object({
    name: oneLine(PROFILE_LIMITS.name),
    role: oneLine(PROFILE_LIMITS.role),
    about: z.string().max(PROFILE_LIMITS.about, `At most ${PROFILE_LIMITS.about} characters`),
    links: z.array(LinkSchema).max(PROFILE_LIMITS.links, `At most ${PROFILE_LIMITS.links} links`),
  })
  .partial()
  .strict();
export type ProfilePatch = z.infer<typeof ProfilePatchSchema>;

export interface About {
  name: string;
  role: string;
  about: string;
}

/** about.md: `# Name`, then `**Role**`, then the About text. Each part is optional, so a file written by hand is fine too. */
export function parseAbout(text: string): About {
  let rest = text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .trim();
  const take = (re: RegExp) => {
    const m = re.exec(rest);
    if (m) rest = rest.slice(m[0].length).trimStart();
    return m?.[1]?.trim() ?? '';
  };
  const name = take(/^#(?:[ \t]+([^\n]*))?(?:\n|$)/);
  const role = take(/^\*\*([^\n]*)\*\*[ \t]*(?:\n|$)/);
  return { name, role, about: rest };
}

export function serializeAbout(a: About): string {
  const about = a.about.replace(/\r\n/g, '\n').trim();
  const build = (name: string, role: string) => {
    const text = [name, role, about].filter(Boolean).join('\n\n');
    return text ? text + '\n' : '';
  };
  const plain = build(a.name && `# ${a.name}`, a.role && `**${a.role}**`);
  const back = parseAbout(plain);
  // With an empty name or role, an About that starts with a heading or a bold line would be read as one: mark the gap.
  return back.name === a.name && back.role === a.role && back.about === about ? plain : build(`# ${a.name}`.trim(), `**${a.role}**`);
}

/* ───────── records ───────── */

export const EntitySchema = z.object({
  name: required(PROFILE_LIMITS.text),
  type: z.enum(ENTITY_TYPES),
  country: required(PROFILE_LIMITS.country),
  creationDate: day,
  description: optional(PROFILE_LIMITS.description),
});

export const JobSchema = z
  .object({
    role: required(PROFILE_LIMITS.text),
    company: required(PROFILE_LIMITS.text),
    startDate: day,
    /** Empty = "Present". */
    endDate: optionalDay,
    description: optional(PROFILE_LIMITS.description),
  })
  .superRefine((j, c) => {
    if (j.endDate && j.endDate < j.startDate)
      c.addIssue({ code: 'custom', path: ['endDate'], message: 'Cannot be earlier than the start date' });
  });

/** Matches a stored value whatever its upper/lower case; `aliases` maps old names (lower case) to current ones. */
const oneOf = <T extends readonly [string, ...string[]]>(values: T, aliases: Record<string, T[number]> = {}) =>
  z.preprocess((v) => {
    if (typeof v !== 'string') return v;
    const s = v.trim().toLowerCase();
    return aliases[s] ?? values.find((x) => x.toLowerCase() === s) ?? v;
  }, z.enum(values));

export const ProjectSchema = z
  .object({
    name: required(PROFILE_LIMITS.text),
    status: oneOf(PROJECT_STATUSES, { online: 'Deployed' }),
    type: oneOf(PROJECT_TYPES),
    code: oneOf(PROJECT_CODES),
    /** Only for type "Job". */
    company: optional(PROFILE_LIMITS.text),
    description: optional(PROFILE_LIMITS.projectDescription),
    folder: optional(PROFILE_LIMITS.folder),
  })
  .superRefine((p, c) => {
    if (p.type === 'Job' && !p.company) c.addIssue({ code: 'custom', path: ['company'], message: 'Required' });
  })
  .transform((p) => (p.type === 'Job' ? p : { ...p, company: '' }));

export const SubscriptionSchema = z.object({
  provider: required(PROFILE_LIMITS.text),
  product: required(PROFILE_LIMITS.text),
  price: z
    .number({ invalid_type_error: 'Enter a number', required_error: 'Required' })
    .finite('Enter a number')
    .min(0, 'Must be 0 or more')
    .max(1e12, 'Too large')
    .transform((n) => Number(n.toFixed(2))),
  currency: z.enum(CURRENCIES),
  amount: z
    .number({ invalid_type_error: 'Enter a whole number', required_error: 'Required' })
    .int('Enter a whole number')
    .min(1, 'Must be 1 or more')
    .max(1e9, 'Too large')
    .default(1),
  period: z.enum(PERIODS),
  startDate: day,
  description: optional(PROFILE_LIMITS.description),
});

export const RECORD_KINDS = ['entities', 'jobs', 'projects', 'subscriptions'] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];
export const RecordSchemas = { entities: EntitySchema, jobs: JobSchema, projects: ProjectSchema, subscriptions: SubscriptionSchema };

export type RecordData<K extends RecordKind = RecordKind> = z.output<(typeof RecordSchemas)[K]>;
export type ProfileRecord<K extends RecordKind = RecordKind> = RecordData<K> & { id: string; createdAt: string };

/** One stored item → a record, or undefined when a required part is missing or wrong. */
export function parseRecord<K extends RecordKind>(kind: K, raw: unknown): ProfileRecord<K> | undefined {
  const meta = z.object({ id: z.string().min(1).max(200), createdAt: z.string().catch('') }).safeParse(raw);
  const data = RecordSchemas[kind].safeParse(raw);
  return meta.success && data.success ? ({ ...data.data, ...meta.data } as ProfileRecord<K>) : undefined;
}

/** Newest first: by the kind's own date, then by when the record was added (`list` is in file order, oldest first). */
export function sortRecords<K extends RecordKind>(kind: K, list: ProfileRecord<K>[]): ProfileRecord<K>[] {
  const own = (r: object) => {
    const x = r as { creationDate?: string; startDate?: string };
    return kind === 'entities' ? x.creationDate! : kind === 'jobs' ? x.startDate! : '';
  };
  const cmp = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0);
  return list
    .map((r, i) => ({ r, i }))
    .sort((a, b) => cmp(own(a.r), own(b.r)) || cmp(a.r.createdAt, b.r.createdAt) || b.i - a.i)
    .map((x) => x.r);
}

/* ───────── showing dates (built from their parts, so a time zone cannot move them to another day) ───────── */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const formatDay = (s: string) => (isDay(s) ? `${Number(s.slice(8))} ${MONTHS[Number(s.slice(5, 7)) - 1]} ${s.slice(0, 4)}` : s);
export const formatMonth = (s: string) => (isDay(s) ? `${MONTHS[Number(s.slice(5, 7)) - 1]} ${s.slice(0, 4)}` : s);
