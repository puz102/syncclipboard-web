import zhCN from './zh-CN.json';
import enUS from './en-US.json';

export type Locale = 'zh-CN' | 'en-US';
export type MessageKey = keyof typeof zhCN;

export const MESSAGES: Record<Locale, Record<string, string>> = {
  'zh-CN': zhCN as Record<string, string>,
  'en-US': enUS as Record<string, string>,
};

export const LOCALES: Locale[] = ['zh-CN', 'en-US'];

export function resolveLocale(mode: string | undefined): Locale {
  if (mode === 'zh-CN' || mode === 'en-US') return mode;
  const nav = typeof navigator !== 'undefined' ? navigator.language : 'zh-CN';
  return nav.toLowerCase().startsWith('en') ? 'en-US' : 'zh-CN';
}

export function translate(
  locale: Locale,
  key: MessageKey,
  params?: Record<string, string | number>,
): string {
  const template = MESSAGES[locale]?.[key] ?? MESSAGES['zh-CN'][key] ?? String(key);
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name] ?? ''));
}
