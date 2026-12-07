#!/usr/bin/env node
/**
 * SyncClipboard Web — 部署体检 / 对接诊断
 *
 * 在你已经跑着 SyncClipboard 服务端的机器上执行，它会告诉你：
 *   1. 域名、TLS、连通性与延迟是否正常
 *   2. Basic 认证是否可用（含错误凭据是否被正确拒绝）
 *   3. 服务端版本与能力（有没有历史接口，决定网页版能否显示历史区）
 *   4. 当前剪贴板是否可读
 *   5. 是否放行了跨域（决定必须同源反代，还是可以前后端分离）
 *   6. 可选：上传通道吞吐
 * 最后给出推荐拓扑和可直接粘贴的配置。
 *
 * 两种模式：
 *   服务端体检（默认）：检查 SyncClipboard 服务端本身
 *   网页端体检（--client）：检查部署好的网页客户端整条链路
 *
 * 用法：
 *   node scripts/doctor.mjs --upstream https://clip.example.com --user admin --pass secret
 *   node scripts/doctor.mjs --client https://webclip.example.com
 *   node scripts/doctor.mjs --client https://127.0.0.1:5034 --insecure   # 自签证书时
 */
import dns from 'node:dns/promises';
import net from 'node:net';
import crypto from 'node:crypto';
import httpLib from 'node:http';
import httpsLib from 'node:https';

const args = process.argv.slice(2);
function arg(name, fallback = '') {
  const index = args.indexOf('--' + name);
  if (index >= 0 && args[index + 1] && !args[index + 1].startsWith('--')) return args[index + 1];
  const inline = args.find((item) => item.startsWith('--' + name + '='));
  return inline ? inline.split('=').slice(1).join('=') : fallback;
}
const flag = (name) => args.includes('--' + name);

const UPSTREAM = (arg('upstream') || process.env.UPSTREAM || '').replace(/\/+$/, '');
const USER = arg('user') || process.env.UPSTREAM_USER || '';
const PASS = arg('pass') || process.env.UPSTREAM_PASS || '';
const DO_UPLOAD = flag('upload');
const CLIENT = arg('client') || '';
const DISCOVER = flag('discover');
const DISCOVER_HOST = arg('host') || '127.0.0.1';
const DISCOVER_PORTS = (arg('ports') || '5032,5033,5034,8080')
  .split(',')
  .map((item) => Number(item.trim()))
  .filter((item) => Number.isFinite(item) && item > 0);
if (flag('insecure')) process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

if (!UPSTREAM && !CLIENT && !DISCOVER) {
  console.error('用法:');
  console.error('  node scripts/doctor.mjs --upstream https://clip.example.com --user <user> --pass <pass> [--upload]');
  console.error('  node scripts/doctor.mjs --client https://webclip.example.com [--insecure]');
  console.error('  node scripts/doctor.mjs --discover [--host 127.0.0.1] [--ports 5032,5033]');
  process.exit(2);
}

let url = null;
if (UPSTREAM || CLIENT) {
  try {
    url = new URL(UPSTREAM || CLIENT);
  } catch {
    console.error('无法解析地址：' + (UPSTREAM || CLIENT));
    process.exit(2);
  }
}

const OK = '\u2713';
const BAD = '\u2717';
const SKIP = '\u2298';
const INFO = '\u2022';
const results = [];
let blocking = 0;

function line(label, ok, detail) {
  const mark = ok === true ? OK : ok === 'skip' ? SKIP : ok === 'info' ? INFO : BAD;
  const pad = label + ' '.repeat(Math.max(1, 14 - [...label].length * 2));
  console.log(`  ${mark} ${pad}${detail}`);
  results.push({ label, ok, detail });
  if (ok === false) blocking += 1;
}

const authHeader = USER ? 'Basic ' + Buffer.from(`${USER}:${PASS}`).toString('base64') : null;

async function timedFetch(path, init = {}) {
  const started = performance.now();
  const response = await fetch(new URL(path, url), init);
  return { response, ms: Math.round(performance.now() - started) };
}

function section(title) {
  console.log('\n' + title);
}

async function checkNetwork() {
  section('[1] 网络与 TLS');
  const host = url.hostname;
  const isIp = net.isIP(host) !== 0;

  if (!isIp) {
    try {
      const records = await dns.lookup(host, { all: true });
      line('DNS', true, records.map((r) => `${r.address} (${r.family === 6 ? 'IPv6' : 'IPv4'})`).join(', '));
    } catch (error) {
      line('DNS', false, `解析失败：${error.code || error.message}`);
      return false;
    }
  } else {
    line('DNS', 'skip', '直接使用 IP');
  }

  try {
    const { response, ms } = await timedFetch('/api/time', { signal: AbortSignal.timeout(10000) });
    line('连通性', true, `${url.origin} · 首次响应 ${ms}ms · HTTP ${response.status}`);
    if (url.protocol === 'https:') {
      line('TLS', true, '握手成功（证书校验由 fetch 完成）');
    } else {
      line('TLS', 'skip', '使用 http:// —— 生产环境务必上 HTTPS，否则浏览器剪贴板 API 会被禁用');
    }
    return true;
  } catch (error) {
    line('连通性', false, `${error.cause?.code || error.name}: ${error.message}`);
    return false;
  }
}

async function checkAuth() {
  section('[2] 认证');
  if (!authHeader) {
    line('凭据', 'skip', '未提供 --user/--pass，跳过认证检查');
    return;
  }

  try {
    const anonymous = await timedFetch('/SyncClipboard.json', { signal: AbortSignal.timeout(10000) });
    if (anonymous.response.status === 401) {
      line('匿名访问', true, '401 已正确拒绝');
    } else if (anonymous.response.status === 200) {
      line('匿名访问', false, '未认证也能读剪贴板——请检查服务端是否开启了认证');
    } else {
      line('匿名访问', 'skip', `HTTP ${anonymous.response.status}`);
    }
  } catch (error) {
    line('匿名访问', false, error.message);
  }

  try {
    const wrong = await timedFetch('/SyncClipboard.json', {
      headers: { Authorization: 'Basic ' + Buffer.from(`${USER}:definitely-wrong`).toString('base64') },
      signal: AbortSignal.timeout(10000),
    });
    line('错误凭据', wrong.response.status === 401 ? true : false, `HTTP ${wrong.response.status}`);
  } catch (error) {
    line('错误凭据', false, error.message);
  }

  try {
    const { response, ms } = await timedFetch('/SyncClipboard.json', {
      headers: { Authorization: authHeader },
      signal: AbortSignal.timeout(10000),
    });
    if (response.ok) {
      const profile = await response.json();
      line('正确凭据', true, `HTTP 200 · ${ms}ms · 当前类型 ${profile.type ?? profile.Type ?? '?'}`);
      return profile;
    }
    line('正确凭据', false, `HTTP ${response.status}：检查用户名密码`);
  } catch (error) {
    line('正确凭据', false, error.message);
  }
  return null;
}

async function checkCapabilities() {
  section('[3] 服务端能力');
  let version = null;
  try {
    const { response } = await timedFetch('/api/version', { headers: authHeader ? { Authorization: authHeader } : {} });
    if (response.ok) version = (await response.text()).replace(/"/g, '');
  } catch {
    /* ignore */
  }
  line('版本', version ? true : 'skip', version ?? '接口不存在（可能是很老的版本）');

  let caps = null;
  try {
    const { response } = await timedFetch('/api/capabilities', { headers: authHeader ? { Authorization: authHeader } : {} });
    if (response.ok) caps = await response.json();
  } catch {
    /* ignore */
  }

  let history = Boolean(caps?.historySync);
  if (!caps) {
    const form = new FormData();
    form.append('page', '1');
    form.append('types', '15');
    try {
      const { response } = await timedFetch('/api/history/query', {
        method: 'POST',
        headers: authHeader ? { Authorization: authHeader } : {},
        body: form,
        signal: AbortSignal.timeout(10000),
      });
      history = response.ok;
      line('历史接口', history, history ? `探测通过（${response.status}）` : `HTTP ${response.status}：网页版将隐藏历史区`);
    } catch (error) {
      line('历史接口', false, error.message);
    }
  } else {
    line('历史接口', history, history ? '已声明 historySync' : '服务端声明不支持历史');
    if (history) {
      line('历史标签', Boolean(caps.historyTags), caps.historyTags ? '可用' : '不可用');
      line('历史标题', Boolean(caps.historyTitle), caps.historyTitle ? '可用' : '不可用');
    }
  }
  return { version, history };
}

async function checkCors() {
  section('[4] 跨域（CORS）');
  try {
    const { response } = await timedFetch('/SyncClipboard.json', {
      headers: {
        ...(authHeader ? { Authorization: authHeader } : {}),
        Origin: 'https://web.example.com',
      },
      signal: AbortSignal.timeout(10000),
    });
    const allow = response.headers.get('access-control-allow-origin');
    if (allow) {
      line('CORS', true, `Access-Control-Allow-Origin: ${allow}`);
    } else {
      // 未放行是 SyncClipboard 的默认状态，不是错误：它只决定拓扑选 B
      line('CORS', 'info', '未放行（默认状态）→ 必须同源反代，见下方拓扑 B');
    }
    const expose = response.headers.get('access-control-expose-headers');
    if (allow && !/X-SyncClipboard-Transfer-Data-Hash/i.test(expose ?? '')) {
      line('暴露响应头', false, '缺少 Access-Control-Expose-Headers: X-SyncClipboard-Transfer-Data-Hash');
    }
  } catch (error) {
    line('CORS', false, error.message);
  }
}

async function checkUpload() {
  section('[5] 上传通道');
  if (!DO_UPLOAD) {
    line('上传', 'skip', '加 --upload 开启（会写入一个 256KB 的探测文件）');
    return;
  }
  const payload = crypto.randomBytes(256 * 1024);
  const name = `doctor-probe-${Date.now()}.bin`;
  try {
    const started = performance.now();
    const { response } = await timedFetch('/file/' + name, {
      method: 'PUT',
      headers: { ...(authHeader ? { Authorization: authHeader } : {}), 'Content-Type': 'application/octet-stream' },
      body: payload,
      signal: AbortSignal.timeout(60000),
    });
    const ms = Math.max(1, Math.round(performance.now() - started));
    if (!response.ok) {
      line('上传', false, `HTTP ${response.status}`);
      return;
    }
    const mbps = ((payload.length * 8) / ms / 1000).toFixed(2);
    line('上传', true, `256KB 用时 ${ms}ms（≈${mbps} Mbps）· 文件 ${name} 留在服务端中转区`);
  } catch (error) {
    line('上传', false, error.message);
  }
}

function recommendation({ history }) {
  section('[6] 建议');
  const corsOk = results.find((r) => r.label === 'CORS')?.ok === true;
  const topology = corsOk ? 'C' : 'B';
  const origin = url.origin;

  if (topology === 'B') {
    console.log('  推荐拓扑 B：同源反代（浏览器只和你的域名说话，跨域问题消失）');
    console.log('');
    console.log('  nginx（放在服务端机器上，dist 目录由 npm run build 产出）：');
    console.log('  ─────────────────────────────────────────────');
    console.log(`  server {`);
    console.log(`      listen 443 ssl http2;`);
    console.log(`      server_name <你的域名>;`);
    console.log(`      root /var/www/syncclipboard-web;`);
    console.log(`      index index.html;`);
    console.log(`      client_max_body_size 2048m;`);
    console.log('');
    console.log(`      location / { try_files $uri $uri/ /index.html; }`);
    console.log('');
    console.log(`      location ~ ^/(api|file)/ {`);
    console.log(`          proxy_pass ${origin};`);
    console.log(`          proxy_set_header Host $host;`);
    console.log(`          proxy_set_header Authorization $http_authorization;`);
    console.log(`          proxy_request_buffering off;`);
    console.log(`      }`);
    console.log('');
    console.log(`      location = /SyncClipboard.json {`);
    console.log(`          proxy_pass ${origin};`);
    console.log(`          proxy_set_header Host $host;`);
    console.log(`          proxy_set_header Authorization $http_authorization;`);
    console.log(`          add_header Cache-Control "no-store" always;`);
    console.log(`      }`);
    console.log(`  }`);
    console.log('  ─────────────────────────────────────────────');
    console.log('  或者用 BFF（多一层 Node，但浏览器不接触服务端密码，且有 SSE 实时推送）：');
    console.log(`    UPSTREAM=${origin} WEB_USER=... WEB_PASS=... SESSION_SECRET=... node bff/server.mjs`);
  } else {
    console.log('  推荐拓扑 C：服务端已放行跨域，前端可以独立域名部署');
    console.log(`  在网页版登录页填 ${origin} 即可；若要 SSE，仍建议走 BFF。`);
  }

  if (!history) {
    console.log('');
    console.log('  注意：该服务端没有历史接口，网页版会自动隐藏历史区（当前剪贴板收发不受影响）。');
  }

  console.log('');
  console.log(`  体检结论：${blocking === 0 ? '全部通过，可以部署' : blocking + ' 项需要注意（见上方 \u2717）'}`);
}

/* ── 网页端链路体检 ─────────────────────────────── */
const ERROR_HINTS = [
  [/\b52[1234]\b/, '521/522/523/524 = 回源连不上：端口没监听、防火墙拦了，或 Cloudflare 回源 IP/端口填错'],
  [/\b52[56]\b/, '525/526 = 回源 TLS 失败：证书不是 Cloudflare Origin CA、SAN 不含该域名，或那个端口其实是 http'],
  [/\b50[24]\b/, '502/504 = BFF 起来了但连不上上游：检查 UPSTREAM 与 SyncClipboard 服务端是否在跑'],
  [/\b404\b/, '404 = 路径没对上：BASE_PATH 与访问路径不一致，或 dist 没拷全'],
  [/\b401\b/, '401 = 认证没通过：会话模式需要先登录，直连模式需要 Basic 凭据'],
];

function explain(text) {
  for (const [pattern, hint] of ERROR_HINTS) if (pattern.test(String(text))) return hint;
  return null;
}

async function runClientChecks(target) {
  const base = target.replace(/\/+$/, '');
  console.log('SyncClipboard Web — 网页端链路体检');
  console.log('目标：' + base + '\n');

  let html = '';
  section('[1] 边缘与静态入口');
  try {
    const started = performance.now();
    const response = await fetch(base + '/', { signal: AbortSignal.timeout(15000) });
    const ms = Math.round(performance.now() - started);
    const server = response.headers.get('server') || '';
    const ray = response.headers.get('cf-ray');
    html = await response.text();
    line('首页', response.ok, `HTTP ${response.status} · ${ms}ms`);
    line('边缘', ray ? true : 'info', ray ? `Cloudflare 已代理（cf-ray ${ray}）` : `未看到 cf-ray，server=${server || '?'}`);
  } catch (error) {
    line('首页', false, error.message);
    const hint = explain(error.message);
    if (hint) console.log('      ' + hint);
    return;
  }

  section('[2] BFF 健康检查');
  let health = null;
  try {
    const response = await fetch(base + '/healthz', { signal: AbortSignal.timeout(15000) });
    health = response.ok ? await response.json() : null;
    line('healthz', Boolean(health?.ok), health ? `mode=${health.mode} base=${health.basePath} upstream=${health.upstream}` : `HTTP ${response.status}`);
  } catch (error) {
    line('healthz', false, error.message);
  }

  section('[3] 运行期配置');
  try {
    const response = await fetch(base + '/config.json', { signal: AbortSignal.timeout(15000), cache: 'no-store' });
    if (response.ok) {
      const config = await response.json();
      line('config.json', true, `mode=${config.mode} lockUpstream=${config.lockUpstream}`);
    } else {
      line('config.json', 'info', `HTTP ${response.status}（纯静态部署没有这个文件是正常的）`);
    }
  } catch (error) {
    line('config.json', false, error.message);
  }

  section('[4] 静态资源');
  const asset = /(?:src|href)="\.\/assets\/([^"]+)"/.exec(html);
  if (!asset) {
    line('资源引用', false, '首页里找不到 ./assets/ 引用（可能是缓存的旧产物或反向代理改写了路径）');
  } else {
    line('资源引用', true, './assets/' + asset[1] + '（相对路径，子路径部署也能用）');
    try {
      const response = await fetch(base + '/assets/' + asset[1], { signal: AbortSignal.timeout(20000) });
      line('资源可达', response.ok, `HTTP ${response.status} · ${response.headers.get('content-type') || ''}`);
    } catch (error) {
      line('资源可达', false, error.message);
    }
  }

  section('[5] 上游代理');
  try {
    const response = await fetch(base + '/api/version', { signal: AbortSignal.timeout(15000) });
    if (response.ok) {
      line('API 代理', true, `/api/version → ${(await response.text()).replace(/"/g, '')}`);
    } else if (response.status === 401) {
      line('API 代理', true, '401（会话模式，鉴权生效，属正常）');
    } else {
      line('API 代理', false, `HTTP ${response.status}`);
      const hint = explain(response.status);
      if (hint) console.log('      ' + hint);
    }
  } catch (error) {
    line('API 代理', false, error.message);
  }

  try {
    const response = await fetch(base + '/SyncClipboard.json', { signal: AbortSignal.timeout(15000) });
    if (response.status === 401) {
      line('剪贴板接口', true, '401（未登录时正确拒绝）');
    } else if (response.ok) {
      const profile = await response.json();
      line('剪贴板接口', true, `HTTP 200 · 当前类型 ${profile.type ?? profile.Type ?? '?'}`);
    } else {
      line('剪贴板接口', false, `HTTP ${response.status}`);
      const hint = explain(response.status);
      if (hint) console.log('      ' + hint);
    }
  } catch (error) {
    line('剪贴板接口', false, error.message);
  }

  section('[6] 结论');
  if (blocking === 0) {
    console.log('  链路通：DNS → Cloudflare → 源站 TLS → BFF → SyncClipboard 服务端全部正常。');
    console.log('  浏览器打开 ' + base + ' 登录即可。');
  } else {
    console.log(`  ${blocking} 项失败，按上面的提示逐层排查。`);
    for (const result of results.filter((item) => item.ok === false)) {
      const hint = explain(result.detail);
      console.log('  - ' + result.label + '：' + result.detail + (hint ? '\n    ' + hint : ''));
    }
  }
}

/* ── 自动发现本机上游 ───────────────────────────── */
function probe(urlString, insecure) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(urlString);
    } catch {
      return resolve(null);
    }
    const lib = parsed.protocol === 'https:' ? httpsLib : httpLib;
    const request = lib.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method: 'GET',
        headers: authHeader ? { Authorization: authHeader } : {},
        rejectUnauthorized: !insecure,
        timeout: 2500,
      },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () =>
          resolve({ status: response.statusCode || 0, body: Buffer.concat(chunks).toString('utf8') }),
        );
      },
    );
    request.on('timeout', () => {
      request.destroy();
      resolve(null);
    });
    request.on('error', () => resolve(null));
    request.end();
  });
}

async function runDiscovery() {
  console.log('SyncClipboard Web — 本机上游探测');
  console.log('目标：' + DISCOVER_HOST + ' 端口 ' + DISCOVER_PORTS.join(', ') + '\n');

  const found = [];
  for (const port of DISCOVER_PORTS) {
    const httpUrl = 'http://' + DISCOVER_HOST + ':' + port;
    const httpsUrl = 'https://' + DISCOVER_HOST + ':' + port;

    // 401 也说明「这是个 SyncClipboard 服务端，只是要认证」，同样算命中
    const plain = await probe(httpUrl + '/api/version', false);
    if (plain && (plain.status === 200 || plain.status === 401)) {
      const version = plain.status === 200 ? plain.body.replace(/"/g, '') : null;
      found.push({ port, scheme: 'http', version, needsAuth: plain.status === 401, ca: false });
      console.log('  \u2713 ' + port + '  http   ' + (version ? '版本 ' + version : '需要认证（401）'));
      continue;
    }

    const secure = await probe(httpsUrl + '/api/version', true);
    if (secure && (secure.status === 200 || secure.status === 401)) {
      const trusted = await probe(httpsUrl + '/api/version', false);
      const version = secure.status === 200 ? secure.body.replace(/"/g, '') : null;
      found.push({ port, scheme: 'https', version, needsAuth: secure.status === 401, ca: !trusted });
      console.log(
        '  \u2713 ' + port + '  https  ' + (version ? '版本 ' + version : '需要认证（401）') +
        (trusted ? '（公共 CA，无需额外配置）' : '（私有 CA，需要 --upstream-ca）'),
      );
      continue;
    }

    console.log('  \u00b7 ' + port + '  无响应或不是 SyncClipboard');
  }

  console.log('');
  if (found.length === 0) {
    console.log('  没发现可用的上游。确认 SyncClipboard 服务端在跑，或用 --ports 指定端口。');
    process.exit(1);
  }

  console.log('推荐写法：');
  for (const item of found) {
    const base = item.scheme + '://' + DISCOVER_HOST + ':' + item.port;
    const parts = ['--upstream ' + base];
    if (item.scheme === 'https' && item.ca) parts.push('--upstream-ca /path/to/origin-ca.pem');
    if (item.needsAuth) parts.push('--user <用户名> --pass <密码>');
    console.log('  ' + parts.join(' '));
  }
  console.log('');
  console.log('  提示：同机部署优先用 http 那个端口，省掉一次 TLS 校验；');
  console.log('        只保留了 https 端口时，加 --upstream-ca 指向签发它的 CA 文件即可。');
}

async function main() {
  if (DISCOVER) {
    await runDiscovery();
    process.exit(0);
  }
  if (CLIENT) {
    await runClientChecks(CLIENT);
    process.exit(blocking === 0 ? 0 : 1);
  }
  console.log('SyncClipboard Web — 部署体检');
  console.log('目标：' + url.origin);

  const reachable = await checkNetwork();
  if (!reachable) {
    section('结论');
    console.log('  目标不可达，先确认地址、端口、防火墙与反向代理。');
    process.exit(1);
  }

  await checkAuth();
  const { history } = await checkCapabilities();
  await checkCors();
  await checkUpload();
  recommendation({ history });

  process.exit(blocking === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error('体检失败：', error);
  process.exit(1);
});
