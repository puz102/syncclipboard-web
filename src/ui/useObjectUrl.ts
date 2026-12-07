import { useEffect, useRef, useState } from 'react';

export type UrlSource = Blob | string | null;

/**
 * 把 Blob 加载成 objectURL 并在卸载/依赖变化时释放，避免长列表图片泄漏。
 * loader 也可以直接返回已有的 objectURL（由 AppProvider 统一缓存），此时不做释放。
 */
export function useObjectUrl(
  loader: (() => Promise<UrlSource>) | null,
  key: string | null,
): { url: string | null; error: string | null; loading: boolean } {
  const [state, setState] = useState<{ url: string | null; error: string | null; loading: boolean }>({
    url: null,
    error: null,
    loading: Boolean(loader),
  });
  const ownedUrl = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!loader || !key) {
      setState({ url: null, error: null, loading: false });
      return;
    }
    setState({ url: null, error: null, loading: true });
    loader()
      .then((source) => {
        if (cancelled) return;
        if (!source) {
          setState({ url: null, error: 'empty', loading: false });
          return;
        }
        if (typeof source === 'string') {
          setState({ url: source, error: null, loading: false });
          return;
        }
        if (source.size === 0) {
          setState({ url: null, error: 'empty', loading: false });
          return;
        }
        const url = URL.createObjectURL(source);
        ownedUrl.current = url;
        setState({ url, error: null, loading: false });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setState({
          url: null,
          error: error instanceof Error ? error.message : String(error),
          loading: false,
        });
      });
    return () => {
      cancelled = true;
      if (ownedUrl.current) {
        URL.revokeObjectURL(ownedUrl.current);
        ownedUrl.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return state;
}
