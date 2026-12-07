import { useState } from 'react';
import { useApp } from '../../app/AppProvider';
import type { Locale } from '../../i18n';
import type { ThemeMode } from '../../core/storage';
import { Button } from '../../ui/Button';
import { Dialog } from '../../ui/Dialog';

export function SettingsDialog() {
  const { state, t, actions } = useApp();
  const open = state.dialog === 'settings';
  const [credUser, setCredUser] = useState('');
  const [credPass, setCredPass] = useState('');
  const [savingCreds, setSavingCreds] = useState(false);

  const saveCreds = async () => {
    if (!credUser || !credPass || savingCreds) return;
    setSavingCreds(true);
    const ok = await actions.saveUpstreamCredentials(credUser, credPass);
    setSavingCreds(false);
    if (ok) setCredPass('');
  };

  const themeOptions: Array<{ value: ThemeMode; label: string }> = [
    { value: 'dark', label: t('settings.themeDark') },
    { value: 'light', label: t('settings.themeLight') },
    { value: 'system', label: t('settings.themeSystem') },
  ];

  const localeOptions: Array<{ value: string; label: string }> = [
    { value: 'auto', label: t('settings.languageAuto') },
    { value: 'zh-CN', label: '简体中文' },
    { value: 'en-US', label: 'English' },
  ];

  return (
    <Dialog open={open} title={t('settings.title')} onClose={() => actions.openDialog('none')} size="md">
      <div className="settings">
        <section className="settings__group">
          <h3>{t('settings.theme')}</h3>
          <div className="segmented">
            {themeOptions.map((option) => (
              <button
                key={option.value}
                type="button"
                className={`segmented__item${state.settings.theme === option.value ? ' segmented__item--on' : ''}`}
                onClick={() => actions.updateSettings({ theme: option.value })}
              >
                {option.label}
              </button>
            ))}
          </div>
        </section>

        <section className="settings__group">
          <h3>{t('settings.language')}</h3>
          <div className="segmented">
            {localeOptions.map((option) => (
              <button
                key={option.value}
                type="button"
                className={`segmented__item${state.settings.locale === option.value ? ' segmented__item--on' : ''}`}
                onClick={() => actions.updateSettings({ locale: option.value as Locale | 'auto' })}
              >
                {option.label}
              </button>
            ))}
          </div>
        </section>

        <section className="settings__group">
          <h3>{t('settings.poll')}</h3>
          <div className="segmented">
            {[1500, 3000, 8000].map((ms) => (
              <button
                key={ms}
                type="button"
                className={`segmented__item${state.settings.pollIntervalMs === ms ? ' segmented__item--on' : ''}`}
                onClick={() => actions.updateSettings({ pollIntervalMs: ms })}
              >
                {ms / 1000}s
              </button>
            ))}
          </div>
          <p className="settings__hint">{t('settings.pollHint')}</p>
        </section>

        <section className="settings__group">
          <label className="switch">
            <input
              type="checkbox"
              checked={state.settings.showImages}
              onChange={(event) => actions.updateSettings({ showImages: event.target.checked })}
            />
            <span>{t('settings.images')}</span>
          </label>
          <label className="switch">
            <input
              type="checkbox"
              checked={state.settings.confirmDelete}
              onChange={(event) => actions.updateSettings({ confirmDelete: event.target.checked })}
            />
            <span>{t('settings.confirmDelete')}</span>
          </label>
        </section>

        <section className="settings__group">
          <h3>{t('settings.offlineQueue')}</h3>
          <p className="settings__hint">{t('settings.offlineQueueHint')}</p>
          <Button size="sm" onClick={() => void actions.flushQueue()} disabled={state.queueSize === 0}>
            {t('settings.flushNow')} ({state.queueSize})
          </Button>
        </section>

        {state.sessionMode === 'session' ? (
          <section className="settings__group">
            <h3>{t('settings.creds')}</h3>
            <p className="settings__hint">{t('settings.credsHint')}</p>
            <div className="settings__creds">
              <input
                className="input"
                placeholder={t('settings.credsUser')}
                value={credUser}
                onChange={(event) => setCredUser(event.target.value)}
                autoComplete="username"
                data-testid="creds-user"
              />
              <input
                className="input"
                type="password"
                placeholder={t('settings.credsPass')}
                value={credPass}
                onChange={(event) => setCredPass(event.target.value)}
                autoComplete="current-password"
                data-testid="creds-pass"
              />
              <Button
                size="sm"
                onClick={() => void saveCreds()}
                disabled={!credUser || !credPass || savingCreds}
              >
                {savingCreds ? t('settings.credsSaving') : t('settings.credsSave')}
              </Button>
            </div>
          </section>
        ) : null}

        <section className="settings__group">
          <h3>{t('settings.server')}</h3>
          <p className="settings__hint">
            {state.session?.baseUrl} · v{state.serverInfo?.version ?? '?'} · {state.sessionMode}
          </p>
          {state.serverCaps.history ? (
            <Button
              size="sm"
              variant="danger"
              onClick={() => {
                if (window.confirm(t('settings.clearHistoryConfirm'))) void actions.clearHistory();
              }}
            >
              {t('settings.clearHistory')}
            </Button>
          ) : (
            <p className="settings__hint">{t('history.unsupported')}</p>
          )}
        </section>
      </div>
    </Dialog>
  );
}
