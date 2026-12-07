#!/usr/bin/env node
/**
 * SyncClipboard Web — BFF / 静态托管服务（零依赖）
 *
 * 职责：
 *  1. 托管 dist/ 静态文件（同源，彻底绕开服务端缺失的 CORS）
 *  2. 反向代理 /api、/file、/SyncClipboard.json 到 SyncClipboard 服务端
 *  3. 可选的会话鉴权：浏览器不接触服务端密码，BFF 用签名 cookie + 服务端注入 Basic
 *  4. /events SSE：把轮询搬到服务端，一个上游连接服务所有标签页
 *  5. 安全响应头（CSP / nosniff / frame-ancestors）与 gzip
 *
 * 环境变量：
 *  PORT=8080                监听端口
 *  UPSTREAM=http://127.0.0.1:5033
 *  STATIC_DIR=./dist
 *  WEB_USER / WEB_PASS      开启会话模式（不设置则纯代理，浏览器直发 Basic）
 *  SESSION_SECRET           会话签名密钥（会话模式必填，建议 32 字节随机）
 *  UPSTREAM_USER/PASS       代理时注入的上游凭据（可选）
 *  UPSTREAM_CA              https 上游的根证书（私有 CA / Origin CA）
 *  UPSTREAM_SERVERNAME      https 上游连的是 IP 时，用哪个域名做 SNI 与证书校验
 *  POLL_MS=3000             SSE 上游轮询间隔
 *  TLS_CERT / TLS_KEY       直接对外提供 HTTPS（例如 Cloudflare Full (strict) + Origin CA）
 */
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const UPSTREAM = new URL(process.env.UPSTREAM || 'http://127.0.0.1:5033');
const STATIC_DIR = path.resolve(process.env.STATIC_DIR || path.join(__dirname, '..', 'dist'));
const WEB_USER = process.env.WEB_USER || '';
const WEB_PASS = process.env.WEB_PASS || '';
const SESSION_SECRET = process.env.SESSION_SECRET || '';
const UPSTREAM_USER = process.env.UPSTREAM_USER || '';
const UPSTREAM_PASS = process.env.UPSTREAM_PASS || '';
const POLL_MS = Number(process.env.POLL_MS || 3000);
/**
 * 直接在本进程终结 TLS。
 * 适用场景：Cloudflare Full (strict) 回源，源站必须用 Origin CA 证书响应 443。
 * 只给证书路径，不复制内容，续期时替换文件 + 重启即可。
 */
const TLS_CERT = process.env.TLS_CERT || '';
const TLS_KEY = process.env.TLS_KEY || '';
/**
 * 上游是 https 且用的是私有 CA（Cloudflare 源服务器证书、自签、mkcert）时，
 * 把 CA 文件路径给它。不要用 NODE_TLS_REJECT_UNAUTHORIZED=0 关掉校验。
 */
const UPSTREAM_CA = process.env.UPSTREAM_CA || '';
/**
 * 上游是 https 但连的是 127.0.0.1 时，证书 SAN 通常只写了域名，不含 IP，
 * 直接连会报 ERR_TLS_CERT_ALTNAME_INVALID。给一个域名，用它做 SNI 并按它校验。
 */
const UPSTREAM_SERVERNAME = (process.env.UPSTREAM_SERVERNAME || '').trim();
/** 上游就在本机：连的是 127.0.0.1，证书里的域名对不上是必然的，主机名校验没有意义。 */
const UPSTREAM_LOOPBACK =
  UPSTREAM.hostname === '127.0.0.1' ||
  UPSTREAM.hostname === '::1' ||
  UPSTREAM.hostname === 'localhost' ||
  UPSTREAM.hostname === '[::1]';
const upstreamAgent = (() => {
  const needsAgent = UPSTREAM_CA || UPSTREAM_SERVERNAME || (UPSTREAM.protocol === 'https:' && UPSTREAM_LOOPBACK);
  if (!needsAgent) return undefined;
  const options = { keepAlive: true };
  if (UPSTREAM_CA) {
    try {
      options.ca = fs.readFileSync(UPSTREAM_CA);
    } catch (error) {
      console.error('[bff] 读取 UPSTREAM_CA 失败：' + (error instanceof Error ? error.message : String(error)));
      process.exit(1);
    }
  }
  if (UPSTREAM_SERVERNAME) {
    options.servername = UPSTREAM_SERVERNAME;
    options.checkServerIdentity = (hostname, cert) => tls.checkServerIdentity(UPSTREAM_SERVERNAME, cert);
  } else if (UPSTREAM_LOOPBACK) {
    // 仍然校验证书链（CA 必须是可信的），只跳过主机名匹配
    options.checkServerIdentity = () => undefined;
  }
  return new https.Agent(options);
})();
/**
 * 挂载在子路径下（例如 CDN 路由把 https://host/clip/* 转到本服务）。
 * 留空表示挂在根路径。源码与构建产物都不含任何域名，这个值只在部署时决定。
 */
const BASE_PATH = (() => {
  const raw = (process.env.BASE_PATH || '').trim().replace(/\/+$/, '');
  if (!raw || raw === '/') return '';
  return raw.startsWith('/') ? raw : '/' + raw;
})();

const SESSION_MODE = Boolean(WEB_USER && WEB_PASS);
if (SESSION_MODE && !SESSION_SECRET) {
  console.error('[bff] 会话模式需要 SESSION_SECRET（至少 16 字符）');
  process.exit(1);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'geolocation=(), microphone=(), camera=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "font-src 'self' data:",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; '),
};

/* ── 会话 cookie ───────────────────────────────────── */
function sign(value) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(value).digest('base64url');
}

const CRED_KEY = crypto.createHash('sha256').update('scw-cred:' + SESSION_SECRET).digest();

/** 会话里保存上游凭据时用 AES-256-GCM 加密，cookie 是 HttpOnly，JS 读不到。 */
function sealCreds(creds) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', CRED_KEY, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(creds), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url');
}

function openCreds(token) {
  try {
    const buf = Buffer.from(token, 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', CRED_KEY, buf.subarray(0, 12));
    decipher.setAuthTag(buf.subarray(12, 28));
    const plain = Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8');
    return JSON.parse(plain);
  } catch {
    return null;
  }
}

function makeSessionCookie(user, creds) {
  const payload = { u: user, exp: Date.now() + 30 * 864e5 };
  if (creds) payload.c = sealCreds(creds);
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${encoded}.${sign(encoded)}`;
}

function readSessionCookie(req) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name !== 'scw_session') continue;
    const token = rest.join('=');
    const [payload, signature] = token.split('.');
    if (!payload || !signature) return null;
    const expected = sign(payload);
    if (
      expected.length !== signature.length ||
      !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature))
    ) {
      return null;
    }
    try {
      const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      if (typeof data.exp !== 'number' || data.exp < Date.now()) return null;
      return data;
    } catch {
      return null;
    }
  }
  return null;
}

function sessionHeader(user, creds) {
  const secure = process.env.COOKIE_SECURE === 'false' ? '' : '; Secure';
  return `scw_session=${makeSessionCookie(user, creds)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 86400}${secure}`;
}

function clearHeader() {
  return 'scw_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0';
}

/* ── 响应工具 ─────────────────────────────────────── */
function sendJson(res, status, payload, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1_000_000) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function compressible(contentType) {
  return /^(text\/|application\/(json|javascript|manifest)|image\/svg)/.test(contentType || '');
}

function sendFile(req, res, filePath, status = 200) {
  fs.readFile(filePath, (error, buffer) => {
    if (error) {
      res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME[ext] || 'application/octet-stream';
    const headers = { ...SECURITY_HEADERS, 'Content-Type': contentType };
    headers['Cache-Control'] = filePath.includes(`${path.sep}assets${path.sep}`)
      ? 'public, max-age=31536000, immutable'
      : ext === '.html'
        ? 'no-cache'
        : 'public, max-age=3600';

    if (compressible(contentType) && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
      const gzipped = zlib.gzipSync(buffer, { level: 6 });
      headers['Content-Encoding'] = 'gzip';
      headers['Vary'] = 'Accept-Encoding';
      headers['Content-Length'] = gzipped.length;
      res.writeHead(status, headers);
      res.end(gzipped);
      return;
    }

    headers['Content-Length'] = buffer.length;
    res.writeHead(status, headers);
    res.end(buffer);
  });
}

/* ── 上游代理 ─────────────────────────────────────── */
/** 用服务端账号登录成功后，轮询等后台请求也用这套凭据。 */
let runtimeUpstreamAuth = null;

function basicFor(user, pass) {
  return 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64');
}

function upstreamAuthHeader(req) {
  const session = req ? readSessionCookie(req) : null;
  if (session && session.c) {
    const creds = openCreds(session.c);
    if (creds && creds.u) return basicFor(creds.u, creds.p);
  }
  if (runtimeUpstreamAuth) return runtimeUpstreamAuth;
  if (!UPSTREAM_USER) return null;
  return basicFor(UPSTREAM_USER, UPSTREAM_PASS);
}

/** 拿这组账号去问服务端：能读到 /SyncClipboard.json 就算有效。 */
function verifyUpstreamBasic(user, pass) {
  return upstreamGet('/SyncClipboard.json', { authorization: basicFor(user, pass) }).then(
    (response) => response.status >= 200 && response.status < 300,
  );
}

function proxy(req, res, upstreamPath, search) {
  const headers = { ...req.headers, host: UPSTREAM.host };
  delete headers.connection;
  delete headers['proxy-connection'];
  delete headers['keep-alive'];
  delete headers['transfer-encoding'];
  delete headers['upgrade'];

  const injected = upstreamAuthHeader(req);
  if (injected) headers.authorization = injected;

  const lib = UPSTREAM.protocol === 'https:' ? https : http;
  const upstreamReq = lib.request(
    {
      protocol: UPSTREAM.protocol,
      hostname: UPSTREAM.hostname,
      port: UPSTREAM.port,
      method: req.method,
      path: upstreamPath + (search || ''),
      headers,
      agent: UPSTREAM.protocol === 'https:' ? upstreamAgent : undefined,
    },
    (upstreamRes) => {
      const responseHeaders = { ...upstreamRes.headers };
      delete responseHeaders['transfer-encoding'];
      delete responseHeaders.connection;
      res.writeHead(upstreamRes.statusCode || 502, { ...SECURITY_HEADERS, ...responseHeaders });
      upstreamRes.pipe(res);
    },
  );

  upstreamReq.on('error', (error) => {
    if (!res.headersSent) {
      sendJson(res, 502, { error: 'upstream unreachable', detail: error.message });
    } else {
      res.destroy();
    }
  });

  req.pipe(upstreamReq);
}

/* ── SSE：把轮询搬到服务端 ────────────────────────── */
const sseClients = new Set();
let lastProfileSignature = null;

function broadcast(event, data) {
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClients) client.write(frame);
}

/** 用 http/https 模块发请求，这样 UPSTREAM_CA 才对上游生效（fetch 不认自定义 CA）。 */
function upstreamGet(pathname, headers = {}) {
  return new Promise((resolve, reject) => {
    const lib = UPSTREAM.protocol === 'https:' ? https : http;
    const request = lib.request(
      {
        protocol: UPSTREAM.protocol,
        hostname: UPSTREAM.hostname,
        port: UPSTREAM.port,
        path: pathname,
        method: 'GET',
        headers,
        agent: UPSTREAM.protocol === 'https:' ? upstreamAgent : undefined,
        ...(UPSTREAM.protocol === 'https:' && UPSTREAM_SERVERNAME ? { servername: UPSTREAM_SERVERNAME } : {}),
      },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () =>
          resolve({ status: response.statusCode || 0, body: Buffer.concat(chunks).toString('utf8') }),
        );
      },
    );
    request.on('error', reject);
    request.end();
  });
}

async function pollUpstream() {
  if (sseClients.size === 0) return;
  const headers = { accept: 'application/json' };
  const injected = upstreamAuthHeader();
  if (injected) headers.authorization = injected;
  try {
    const response = await upstreamGet('/SyncClipboard.json', headers);
    if (response.status < 200 || response.status >= 300) return;
    const profile = JSON.parse(response.body);
    const signature = `${profile.type ?? profile.Type}:${profile.hash ?? profile.Hash}:${profile.syncedAt ?? profile.SyncedAt ?? ''}`;
    if (signature !== lastProfileSignature) {
      lastProfileSignature = signature;
      broadcast('profile', profile);
    }
  } catch {
    /* 上游抖动时静默，下一次轮询继续 */
  }
}

setInterval(pollUpstream, POLL_MS).unref?.();
setInterval(() => broadcast('ping', { t: Date.now() }), 25000).unref?.();

function handleEvents(req, res) {
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': connected\n\n');
  sseClients.add(res);
  void pollUpstream();
  const timer = setInterval(() => res.write(': keepalive\n\n'), 25000);
  req.on('close', () => {
    clearInterval(timer);
    sseClients.delete(res);
  });
}

/* ── 静态资源 ─────────────────────────────────────── */
function serveStatic(req, res, rawPath) {
  let pathname = decodeURIComponent(rawPath);
  if (pathname === '/' || pathname === '') pathname = '/index.html';
  const target = path.join(STATIC_DIR, path.normalize(pathname).replace(/^([/\\])+/, ''));
  if (!target.startsWith(STATIC_DIR)) {
    res.writeHead(403, SECURITY_HEADERS);
    res.end('forbidden');
    return;
  }
  fs.stat(target, (error, stats) => {
    if (!error && stats.isFile()) {
      sendFile(req, res, target);
      return;
    }
    // SPA 回退
    sendFile(req, res, path.join(STATIC_DIR, 'index.html'));
  });
}

/* ── 路由 ─────────────────────────────────────────── */
function configPayload() {
  // 前端启动时读它：域名永远由部署环境决定，换服务器/换域名只改环境变量。
  return {
    mode: SESSION_MODE ? 'session' : 'direct',
    upstream: process.env.PUBLIC_UPSTREAM || null,
    lockUpstream: process.env.PUBLIC_LOCK_UPSTREAM !== 'false',
    title: process.env.PUBLIC_TITLE || null,
    locale: process.env.PUBLIC_LOCALE || null,
  };
}

async function handleRequest(req, res) {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  let pathname = url.pathname;

  if (pathname === '/healthz') {
    sendJson(res, 200, {
      ok: true,
      mode: SESSION_MODE ? 'session' : 'direct',
      upstream: UPSTREAM.origin,
      upstreamCa: Boolean(UPSTREAM_CA),
      basePath: BASE_PATH || '/',
      clients: sseClients.size,
    });
    return;
  }

  if (BASE_PATH) {
    if (pathname === BASE_PATH) {
      // 补斜杠，否则相对路径资源会解析到上一级
      res.writeHead(302, { Location: BASE_PATH + '/' + url.search });
      res.end();
      return;
    }
    if (!pathname.startsWith(BASE_PATH + '/')) {
      sendJson(res, 404, { error: 'not found', basePath: BASE_PATH + '/' });
      return;
    }
    pathname = pathname.slice(BASE_PATH.length);
  }

  if (pathname === '/config.json') {
    sendJson(res, 200, configPayload());
    return;
  }

  if (pathname === '/api/session') {
    if (req.method === 'GET') {
      const session = SESSION_MODE ? readSessionCookie(req) : null;
      sendJson(res, 200, {
        mode: SESSION_MODE ? 'session' : 'direct',
        user: session?.u ?? null,
        upstream: UPSTREAM.origin,
        hasUpstreamCreds: Boolean(session && session.c),
      });
      return;
    }
    if (req.method === 'POST') {
      if (!SESSION_MODE) {
        sendJson(res, 400, { error: 'session mode is disabled on this server' });
        return;
      }
      let body;
      try {
        body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      } catch {
        sendJson(res, 400, { error: 'invalid json' });
        return;
      }
      const isWebAccount =
        typeof body.user === 'string' && body.user === WEB_USER && body.pass === WEB_PASS;

      // 也接受服务端自己的账号：拿它去问一次上游，通了就把凭据封进会话
      let upstreamCreds = null;
      if (!isWebAccount) {
        const looksValid = typeof body.user === 'string' && body.user && typeof body.pass === 'string';
        if (looksValid && (await verifyUpstreamBasic(body.user, body.pass))) {
          upstreamCreds = { u: body.user, p: body.pass };
          runtimeUpstreamAuth = basicFor(body.user, body.pass);
        } else {
          sendJson(res, 401, { error: 'invalid credentials' });
          return;
        }
      }

      sendJson(
        res,
        200,
        { mode: 'session', user: body.user, upstream: Boolean(upstreamCreds) },
        { 'Set-Cookie': sessionHeader(body.user, upstreamCreds) },
      );
      return;
    }
    if (req.method === 'DELETE') {
      sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearHeader() });
      return;
    }
    sendJson(res, 405, { error: 'method not allowed' });
    return;
  }

  // 在网页里改服务端账号：先拿它问一次上游，通过后封进会话 cookie
  if (pathname === '/api/session/credentials') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'method not allowed' });
      return;
    }
    if (!SESSION_MODE) {
      sendJson(res, 400, { error: 'session mode is disabled on this server' });
      return;
    }
    const session = readSessionCookie(req);
    if (!session) {
      sendJson(res, 401, { error: 'unauthorized' });
      return;
    }
    let body;
    try {
      body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    } catch {
      sendJson(res, 400, { error: 'invalid json' });
      return;
    }
    if (typeof body.user !== 'string' || !body.user || typeof body.pass !== 'string') {
      sendJson(res, 400, { error: 'user and pass required' });
      return;
    }
    if (!(await verifyUpstreamBasic(body.user, body.pass))) {
      sendJson(res, 401, { error: 'invalid credentials' });
      return;
    }
    runtimeUpstreamAuth = basicFor(body.user, body.pass);
    sendJson(
      res,
      200,
      { ok: true, user: body.user },
      { 'Set-Cookie': sessionHeader(session.u, { u: body.user, p: body.pass }) },
    );
    return;
  }

  if (pathname === '/events') {
    if (SESSION_MODE && !readSessionCookie(req)) {
      sendJson(res, 401, { error: 'unauthorized' });
      return;
    }
    handleEvents(req, res);
    return;
  }

  const isApi = pathname.startsWith('/api/') || pathname.startsWith('/file/') || pathname === '/SyncClipboard.json';
  if (isApi) {
    if (SESSION_MODE && !readSessionCookie(req)) {
      sendJson(res, 401, { error: 'unauthorized' });
      return;
    }
    proxy(req, res, pathname, url.search);
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { error: 'method not allowed' });
    return;
  }

  serveStatic(req, res, pathname);
}

function createServer() {
  if (!TLS_CERT && !TLS_KEY) return { server: http.createServer(handleRequest), scheme: 'http' };
  if (!TLS_CERT || !TLS_KEY) {
    console.error('[bff] TLS_CERT 与 TLS_KEY 必须同时提供');
    process.exit(1);
  }
  try {
    const server = https.createServer(
      {
        cert: fs.readFileSync(TLS_CERT),
        key: fs.readFileSync(TLS_KEY),
        minVersion: 'TLSv1.2',
      },
      handleRequest,
    );
    return { server, scheme: 'https' };
  } catch (error) {
    console.error('[bff] 读取证书失败：' + (error instanceof Error ? error.message : String(error)));
    process.exit(1);
  }
}

const { server, scheme } = createServer();

server.listen(PORT, HOST, () => {
  console.log(`[bff] listening on ${scheme}://${HOST}:${PORT}`);
  console.log(`[bff] mode=${SESSION_MODE ? 'session' : 'direct'} upstream=${UPSTREAM.origin} static=${STATIC_DIR} base=${BASE_PATH || '/'}`);
  if (scheme === 'https') console.log(`[bff] tls cert=${TLS_CERT}`);
});
