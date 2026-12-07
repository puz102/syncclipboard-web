/** 生成文档用界面截图。跑法：npm run build && node tests/e2e/shot.mjs */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const PORT = 8841;
const WEB_PORT = 8842;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const CRC = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i += 1) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return c ^ -1;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typed = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed) >>> 0);
  return Buffer.concat([len, typed, crc]);
}

function gradientPng(width, height) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  let o = 0;
  for (let y = 0; y < height; y += 1) {
    raw[o++] = 0;
    for (let x = 0; x < width; x += 1) {
      const t = x / width;
      const u = y / height;
      raw[o++] = Math.round(60 + t * 120);
      raw[o++] = Math.round(120 + u * 90);
      raw[o++] = Math.round(240 - t * 80);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex').toUpperCase();
const auth = 'Basic ' + Buffer.from('demo:demo').toString('base64');

async function seedText(text) {
  await fetch(BASE + '/SyncClipboard.json', {
    method: 'PUT',
    headers: { Authorization: auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ Type: 0, Hash: sha(Buffer.from(text, 'utf8')), Text: text, HasData: false }),
  });
}

async function seedBlob(buf, name, type, mime) {
  const hash = sha(buf);
  const fileName = hash + path.extname(name);
  await fetch(BASE + '/file/' + fileName, {
    method: 'PUT',
    headers: { Authorization: auth, 'Content-Type': mime },
    body: buf,
  });
  await fetch(BASE + '/SyncClipboard.json', {
    method: 'PUT',
    headers: { Authorization: auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      Type: type,
      Hash: hash,
      Text: name,
      HasData: true,
      DataName: fileName,
      TransferDataHash: hash,
      Size: buf.length,
    }),
  });
}

const procs = [];
let browser;

async function main() {
  procs.push(spawn(process.execPath, ['mock-server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), SCW_USER: 'demo', SCW_PASS: 'demo' },
    stdio: 'ignore',
  }));
  await sleep(1200);

  procs.push(spawn(process.execPath, ['bff/server.mjs'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(WEB_PORT),
      UPSTREAM: BASE,
      STATIC_DIR: path.join(ROOT, 'dist'),
      WEB_USER: 'demo',
      WEB_PASS: 'demo',
      SESSION_SECRET: 'screenshot-secret-0123456789abcdef',
      UPSTREAM_USER: 'demo',
      UPSTREAM_PASS: 'demo',
      COOKIE_SECURE: 'false',
      POLL_MS: '800',
    },
    stdio: 'ignore',
  }));
  await sleep(1200);

  await seedText('会议纪要 · 周三 14:00 评审网页版方案\n1) 浏览器直连服务端\n2) SSE 替代 SignalR\n3) 历史支持标签与星标');
  await seedText("SELECT id, name FROM users WHERE created_at > now() - interval '7 days';");
  await seedBlob(gradientPng(640, 360), 'design.png', 2, 'image/png');
  await seedBlob(Buffer.from('%PDF-1.4 quarterly report'), 'report.pdf', 1, 'application/pdf');
  await seedText('https://syncclipboard.top/ 官方文档');
  await seedText('const api = new SyncClipboardApi({ baseUrl, mode: "session" });');

  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    colorScheme: 'dark',
  });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${WEB_PORT}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-testid=login-user]');
  await page.fill('[data-testid=login-user]', 'demo');
  await page.fill('[data-testid=login-pass]', 'demo');
  await page.click('[data-testid=login-submit]');
  await page.waitForSelector('.item', { timeout: 15000 });
  await sleep(1200);
  await page.locator('.item').nth(1).click();
  await sleep(900);

  fs.mkdirSync(path.join(ROOT, 'docs'), { recursive: true });
  const out = path.join(ROOT, 'docs', 'screenshot.png');
  await page.screenshot({ path: out });
  console.log('saved', out, fs.statSync(out).size);

  // 移动端布局
  const mobile = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    colorScheme: 'dark',
    isMobile: true,
    hasTouch: true,
  });
  const mobilePage = await mobile.newPage();
  await mobilePage.goto(`http://127.0.0.1:${WEB_PORT}`, { waitUntil: 'domcontentloaded' });
  await mobilePage.waitForSelector('[data-testid=login-user]');
  await mobilePage.fill('[data-testid=login-user]', 'demo');
  await mobilePage.fill('[data-testid=login-pass]', 'demo');
  await mobilePage.click('[data-testid=login-submit]');
  // 手机上默认显示「剪贴板」区域，历史在另一个标签页里
  await mobilePage.waitForSelector('.composer', { timeout: 15000 });
  await sleep(1000);
  const mobileOut = path.join(ROOT, 'docs', 'screenshot-mobile.png');
  await mobilePage.screenshot({ path: mobileOut });
  console.log('saved', mobileOut, fs.statSync(mobileOut).size);
  await mobile.close();
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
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
    process.exit(process.exitCode ?? 0);
  });
