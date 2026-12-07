import type { Locale } from '../i18n';
import type { PersistedSession, Settings } from '../core/storage';
import type { RuntimeConfig } from '../core/runtimeConfig';
import type { HistoryRecord, Profile, ServerInfo, SessionMode } from '../core/types';

export type DialogKind = 'none' | 'settings' | 'palette';
export type ConnectionState = 'syncing' | 'ok' | 'down';

export interface Toast {
  id: string;
  kind: 'info' | 'ok' | 'error';
  message: string;
}

export interface ServerFeatures {
  history: boolean;
  tags: boolean;
  title: boolean;
}

export interface HistoryFilter {
  types: number;
  searchText: string;
  starred: boolean | null;
  tags: string[] | null;
}

export interface AppState {
  status: 'booting' | 'login' | 'ready';
  session: PersistedSession | null;
  sessionMode: SessionMode;
  serverInfo: ServerInfo | null;
  /** 老服务端可能没有历史接口，界面要能降级。 */
  serverCaps: ServerFeatures;

  profile: Profile | null;
  records: HistoryRecord[];
  page: number;
  hasMore: boolean;
  loadingHistory: boolean;
  historyError: string | null;

  filter: HistoryFilter;
  tags: string[];

  selectedHash: string | null;
  selection: string[];

  connection: ConnectionState;
  lastSyncAt: number | null;
  queueSize: number;
  streaming: boolean;

  settings: Settings;
  locale: Locale;
  /** 运行期配置（config.json），决定默认服务端与是否锁定地址。 */
  runtime: RuntimeConfig;

  dialog: DialogKind;
  lightbox: HistoryRecord | null;
  toasts: Toast[];
}

export type Action =
  | { type: 'boot'; session: PersistedSession | null; settings: Settings; locale: Locale }
  | { type: 'session/ready'; session: PersistedSession; mode: SessionMode }
  | { type: 'session/logout' }
  | { type: 'server/info'; info: ServerInfo }
  | { type: 'server/caps'; caps: ServerFeatures }
  | { type: 'profile/set'; profile: Profile }
  | { type: 'connection'; state: ConnectionState; at?: number }
  | { type: 'history/loading'; loading: boolean }
  | { type: 'history/set'; records: HistoryRecord[]; page: number; hasMore: boolean }
  | { type: 'history/append'; records: HistoryRecord[]; page: number; hasMore: boolean }
  | { type: 'history/error'; message: string | null }
  | { type: 'history/remove'; hashes: string[] }
  | { type: 'history/update'; record: HistoryRecord }
  | { type: 'filter/set'; patch: Partial<HistoryFilter> }
  | { type: 'tags/set'; tags: string[] }
  | { type: 'select/one'; hash: string | null }
  | { type: 'select/toggle'; hash: string }
  | { type: 'select/all'; hashes: string[] }
  | { type: 'select/clear' }
  | { type: 'dialog'; dialog: DialogKind }
  | { type: 'lightbox'; record: HistoryRecord | null }
  | { type: 'toast/push'; toast: Toast }
  | { type: 'toast/pop'; id: string }
  | { type: 'settings/set'; settings: Settings }
  | { type: 'locale/set'; locale: Locale }
  | { type: 'runtime/set'; runtime: RuntimeConfig }
  | { type: 'queue/set'; size: number }
  | { type: 'stream/set'; streaming: boolean }
  | { type: 'sync/tick'; at: number };

export const DEFAULT_FILTER: HistoryFilter = {
  types: 15,
  searchText: '',
  starred: null,
  tags: null,
};

export function initialState(params: {
  session: PersistedSession | null;
  settings: Settings;
  locale: Locale;
  runtime?: RuntimeConfig;
}): AppState {
  return {
    status: 'booting',
    session: params.session,
    sessionMode: params.session?.mode ?? 'direct',
    serverInfo: null,
    serverCaps: { history: true, tags: true, title: true },
    profile: null,
    records: [],
    page: 1,
    hasMore: false,
    loadingHistory: false,
    historyError: null,
    filter: { ...DEFAULT_FILTER },
    tags: [],
    selectedHash: null,
    selection: [],
    connection: 'syncing',
    lastSyncAt: null,
    queueSize: 0,
    streaming: false,
    settings: params.settings,
    locale: params.locale,
    runtime: params.runtime ?? {
      upstream: null,
      mode: 'auto',
      lockUpstream: false,
      title: null,
      locale: null,
    },
    dialog: 'none',
    lightbox: null,
    toasts: [],
  };
}

function mergeRecords(current: HistoryRecord[], incoming: HistoryRecord[]): HistoryRecord[] {
  const seen = new Set(current.map((r) => `${r.type}:${r.hash}`));
  const merged = [...current];
  for (const record of incoming) {
    const key = `${record.type}:${record.hash}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(record);
  }
  return merged;
}

function collectTags(records: HistoryRecord[], existing: string[]): string[] {
  const set = new Set(existing);
  for (const record of records) for (const tag of record.tags ?? []) set.add(tag);
  return [...set].sort((a, b) => a.localeCompare(b));
}

export function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'boot':
      return {
        ...state,
        session: action.session,
        settings: action.settings,
        locale: action.locale,
        status: action.session ? 'booting' : 'login',
      };

    case 'session/ready':
      return { ...state, session: action.session, sessionMode: action.mode, status: 'ready' };

    case 'session/logout':
      return {
        ...initialState({ session: null, settings: state.settings, locale: state.locale }),
        status: 'login',
        connection: 'down',
      };

    case 'server/info':
      return { ...state, serverInfo: action.info };

    case 'server/caps':
      return { ...state, serverCaps: action.caps };

    case 'profile/set':
      return { ...state, profile: action.profile, lastSyncAt: Date.now() };

    case 'connection':
      return { ...state, connection: action.state, lastSyncAt: action.at ?? state.lastSyncAt };

    case 'history/loading':
      return { ...state, loadingHistory: action.loading };

    case 'history/set':
      return {
        ...state,
        records: action.records,
        page: action.page,
        hasMore: action.hasMore,
        tags: collectTags(action.records, []),
        historyError: null,
        loadingHistory: false,
      };

    case 'history/append':
      return {
        ...state,
        records: mergeRecords(state.records, action.records),
        page: action.page,
        hasMore: action.hasMore,
        tags: collectTags(action.records, state.tags),
        loadingHistory: false,
      };

    case 'history/error':
      return { ...state, historyError: action.message, loadingHistory: false };

    case 'history/remove': {
      const removed = new Set(action.hashes);
      return {
        ...state,
        records: state.records.filter((r) => !removed.has(r.hash)),
        selection: state.selection.filter((hash) => !removed.has(hash)),
        selectedHash: state.selectedHash && removed.has(state.selectedHash) ? null : state.selectedHash,
      };
    }

    case 'history/update':
      return {
        ...state,
        records: state.records.map((r) =>
          r.hash === action.record.hash && r.type === action.record.type ? action.record : r,
        ),
      };

    case 'filter/set':
      return { ...state, filter: { ...state.filter, ...action.patch } };

    case 'tags/set':
      return { ...state, tags: action.tags };

    case 'select/one':
      return { ...state, selectedHash: action.hash };

    case 'select/toggle': {
      const exists = state.selection.includes(action.hash);
      return {
        ...state,
        selection: exists
          ? state.selection.filter((h) => h !== action.hash)
          : [...state.selection, action.hash],
      };
    }

    case 'select/all':
      return { ...state, selection: action.hashes };

    case 'select/clear':
      return { ...state, selection: [] };

    case 'dialog':
      return { ...state, dialog: action.dialog };

    case 'lightbox':
      return { ...state, lightbox: action.record };

    case 'toast/push':
      return { ...state, toasts: [...state.toasts, action.toast].slice(-4) };

    case 'toast/pop':
      return { ...state, toasts: state.toasts.filter((t) => t.id !== action.id) };

    case 'settings/set':
      return { ...state, settings: action.settings };

    case 'locale/set':
      return { ...state, locale: action.locale };

    case 'runtime/set':
      return { ...state, runtime: action.runtime };

    case 'queue/set':
      return { ...state, queueSize: action.size };

    case 'stream/set':
      return { ...state, streaming: action.streaming };

    case 'sync/tick':
      return { ...state, lastSyncAt: action.at };

    default:
      return state;
  }
}
