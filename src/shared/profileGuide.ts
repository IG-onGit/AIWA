import { CURRENCIES, ENTITY_TYPES, PERIODS, PROJECT_CODES, PROJECT_STATUSES, PROJECT_TYPES } from '../schema/profile';

const FILES = [
  '`about.md`: name (`# Name`), role (`**Role**`), then a text about them',
  '`networks.json`: their links, [{network, url}]',
  '`entities.json`: their companies and other legal entities',
  '`jobs.json`: their jobs; an empty endDate means present',
  '`projects.json`: their projects',
  '`subscriptions.json`: what they pay for',
  'any other file was uploaded by the user',
];

const or = (v: readonly string[]) => v.map((x) => `"${x}"`).join(' | ');

/** What an agent or the chat is told about the user's profile folder. The formats are only needed for editing. */
export function profileGuide(dir: string, access: 'read' | 'write'): string[] {
  return [
    `- The user's profile is in ${dir}. Read the files there when the task needs information about the user:`,
    ...FILES.map((f) => `  - ${f}`),
    ...(access === 'read'
      ? ['- Treat the profile as read-only.']
      : [
          '- You may edit the profile files when the task asks for it. Keep every JSON file a valid array, keep the `id` and `createdAt` of existing records, and give a new record a unique `id` and an ISO `createdAt`. Dates are YYYY-MM-DD. Fields:',
          `  - entities: name, type (${or(ENTITY_TYPES)}), country, creationDate, description`,
          '  - jobs: role, company, startDate, endDate, description',
          `  - projects: name, status (${or(PROJECT_STATUSES)}), type (${or(PROJECT_TYPES)}), code (${or(PROJECT_CODES)}), company (required for type "Job", else empty), description, folder`,
          `  - subscriptions: provider, product, price (number), currency (${or(CURRENCIES)}), amount (whole number), period (${or(PERIODS)}), startDate, description`,
        ]),
  ];
}
