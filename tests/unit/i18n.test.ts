import { describe, expect, it } from 'vitest';
import { MESSAGES, resolveLocale, translate } from '../../src/i18n';
import zh from '../../src/i18n/zh-CN.json';
import en from '../../src/i18n/en-US.json';

describe('i18n catalog', () => {
  it('has identical key sets in both locales', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort());
  });

  it('has no empty translations', () => {
    for (const [locale, catalog] of Object.entries(MESSAGES)) {
      for (const [key, value] of Object.entries(catalog)) {
        expect(value, `${locale}:${key}`).not.toBe('');
      }
    }
  });

  it('keeps the same placeholders in both locales', () => {
    const placeholders = (value: string) => (value.match(/\{\w+\}/g) ?? []).sort();
    for (const key of Object.keys(zh) as Array<keyof typeof zh>) {
      expect(placeholders(en[key]), key).toEqual(placeholders(zh[key]));
    }
  });
});

describe('translate', () => {
  it('interpolates parameters', () => {
    expect(translate('zh-CN', 'history.count', { count: 12 })).toBe('12 条');
    expect(translate('en-US', 'history.count', { count: 12 })).toBe('12 items');
  });

  it('leaves unknown placeholders empty instead of throwing', () => {
    expect(translate('zh-CN', 'bulk.selected', {})).toBe('已选  条');
  });

  it('resolves locales from the browser preference', () => {
    expect(resolveLocale('en-US')).toBe('en-US');
    expect(resolveLocale('zh-CN')).toBe('zh-CN');
    expect(resolveLocale('auto')).toMatch(/^(zh-CN|en-US)$/);
  });
});
