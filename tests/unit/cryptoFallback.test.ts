import { describe, expect, it } from 'vitest';
import { hasWebCrypto, sha256BytesFallback, sha256Hex, toHex } from '../../src/core/crypto';

const enc = new TextEncoder();

async function webCryptoSha(input: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', input);
  return toHex(new Uint8Array(digest));
}

describe('sha256BytesFallback', () => {
  it('matches known vectors', () => {
    expect(toHex(sha256BytesFallback(enc.encode('')))).toBe(
      'E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855',
    );
    expect(toHex(sha256BytesFallback(enc.encode('abc')))).toBe(
      'BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD',
    );
  });

  it('agrees with WebCrypto across padding boundaries', async () => {
    const lengths = [0, 1, 55, 56, 63, 64, 65, 119, 120, 127, 128, 1000, 10240, 10241];
    for (const length of lengths) {
      const input = new Uint8Array(length).fill(97);
      expect(toHex(sha256BytesFallback(input)), 'length ' + length).toBe(await webCryptoSha(input));
    }
  });

  it('agrees with WebCrypto on multi-byte text and large buffers', async () => {
    const text = enc.encode('剪贴板同步 SyncClipboard 🚀');
    expect(toHex(sha256BytesFallback(text))).toBe(await webCryptoSha(text));

    const big = new Uint8Array(512 * 1024);
    for (let i = 0; i < big.length; i += 1) big[i] = i % 251;
    expect(toHex(sha256BytesFallback(big))).toBe(await webCryptoSha(big));
  });
});

describe('sha256Hex', () => {
  it('uses WebCrypto when available and stays consistent with the fallback', async () => {
    expect(hasWebCrypto()).toBe(true);
    const text = 'HTTP 部署也要能算哈希';
    expect(await sha256Hex(text)).toBe(toHex(sha256BytesFallback(enc.encode(text))));
  });

  it('hashes Blobs identically to strings', async () => {
    const text = 'binary path';
    expect(await sha256Hex(new Blob([text]))).toBe(await sha256Hex(text));
  });

  it('returns 64 uppercase hex chars', async () => {
    expect(await sha256Hex('anything')).toMatch(/^[0-9A-F]{64}$/);
  });
});
