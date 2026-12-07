export interface PollerOptions {
  intervalMs: number;
  onTick: () => Promise<void>;
  onError?: (error: unknown) => void;
  maxBackoffFactor?: number;
}

/**
 * 轻量轮询器。
 *
 * 为什么不是 SignalR：服务端 Hub 带 [Authorize]，而 BasicAuthenticationHandler 只认
 * Authorization 请求头；浏览器 WebSocket 无法自定义请求头，@microsoft/signalr 发的
 * Bearer 会被拒。所以实时性用轮询实现，页面隐藏时暂停，恢复可见立即补一次。
 */
export class Poller {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private baseInterval: number;
  private currentInterval: number;
  private running = false;
  private ticking = false;
  private failures = 0;
  private readonly options: PollerOptions;
  private readonly onVisibility: () => void;

  constructor(options: PollerOptions) {
    this.options = options;
    this.baseInterval = options.intervalMs;
    this.currentInterval = options.intervalMs;
    this.onVisibility = () => {
      if (typeof document === 'undefined') return;
      if (document.visibilityState === 'visible') void this.poke();
    };
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibility);
    }
    this.schedule(0);
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibility);
    }
  }

  setInterval(ms: number): void {
    this.baseInterval = ms;
    this.currentInterval = ms;
    this.failures = 0;
  }

  /** 立即触发一次（用户操作后调用），不影响节奏。 */
  async poke(): Promise<void> {
    await this.tick();
    if (this.running) this.schedule(this.currentInterval);
  }

  private schedule(delay: number): void {
    if (!this.running) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.tick().then(() => this.schedule(this.currentInterval));
    }, delay);
  }

  private async tick(): Promise<void> {
    if (this.ticking) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    this.ticking = true;
    try {
      await this.options.onTick();
      this.failures = 0;
      this.currentInterval = this.baseInterval;
    } catch (error) {
      this.failures += 1;
      const factor = Math.min(this.options.maxBackoffFactor ?? 5, 1 + this.failures);
      this.currentInterval = Math.min(this.baseInterval * factor, 60000);
      this.options.onError?.(error);
    } finally {
      this.ticking = false;
    }
  }
}
