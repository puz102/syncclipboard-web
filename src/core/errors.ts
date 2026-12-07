export type ErrorKind =
  | 'auth'
  | 'forbidden'
  | 'notfound'
  | 'conflict'
  | 'server'
  | 'network'
  | 'timeout'
  | 'protocol'
  | 'unknown';

export class ApiError extends Error {
  readonly status: number;
  readonly path: string;
  readonly body: string;

  constructor(status: number, path: string, body: string) {
    super(`${path} → ${status}${body ? ' ' + body.slice(0, 200) : ''}`);
    this.name = 'ApiError';
    this.status = status;
    this.path = path;
    this.body = body;
  }
}

export interface ClassifiedError {
  kind: ErrorKind;
  status: number | null;
  detail: string;
}

export function classifyError(error: unknown): ClassifiedError {
  if (error instanceof ApiError) {
    const kind: ErrorKind =
      error.status === 401 ? 'auth'
        : error.status === 403 ? 'forbidden'
        : error.status === 404 ? 'notfound'
        : error.status === 409 ? 'conflict'
        : error.status === 422 ? 'protocol'
        : error.status >= 500 ? 'server'
        : 'unknown';
    return { kind, status: error.status, detail: error.message };
  }
  if (error instanceof DOMException && error.name === 'AbortError') {
    return { kind: 'timeout', status: null, detail: 'request aborted' };
  }
  if (error instanceof TypeError) {
    // fetch 在跨域被拦、DNS 失败、断网时统一抛 TypeError，无法进一步区分
    return { kind: 'network', status: null, detail: error.message };
  }
  return { kind: 'unknown', status: null, detail: error instanceof Error ? error.message : String(error) };
}

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}
