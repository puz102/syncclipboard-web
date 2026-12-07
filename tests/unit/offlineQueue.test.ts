import { describe, expect, it, vi } from 'vitest';
import { MemoryQueueAdapter, OfflineQueue } from '../../src/core/offlineQueue';
import { ProfileType } from '../../src/core/types';
import type { SyncClipboardApi } from '../../src/core/api';

function fakeApi(overrides: Partial<SyncClipboardApi> = {}): SyncClipboardApi {
  return {
    publishText: vi.fn(async () => 'hash'),
    publishBlob: vi.fn(async () => 'hash'),
    ...overrides,
  } as unknown as SyncClipboardApi;
}

describe('OfflineQueue', () => {
  it('flushes in FIFO order', async () => {
    const adapter = new MemoryQueueAdapter();
    const queue = new OfflineQueue(adapter);
    const api = fakeApi();

    await queue.enqueueText('first');
    await queue.enqueueText('second');
    await queue.enqueueBlob(new Blob(['x']), 'a.png', ProfileType.Image);

    const result = await queue.flush(api);

    expect(result).toEqual({ sent: 3, failed: 0 });
    expect(queue.size).toBe(0);
    expect((api.publishText as ReturnType<typeof vi.fn>).mock.calls).toEqual([['first'], ['second']]);
    expect((api.publishBlob as ReturnType<typeof vi.fn>).mock.calls[0][1]).toBe('a.png');
  });

  it('stops at the first failure and keeps the rest', async () => {
    const queue = new OfflineQueue(new MemoryQueueAdapter());
    const publishText = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('network down'))
      .mockResolvedValue('hash');
    const api = fakeApi({ publishText: publishText as never });

    await queue.enqueueText('one');
    await queue.enqueueText('two');

    const first = await queue.flush(api);
    expect(first).toEqual({ sent: 0, failed: 1 });
    expect(queue.size).toBe(2);
    expect(queue.snapshot[0].attempts).toBe(1);
    expect(queue.snapshot[0].lastError).toContain('network down');

    const second = await queue.flush(api);
    expect(second.sent).toBe(2);
    expect(queue.size).toBe(0);
  });

  it('persists across instances through the adapter', async () => {
    const adapter = new MemoryQueueAdapter();
    const first = new OfflineQueue(adapter);
    await first.enqueueText('persisted');

    const second = new OfflineQueue(adapter);
    await second.hydrate();
    expect(second.size).toBe(1);
    expect(second.snapshot[0].text).toBe('persisted');
  });

  it('emits events for queued, flushed and failed items', async () => {
    const queue = new OfflineQueue(new MemoryQueueAdapter());
    const events: string[] = [];
    queue.on((event) => events.push(event.type));

    await queue.enqueueText('a');
    await queue.flush(fakeApi());
    expect(events).toEqual(['queued', 'flushed']);
  });

  it('ignores re-entrant flushes', async () => {
    const queue = new OfflineQueue(new MemoryQueueAdapter());
    let resolve: (value: string) => void = () => undefined;
    const slow = vi.fn(() => new Promise<string>((r) => { resolve = r; }));
    const api = fakeApi({ publishText: slow as never });
    await queue.enqueueText('slow');

    const first = queue.flush(api);
    const second = await queue.flush(api);
    expect(second).toEqual({ sent: 0, failed: 0 });
    resolve('done');
    expect((await first).sent).toBe(1);
  });
});
