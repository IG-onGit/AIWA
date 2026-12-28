export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORT_LEVELS)[number];

export const MODEL_ALIASES = ['opus', 'sonnet', 'haiku', 'fable'] as const;

/** Effort levels supported per model alias. Unknown/full ids fall back to all levels. Overridable in settings later. */
export const MODEL_EFFORTS: Record<string, readonly Effort[]> = {
  opus: ['low', 'medium', 'high', 'xhigh', 'max'],
  fable: ['low', 'medium', 'high', 'xhigh', 'max'],
  sonnet: ['low', 'medium', 'high', 'max'],
  haiku: ['low', 'medium', 'high'],
};

export function aliasOf(model: string): string | undefined {
  const m = model.toLowerCase();
  return MODEL_ALIASES.find((a) => m === a || m.includes(a));
}

export function supportedEfforts(model: string): readonly Effort[] {
  const alias = aliasOf(model);
  return (alias && MODEL_EFFORTS[alias]) || EFFORT_LEVELS;
}

/** Nearest supported level (used at run time when an agent asks for an unsupported combination). */
export function nearestEffort(model: string, effort: Effort): Effort {
  const sup = supportedEfforts(model);
  if (sup.includes(effort)) return effort;
  const idx = EFFORT_LEVELS.indexOf(effort);
  let best = sup[0];
  let bestD = Infinity;
  for (const s of sup) {
    const d = Math.abs(EFFORT_LEVELS.indexOf(s) - idx);
    if (d < bestD) {
      best = s;
      bestD = d;
    }
  }
  return best;
}

export interface ModelInfo {
  alias: string;
  id: string;
  family: string;
  version: string;
}

/**
 * Versions the aliases currently resolve to. Maintained by hand (the CLI resolves aliases to the latest model);
 * the version a run actually used is read from the CLI's init event and shown on the run card.
 */
export const KNOWN_MODELS: readonly ModelInfo[] = [
  { alias: 'fable', id: 'claude-fable-5-2', family: 'Fable', version: '5.2' },
  { alias: 'opus', id: 'claude-opus-5-6', family: 'Opus', version: '5.6' },
  { alias: 'sonnet', id: 'claude-sonnet-5-6', family: 'Sonnet', version: '5.6' },
  { alias: 'haiku', id: 'claude-haiku-5-5', family: 'Haiku', version: '5.5' },
];

/** Other Claude models that can be pinned by id (no moving alias). */
export const OTHER_MODELS: readonly Omit<ModelInfo, 'alias'>[] = [
  { id: 'claude-opus-5-5', family: 'Opus', version: '5.5' },
  { id: 'claude-sonnet-5-5', family: 'Sonnet', version: '5.5' },
  { id: 'claude-opus-4-5', family: 'Opus', version: '4.5' },
  { id: 'claude-sonnet-4-5', family: 'Sonnet', version: '4.5' },
  { id: 'claude-haiku-4-5', family: 'Haiku', version: '4.5' },
];

const ID_RE = /claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2}))?(?!\d)/i;
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

/** "sonnet" → "Sonnet 5.6"; "claude-opus-5-6" → "Opus 5.6"; unknown ids are returned unchanged. */
export function modelLabel(model: string | undefined | null): string {
  if (!model) return '';
  const m = model.trim();
  const known = KNOWN_MODELS.find((k) => k.alias === m.toLowerCase());
  if (known) return `${known.family} ${known.version}`;
  const id = ID_RE.exec(m);
  if (id) return `${cap(id[1].toLowerCase())} ${id[2]}${id[3] ? '.' + id[3] : ''}${/\[1m\]/i.test(m) ? ' (1M)' : ''}`;
  return m;
}

export interface ModelOption {
  value: string;
  label: string;
}
/** Options for model pickers: the moving alias first, then the pinned id, per model. */
export function modelOptions(): ModelOption[] {
  return [
    ...KNOWN_MODELS.flatMap((k) => [
      { value: k.alias, label: `${k.family} ${k.version} - latest (${k.alias})` },
      { value: k.id, label: `${k.family} ${k.version} - pinned (${k.id})` },
    ]),
    ...OTHER_MODELS.map((k) => ({ value: k.id, label: `${k.family} ${k.version} (${k.id})` })),
  ];
}

/** Model used for new chats and the agent generator unless the user changes it. */
export const DEFAULT_MODEL = 'claude-sonnet-5-5';
export const DEFAULT_EFFORT: Effort = 'medium';
