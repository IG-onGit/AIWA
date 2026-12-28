// Minimal i18n: locale catalogs live in ./locales/<lang>.json (English is the source of truth and the fallback).
// To add a language, copy en.json to e.g. de.json and translate the values; it is picked up automatically
// from the VS Code display language (navigator.language inside the webview).
import en from './locales/en.json';

const catalogs = import.meta.glob('./locales/*.json', { eager: true, import: 'default' }) as Record<string, Record<string, string>>;

function pick(): Record<string, string> {
  const lang = (typeof navigator !== 'undefined' ? navigator.language : 'en').toLowerCase();
  const exact = Object.entries(catalogs).find(([f]) => f.endsWith(`/${lang}.json`));
  const base = Object.entries(catalogs).find(([f]) => f.endsWith(`/${lang.split('-')[0]}.json`));
  return (exact ?? base)?.[1] ?? en;
}
const active = pick();

export type MessageKey = keyof typeof en;

export function t(key: MessageKey, vars: Record<string, string | number> = {}): string {
  const s = active[key] ?? en[key] ?? key;
  return s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));
}
