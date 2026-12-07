import { ProfileType, type ProfileTypeValue } from './types';
import type { SyncClipboardApi } from './api';

export interface QueueItem {
  id: string;
  kind: 'text' | 'blob';
  text?: string;
  blob?: Blob;
  filename?: string;
  profileType?: ProfileTypeValue;
  createdAt: number;
  attempts: number;
  lastError?: string;
}

export interface QueueAdapter {
  load(): Promise<QueueItem[]>;
  save(items: QueueItem[]): Promise<void>;
}

export class MemoryQueueAdapter implements QueueAdapter {
  private items: QueueItem[] = [];
  async load(): Promise<QueueItem[]> {
    return [...this.items];
  }
  async save(items: QueueItem[]): Promise<void> {
    this.items = [...items];
  }
}

const DB_NAME = 'syncclipboard-web';
const STORE = 'outbox';

export class IdbQueueAdapter implements QueueAdapter {
  private open(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async load(): Promise<QueueItem[]> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const request = tx.objectStore(STORE).get('items');
      request.onsuccess = () => resolve((request.result as QueueItem[] | undefined) ?? []);
      request.onerror = () => reject(request.error);
    });
  }

  async save(items: QueueItem[]): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(items, 'items');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
}

export type QueueEvent =
  | { type: 'queued'; item: QueueItem }
  | { type: 'flushed'; item: QueueItem }
  | { type: 'failed'; item: QueueItem; error: unknown };

export class OfflineQueue {
  private adapter: QueueAdapter;
  private items: QueueItem[] = [];
  private listeners = new Set<(event: QueueEvent) => void>();
  private flushing = false;
  private counter = 0;

  constructor(adapter: QueueAdapter = new MemoryQueueAdapter()) {
    this.adapter = adapter;
  }

  on(listener: (event: QueueEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: QueueEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  async hydrate(): Promise<void> {
    try {
      this.items = await this.adapter.load();
    } catch {
      this.items = [];
    }
  }

  get size(): number {
    return this.items.length;
  }

  get snapshot(): QueueItem[] {
    return [...this.items];
  }

  private newId(): string {
    this.counter += 1;
    return `${Date.now().toString(36)}-${this.counter}`;
  }

  async enqueueText(text: string): Promise<QueueItem> {
    return this.push({ id: this.newId(), kind: 'text', text, createdAt: Date.now(), attempts: 0 });
  }

  async enqueueBlob(blob: Blob, filename: string, profileType: ProfileTypeValue): Promise<QueueItem> {
    return this.push({
      id: this.newId(),
      kind: 'blob',
      blob,
      filename,
      profileType,
      createdAt: Date.now(),
      attempts: 0,
    });
  }

  private async push(item: QueueItem): Promise<QueueItem> {
    this.items = [...this.items, item];
    await this.persist();
    this.emit({ type: 'queued', item });
    return item;
  }

  private async persist(): Promise<void> {
    try {
      await this.adapter.save(this.items);
    } catch {
      /* 存储不可用（隐私模式 / 配额）时退化为内存队列 */
    }
  }

  /** 按入队顺序补发；遇到失败立即停止，保留剩余条目等下次重试。 */
  async flush(api: SyncClipboardApi): Promise<{ sent: number; failed: number }> {
    if (this.flushing) return { sent: 0, failed: 0 };
    this.flushing = true;
    let sent = 0;
    let failed = 0;
    try {
      while (this.items.length) {
        const item = this.items[0];
        try {
          if (item.kind === 'text' && item.text !== undefined) {
            await api.publishText(item.text);
          } else if (item.kind === 'blob' && item.blob) {
            await api.publishBlob(item.blob, item.filename ?? 'clipboard.bin', item.profileType ?? ProfileType.File);
          }
          this.items = this.items.slice(1);
          await this.persist();
          sent += 1;
          this.emit({ type: 'flushed', item });
        } catch (error) {
          const updated: QueueItem = {
            ...item,
            attempts: item.attempts + 1,
            lastError: error instanceof Error ? error.message : String(error),
          };
          this.items = [updated, ...this.items.slice(1)];
          await this.persist();
          failed += 1;
          this.emit({ type: 'failed', item: updated, error });
          break;
        }
      }
    } finally {
      this.flushing = false;
    }
    return { sent, failed };
  }

  async clear(): Promise<void> {
    this.items = [];
    await this.persist();
  }
}
