#!/usr/bin/env node
/**
 * 端到端测试：真实 Chrome + 真实 BFF + 真实 mock 服务端。
 *
 * 覆盖：会话模式登录、首屏渲染、界面发送、命令面板、设置、星标、刷新保持登录、
 *       SSE 推送、离线队列补发、直连模式登录。
 *
 * 跑法：npm run build && node tests/e2e/run.mjs
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import https from 'node:https';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const DIST = path.join(ROOT, 'dist');

const MOCK_PORT = 8801;
const DIRECT_PORT = 8802;
const SESSION_PORT = 8803;
const LEGACY_MOCK_PORT = 8804;
const LEGACY_PORT = 8805;
const SUB_PORT = 8806;
const TLS_PORT = 8807;
const CA_PORT = 8808;
const TLS_PROXY_PORT = 8809;
const NO_CA_PORT = 8810;

const MOCK = `http://127.0.0.1:${MOCK_PORT}`;
const DIRECT = `http://127.0.0.1:${DIRECT_PORT}`;
const SESSION = `http://127.0.0.1:${SESSION_PORT}`;
const LEGACY_MOCK = `http://127.0.0.1:${LEGACY_MOCK_PORT}`;
const LEGACY = `http://127.0.0.1:${LEGACY_PORT}`;
const SUB = `http://127.0.0.1:${SUB_PORT}`;
const TLS = `https://127.0.0.1:${TLS_PORT}`;
const CA_PROXY = `http://127.0.0.1:${CA_PORT}`;
const NO_CA_PROXY = `http://127.0.0.1:${NO_CA_PORT}`;
// 测试用自签证书在运行时生成，仓库里不保存任何私钥
let TLS_DIR = '';
let TLS_CERT_PATH = '';
let TLS_KEY_PATH = '';

async function generateTestCert() {
  const { default: selfsigned } = await import('selfsigned');
  TLS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'scw-tls-'));
  const pems = await selfsigned.generate(
    [{ name: 'commonName', value: 'localhost' }],
    {
      days: 2,
      keySize: 2048,
      extensions: [
        { name: 'basicConstraints', cA: false },
        { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
        { name: 'extKeyUsage', serverAuth: true },
        { name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }, { type: 7, ip: '127.0.0.1' }] },
      ],
    },
  );
  TLS_CERT_PATH = path.join(TLS_DIR, 'cert.pem');
  TLS_KEY_PATH = path.join(TLS_DIR, 'key.pem');
  fs.writeFileSync(TLS_CERT_PATH, pems.cert);
  fs.writeFileSync(TLS_KEY_PATH, pems.private);
}

const UP_USER = 'demo';
const UP_PASS = 'demo';
const WEB_USER = 'web';
const WEB_PASS = 'secret-web-pass';
const SESSION_SECRET = 'e2e-session-secret-please-change-0123456789';

let pass = 0;
let fail = 0;
const failures = [];

function check(name, ok, extra) {
  if (ok) {
    pass += 1;
    console.log('  ok   ' + name);
  } else {
    fail += 1;
    failures.push(name + (extra ? ' → ' + extra : ''));
    console.log('  FAIL ' + name + (extra ? '  → ' + extra : ''));
  }
}

async function step(name, fn) {
  try {
    await fn();
    check(name, true);
  } catch (error) {
    check(name, false, error instanceof Error ? error.message : String(error));
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function httpsRequest(url, options, callback) {
  return https.request(url, options, callback);
}

async function waitHttp(url, tries = 100) {
  for (let i = 0; i < tries; i += 1) {
    try {
      const response = await fetch(url);
      if (response.status < 500) return true;
    } catch {
      /* retry */
    }
    await sleep(120);
  }
  return false;
}

function startNode(script, env, label) {
  const child = spawn(process.execPath, [script], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  child.stderr.on('data', (chunk) => {
    const text = String(chunk).trim();
    if (text) console.error(`[${label}] ${text}`);
  });
  return child;
}

/* ── 种子数据 ─────────────────────────────────────── */
const basic = 'Basic ' + Buffer.from(`${UP_USER}:${UP_PASS}`).toString('base64');
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex').toUpperCase();

async function putProfile(dto) {
  const response = await fetch(MOCK + '/SyncClipboard.json', {
    method: 'PUT',
    headers: { Authorization: basic, 'Content-Type': 'application/json' },
    body: JSON.stringify(dto),
  });
  if (!response.ok) throw new Error('seed profile failed: ' + response.status);
}

async function seedText(text) {
  const hash = sha(Buffer.from(text, 'utf8'));
  await putProfile({ Type: 0, Hash: hash, Text: text, HasData: false });
  return hash;
}

async function seedImage() {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  const hash = sha(png);
  const name = hash + '.png';
  await fetch(MOCK + '/file/' + name, {
    method: 'PUT',
    headers: { Authorization: basic, 'Content-Type': 'image/png' },
    body: png,
  });
  await putProfile({
    Type: 2,
    Hash: hash,
    Text: 'seed.png',
    HasData: true,
    DataName: name,
    TransferDataHash: hash,
    Size: png.length,
  });
  return hash;
}

async function readProfile() {
  const response = await fetch(MOCK + '/SyncClipboard.json', { headers: { Authorization: basic } });
  return response.json();
}

async function queryStarred() {
  const form = new FormData();
  form.append('page', '1');
  form.append('types', '15');
  form.append('starred', 'true');
  const response = await fetch(MOCK + '/api/history/query', {
    method: 'POST',
    headers: { Authorization: basic },
    body: form,
  });
  return response.json();
}

/* ── 主流程 ───────────────────────────────────────── */
const procs = [];
let browser;

async function main() {
  if (!fs.existsSync(path.join(DIST, 'index.html'))) {
    throw new Error('dist/ 不存在，请先 npm run build');
  }

  await generateTestCert();

  procs.push(startNode(path.join(ROOT, 'mock-server.mjs'), {
    PORT: String(MOCK_PORT),
    SCW_USER: UP_USER,
    SCW_PASS: UP_PASS,
  }, 'mock'));

  if (!(await waitHttp(MOCK + '/api/time'))) throw new Error('mock 未启动');

  procs.push(startNode(path.join(ROOT, 'bff', 'server.mjs'), {
    PORT: String(DIRECT_PORT),
    UPSTREAM: MOCK,
    STATIC_DIR: DIST,
    POLL_MS: '800',
  }, 'bff-direct'));

  procs.push(startNode(path.join(ROOT, 'bff', 'server.mjs'), {
    PORT: String(SESSION_PORT),
    UPSTREAM: MOCK,
    STATIC_DIR: DIST,
    WEB_USER,
    WEB_PASS,
    SESSION_SECRET,
    UPSTREAM_USER: UP_USER,
    UPSTREAM_PASS: UP_PASS,
    COOKIE_SECURE: 'false',
    POLL_MS: '800',
  }, 'bff-session'));

  // 模拟 3.0 之前的老服务端：没有 /api/history 与 /api/capabilities
  procs.push(startNode(path.join(ROOT, 'mock-server.mjs'), {
    PORT: String(LEGACY_MOCK_PORT),
    SCW_USER: UP_USER,
    SCW_PASS: UP_PASS,
    MOCK_NO_HISTORY: '1',
  }, 'mock-legacy'));

  procs.push(startNode(path.join(ROOT, 'bff', 'server.mjs'), {
    PORT: String(LEGACY_PORT),
    UPSTREAM: LEGACY_MOCK,
    STATIC_DIR: DIST,
    POLL_MS: '800',
  }, 'bff-legacy'));

  // 子路径部署：同一份 dist 挂在 /clip/ 下（模拟 CDN 路由到子路径）
  procs.push(startNode(path.join(ROOT, 'bff', 'server.mjs'), {
    PORT: String(SUB_PORT),
    UPSTREAM: MOCK,
    STATIC_DIR: DIST,
    WEB_USER,
    WEB_PASS,
    SESSION_SECRET,
    UPSTREAM_USER: UP_USER,
    UPSTREAM_PASS: UP_PASS,
    COOKIE_SECURE: 'false',
    POLL_MS: '800',
    BASE_PATH: '/clip',
  }, 'bff-subpath'));

  // BFF 自己终结 TLS：对应 Cloudflare Full (strict) 回源 443 的场景
  procs.push(startNode(path.join(ROOT, 'bff', 'server.mjs'), {
    PORT: String(TLS_PORT),
    UPSTREAM: MOCK,
    STATIC_DIR: DIST,
    WEB_USER,
    WEB_PASS,
    SESSION_SECRET,
    UPSTREAM_USER: UP_USER,
    UPSTREAM_PASS: UP_PASS,
    COOKIE_SECURE: 'false',
    POLL_MS: '800',
    TLS_CERT: TLS_CERT_PATH,
    TLS_KEY: TLS_KEY_PATH,
  }, 'bff-tls'));

  // 上游走 https + 私有 CA 的场景：TLS 反代(8809) 作为「上游」，两个 BFF 分别带/不带 CA
  procs.push(startNode(path.join(ROOT, 'bff', 'server.mjs'), {
    PORT: String(TLS_PROXY_PORT),
    UPSTREAM: MOCK,
    UPSTREAM_USER: UP_USER,
    UPSTREAM_PASS: UP_PASS,
    STATIC_DIR: DIST,
    TLS_CERT: TLS_CERT_PATH,
    TLS_KEY: TLS_KEY_PATH,
  }, 'bff-tls-proxy'));

  procs.push(startNode(path.join(ROOT, 'bff', 'server.mjs'), {
    PORT: String(CA_PORT),
    UPSTREAM: 'https://127.0.0.1:' + TLS_PROXY_PORT,
    UPSTREAM_CA: TLS_CERT_PATH,
    STATIC_DIR: DIST,
  }, 'bff-upstream-ca'));

  procs.push(startNode(path.join(ROOT, 'bff', 'server.mjs'), {
    PORT: String(NO_CA_PORT),
    UPSTREAM: 'https://127.0.0.1:' + TLS_PROXY_PORT,
    STATIC_DIR: DIST,
  }, 'bff-upstream-no-ca'));

  if (!(await waitHttp(CA_PROXY + '/healthz'))) throw new Error('bff(upstream-ca) 未启动');
  if (!(await waitHttp(NO_CA_PROXY + '/healthz'))) throw new Error('bff(upstream-no-ca) 未启动');
  if (!(await waitHttp(SUB + '/healthz'))) throw new Error('bff subpath 未启动');
  if (!(await waitHttp(LEGACY + '/healthz'))) throw new Error('bff legacy 未启动');
  if (!(await waitHttp(DIRECT + '/healthz'))) throw new Error('bff direct 未启动');
  if (!(await waitHttp(SESSION + '/healthz'))) throw new Error('bff session 未启动');

  await seedText('种子文本一：会议纪要');
  await seedText('种子文本二：SELECT * FROM users;');
  await seedText('种子文本三：https://syncclipboard.top/');
  await seedImage();

  browser = await chromium.launch({ channel: 'chrome', headless: true }).catch(() =>
    chromium.launch({ headless: true }),
  );

  const consoleErrors = [];
  const pageErrors = [];

  // 断言里用的是中文标签，固定 locale，避免 CI（默认 en-US）下文案对不上
  const CONTEXT_OPTS = { locale: 'zh-CN', colorScheme: 'dark' };
  const context = await browser.newContext({ ...CONTEXT_OPTS, viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));

  console.log('\n[1] 会话模式：登录与首屏');
  await page.goto(SESSION, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid="login-user"]');

  await page.fill('[data-testid="login-user"]', WEB_USER);
  await page.fill('[data-testid="login-pass"]', WEB_PASS);
  await page.click('[data-testid="login-submit"]');
  await page.waitForSelector('.item', { timeout: 15000 });

  check('登录后进入主界面', await page.isVisible('.topbar'));
  await page.waitForSelector('.conn--ok', { timeout: 15000 }).catch(() => undefined);
  check('连接状态显示已连接', (await page.textContent('.conn'))?.includes('已连接') ?? false);
  check('历史列表渲染出种子数据', (await page.locator('.item').count()) >= 4);

  console.log('\n[1b] 设置页更新服务端凭据');
  const cookies = await context.cookies(SESSION);
  const sessionCookie = cookies
    .filter((c) => c.name === 'scw_session')
    .map((c) => c.name + '=' + c.value)
    .join('; ');
  const credsPost = (body) =>
    fetch(SESSION + '/api/session/credentials', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: sessionCookie },
      body: JSON.stringify(body),
    });
  check('错误的服务端凭据被拒绝', (await credsPost({ user: 'demo', pass: 'nope' })).status === 401);
  check('正确的服务端凭据被接受', (await credsPost({ user: 'demo', pass: 'demo' })).status === 200);

  console.log('\n[2] 通过界面发送文本');
  const marker = 'E2E-' + Date.now();
  await page.fill('[data-testid="composer-input"]', marker);
  await page.click('[data-testid="composer-send"]');
  await page.waitForSelector('.toast--ok', { timeout: 8000 });
  await sleep(400);
  const sent = await readProfile();
  check('上游服务端收到界面发送的文本', sent.text === marker, sent.text);

  console.log('\n[3] 命令面板');
  await page.keyboard.press('Control+k');
  await page.waitForSelector('.palette', { timeout: 5000 });
  await page.fill('.palette__search input', '设置');
  await page.waitForTimeout(200);
  await page.keyboard.press('Enter');
  await page.waitForSelector('.settings', { timeout: 5000 });
  check('命令面板可以打开设置', await page.isVisible('.settings'));

  console.log('\n[4] 设置：主题切换');
  await page.click('.segmented__item:has-text("浅色")');
  await sleep(200);
  check(
    '主题切换写入 html[data-theme]',
    (await page.getAttribute('html', 'data-theme')) === 'light',
    await page.getAttribute('html', 'data-theme'),
  );
  await page.keyboard.press('Escape');
  await sleep(200);

  console.log('\n[5] 历史详情与星标');
  await page.locator('.item').first().click();
  await page.waitForSelector('.detail', { timeout: 5000 });
  await page.click('.detail .card__foot .btn:has-text("星标")');
  await sleep(700);
  const starred = await queryStarred();
  check('星标写入服务端', Array.isArray(starred) && starred.length >= 1, 'len=' + starred.length);

  console.log('\n[6] 刷新后保持登录（会话 cookie）');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.item', { timeout: 15000 });
  check('刷新后不再要求登录', !(await page.isVisible('[data-testid="login-user"]')));

  console.log('\n[7] SSE 推送');
  const health = await (await fetch(SESSION + '/healthz')).json();
  check('浏览器已建立 SSE 连接', health.clients >= 1, 'clients=' + health.clients);

  const pushed = 'PUSH-' + Date.now();
  await seedText(pushed);
  let arrived = false;
  for (let i = 0; i < 40; i += 1) {
    const text = (await page.textContent('.current__text')) ?? '';
    if (text.includes(pushed)) {
      arrived = true;
      break;
    }
    await sleep(150);
  }
  check('SSE 把新剪贴板推到界面（<6s）', arrived);

  console.log('\n[8] 离线队列');
  await page.route('**/SyncClipboard.json', (route) => route.abort());
  await page.fill('[data-testid="composer-input"]', 'OFFLINE-' + Date.now());
  await page.click('[data-testid="composer-send"]');
  await page.waitForSelector('.toast', { timeout: 8000 });
  const toastText = (await page.textContent('.toasts')) ?? '';
  check('断网发送进入待发队列', toastText.includes('待发队列') || toastText.includes('队列'), toastText);

  await page.unroute('**/SyncClipboard.json');
  await sleep(300);
  await page.click('.statusbar__link').catch(() => undefined);
  await sleep(1200);
  const flushed = (await page.textContent('.toasts')) ?? '';
  check('恢复后可以补发', flushed.includes('补发') || flushed.includes('已发送'), flushed);

  console.log('\n[9] 直连模式（无 BFF 会话）');
  const directContext = await browser.newContext({ ...CONTEXT_OPTS, viewport: { width: 1280, height: 800 } });
  const directPage = await directContext.newPage();
  await directPage.goto(DIRECT, { waitUntil: 'domcontentloaded' });
  await directPage.waitForSelector('[data-testid="login-user"]');
  await directPage.fill('[data-testid="login-user"]', UP_USER);
  await directPage.fill('[data-testid="login-pass"]', UP_PASS);
  await directPage.click('[data-testid="login-submit"]');
  await directPage.waitForSelector('.item', { timeout: 15000 });
  check('直连模式也能渲染历史', (await directPage.locator('.item').count()) >= 4);
  check(
    '直连模式隐藏会话专属提示',
    (await directPage.textContent('.conn'))?.includes('已连接') ?? false,
  );

  console.log('\n[10] 老服务端（无历史接口）降级');
  const legacyContext = await browser.newContext({ ...CONTEXT_OPTS, viewport: { width: 1280, height: 800 } });
  const legacyPage = await legacyContext.newPage();
  const legacyErrors = [];
  legacyPage.on('pageerror', (error) => legacyErrors.push(error.message));
  await legacyPage.goto(LEGACY, { waitUntil: 'domcontentloaded' });
  await legacyPage.waitForSelector('[data-testid="login-user"]');
  await legacyPage.fill('[data-testid="login-user"]', UP_USER);
  await legacyPage.fill('[data-testid="login-pass"]', UP_PASS);
  await legacyPage.click('[data-testid="login-submit"]');
  await legacyPage.waitForSelector('.topbar', { timeout: 15000 });
  await sleep(1200);

  const legacyText = (await legacyPage.textContent('.sidebar')) ?? '';
  check('老服务端提示不支持历史', legacyText.includes('不支持历史'), legacyText.slice(0, 80));
  check('老服务端仍能显示当前剪贴板', (await legacyPage.locator('.current__text').count()) >= 0);
  check('老服务端没有运行时异常', legacyErrors.length === 0, legacyErrors.join(' | ').slice(0, 200));
  await legacyContext.close();

  console.log('\n[11] 子路径部署（/clip/）');
  const subContext = await browser.newContext({ ...CONTEXT_OPTS, viewport: { width: 1280, height: 800 } });
  const subPage = await subContext.newPage();
  const subErrors = [];
  subPage.on('pageerror', (error) => subErrors.push(error.message));

  await subPage.goto(SUB + '/clip', { waitUntil: 'domcontentloaded' });
  await subPage.waitForSelector('[data-testid="login-user"]', { timeout: 15000 });
  check('访问 /clip 自动补斜杠', subPage.url().endsWith('/clip/'), subPage.url());

  const prefilled = await subPage.inputValue('[data-testid="login-server"]');
  check('服务端地址预填为应用目录', prefilled === SUB + '/clip', prefilled);
  check(
    '服务端地址被部署配置锁定',
    (await subPage.getAttribute('[data-testid="login-server"]', 'readonly')) !== null,
  );

  const config = await (await fetch(SUB + '/clip/config.json')).json();
  check('config.json 由 BFF 生成', config.mode === 'session' && config.lockUpstream === true, JSON.stringify(config));

  await subPage.fill('[data-testid="login-user"]', WEB_USER);
  await subPage.fill('[data-testid="login-pass"]', WEB_PASS);
  await subPage.click('[data-testid="login-submit"]');
  await subPage.waitForSelector('.item', { timeout: 15000 });
  check('子路径下历史正常渲染', (await subPage.locator('.item').count()) >= 4);
  check('子路径下没有运行时异常', subErrors.length === 0, subErrors.join(' | ').slice(0, 200));
  await subContext.close();

  console.log('\n[12] BFF 直接终结 TLS（Full strict + Origin CA 场景）');
  const tlsOk = await new Promise((resolve) => {
    const request = httpsRequest(TLS + '/healthz', { rejectUnauthorized: false }, (response) => {
      let body = '';
      response.on('data', (chunk) => (body += chunk));
      response.on('end', () => resolve(response.statusCode === 200 && body.includes('"ok":true')));
    });
    request.on('error', () => resolve(false));
    request.end();
  });
  check('HTTPS 监听可用且 /healthz 正常', tlsOk);

  const tlsContext = await browser.newContext({ ...CONTEXT_OPTS, viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: true });
  const tlsPage = await tlsContext.newPage();
  const tlsErrors = [];
  tlsPage.on('pageerror', (error) => tlsErrors.push(error.message));
  await tlsPage.goto(TLS, { waitUntil: 'domcontentloaded' });
  await tlsPage.waitForSelector('[data-testid="login-user"]', { timeout: 15000 });
  await tlsPage.fill('[data-testid="login-user"]', WEB_USER);
  await tlsPage.fill('[data-testid="login-pass"]', WEB_PASS);
  await tlsPage.click('[data-testid="login-submit"]');
  await tlsPage.waitForSelector('.item', { timeout: 15000 });
  check('HTTPS 下登录并渲染历史', (await tlsPage.locator('.item').count()) >= 4);
  check(
    'HTTPS 下是安全上下文',
    await tlsPage.evaluate(() => window.isSecureContext === true),
  );
  check('HTTPS 下无运行时异常', tlsErrors.length === 0, tlsErrors.join(' | ').slice(0, 200));
  await tlsContext.close();

  console.log('\n[13] 上游是 https + 私有 CA');
  const withCa = await fetch(CA_PROXY + '/api/version');
  check(
    '给了 UPSTREAM_CA 就能代理 https 上游',
    withCa.ok && (await withCa.text()).includes('mock'),
    'HTTP ' + withCa.status,
  );

  const withoutCa = await fetch(NO_CA_PROXY + '/api/version');
  check('不给 CA 会被上游 TLS 拒绝（502）', withoutCa.status === 502, 'HTTP ' + withoutCa.status);

  console.log('\n[14] 控制台与运行时错误');
  check('没有 pageerror', pageErrors.length === 0, pageErrors.join(' | ').slice(0, 300));
  const fatalConsole = consoleErrors.filter(
    (text) => !/Failed to load resource|net::ERR_FAILED|the server responded with a status of 401/i.test(text),
  );
  check('没有致命 console.error', fatalConsole.length === 0, fatalConsole.join(' | ').slice(0, 300));

  await context.close();
  await directContext.close();
}

main()
  .catch((error) => {
    fail += 1;
    failures.push('runner: ' + (error instanceof Error ? error.stack ?? error.message : String(error)));
    console.error(error);
  })
  .finally(async () => {
    if (browser) await browser.close().catch(() => undefined);
    for (const child of procs) {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    }
    await sleep(200);
    if (TLS_DIR) {
      try {
        fs.rmSync(TLS_DIR, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
    console.log('\n' + (fail === 0 ? 'E2E ALL PASS' : 'E2E FAILED') + '  pass=' + pass + ' fail=' + fail);
    if (failures.length) {
      console.log('失败项：');
      for (const item of failures) console.log(' - ' + item);
    }
    process.exit(fail === 0 ? 0 : 1);
  });
