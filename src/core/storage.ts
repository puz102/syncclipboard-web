import type { SessionMode } from './types';

const SESSION_KEY = 'scw.session.v1';
const SETTINGS_KEY = 'scw.settings.v1';

export interface PersistedSession {
  baseUrl: string;
  mode: SessionMode;
  user: string;
  pass: string;
  remember: boolean;
}

export type ThemeMode = 'dark' | 'light' | 'system';
export type LocaleMode = 'zh-CN' | 'en-US' | 'auto';

export interface Settings {
  theme: ThemeMode;
  locale: LocaleMode;
  pollIntervalMs: number;
  showImages: boolean;
  confirmDelete: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  locale: 'auto',
  pollIntervalMs: 3000,
  showImages: true,
  confirmDelete: true,
};

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function browserStore(): KeyValueStore | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const probe = '__scw_probe__';
    localStorage.setItem(probe, '1');
    localStorage.removeItem(probe);
    return localStorage;
  } catch {
    return null;
  }
}

export function sessionStore(): KeyValueStore | null {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const probe = '__scw_probe__';
    sessionStorage.setItem(probe, '1');
    sessionStorage.removeItem(probe);
    return sessionStorage;
  } catch {
    return null;
  }
}

export function loadSession(store: KeyValueStore | null = browserStore()): PersistedSession | null {
  if (!store) return null;
  const raw = store.getItem(SESSION_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedSession>;
    if (!parsed.baseUrl) return null;
    return {
      baseUrl: parsed.baseUrl,
      mode: parsed.mode === 'session' ? 'session' : 'direct',
      user: parsed.user ?? '',
      pass: parsed.pass ?? '',
      remember: parsed.remember ?? true,
    };
  } catch {
    return null;
  }
}

export function saveSession(session: PersistedSession, store: KeyValueStore | null = browserStore()): void {
  if (!store) return;
  store.setItem(SESSION_KEY, JSON.stringify(session));
}

export function clearSession(store: KeyValueStore | null = browserStore()): void {
  store?.removeItem(SESSION_KEY);
}

export function loadSettings(store: KeyValueStore | null = browserStore()): Settings {
  if (!store) return { ...DEFAULT_SETTINGS };
  const raw = store.getItem(SETTINGS_KEY);
  if (!raw) return { ...DEFAULT_SETTINGS };
  try {
    return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<Settings>) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: Settings, store: KeyValueStore | null = browserStore()): void {
  if (!store) return;
  store.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

export function memoryStore(): KeyValueStore {
  const map = new Map<string, string>();
  return {
    getItem: (key) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}
