#!/usr/bin/env node
/**
 * SyncClipboard Web — 本地模拟服务端（零依赖）
 *
 * 用途：不装 .NET 也能把网页客户端完整跑起来，同时验证协议实现是否正确。
 * 行为对齐 SyncClipboard.Server.Core：
 *   - Basic 认证（401 + WWW-Authenticate）
 *   - JSON 输出 camelCase、枚举序列化为字符串（与 ASP.NET Core 默认一致）
 *   - /SyncClipboard.json 的去重、哈希校验、附件移动
 *   - /api/history 的 multipart 新建与查询
 *
 * 用法：
 *   node mock-server.mjs            # http://127.0.0.1:8787  demo/demo
 *   SCW_USER=a SCW_PASS=b PORT=9000 node mock-server.mjs
 */
import http from 'node:http';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const USER = process.env.SCW_USER || 'demo';
const PASS = process.env.SCW_PASS || 'demo';
/** 模拟 3.0 之前的老服务端：没有 /api/history 与 /api/capabilities。 */
const NO_HISTORY = process.env.MOCK_NO_HISTORY === '1';

const TYPE_NAMES = ['Text', 'File', 'Image', 'Group'];

/* ── 存储 ─────────────────────────────────────────── */
const staging = new Map();   // 上传中转：name -> Buffer
const store = new Map();     // 持久附件："Type-HASH" -> { buf, name, hash }
const history = new Map();   // "Type-HASH" -> record(camelCase)
let profile = { type: 'Text', hash: '', text: '', hasData: false, dataName: null, transferDataHash: null, size: null, syncedAt: null };

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex').toUpperCase();
const now = () => new Date().toISOString();
const rid = (type, hash) => type + '-' + hash;

/* ── HTTP 小工具 ──────────────────────────────────── */
function send(res, code, body, headers = {}) {
  const h = Object.assign({}, headers);
  if (body === undefined || body === null) { res.writeHead(code, h); return res.end(); }
  if (Buffer.isBuffer(body)) { res.writeHead(code, Object.assign({ 'Content-Length': body.length }, h)); return res.end(body); }
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(code, Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, h));
  res.end(text);
}

const unauthorized = (res) => send(res, 401, { error: 'unauthorized' }, { 'WWW-Authenticate': 'Basic realm="SyncClipboard"' });

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function authed(req) {
  const h = req.headers.authorization || '';
  if (!/^basic /i.test(h)) return false;
  let cred = '';
  try { cred = Buffer.from(h.slice(6).trim(), 'base64').toString('utf8'); } catch { return false; }
  const i = cred.indexOf(':');
  if (i < 0) return false;
  return cred.slice(0, i) === USER && cred.slice(i + 1) === PASS;
}

function parseMultipart(buf, boundary) {
  const delim = Buffer.from('--' + boundary);
  const parts = [];
  let idx = buf.indexOf(delim);
  while (idx !== -1) {
    const next = buf.indexOf(delim, idx + delim.length);
    if (next === -1) break;
    let part = buf.subarray(idx + delim.length, next);
    if (part.subarray(0, 2).toString() === '\r\n') part = part.subarray(2);
    if (part.length >= 2 && part.subarray(part.length - 2).toString() === '\r\n') part = part.subarray(0, part.length - 2);
    if (part.length) {
      const hEnd = part.indexOf('\r\n\r\n');
      if (hEnd !== -1) {
        const head = part.subarray(0, hEnd).toString('utf8');
        const body = part.subarray(hEnd + 4);
        const name = /name="([^"]*)"/.exec(head)?.[1];
        const filename = /filename="([^"]*)"/.exec(head)?.[1];
        if (name) parts.push({ name, filename, body });
      }
    }
    idx = next;
  }
  return parts;
}

function fieldsToMap(parts) {
  const meta = {};
  let file = null;
  for (const p of parts) {
    if (p.filename !== undefined) file = p;
    else meta[p.name] = p.body.toString('utf8');
  }
  return { meta, file };
}

const bool = (v) => String(v).toLowerCase() === 'true';
/** 服务端 JSON 绑定大小写不敏感（ASP.NET Core 默认），这里保持一致。 */
const pick = (o, name) => {
  if (!o) return undefined;
  const P = name.charAt(0).toUpperCase() + name.slice(1);
  return name in o ? o[name] : (P in o ? o[P] : undefined);
};
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

/* ── 业务：发布剪贴板 ─────────────────────────────── */
function publish(dto) {
  dto = {
    type: pick(dto, 'type'), hash: pick(dto, 'hash'), text: pick(dto, 'text'),
    hasData: pick(dto, 'hasData'), dataName: pick(dto, 'dataName'),
    transferDataHash: pick(dto, 'transferDataHash'), size: pick(dto, 'size'),
  };
  const type = TYPE_NAMES.includes(dto.type) ? dto.type : TYPE_NAMES[num(dto.type)] || 'Text';
  const hash = String(dto.hash || '').toUpperCase();

  if (hash) {
    const existing = history.get(rid(type, hash));
    if (existing) {
      profile = {
        type, hash, text: existing.text, hasData: existing.hasData,
        dataName: existing.hasData ? existing.dataName : null,
        transferDataHash: existing.hasData ? existing.hash : null,
        size: existing.size, syncedAt: now(),
      };
      return { ok: true };
    }
  }

  if (dto.hasData) {
    const name = dto.dataName;
    if (!name) return { code: 400, msg: 'DataName cannot be null or empty when HasData is true' };
    const buf = staging.get(name);
    if (!buf) return { code: 404, msg: 'Transfer data file not found' };
    const actual = sha256(buf);
    if (dto.transferDataHash && actual !== String(dto.transferDataHash).toUpperCase()) {
      return { code: 400, msg: 'Hash is not match data.' };
    }
    staging.delete(name);
    store.set(rid(type, hash), { buf, name, hash: actual });
    profile = { type, hash, text: dto.text || '', hasData: true, dataName: name, transferDataHash: actual, size: buf.length, syncedAt: now() };
  } else {
    if (hash && sha256(Buffer.from(dto.text || '', 'utf8')) !== hash) {
      return { code: 400, msg: 'Inline data does not match the profile hash.' };
    }
    profile = { type, hash: hash || sha256(Buffer.from(dto.text || '', 'utf8')), text: dto.text || '', hasData: false, dataName: null, transferDataHash: null, size: (dto.text || '').length, syncedAt: now() };
  }

  const key = rid(type, profile.hash);
  const prev = history.get(key);
  history.set(key, {
    tags: prev?.tags || null,
    title: prev?.title || null,
    hash: profile.hash,
    text: profile.text,
    type,
    createTime: prev?.createTime || now(),
    lastModified: now(),
    lastAccessed: now(),
    starred: prev?.starred || false,
    pinned: prev?.pinned || false,
    size: profile.size,
    hasData: profile.hasData,
    version: (prev?.version || 0) + 1,
    isDeleted: false,
  });
  return { ok: true };
}

/* ── 业务：新建历史 ───────────────────────────────── */
function addHistory(meta, file, declaredHash) {
  const type = meta.type || 'Text';
  if (!TYPE_NAMES.includes(type)) return { code: 400, msg: 'Type is invalid or missing' };
  const hash = String(meta.hash || '').toUpperCase();
  if (!hash) return { code: 400, msg: 'hash is required' };
  if (!file && declaredHash) return { code: 400, msg: 'X-SyncClipboard-Transfer-Data-Hash cannot be set without transfer data' };

  if (file) {
    const actual = sha256(file.body);
    if (declaredHash && declaredHash.toUpperCase() !== actual) {
      return { code: 422, msg: 'History transfer data is invalid' };
    }
    store.set(rid(type, hash), { buf: file.body, name: file.filename || 'data.bin', hash: actual });
  }

  const rec = {
    tags: meta.tags ? JSON.parse(meta.tags) : null,
    title: meta.title || null,
    hash,
    text: meta.text || '',
    type,
    createTime: meta.createTime || now(),
    lastModified: meta.lastModified || now(),
    lastAccessed: meta.lastAccessed || now(),
    starred: bool(meta.starred),
    pinned: bool(meta.pinned),
    size: num(meta.size),
    hasData: !!file,
    version: num(meta.version),
    isDeleted: bool(meta.isDeleted),
  };
  history.set(rid(type, hash), rec);
  return { ok: true, rec };
}

/* ── 静态文件 ─────────────────────────────────────── */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon',
};

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.join(__dirname, path.normalize(rel).replace(/^([/\\])+/, ''));
  if (!file.startsWith(__dirname)) return send(res, 403, 'forbidden');
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, 'not found');
    send(res, 200, buf, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  });
}

/* ── 路由 ─────────────────────────────────────────── */
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  const p = url.pathname;
  const m = req.method.toUpperCase();

  try {
    // 静态资源不需要认证（方便直接打开页面）
    if (!p.startsWith('/api') && p !== '/SyncClipboard.json' && !p.startsWith('/file')) {
      return serveStatic(req, res, p);
    }

    if (!authed(req)) return unauthorized(res);

    if (p === '/api/time') return send(res, 200, now());
    if (p === '/api/version') return send(res, 200, JSON.stringify('3.0.0-mock'));
    if (p === '/api/capabilities') {
      if (NO_HISTORY) return send(res, 404, { error: 'not found' });
      return send(res, 200, { historySync: true, historyTags: true, historyTitle: true });
    }

    if (NO_HISTORY && p.startsWith('/api/history')) {
      return send(res, 404, { error: 'not found' });
    }

    if (p === '/SyncClipboard.json') {
      if (m === 'GET') return send(res, 200, profile);
      if (m === 'PUT') {
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        const r = publish(body);
        if (!r.ok) return send(res, r.code || 400, { error: r.msg });
        return send(res, 200, {});
      }
      return send(res, 405, 'method not allowed');
    }

    if (p.startsWith('/file/')) {
      const name = decodeURIComponent(p.slice('/file/'.length));
      if (name.includes('/') || name.includes('\\')) return send(res, 400, 'bad name');
      if (m === 'PUT') {
        staging.set(name, await readBody(req));
        return send(res, 200, {});
      }
      if (m === 'GET' || m === 'HEAD') {
        for (const v of store.values()) if (v.name === name) return send(res, 200, v.buf, { 'Content-Type': 'application/octet-stream' });
        const s = staging.get(name);
        if (s) return send(res, 200, s, { 'Content-Type': 'application/octet-stream' });
        return send(res, 404, 'not found');
      }
      return send(res, 405, 'method not allowed');
    }

    if (p === '/api/history/query' && m === 'POST') {
      const boundary = /boundary=(.+)$/.exec(req.headers['content-type'] || '')?.[1];
      const { meta } = fieldsToMap(parseMultipart(await readBody(req), boundary));
      let list = [...history.values()].filter((r) => !r.isDeleted);

      if (meta.searchText) {
        const q = meta.searchText.toLowerCase();
        list = list.filter((r) => (r.text || '').toLowerCase().includes(q) || (meta.searchTitles && (r.title || '').toLowerCase().includes(q)));
      }
      const types = meta.types !== undefined ? num(meta.types) : 15;
      list = list.filter((r) => (types & (1 << TYPE_NAMES.indexOf(r.type))) !== 0);
      if (meta.starred !== undefined) list = list.filter((r) => r.starred === bool(meta.starred));
      if (bool(meta.onlyUntagged)) list = list.filter((r) => !r.tags || !r.tags.length);
      if (meta.tags) {
        const want = JSON.parse(meta.tags);
        if (want.length) list = list.filter((r) => (r.tags || []).some((t) => want.includes(t)));
      }
      if (meta.before) list = list.filter((r) => new Date(r.createTime) < new Date(meta.before));
      if (meta.after) list = list.filter((r) => new Date(r.createTime) >= new Date(meta.after));

      list.sort((a, b) => new Date(b.lastAccessed) - new Date(a.lastAccessed));
      const page = Math.max(1, num(meta.page) || 1);
      return send(res, 200, list.slice((page - 1) * 50, page * 50));
    }

    if (p === '/api/history' && m === 'POST') {
      const boundary = /boundary=(.+)$/.exec(req.headers['content-type'] || '')?.[1];
      const { meta, file } = fieldsToMap(parseMultipart(await readBody(req), boundary));
      const declared = req.headers['x-syncclipboard-transfer-data-hash'];
      const r = addHistory(meta, file, declared);
      if (!r.ok) return send(res, r.code, { error: r.msg });
      return send(res, 200, r.rec);
    }

    if (p === '/api/history/statistics' && m === 'GET') {
      const list = [...history.values()].filter((r) => !r.isDeleted);
      return send(res, 200, {
        totalCount: list.length,
        textCount: list.filter((r) => r.type === 'Text').length,
        imageCount: list.filter((r) => r.type === 'Image').length,
        fileCount: list.filter((r) => r.type === 'File').length,
        totalSize: list.reduce((s, r) => s + (r.size || 0), 0),
      });
    }

    if (p === '/api/history/clear' && m === 'DELETE') {
      const n = history.size;
      history.clear(); store.clear(); staging.clear();
      return send(res, 200, { deleted: n });
    }

    const dataMatch = /^\/api\/history\/([^/]+)\/data$/.exec(p);
    if (dataMatch) {
      const rec = history.get(dataMatch[1]);
      if (!rec) return send(res, 404, 'not found');
      const v = store.get(dataMatch[1]);
      if (!v) return send(res, 404, 'not found');
      return send(res, 200, v.buf, {
        'Content-Type': 'application/octet-stream',
        'X-SyncClipboard-Transfer-Data-Hash': v.hash,
      });
    }

    const patchMatch = /^\/api\/history\/([^/]+)\/([^/]+)$/.exec(p);
    if (patchMatch && (m === 'PATCH' || m === 'GET')) {
      const key = rid(patchMatch[1], patchMatch[2]);
      const rec = history.get(key);
      if (!rec) return send(res, 404, 'not found');
      if (m === 'GET') return send(res, 200, rec);
      const dto = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const g = (k) => pick(dto, k);
      if (g('tags') !== undefined) rec.tags = g('tags');
      if (g('title') !== undefined) rec.title = g('title');
      if (g('starred') !== undefined) rec.starred = g('starred');
      if (g('pinned') !== undefined) rec.pinned = g('pinned');
      if (g('isDelete') !== undefined) rec.isDeleted = g('isDelete');
      rec.lastModified = now();
      rec.version += 1;
      return send(res, 200, rec);
    }

    if (m === 'OPTIONS') {
      return send(res, 204, null, {
        'Access-Control-Allow-Origin': req.headers.origin || '*',
        'Access-Control-Allow-Methods': 'GET,PUT,POST,PATCH,DELETE,OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization,Content-Type,X-SyncClipboard-Transfer-Data-Hash',
        'Access-Control-Max-Age': '600',
      });
    }

    return send(res, 404, { error: 'not found: ' + p });
  } catch (e) {
    console.error('[mock] error', p, e);
    return send(res, 500, { error: String(e && e.message ? e.message : e) });
  }
});

server.listen(PORT, HOST, () => {
  console.log('[mock] SyncClipboard Web mock listening on http://' + HOST + ':' + PORT);
  console.log('[mock] user=' + USER + ' pass=' + PASS + '  → 打开上面地址即可登录');
});
