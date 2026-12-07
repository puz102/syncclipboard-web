/**
 * 运行期配置。
 *
 * 关键设计：**源码里没有任何域名**。前端启动时读取与页面同目录的 config.json：
 *   - 有 BFF 时由 BFF 按环境变量动态生成（换服务器 / 换域名只改环境变量，不重新构建）
 *   - 纯静态部署时由使用者自己放一份 config.json
 * 没有这个文件时，一律按「当前站点」处理，所以同一个构建产物可以放在任何域名、
 * 任何子路径（https://a.com/、https://b.com/clip/）下工作。
 */
export interface RuntimeConfig {
  /** 预设服务端地址；null 表示「就是当前站点」。 */
  upstream: string | null;
  /** 期望的连接方式；auto 表示按 /api/session 探测。 */
  mode: 'auto' | 'direct' | 'session';
  /** true 时登录页锁定服务端地址，避免用户填错。 */
  lockUpstream: boolean;
  title: string | null;
  locale: 'zh-CN' | 'en-US' | null;
}

export const DEFAULT_RUNTIME_CONFIG: RuntimeConfig = {
  upstream: null,
  mode: 'auto',
  lockUpstream: false,
  title: null,
  locale: null,
};

/** 应用所在目录（带子路径部署时是 https://host/clip，而不是 https://host）。 */
export function appBaseUrl(): string {
  if (typeof location === 'undefined') return '';
  return new URL('.', location.href).href.replace(/\/+$/, '');
}

export function normalizeRuntimeConfig(raw: unknown): RuntimeConfig {
  const source = (raw ?? {}) as Record<string, unknown>;
  const upstream = typeof source.upstream === 'string' && source.upstream.trim()
    ? source.upstream.trim().replace(/\/+$/, '')
    : null;
  const mode = source.mode === 'direct' || source.mode === 'session' ? source.mode : 'auto';
  const locale = source.locale === 'zh-CN' || source.locale === 'en-US' ? source.locale : null;
  return {
    upstream,
    mode,
    lockUpstream: Boolean(source.lockUpstream) || Boolean(upstream),
    title: typeof source.title === 'string' && source.title ? source.title : null,
    locale,
  };
}

export async function loadRuntimeConfig(fetchImpl: typeof fetch = globalThis.fetch): Promise<RuntimeConfig> {
  if (typeof document === 'undefined') return DEFAULT_RUNTIME_CONFIG;
  try {
    const response = await fetchImpl(new URL('config.json', document.baseURI), {
      cache: 'no-store',
      credentials: 'same-origin',
    });
    if (!response.ok) return DEFAULT_RUNTIME_CONFIG;
    return normalizeRuntimeConfig(await response.json());
  } catch {
    return DEFAULT_RUNTIME_CONFIG;
  }
}
