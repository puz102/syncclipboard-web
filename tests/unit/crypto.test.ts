import { describe, expect, it } from 'vitest';
import { base64Utf8, extensionFor, sha256Hex } from '../../src/core/crypto';

describe('sha256Hex', () => {
  it('matches the known SHA-256 of the empty string', async () => {
    expect(await sha256Hex('')).toBe(
      'E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855',
    );
  });

  it('hashes UTF-8 text, not UTF-16 code units', async () => {
    // "剪贴板" 的 UTF-8 字节序列固定，哈希也应当稳定
    expect(await sha256Hex('剪贴板')).toBe(await sha256Hex(new TextEncoder().encode('剪贴板').buffer as ArrayBuffer));
  });

  it('hashes Blob content identically to the string form', async () => {
    const text = 'SyncClipboard';
    expect(await sha256Hex(new Blob([text]))).toBe(await sha256Hex(text));
  });

  it('always returns 64 uppercase hex characters', async () => {
    const hash = await sha256Hex('anything');
    expect(hash).toMatch(/^[0-9A-F]{64}$/);
  });
});

describe('base64Utf8', () => {
  it('encodes non-ASCII credentials safely', () => {
    expect(base64Utf8('用户:密码')).toBe(Buffer.from('用户:密码', 'utf8').toString('base64'));
  });

  it('encodes long strings without stack overflow', () => {
    const value = 'x'.repeat(200_000);
    expect(base64Utf8(value)).toBe(Buffer.from(value, 'utf8').toString('base64'));
  });
});

describe('extensionFor', () => {
  it('prefers the file extension', () => {
    expect(extensionFor('photo.JPEG', 'image/png')).toBe('.jpeg');
  });

  it('falls back to the MIME type', () => {
    expect(extensionFor('clipboard', 'image/png')).toBe('.png');
  });

  it('defaults to .bin', () => {
    expect(extensionFor(undefined, undefined)).toBe('.bin');
  });
});
