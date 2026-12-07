import { describe, expect, it, vi } from 'vitest';
import { SyncClipboardApi, normalizeProfile, normalizeRecord } from '../../src/core/api';
import { ApiError } from '../../src/core/errors';
import { TEXT_TRANSFER_THRESHOLD } from '../../src/core/types';

type Call = { url: string; init: RequestInit };

function fakeFetch(handler: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(input), init: init ?? {} };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  return { impl, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('normalize', () => {
  it('accepts camelCase + string enums', () => {
    const profile = normalizeProfile({
      type: 'Image',
      hash: 'ABC',
      text: 'shot.png',
      hasData: true,
      dataName: 'ABC.png',
      size: 12,
    });
    expect(profile.type).toBe(2);
    expect(profile.hasData).toBe(true);
    expect(profile.dataName).toBe('ABC.png');
  });

  it('accepts PascalCase + numeric enums', () => {
    const record = normalizeRecord({ Type: 0, Hash: 'H', Text: 't', Starred: true, Version: 3 });
    expect(record.type).toBe(0);
    expect(record.starred).toBe(true);
    expect(record.version).toBe(3);
  });

  it('defaults unknown enums to Text instead of crashing', () => {
    expect(normalizeRecord({ Type: 'Nonsense' }).type).toBe(0);
  });
});

describe('SyncClipboardApi.publishText', () => {
  it('sends a single inline PUT for short text', async () => {
    const { impl, calls } = fakeFetch(() => json({}));
    const api = new SyncClipboardApi({
      baseUrl: 'https://clip.test',
      mode: 'direct',
      credentials: { user: 'u', pass: 'p' },
      fetchImpl: impl,
    });

    const hash = await api.publishText('hello');

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://clip.test/SyncClipboard.json');
    expect(calls[0].init.method).toBe('PUT');
    const body = JSON.parse(String(calls[0].init.body));
    expect(body).toMatchObject({ Type: 0, Text: 'hello', HasData: false, Hash: hash });
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe(
      'Basic ' + Buffer.from('u:p').toString('base64'),
    );
  });

  it('switches to the attachment channel above the 10240-char threshold', async () => {
    const { impl, calls } = fakeFetch(() => json({}));
    const api = new SyncClipboardApi({ baseUrl: 'https://clip.test', mode: 'direct', fetchImpl: impl });

    const long = 'a'.repeat(TEXT_TRANSFER_THRESHOLD + 10);
    const hash = await api.publishText(long);

    expect(calls.map((c) => c.init.method)).toEqual(['PUT', 'PUT']);
    expect(calls[0].url).toContain('/file/text_');
    expect(calls[1].url).toBe('https://clip.test/SyncClipboard.json');

    const body = JSON.parse(String(calls[1].init.body));
    expect(body.HasData).toBe(true);
    expect(body.Text).toHaveLength(TEXT_TRANSFER_THRESHOLD);
    expect(body.TransferDataHash).toBe(hash);
    expect(body.Size).toBe(long.length);
  });
});

describe('SyncClipboardApi error handling', () => {
  it('surfaces 401 as an ApiError', async () => {
    const { impl } = fakeFetch(() => new Response('nope', { status: 401 }));
    const api = new SyncClipboardApi({ baseUrl: 'https://clip.test', mode: 'direct', fetchImpl: impl });
    await expect(api.getProfile()).rejects.toBeInstanceOf(ApiError);
    await expect(api.getProfile()).rejects.toMatchObject({ status: 401 });
  });

  it('retries idempotent GETs on 5xx', async () => {
    let attempt = 0;
    const { impl, calls } = fakeFetch(() => {
      attempt += 1;
      return attempt < 3 ? new Response('boom', { status: 503 }) : json({ Type: 'Text', Hash: 'H' });
    });
    const api = new SyncClipboardApi({ baseUrl: 'https://clip.test', mode: 'direct', fetchImpl: impl, retries: 2 });
    const profile = await api.getProfile();
    expect(profile.hash).toBe('H');
    expect(calls).toHaveLength(3);
  });

  it('does not retry writes', async () => {
    let attempt = 0;
    const { impl, calls } = fakeFetch(() => {
      attempt += 1;
      return new Response('boom', { status: 500 });
    });
    const api = new SyncClipboardApi({ baseUrl: 'https://clip.test', mode: 'direct', fetchImpl: impl, retries: 3 });
    await expect(api.putProfile({ Type: 0, Text: 'x' })).rejects.toBeInstanceOf(ApiError);
    expect(calls).toHaveLength(1);
  });
});

describe('SyncClipboardApi history', () => {
  it('posts a multipart query with the expected fields', async () => {
    const { impl, calls } = fakeFetch(() => json([{ Type: 'Text', Hash: 'A' }]));
    const api = new SyncClipboardApi({ baseUrl: 'https://clip.test', mode: 'direct', fetchImpl: impl });

    const records = await api.queryHistory({ page: 2, types: 1, searchText: 'needle', starred: true });

    expect(records).toHaveLength(1);
    expect(records[0].type).toBe(0);
    const body = calls[0].init.body as FormData;
    expect(body.get('page')).toBe('2');
    expect(body.get('types')).toBe('1');
    expect(body.get('searchText')).toBe('needle');
    expect(body.get('starred')).toBe('true');
  });

  it('sends PascalCase patches and maps the response', async () => {
    const { impl, calls } = fakeFetch(() => json({ Type: 'Text', Hash: 'A', Starred: true, Version: 4 }));
    const api = new SyncClipboardApi({ baseUrl: 'https://clip.test', mode: 'direct', fetchImpl: impl });

    const updated = await api.patchHistory(0, 'A', { starred: true });

    expect(JSON.parse(String(calls[0].init.body))).toEqual({ Starred: true });
    expect(updated?.starred).toBe(true);
    expect(updated?.version).toBe(4);
  });

  it('encodes the profileId as Type-Hash', async () => {
    const { impl, calls } = fakeFetch(() => new Response(new Blob(['x']), { status: 200 }));
    const api = new SyncClipboardApi({ baseUrl: 'https://clip.test', mode: 'direct', fetchImpl: impl });
    await api.getHistoryData(2, 'DEADBEEF');
    expect(calls[0].url).toBe('https://clip.test/api/history/Image-DEADBEEF/data');
  });
});

describe('session mode', () => {
  it('omits the Authorization header and sends credentials: include', async () => {
    const { impl, calls } = fakeFetch(() => json({ mode: 'session', user: 'demo' }));
    const api = new SyncClipboardApi({ baseUrl: 'https://clip.test', mode: 'session', fetchImpl: impl });
    await api.getSession();
    expect(calls[0].url).toBe('https://clip.test/api/session');
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBeUndefined();
    expect(calls[0].init.credentials).toBe('include');
  });

  it('returns null when the endpoint is missing (plain static deployment)', async () => {
    const { impl } = fakeFetch(() => new Response('not found', { status: 404 }));
    const api = new SyncClipboardApi({ baseUrl: 'https://clip.test', mode: 'session', fetchImpl: impl });
    await expect(api.getSession()).resolves.toBeNull();
  });
});
