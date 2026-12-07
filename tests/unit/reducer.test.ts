import { describe, expect, it } from 'vitest';
import { DEFAULT_FILTER, initialState, reducer } from '../../src/state/appReducer';
import { DEFAULT_SETTINGS } from '../../src/core/storage';
import type { HistoryRecord } from '../../src/core/types';

const base = initialState({ session: null, settings: DEFAULT_SETTINGS, locale: 'zh-CN' });

function record(overrides: Partial<HistoryRecord> = {}): HistoryRecord {
  return {
    hash: 'H1',
    type: 0,
    text: 'hello',
    title: null,
    tags: null,
    createTime: '2026-01-01T00:00:00Z',
    lastModified: '2026-01-01T00:00:00Z',
    lastAccessed: '2026-01-01T00:00:00Z',
    starred: false,
    pinned: false,
    size: 5,
    hasData: false,
    version: 1,
    isDeleted: false,
    ...overrides,
  };
}

describe('history reducer', () => {
  it('replaces the list on history/set and collects tags', () => {
    const state = reducer(base, {
      type: 'history/set',
      records: [record({ tags: ['work'] }), record({ hash: 'H2', tags: ['idea'] })],
      page: 1,
      hasMore: true,
    });
    expect(state.records).toHaveLength(2);
    expect(state.tags).toEqual(['idea', 'work']);
    expect(state.hasMore).toBe(true);
  });

  it('dedupes on append and keeps the existing order', () => {
    const first = reducer(base, { type: 'history/set', records: [record()], page: 1, hasMore: true });
    const second = reducer(first, {
      type: 'history/append',
      records: [record(), record({ hash: 'H2' })],
      page: 2,
      hasMore: false,
    });
    expect(second.records.map((r) => r.hash)).toEqual(['H1', 'H2']);
    expect(second.page).toBe(2);
  });

  it('drops removed records from the list, selection and detail pointer', () => {
    const withData = reducer(base, {
      type: 'history/set',
      records: [record(), record({ hash: 'H2' })],
      page: 1,
      hasMore: false,
    });
    const selected = reducer(
      reducer(withData, { type: 'select/one', hash: 'H1' }),
      { type: 'select/toggle', hash: 'H1' },
    );
    const removed = reducer(selected, { type: 'history/remove', hashes: ['H1'] });
    expect(removed.records.map((r) => r.hash)).toEqual(['H2']);
    expect(removed.selection).toEqual([]);
    expect(removed.selectedHash).toBeNull();
  });

  it('updates a record in place on history/update', () => {
    const seeded = reducer(base, { type: 'history/set', records: [record()], page: 1, hasMore: false });
    const updated = reducer(seeded, { type: 'history/update', record: record({ starred: true }) });
    expect(updated.records[0].starred).toBe(true);
  });
});

describe('filter and ui reducer', () => {
  it('merges filter patches without dropping other fields', () => {
    const state = reducer(base, { type: 'filter/set', patch: { searchText: 'abc' } });
    const next = reducer(state, { type: 'filter/set', patch: { starred: true } });
    expect(next.filter.searchText).toBe('abc');
    expect(next.filter.starred).toBe(true);
    expect(next.filter.types).toBe(DEFAULT_FILTER.types);
  });

  it('caps the toast stack at four entries', () => {
    let state = base;
    for (let i = 0; i < 6; i += 1) {
      state = reducer(state, { type: 'toast/push', toast: { id: String(i), kind: 'info', message: 'm' } });
    }
    expect(state.toasts).toHaveLength(4);
    expect(state.toasts[0].id).toBe('2');
  });

  it('resets everything on logout but keeps settings and locale', () => {
    const seeded = reducer(base, {
      type: 'history/set',
      records: [record()],
      page: 1,
      hasMore: false,
    });
    const loggedOut = reducer(
      { ...seeded, settings: { ...DEFAULT_SETTINGS, theme: 'light' }, locale: 'en-US' },
      { type: 'session/logout' },
    );
    expect(loggedOut.status).toBe('login');
    expect(loggedOut.records).toEqual([]);
    expect(loggedOut.settings.theme).toBe('light');
    expect(loggedOut.locale).toBe('en-US');
  });
});
