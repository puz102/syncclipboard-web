import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_RUNTIME_CONFIG,
  appBaseUrl,
  normalizeRuntimeConfig,
} from '../../src/core/runtimeConfig';

describe('normalizeRuntimeConfig', () => {
  it('falls back to defaults for junk input', () => {
    expect(normalizeRuntimeConfig(undefined)).toEqual(DEFAULT_RUNTIME_CONFIG);
    expect(normalizeRuntimeConfig('nope')).toEqual(DEFAULT_RUNTIME_CONFIG);
    expect(normalizeRuntimeConfig({ mode: 'weird', locale: 'fr' })).toEqual(DEFAULT_RUNTIME_CONFIG);
  });

  it('trims a trailing slash from upstream and locks the field', () => {
    const config = normalizeRuntimeConfig({ upstream: 'https://clip.example.org/', mode: 'session' });
    expect(config.upstream).toBe('https://clip.example.org');
    expect(config.mode).toBe('session');
    expect(config.lockUpstream).toBe(true);
  });

  it('keeps lockUpstream false when no upstream is pinned', () => {
    expect(normalizeRuntimeConfig({ mode: 'direct' }).lockUpstream).toBe(false);
  });

  it('treats a blank upstream as "same origin"', () => {
    expect(normalizeRuntimeConfig({ upstream: '   ' }).upstream).toBeNull();
  });

  it('accepts only the supported locales', () => {
    expect(normalizeRuntimeConfig({ locale: 'en-US' }).locale).toBe('en-US');
    expect(normalizeRuntimeConfig({ locale: 'ja-JP' }).locale).toBeNull();
  });
});

describe('appBaseUrl', () => {
  it('returns an empty string outside a browser', () => {
    expect(appBaseUrl()).toBe('');
  });
});

describe('loadRuntimeConfig', () => {
  it('returns defaults when config.json is missing', async () => {
    const fetchImpl = vi.fn(async () => new Response('nope', { status: 404 })) as unknown as typeof fetch;
    const { loadRuntimeConfig } = await import('../../src/core/runtimeConfig');
    expect(await loadRuntimeConfig(fetchImpl)).toEqual(DEFAULT_RUNTIME_CONFIG);
  });
});
