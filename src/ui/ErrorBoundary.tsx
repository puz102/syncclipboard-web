import { Component, type ErrorInfo, type ReactNode } from 'react';

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // 生产环境在这里接入错误上报；先保证不白屏，并保留现场
    console.error('[SyncClipboard Web] unhandled render error', error, info.componentStack);
  }

  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="crash">
        <h1>界面渲染出错</h1>
        <p className="crash__detail">{this.state.error.message}</p>
        <div className="crash__actions">
          <button type="button" className="btn btn--primary" onClick={() => location.reload()}>
            重新加载
          </button>
          <button
            type="button"
            className="btn btn--ghost"
            onClick={() => this.setState({ error: null })}
          >
            返回
          </button>
        </div>
      </div>
    );
  }
}
