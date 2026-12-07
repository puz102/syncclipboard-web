import { useState, type FormEvent } from 'react';
import { useApp } from '../../app/AppProvider';
import { appBaseUrl } from '../../core/runtimeConfig';
import { classifyError } from '../../core/errors';
import { loadSession } from '../../core/storage';
import type { MessageKey } from '../../i18n';
import { Button } from '../../ui/Button';
import { Field } from '../../ui/Field';
import { Icon } from '../../ui/Icon';
import { Spinner } from '../../ui/Spinner';

export function LoginView() {
  const { state, t, actions } = useApp();
  const remembered = loadSession();
  const locked = state.runtime.lockUpstream;
  const [server, setServer] = useState(
    remembered?.baseUrl ?? state.runtime.upstream ?? (typeof location !== 'undefined' ? appBaseUrl() : ''),
  );
  const [user, setUser] = useState(remembered?.user ?? '');
  const [pass, setPass] = useState(remembered?.pass ?? '');
  const [remember, setRemember] = useState(remembered?.remember ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await actions.login({ baseUrl: server, user, pass, remember });
    } catch (caught) {
      const classified = classifyError(caught);
      setError(t(`error.${classified.kind}` as MessageKey));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login">
      <form className="login__card" onSubmit={submit}>
        <div className="login__brand">
          <span className="login__logo" aria-hidden="true">
            <Icon name="copy" size={22} />
          </span>
          <div>
            <h1>
              {t('app.name')} <em>{t('app.suffix')}</em>
            </h1>
            <p className="login__tagline">{t('app.tagline')}</p>
          </div>
        </div>

        <p className="login__subtitle">{t('login.subtitle')}</p>

        <Field
          label={t('login.server')}
          placeholder={t('login.serverPlaceholder')}
          value={server}
          onChange={(event) => setServer(event.target.value)}
          autoComplete="url"
          inputMode="url"
          hint={locked ? t('login.lockedUpstream') : t('login.sameOriginHint')}
          readOnly={locked}
          data-testid="login-server"
        />
        <Field
          label={t('login.user')}
          value={user}
          onChange={(event) => setUser(event.target.value)}
          autoComplete="username"
          required
          data-testid="login-user"
        />
        <Field
          label={t('login.pass')}
          type="password"
          value={pass}
          onChange={(event) => setPass(event.target.value)}
          autoComplete="current-password"
          hint={t('login.credentialHint')}
          required
          data-testid="login-pass"
        />

        <label className="check">
          <input
            type="checkbox"
            checked={remember}
            onChange={(event) => setRemember(event.target.checked)}
          />
          <span>{t('login.remember')}</span>
        </label>

        <Button
          type="submit"
          variant="primary"
          block
          disabled={busy}
          icon={busy ? <Spinner /> : null}
          data-testid="login-submit"
        >
          {busy ? t('login.submitting') : t('login.submit')}
        </Button>

        {error ? (
          <p className="login__error" role="alert">
            <Icon name="alert" size={14} /> {error}
          </p>
        ) : null}

        <p className="login__footer">{t('login.footer')}</p>
      </form>
    </div>
  );
}
