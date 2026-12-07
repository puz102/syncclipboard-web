import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  clearSession,
  loadSession,
  loadSettings,
  memoryStore,
  saveSession,
  saveSettings,
} from '../../src/core/storage';

describe('session storage', () => {
  it('round-trips a session', () => {
    const store = memoryStore();
    saveSession({ baseUrl: 'https://clip.test', mode: 'direct', user: 'u', pass: 'p', remember: true }, store);
    expect(loadSession(store)).toEqual({
      baseUrl: 'https://clip.test',
      mode: 'direct',
      user: 'u',
      pass: 'p',
      remember: true,
    });
  });

  it('returns null for missing or corrupt data', () => {
    const store = memoryStore();
    expect(loadSession(store)).toBeNull();
    store.setItem('scw.session.v1', '{not json');
    expect(loadSession(store)).toBeNull();
  });

  it('clears the session', () => {
    const store = memoryStore();
    saveSession({ baseUrl: 'https://clip.test', mode: 'session', user: 'u', pass: '', remember: true }, store);
    clearSession(store);
    expect(loadSession(store)).toBeNull();
  });

  it('normalizes an unknown mode to direct', () => {
    const store = memoryStore();
    store.setItem('scw.session.v1', JSON.stringify({ baseUrl: 'https://x', mode: 'weird' }));
    expect(loadSession(store)?.mode).toBe('direct');
  });
});

describe('settings storage', () => {
  it('falls back to defaults', () => {
    expect(loadSettings(memoryStore())).toEqual(DEFAULT_SETTINGS);
  });

  it('merges partial settings over defaults', () => {
    const store = memoryStore();
    saveSettings({ ...DEFAULT_SETTINGS, theme: 'light', pollIntervalMs: 8000 }, store);
    const loaded = loadSettings(store);
    expect(loaded.theme).toBe('light');
    expect(loaded.pollIntervalMs).toBe(8000);
    expect(loaded.showImages).toBe(DEFAULT_SETTINGS.showImages);
  });
});
