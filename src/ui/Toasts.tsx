import { Icon } from './Icon';
import type { Toast } from '../state/appReducer';

export function Toasts({ toasts }: { toasts: Toast[] }) {
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast toast--${toast.kind}`}>
          <Icon
            name={toast.kind === 'error' ? 'alert' : toast.kind === 'ok' ? 'check' : 'spark'}
            size={14}
          />
          <span>{toast.message}</span>
        </div>
      ))}
    </div>
  );
}
