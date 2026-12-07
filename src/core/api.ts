import { base64Utf8, extensionFor, sha256Hex } from './crypto';
import { ApiError } from './errors';
import {
  ProfileType,
  TEXT_TRANSFER_THRESHOLD,
  TYPE_NAMES,
  type Credentials,
  type HistoryPatch,
  type HistoryQuery,
  type HistoryRecord,
  type Profile,
  type ProfileTypeValue,
  type ServerInfo,
  type SessionInfo,
  type SessionMode,
} from './types';

export interface ApiOptions {
  baseUrl: string;
  mode: SessionMode;
  credentials?: Pick<Credentials, 'user' | 'pass'>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  retries?: number;
}

export interface RequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: BodyInit | null;
  signal?: AbortSignal;
  retries?: number;
}

const JSON_HEADERS = { 'Content-Type': 'application/json' };

function pick(source: Record<string, unknown> | null | undefined, name: string): unknown {
  if (!source) return undefined;
  if (name in source) return source[name];
  const lower = name.charAt(0).toLowerCase() + name.slice(1);
  if (lower in source) return source[lower];
  const upper = name.charAt(0).toUpperCase() + name.slice(1);
  if (upper in source) return source[upper];
  return undefined;
}

function toType(value: unknown): ProfileTypeValue {
  if (typeof value === 'number') return value as ProfileTypeValue;
  const index = TYPE_NAMES.indexOf(String(value) as (typeof TYPE_NAMES)[number]);
  return (index < 0 ? 0 : index) as ProfileTypeValue;
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function numOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** 服务端可能返回 camelCase 或 PascalCase，枚举可能是字符串或数字。 */
export function normalizeProfile(raw: unknown): Profile {
  const source = (raw ?? {}) as Record<string, unknown>;
  return {
    type: toType(pick(source, 'Type')),
    hash: str(pick(source, 'Hash')),
    text: str(pick(source, 'Text')),
    hasData: Boolean(pick(source, 'HasData')),
    dataName: (pick(source, 'DataName') as string | null) ?? null,
    transferDataHash: (pick(source, 'TransferDataHash') as string | null) ?? null,
    size: numOrNull(pick(source, 'Size')),
    syncedAt: (pick(source, 'SyncedAt') as string | null) ?? null,
  };
}

export function normalizeRecord(raw: unknown): HistoryRecord {
  const source = (raw ?? {}) as Record<string, unknown>;
  const tags = pick(source, 'Tags');
  return {
    hash: str(pick(source, 'Hash')),
    type: toType(pick(source, 'Type')),
    text: str(pick(source, 'Text')),
    title: (pick(source, 'Title') as string | null) ?? null,
    tags: Array.isArray(tags) ? (tags as string[]) : null,
    createTime: str(pick(source, 'CreateTime')),
    lastModified: str(pick(source, 'LastModified')),
    lastAccessed: str(pick(source, 'LastAccessed')),
    starred: Boolean(pick(source, 'Starred')),
    pinned: Boolean(pick(source, 'Pinned')),
    size: numOrNull(pick(source, 'Size')) ?? 0,
    hasData: Boolean(pick(source, 'HasData')),
    version: numOrNull(pick(source, 'Version')) ?? 0,
    isDeleted: Boolean(pick(source, 'IsDeleted')),
  };
}

export class SyncClipboardApi {
  readonly baseUrl: string;
  readonly mode: SessionMode;
  private readonly authHeader: string | null;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly retries: number;

  constructor(options: ApiOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.mode = options.mode;
    this.authHeader = options.credentials
      ? 'Basic ' + base64Utf8(`${options.credentials.user}:${options.credentials.pass}`)
      : null;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? 20000;
    this.retries = options.retries ?? 2;
  }

  private url(path: string): string {
    return this.baseUrl + (path.startsWith('/') ? path : '/' + path);
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    const headers: Record<string, string> = { ...(extra ?? {}) };
    if (this.authHeader) headers.Authorization = this.authHeader;
    return headers;
  }

  private async send(path: string, options: RequestOptions = {}): Promise<Response> {
    const method = (options.method ?? 'GET').toUpperCase();
    const idempotent = method === 'GET' || method === 'HEAD';
    const maxRetries = options.retries ?? (idempotent ? this.retries : 0);
    let attempt = 0;
    let lastError: unknown;

    while (attempt <= maxRetries) {
      const signals: AbortSignal[] = [];
      if (options.signal) signals.push(options.signal);
      if (typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal) {
        signals.push(AbortSignal.timeout(this.timeoutMs));
      }
      const signal = signals.length > 1 && 'any' in AbortSignal
        ? AbortSignal.any(signals)
        : signals[0];

      try {
        const response = await this.fetchImpl(this.url(path), {
          method,
          headers: this.headers(options.headers),
          body: options.body ?? undefined,
          signal,
          credentials: this.mode === 'session' ? 'include' : 'same-origin',
          cache: 'no-store',
        });

        if (response.ok) return response;
        if (response.status >= 500 && idempotent && attempt < maxRetries) {
          lastError = new ApiError(response.status, path, await safeText(response));
          await backoff(attempt);
          attempt += 1;
          continue;
        }
        throw new ApiError(response.status, path, await safeText(response));
      } catch (error) {
        const retriable = error instanceof TypeError && idempotent && attempt < maxRetries;
        if (!retriable) throw error;
        lastError = error;
        await backoff(attempt);
        attempt += 1;
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  private async json<T>(path: string, options?: RequestOptions): Promise<T> {
    const response = await this.send(path, options);
    const text = await response.text();
    if (!text) return null as T;
    return JSON.parse(text) as T;
  }

  /* ── 会话（BFF 模式） ─────────────────────────────── */
  async getSession(signal?: AbortSignal): Promise<SessionInfo | null> {
    try {
      return await this.json<SessionInfo>('/api/session', { signal });
    } catch {
      return null;
    }
  }

  async login(user: string, pass: string): Promise<SessionInfo> {
    return this.json<SessionInfo>('/api/session', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ user, pass }),
    });
  }

  async logout(): Promise<void> {
    await this.send('/api/session', { method: 'DELETE' });
  }

  /** 更新会话里的服务端凭据（BFF 会先拿它验证一次上游）。 */
  async updateUpstreamCredentials(user: string, pass: string): Promise<void> {
    await this.json<{ ok: boolean }>('/api/session/credentials', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ user, pass }),
    });
  }

  /* ── 元信息 ─────────────────────────────────────── */
  async getServerInfo(signal?: AbortSignal): Promise<ServerInfo> {
    const [version, capabilities] = await Promise.all([
      this.json<string>('/api/version', { signal }).catch(() => null),
      this.json<ServerInfo['capabilities']>('/api/capabilities', { signal }).catch(() => null),
    ]);
    return { version: typeof version === 'string' ? version : null, capabilities };
  }

  /* ── 当前剪贴板 ─────────────────────────────────── */
  async getProfile(signal?: AbortSignal): Promise<Profile> {
    return normalizeProfile(await this.json<unknown>('/SyncClipboard.json', { signal }));
  }

  async putProfile(dto: Record<string, unknown>, signal?: AbortSignal): Promise<void> {
    await this.send('/SyncClipboard.json', {
      method: 'PUT',
      headers: JSON_HEADERS,
      body: JSON.stringify(dto),
      signal,
    });
  }

  /* ── 附件通道 ───────────────────────────────────── */
  async putFile(name: string, blob: Blob, onProgress?: (ratio: number) => void): Promise<void> {
    if (typeof XMLHttpRequest !== 'undefined' && onProgress) {
      await this.uploadWithProgress(name, blob, onProgress);
      return;
    }
    await this.send('/file/' + encodeURIComponent(name), {
      method: 'PUT',
      headers: { 'Content-Type': blob.type || 'application/octet-stream' },
      body: blob,
    });
  }

  private uploadWithProgress(name: string, blob: Blob, onProgress: (ratio: number) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', this.url('/file/' + encodeURIComponent(name)));
      for (const [key, value] of Object.entries(this.headers())) xhr.setRequestHeader(key, value);
      xhr.setRequestHeader('Content-Type', blob.type || 'application/octet-stream');
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) onProgress(event.loaded / event.total);
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) resolve();
        else reject(new ApiError(xhr.status, '/file/' + name, xhr.responseText));
      };
      xhr.onerror = () => reject(new TypeError('upload failed'));
      xhr.ontimeout = () => reject(new DOMException('timeout', 'AbortError'));
      xhr.timeout = this.timeoutMs * 10;
      xhr.send(blob);
    });
  }

  async getFileBlob(name: string, signal?: AbortSignal): Promise<Blob> {
    const response = await this.send('/file/' + encodeURIComponent(name), { signal });
    return response.blob();
  }

  /* ── 发布 ───────────────────────────────────────── */
  async publishText(text: string, options: { onProgress?: (r: number) => void } = {}): Promise<string> {
    if (!text) throw new Error('text is empty');
    const hash = await sha256Hex(text);

    if (text.length > TEXT_TRANSFER_THRESHOLD) {
      const name = `text_${hash.slice(0, 16)}.txt`;
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      await this.putFile(name, blob, options.onProgress);
      await this.putProfile({
        Type: ProfileType.Text,
        Hash: hash,
        Text: text.slice(0, TEXT_TRANSFER_THRESHOLD),
        HasData: true,
        DataName: name,
        TransferDataHash: hash,
        Size: text.length,
      });
      return hash;
    }

    await this.putProfile({ Type: ProfileType.Text, Hash: hash, Text: text, HasData: false });
    return hash;
  }

  async publishBlob(
    blob: Blob,
    filename: string,
    type: ProfileTypeValue = ProfileType.File,
    onProgress?: (ratio: number) => void,
  ): Promise<string> {
    const hash = await sha256Hex(blob);
    const name = hash + extensionFor(filename, blob.type);
    await this.putFile(name, blob, onProgress);
    await this.putProfile({
      Type: type,
      Hash: hash,
      Text: filename || name,
      HasData: true,
      DataName: name,
      TransferDataHash: hash,
      Size: blob.size,
    });
    return hash;
  }

  /** 复用历史里已有的条目，不重复上传附件。 */
  async publishExisting(type: ProfileTypeValue, hash: string): Promise<void> {
    await this.putProfile({ Type: type, Hash: hash, HasData: false, Text: '' });
  }

  /* ── 历史 ───────────────────────────────────────── */
  async queryHistory(query: HistoryQuery = {}, signal?: AbortSignal): Promise<HistoryRecord[]> {
    const form = new FormData();
    form.append('page', String(query.page ?? 1));
    form.append('types', String(query.types ?? 15));
    if (query.searchText) form.append('searchText', query.searchText);
    if (query.searchTitles) form.append('searchTitles', 'true');
    if (query.starred !== null && query.starred !== undefined) form.append('starred', String(query.starred));
    if (query.onlyUntagged) form.append('onlyUntagged', 'true');
    if (query.tags && query.tags.length) form.append('tags', JSON.stringify(query.tags));
    if (query.sortByLastAccessed) form.append('sortByLastAccessed', 'true');
    if (query.before) form.append('before', query.before);
    if (query.after) form.append('after', query.after);
    if (query.modifiedAfter) form.append('modifiedAfter', query.modifiedAfter);

    const list = await this.json<unknown[]>('/api/history/query', { method: 'POST', body: form, signal });
    return Array.isArray(list) ? list.map(normalizeRecord) : [];
  }

  async getHistoryData(
    type: ProfileTypeValue,
    hash: string,
    signal?: AbortSignal,
  ): Promise<{ blob: Blob; hash: string | null }> {
    const response = await this.send(`/api/history/${TYPE_NAMES[type]}-${hash}/data`, { signal });
    return {
      blob: await response.blob(),
      hash: response.headers.get('X-SyncClipboard-Transfer-Data-Hash'),
    };
  }

  async patchHistory(type: ProfileTypeValue, hash: string, patch: HistoryPatch): Promise<HistoryRecord | null> {
    const body: Record<string, unknown> = {};
    if (patch.tags !== undefined) body.Tags = patch.tags;
    if (patch.title !== undefined) body.Title = patch.title;
    if (patch.starred !== undefined) body.Starred = patch.starred;
    if (patch.pinned !== undefined) body.Pinned = patch.pinned;
    if (patch.isDelete !== undefined) body.IsDelete = patch.isDelete;
    if (patch.version !== undefined) body.Version = patch.version;

    const raw = await this.json<unknown>(`/api/history/${TYPE_NAMES[type]}/${hash}`, {
      method: 'PATCH',
      headers: JSON_HEADERS,
      body: JSON.stringify(body),
    });
    return raw ? normalizeRecord(raw) : null;
  }

  async getStatistics(signal?: AbortSignal): Promise<Record<string, number> | null> {
    try {
      return await this.json<Record<string, number>>('/api/history/statistics', { signal });
    } catch {
      return null;
    }
  }

  async clearHistory(): Promise<{ deleted?: number } | null> {
    return this.json<{ deleted?: number }>('/api/history/clear', { method: 'DELETE' });
  }
}

async function safeText(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch {
    return '';
  }
}

function backoff(attempt: number): Promise<void> {
  const base = Math.min(2000, 250 * 2 ** attempt);
  return new Promise((resolve) => setTimeout(resolve, base + Math.random() * 120));
}
