import { useEffect } from 'react';

export type HotkeyHandler = (event: KeyboardEvent) => void;

export function isTypingTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element) return false;
  const tag = element.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || element.isContentEditable;
}

/**
 * 全局快捷键。组合键用 metaKey/ctrlKey 显式声明，避免与浏览器默认行为打架。
 */
export function useHotkeys(bindings: Array<{ key: string; meta?: boolean; shift?: boolean; handler: HotkeyHandler; allowInInput?: boolean }>): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      for (const binding of bindings) {
        if (event.key.toLowerCase() !== binding.key.toLowerCase()) continue;
        const wantsMeta = Boolean(binding.meta);
        const hasMeta = event.metaKey || event.ctrlKey;
        if (wantsMeta !== hasMeta) continue;
        if (binding.shift !== undefined && binding.shift !== event.shiftKey) continue;
        if (!binding.allowInInput && isTypingTarget(event.target)) continue;
        event.preventDefault();
        binding.handler(event);
        return;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [bindings]);
}
