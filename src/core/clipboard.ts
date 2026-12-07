/**
 * 剪贴板读写。
 *
 * navigator.clipboard 只在安全上下文（HTTPS / localhost）里可用。
 * 用 http://192.168.x.x 访问时它整个不存在，这里退化到 execCommand('copy')，
 * 至少保证文本还能复制。图片写入没有兼容兜底（浏览器不给），由调用方降级为下载。
 */
export function isSecureContext(): boolean {
  return typeof window !== 'undefined' && Boolean(window.isSecureContext);
}

export function canWriteRichClipboard(): boolean {
  return isSecureContext() && typeof navigator !== 'undefined' && Boolean(navigator.clipboard?.write);
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (isSecureContext() && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* 落到 execCommand 兜底 */
    }
  }

  if (typeof document === 'undefined') return false;
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '-1000px';
  area.style.opacity = '0';
  document.body.append(area);
  const selection = document.getSelection();
  const previous = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  if (previous && selection) {
    selection.removeAllRanges();
    selection.addRange(previous);
  }
  return ok;
}
