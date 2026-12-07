import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type ReactNode,
} from 'react';
import { SyncClipboardApi } from '../core/api';
import { canWriteRichClipboard, copyTextToClipboard } from '../core/clipboard';
import { ApiError, classifyError } from '../core/errors';
import { OfflineQueue, IdbQueueAdapter, MemoryQueueAdapter } from '../core/offlineQueue';
import { Poller } from '../core/poller';
import { appBaseUrl, loadRuntimeConfig } from '../core/runtimeConfig';
import {
  clearSession,
  loadSession,
  loadSettings,
  saveSession,
  saveSettings,
  sessionStore,
  type PersistedSession,
  type Settings,
} from '../core/storage';
import {
  ProfileType,
  type HistoryRecord,
  type ServerCapabilities,
  type SessionMode,
} from '../core/types';
import { resolveLocale, translate, type Locale, type MessageKey } from '../i18n';
import {
  initialState,
  reducer,
  type DialogKind,
  type HistoryFilter,
  type ServerFeatures,
} from '../state/appReducer';

export interface LoginInput {
  baseUrl: string;
  user: string;
  pass: string;
  remember: boolean;
}

export interface AppActions {
  login(input: LoginInput): Promise<void>;
  logout(): Promise<void>;
  saveUpstreamCredentials(user: string, pass: string): Promise<boolean>;
  refresh(): Promise<void>;
  loadMore(): Promise<void>;
  setFilter(patch: Partial<HistoryFilter>): void;
  sendText(text: string): Promise<void>;
  sendFiles(files: File[]): Promise<void>;
  setCurrent(record: HistoryRecord): Promise<void>;
  copyRecord(record: HistoryRecord): Promise<void>;
  downloadRecord(record: HistoryRecord): Promise<void>;
  toggleStar(record: HistoryRecord): Promise<void>;
  togglePin(record: HistoryRecord): Promise<void>;
  deleteRecord(record: HistoryRecord): Promise<void>;
  bulkDelete(): Promise<void>;
  bulkTag(tags: string[]): Promise<void>;
  addTag(record: HistoryRecord, tags: string[]): Promise<void>;
  selectOne(hash: string | null): void;
  toggleSelect(hash: string): void;
  selectAll(): void;
  clearSelection(): void;
  openDialog(dialog: DialogKind): void;
  openLightbox(record: HistoryRecord | null): void;
  updateSettings(patch: Partial<Settings>): void;
  flushQueue(): Promise<void>;
  clearHistory(): Promise<void>;
  notify(kind: 'info' | 'ok' | 'error', message: string): void;
  loadBlobUrl(record: HistoryRecord): Promise<string>;
  loadProfileBlob(): Promise<Blob | null>;
}

export interface AppContextValue {
  state: ReturnType<typeof reducer>;
  t(key: MessageKey, params?: Record<string, string | number>): string;
  actions: AppActions;
}

const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) throw new Error('useApp must be used inside <AppProvider>');
  return value;
}

/**
 * 服务端能力探测。3.0 之前的版本没有 /api/capabilities 也没有 /api/history，
 * 网页版必须能在这种服务端上正常工作（只是没有历史区）。
 */
async function probeCapabilities(
  api: SyncClipboardApi,
  advertised: ServerCapabilities | null,
): Promise<ServerFeatures> {
  if (advertised) {
    const history = Boolean(advertised.historySync);
    return {
      history,
      tags: history && Boolean(advertised.historyTags),
      title: history && Boolean(advertised.historyTitle),
    };
  }
  try {
    await api.queryHistory({ page: 1 });
    return { history: true, tags: true, title: true };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return { history: false, tags: false, title: false };
    }
    // 401/5xx 是别的问题，按「支持」处理，让后续请求自己报错
    return { history: true, tags: false, title: false };
  }
}

function makeQueue(): OfflineQueue {
  if (typeof indexedDB === 'undefined') return new OfflineQueue(new MemoryQueueAdapter());
  return new OfflineQueue(new IdbQueueAdapter());
}

export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  // 留空表示「就用当前站点」——注意取的是应用所在目录，
  // 所以部署在 https://host/clip/ 时基路径是 https://host/clip，而不是 origin。
  if (!trimmed) {
    if (typeof location === 'undefined') throw new Error('empty server url');
    return appBaseUrl();
  }
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return withScheme.replace(/\/+$/, '');
}

export function AppProvider({ children }: { children: ReactNode }) {
  const settingsAtBoot = useMemo(() => loadSettings(), []);
  const [state, dispatch] = useReducer(
    reducer,
    undefined,
    () =>
      initialState({
        session: loadSession(),
        settings: settingsAtBoot,
        locale: resolveLocale(settingsAtBoot.locale),
      }),
  );

  const stateRef = useRef(state);
  stateRef.current = state;

  const apiRef = useRef<SyncClipboardApi | null>(null);
  const queueRef = useRef<OfflineQueue>(makeQueue());
  const pollerRef = useRef<Poller | null>(null);
  const blobCache = useRef(new Map<string, string>());
  const inflight = useRef(new Map<string, Promise<string>>());

  const t = useCallback(
    (key: MessageKey, params?: Record<string, string | number>) => translate(state.locale, key, params),
    [state.locale],
  );

  const notify = useCallback((kind: 'info' | 'ok' | 'error', message: string) => {
    const id = Math.random().toString(36).slice(2);
    dispatch({ type: 'toast/push', toast: { id, kind, message } });
    setTimeout(() => dispatch({ type: 'toast/pop', id }), kind === 'error' ? 6000 : 3000);
  }, []);

  const reportError = useCallback(
    (error: unknown, fallback?: MessageKey) => {
      const classified = classifyError(error);
      const key = `error.${classified.kind}` as MessageKey;
      const message = fallback ? t(fallback) : t(key);
      notify('error', message);
      return classified;
    },
    [notify, t],
  );

  const buildApi = useCallback((session: PersistedSession): SyncClipboardApi => {
    return new SyncClipboardApi({
      baseUrl: session.baseUrl,
      mode: session.mode,
      credentials: session.mode === 'direct' ? { user: session.user, pass: session.pass } : undefined,
    });
  }, []);

  const fetchHistoryPage = useCallback(async (page: number) => {
    const api = apiRef.current;
    if (!api) return [];
    const filter = stateRef.current.filter;
    return api.queryHistory({
      page,
      types: filter.types,
      searchText: filter.searchText || undefined,
      starred: filter.starred,
      tags: filter.tags,
      sortByLastAccessed: true,
    });
  }, []);

  const refreshHistory = useCallback(
    async (reset: boolean) => {
      const api = apiRef.current;
      if (!api || !stateRef.current.serverCaps.history) return;
      dispatch({ type: 'history/loading', loading: true });
      try {
        const page = reset ? 1 : stateRef.current.page + 1;
        const records = await fetchHistoryPage(page);
        const hasMore = records.length >= 50;
        if (reset) {
          dispatch({ type: 'history/set', records, page, hasMore });
        } else {
          dispatch({ type: 'history/append', records, page, hasMore });
        }
      } catch (error) {
        const classified = classifyError(error);
        dispatch({ type: 'history/error', message: t(`error.${classified.kind}` as MessageKey) });
      }
    },
    [fetchHistoryPage, t],
  );

  const refreshProfile = useCallback(async (): Promise<boolean> => {
    const api = apiRef.current;
    if (!api) return false;
    try {
      const profile = await api.getProfile();
      const previous = stateRef.current.profile;
      dispatch({ type: 'profile/set', profile });
      dispatch({ type: 'connection', state: 'ok' });
      const changed =
        !previous || previous.hash !== profile.hash || previous.type !== profile.type;
      if (changed && previous) await refreshHistory(true);
      return changed;
    } catch (error) {
      const classified = classifyError(error);
      dispatch({ type: 'connection', state: 'down' });
      if (classified.kind === 'auth' && stateRef.current.sessionMode === 'direct') {
        notify('error', t('error.auth'));
        dispatch({ type: 'session/logout' });
        apiRef.current = null;
      }
      return false;
    }
  }, [notify, refreshHistory, t]);

  const startSession = useCallback(
    async (session: PersistedSession, mode: SessionMode) => {
      const api = buildApi({ ...session, mode });
      apiRef.current = api;
      dispatch({ type: 'session/ready', session: { ...session, mode }, mode });
      dispatch({ type: 'connection', state: 'syncing' });

      const info = await api.getServerInfo().catch(() => null);
      if (info) dispatch({ type: 'server/info', info });

      const caps = await probeCapabilities(api, info?.capabilities ?? null);
      dispatch({ type: 'server/caps', caps });

      await refreshProfile();
      if (caps.history) await refreshHistory(true);
      dispatch({ type: 'connection', state: 'ok' });
    },
    [buildApi, refreshHistory, refreshProfile],
  );

  const login = useCallback(
    async (input: LoginInput) => {
      const baseUrl = normalizeBaseUrl(input.baseUrl);
      const probe = new SyncClipboardApi({ baseUrl, mode: 'session' });
      const sessionInfo = await probe.getSession();
      const mode: SessionMode = sessionInfo?.mode === 'session' ? 'session' : 'direct';

      if (mode === 'session') {
        const api = new SyncClipboardApi({ baseUrl, mode: 'session' });
        await api.login(input.user, input.pass);
      }

      const session: PersistedSession = {
        baseUrl,
        mode,
        user: input.user,
        pass: mode === 'direct' ? input.pass : '',
        remember: input.remember,
      };

      if (mode === 'direct') {
        const api = new SyncClipboardApi({
          baseUrl,
          mode: 'direct',
          credentials: { user: input.user, pass: input.pass },
        });
        await api.getProfile();
      }

      saveSession(session, input.remember ? undefined : (sessionStore() ?? undefined));
      await startSession(session, mode);
    },
    [startSession],
  );

  const logout = useCallback(async () => {
    pollerRef.current?.stop();
    pollerRef.current = null;
    const api = apiRef.current;
    if (api && stateRef.current.sessionMode === 'session') {
      await api.logout().catch(() => undefined);
    }
    apiRef.current = null;
    clearSession();
    for (const url of blobCache.current.values()) URL.revokeObjectURL(url);
    blobCache.current.clear();
    dispatch({ type: 'session/logout' });
  }, []);

  const saveUpstreamCredentials = useCallback(
    async (user: string, pass: string) => {
      const api = apiRef.current;
      if (!api) return false;
      try {
        await api.updateUpstreamCredentials(user, pass);
        notify('ok', t('settings.credsSaved'));
        return true;
      } catch (error) {
        const classified = classifyError(error);
        if (classified.kind === 'auth') {
          notify('error', t('settings.credsRejected'));
        } else {
          reportError(classified);
        }
        return false;
      }
    },
    [notify, reportError, t],
  );

  const toastSent = useCallback(() => notify('ok', t('toast.sent')), [notify, t]);

  const sendText = useCallback(
    async (text: string) => {
      const api = apiRef.current;
      if (!api) return;
      try {
        await api.publishText(text);
        toastSent();
        await refreshProfile();
        await refreshHistory(true);
      } catch (error) {
        const classified = classifyError(error);
        if (classified.kind === 'network' || classified.kind === 'timeout') {
          await queueRef.current.enqueueText(text);
          dispatch({ type: 'queue/set', size: queueRef.current.size });
          notify('info', t('toast.offline'));
          return;
        }
        reportError(error);
      }
    },
    [notify, refreshHistory, refreshProfile, reportError, t, toastSent],
  );

  const sendFiles = useCallback(
    async (files: File[]) => {
      const api = apiRef.current;
      if (!api || files.length === 0) return;
      for (const file of files) {
        const isImage = (file.type || '').startsWith('image/');
        const type = isImage ? ProfileType.Image : ProfileType.File;
        try {
          await api.publishBlob(file, file.name || 'clipboard.bin', type);
        } catch (error) {
          const classified = classifyError(error);
          if (classified.kind === 'network' || classified.kind === 'timeout') {
            await queueRef.current.enqueueBlob(file, file.name || 'clipboard.bin', type);
            dispatch({ type: 'queue/set', size: queueRef.current.size });
            notify('info', t('toast.offline'));
            continue;
          }
          reportError(error);
          return;
        }
      }
      toastSent();
      await refreshProfile();
      await refreshHistory(true);
    },
    [notify, refreshHistory, refreshProfile, reportError, t, toastSent],
  );

  const setCurrent = useCallback(
    async (record: HistoryRecord) => {
      const api = apiRef.current;
      if (!api) return;
      try {
        await api.publishExisting(record.type, record.hash);
        notify('ok', t('toast.setCurrent'));
        await refreshProfile();
      } catch (error) {
        reportError(error);
      }
    },
    [notify, refreshProfile, reportError, t],
  );

  const loadRecordBlob = useCallback(async (record: HistoryRecord): Promise<Blob | null> => {
    const api = apiRef.current;
    if (!api) return null;
    const { blob } = await api.getHistoryData(record.type, record.hash);
    return blob;
  }, []);

  const copyRecord = useCallback(
    async (record: HistoryRecord) => {
      try {
        if (record.type === ProfileType.Text) {
          let text = record.text;
          if (record.hasData) {
            const blob = await loadRecordBlob(record);
            if (!blob) return;
            text = await blob.text();
          }
          if (!text) return;
          const ok = await copyTextToClipboard(text);
          notify(ok ? 'ok' : 'error', ok ? t('toast.copied') : t('error.clipboard'));
          return;
        }
        const blob = await loadRecordBlob(record);
        if (!blob) return;
        if (record.type === ProfileType.Image && canWriteRichClipboard() && typeof ClipboardItem !== 'undefined') {
          try {
            await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })]);
            notify('ok', t('toast.copiedImage'));
            return;
          } catch {
            /* HTTP 或浏览器限制：退化为下载 */
          }
        }
        downloadBlob(blob, record.text || `${record.hash.slice(0, 8)}.bin`);
      } catch (error) {
        reportError(error);
      }
    },
    [loadRecordBlob, notify, reportError, t],
  );

  const downloadRecord = useCallback(
    async (record: HistoryRecord) => {
      try {
        const blob = await loadRecordBlob(record);
        if (!blob) return;
        downloadBlob(blob, record.text || `${record.hash.slice(0, 8)}.bin`);
      } catch (error) {
        reportError(error);
      }
    },
    [loadRecordBlob, reportError],
  );

  const patchRecord = useCallback(
    async (record: HistoryRecord, patch: Parameters<SyncClipboardApi['patchHistory']>[2]) => {
      const api = apiRef.current;
      if (!api) return;
      try {
        const updated = await api.patchHistory(record.type, record.hash, patch);
        if (patch.isDelete) {
          dispatch({ type: 'history/remove', hashes: [record.hash] });
          notify('ok', t('toast.deleted'));
        } else if (updated) {
          dispatch({ type: 'history/update', record: updated });
        }
      } catch (error) {
        reportError(error);
      }
    },
    [notify, reportError, t],
  );

  const toggleStar = useCallback(
    (record: HistoryRecord) => patchRecord(record, { starred: !record.starred }),
    [patchRecord],
  );
  const togglePin = useCallback(
    (record: HistoryRecord) => patchRecord(record, { pinned: !record.pinned }),
    [patchRecord],
  );
  const deleteRecord = useCallback(
    (record: HistoryRecord) => patchRecord(record, { isDelete: true }),
    [patchRecord],
  );
  const addTag = useCallback(
    (record: HistoryRecord, tags: string[]) => patchRecord(record, { tags }),
    [patchRecord],
  );

  const bulkDelete = useCallback(async () => {
    const api = apiRef.current;
    if (!api) return;
    const hashes = stateRef.current.selection;
    const records = stateRef.current.records.filter((r) => hashes.includes(r.hash));
    for (const record of records) {
      await api.patchHistory(record.type, record.hash, { isDelete: true }).catch(() => undefined);
    }
    dispatch({ type: 'history/remove', hashes });
    dispatch({ type: 'select/clear' });
    notify('ok', t('toast.deleted'));
  }, [notify, t]);

  const bulkTag = useCallback(
    async (tags: string[]) => {
      const api = apiRef.current;
      if (!api) return;
      const hashes = stateRef.current.selection;
      const records = stateRef.current.records.filter((r) => hashes.includes(r.hash));
      for (const record of records) {
        await api.patchHistory(record.type, record.hash, { tags }).catch(() => undefined);
      }
      notify('ok', t('toast.updated'));
      await refreshHistory(true);
    },
    [notify, refreshHistory, t],
  );

  const flushQueue = useCallback(async () => {
    const api = apiRef.current;
    if (!api) return;
    const { sent } = await queueRef.current.flush(api);
    dispatch({ type: 'queue/set', size: queueRef.current.size });
    if (sent > 0) {
      notify('ok', t('toast.flushed', { count: sent }));
      await refreshProfile();
      await refreshHistory(true);
    }
  }, [notify, refreshHistory, refreshProfile, t]);

  const clearHistory = useCallback(async () => {
    const api = apiRef.current;
    if (!api) return;
    try {
      await api.clearHistory();
      dispatch({ type: 'history/set', records: [], page: 1, hasMore: false });
      notify('ok', t('toast.historyCleared'));
    } catch (error) {
      reportError(error);
    }
  }, [notify, reportError, t]);

  const updateSettings = useCallback(
    (patch: Partial<Settings>) => {
      const next = { ...stateRef.current.settings, ...patch };
      saveSettings(next);
      dispatch({ type: 'settings/set', settings: next });
      if (patch.locale) dispatch({ type: 'locale/set', locale: resolveLocale(patch.locale) });
      if (patch.theme) applyTheme(patch.theme);
    },
    [],
  );

  const loadBlobUrl = useCallback(async (record: HistoryRecord): Promise<string> => {
    const key = `${record.type}:${record.hash}`;
    const cached = blobCache.current.get(key);
    if (cached) return cached;
    const running = inflight.current.get(key);
    if (running) return running;
    const task = (async () => {
      const blob = await loadRecordBlob(record);
      if (!blob) throw new Error('empty blob');
      const url = URL.createObjectURL(blob);
      blobCache.current.set(key, url);
      inflight.current.delete(key);
      return url;
    })();
    inflight.current.set(key, task);
    return task;
  }, [loadRecordBlob]);

  const loadProfileBlob = useCallback(async (): Promise<Blob | null> => {
    const profile = stateRef.current.profile;
    const api = apiRef.current;
    if (!profile || !api) return null;
    const { blob } = await api.getHistoryData(profile.type, profile.hash);
    return blob;
  }, []);

  /* ── 生命周期 ─────────────────────────────────────── */

  useEffect(() => {
    const settings = loadSettings();
    applyTheme(settings.theme);
    const session = loadSession();
    dispatch({ type: 'boot', session, settings, locale: resolveLocale(settings.locale) });

    // 运行期配置：域名/上游都从这里来，源码里不写死任何地址
    void loadRuntimeConfig().then((runtime) => {
      dispatch({ type: 'runtime/set', runtime });
      if (runtime.locale && settings.locale === 'auto') {
        dispatch({ type: 'locale/set', locale: resolveLocale(runtime.locale) });
      }
      if (runtime.title) document.title = runtime.title;
    });

    if (session) {
      void startSession(session, session.mode).catch((error) => {
        reportError(error);
        dispatch({ type: 'session/logout' });
      });
    }
    void queueRef.current.hydrate().then(() => {
      dispatch({ type: 'queue/set', size: queueRef.current.size });
    });
    // 只跑一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onOnline = () => {
      notify('ok', t('toast.online'));
      void flushQueue();
    };
    const onOffline = () => dispatch({ type: 'connection', state: 'down' });
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [flushQueue, notify, t]);

  // 有 BFF 时优先用 SSE：服务端替所有标签页轮询一次上游，浏览器只收推送
  useEffect(() => {
    if (state.status !== 'ready' || state.sessionMode !== 'session') return;
    if (typeof EventSource === 'undefined') return;
    // 相对路径：子路径部署时自动指向 /clip/events
    const source = new EventSource(new URL('events', document.baseURI));
    source.addEventListener('open', () => dispatch({ type: 'stream/set', streaming: true }));
    source.addEventListener('profile', () => {
      void refreshProfile();
    });
    source.addEventListener('error', () => {
      dispatch({ type: 'stream/set', streaming: false });
      if (source.readyState === EventSource.CLOSED) source.close();
    });
    return () => {
      source.close();
      dispatch({ type: 'stream/set', streaming: false });
    };
  }, [state.status, state.sessionMode, refreshProfile]);

  useEffect(() => {
    if (state.status !== 'ready' || state.streaming) return;
    const poller = new Poller({
      intervalMs: state.settings.pollIntervalMs,
      onTick: async () => {
        await refreshProfile();
      },
      onError: () => dispatch({ type: 'connection', state: 'down' }),
    });
    pollerRef.current = poller;
    poller.start();
    return () => {
      poller.stop();
      pollerRef.current = null;
    };
  }, [state.status, state.streaming, state.settings.pollIntervalMs, refreshProfile]);

  const value = useMemo<AppContextValue>(
    () => ({
      state,
      t,
      actions: {
        login,
        logout,
        saveUpstreamCredentials,
        refresh: async () => {
          await refreshProfile();
          await refreshHistory(true);
        },
        loadMore: () => refreshHistory(false),
        setFilter: (patch) => {
          dispatch({ type: 'filter/set', patch });
          void refreshHistory(true);
        },
        sendText,
        sendFiles,
        setCurrent,
        copyRecord,
        downloadRecord,
        toggleStar,
        togglePin,
        deleteRecord,
        bulkDelete,
        bulkTag,
        addTag,
        selectOne: (hash) => dispatch({ type: 'select/one', hash }),
        toggleSelect: (hash) => dispatch({ type: 'select/toggle', hash }),
        selectAll: () => dispatch({ type: 'select/all', hashes: state.records.map((r) => r.hash) }),
        clearSelection: () => dispatch({ type: 'select/clear' }),
        openDialog: (dialog) => dispatch({ type: 'dialog', dialog }),
        openLightbox: (record) => dispatch({ type: 'lightbox', record }),
        updateSettings,
        flushQueue,
        clearHistory,
        notify,
        loadBlobUrl,
        loadProfileBlob,
      },
    }),
    [
      state, t, login, logout, saveUpstreamCredentials, refreshProfile, refreshHistory, sendText, sendFiles, setCurrent,
      copyRecord, downloadRecord, toggleStar, togglePin, deleteRecord, bulkDelete, bulkTag, addTag,
      updateSettings, flushQueue, clearHistory, notify, loadBlobUrl, loadProfileBlob,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function applyTheme(mode: Settings['theme']): void {
  if (typeof document === 'undefined') return;
  const resolved =
    mode === 'system'
      ? window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
      : mode;
  document.documentElement.dataset.theme = resolved;
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename || 'download';
  document.body.append(anchor);
  anchor.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
    anchor.remove();
  }, 2000);
}

export type { Locale };
