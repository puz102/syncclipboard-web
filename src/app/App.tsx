import { useApp } from './AppProvider';
import { AppShell } from '../features/shell/AppShell';
import { LoginView } from '../features/auth/LoginView';
import { Spinner } from '../ui/Spinner';

export function App() {
  const { state, t } = useApp();

  if (state.status === 'booting') {
    return (
      <div className="boot">
        <Spinner label={t('a11y.loading')} />
      </div>
    );
  }

  if (state.status === 'login') return <LoginView />;

  return <AppShell />;
}
