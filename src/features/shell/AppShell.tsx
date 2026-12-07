import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../../app/AppProvider';
import { isSecureContext } from '../../core/clipboard';
import { CommandPalette } from '../palette/CommandPalette';
import { Composer } from '../composer/Composer';
import { CurrentCard } from '../clipboard/CurrentCard';
import { HistoryDetail } from '../history/HistoryDetail';
import { HistoryPanel } from '../history/HistoryPanel';
import { Lightbox } from '../lightbox/Lightbox';
import { SettingsDialog } from '../settings/SettingsDialog';
import { Icon } from '../../ui/Icon';
import { Toasts } from '../../ui/Toasts';
import { useHotkeys } from '../../ui/useHotkeys';

export function AppShell() {
  const { state, t, actions } = useApp();
  // 只在手机宽度生效：两块区域二选一，各拿满整屏高度
  const [pane, setPane] = useState<'content' | 'history'>('content');

  const connectionLabel = useMemo(() => {
    if (state.queueSize > 0) return `${t('conn.queued')} · ${state.queueSize}`;
    if (state.connection === 'down') return t('conn.offline');
    if (state.connection === 'syncing') return t('conn.syncing');
    return t('conn.online');
  }, [state.connection, state.queueSize, t]);

  const hotkeys = useMemo(
    () => [
      { key: 'k', meta: true, handler: () => actions.openDialog('palette') },
      { key: '/', handler: () => document.getElementById('history-search')?.focus() },
      { key: 'r', handler: () => void actions.refresh() },
      { key: 'Escape', handler: () => actions.openDialog('none'), allowInInput: true },
    ],
    [actions],
  );
  useHotkeys(hotkeys);

  useEffect(() => {
    document.title = state.profile
      ? `${state.profile.text.slice(0, 24) || 'SyncClipboard'} · ${t('app.name')} ${t('app.suffix')}`
      : `${t('app.name')} ${t('app.suffix')}`;
  }, [state.profile, t]);

  const lastSync = state.lastSyncAt
    ? new Date(state.lastSyncAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : '—';

  return (
    <div className={`shell shell--pane-${pane}`}>
      <header className="topbar">
        <div className="topbar__brand">
          <span className="topbar__logo" aria-hidden="true">
            <Icon name="copy" size={16} />
          </span>
          <span className="topbar__title">
            {t('app.name')} <em>{t('app.suffix')}</em>
          </span>
        </div>

        <span className={`conn conn--${state.connection}`} title={connectionLabel}>
          <i className="conn__dot" />
          <span className="conn__text">{connectionLabel}</span>
        </span>

        <div className="pane-switch" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={pane === 'content'}
            className={pane === 'content' ? 'on' : ''}
            onClick={() => setPane('content')}
          >
            {t('pane.content')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={pane === 'history'}
            className={pane === 'history' ? 'on' : ''}
            onClick={() => setPane('history')}
          >
            {t('pane.history')}
          </button>
        </div>

        <div className="topbar__actions">
          <button type="button" className="icon-btn" onClick={() => actions.openDialog('palette')} title={t('nav.palette')} aria-label={t('nav.palette')}>
            <Icon name="command" />
          </button>
          <button type="button" className="icon-btn" onClick={() => void actions.refresh()} title={t('nav.refresh')} aria-label={t('nav.refresh')}>
            <Icon name="refresh" />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => actions.updateSettings({ theme: document.documentElement.dataset.theme === 'light' ? 'dark' : 'light' })}
            title={t('nav.theme')}
            aria-label={t('nav.theme')}
          >
            <Icon name={document.documentElement.dataset.theme === 'light' ? 'moon' : 'sun'} />
          </button>
          <button type="button" className="icon-btn" onClick={() => actions.openDialog('settings')} title={t('nav.settings')} aria-label={t('nav.settings')}>
            <Icon name="settings" />
          </button>
          <button type="button" className="icon-btn" onClick={() => void actions.logout()} title={t('nav.logout')} aria-label={t('nav.logout')}>
            <Icon name="logout" />
          </button>
        </div>
      </header>

      <aside className="sidebar">
        <HistoryPanel />
      </aside>

      <main className="content">
        {!isSecureContext() ? (
          <div className="banner" role="status">
            <Icon name="alert" size={14} />
            <div>
              <strong>{t('insecure.title')}</strong>
              <span className="muted">{t('insecure.hint')}</span>
            </div>
          </div>
        ) : null}
        <CurrentCard />
        <Composer />
        <HistoryDetail />
      </main>

      <footer className="statusbar">
        <span>{state.serverInfo?.version ? `v${state.serverInfo.version}` : '—'}</span>
        <span className="statusbar__sep">·</span>
        <span>{t('current.syncedAt')} {lastSync}</span>
        <span className="statusbar__grow" />
        {state.queueSize > 0 ? (
          <button type="button" className="statusbar__link" onClick={() => void actions.flushQueue()}>
            <Icon name="inbox" size={13} /> {t('settings.flushNow')} ({state.queueSize})
          </button>
        ) : null}
      </footer>

      <SettingsDialog />
      <CommandPalette />
      <Lightbox />
      <Toasts toasts={state.toasts} />
    </div>
  );
}
