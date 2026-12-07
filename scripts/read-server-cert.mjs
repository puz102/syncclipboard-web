#!/usr/bin/env node
/**
 * 从 SyncClipboard 服务端的 appsettings.json 里读出 TLS 证书路径。
 *
 * 支持三种写法（大小写不敏感、容忍尾逗号与注释）：
 *   1. Kestrel:Certificates:Default: { Path, KeyPath }
 *   2. Kestrel:Endpoints:https:Certificate: { Path, KeyPath }   （端点级证书）
 *   3. PFX：{ Path, Password } —— 会明确报错并给出转换命令
 *
 * 输出（stdout，两行）：证书绝对路径 / 私钥绝对路径
 * 退出码：0 成功，1 失败（原因写 stderr），2 用法错误
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** 去掉 JSONC 注释，但不碰字符串里的 //（例如 "https://..."）。 */
export function stripJsonComments(input) {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    const next = input[i + 1];

    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }

    if (ch === '/' && next === '/') {
      while (i < input.length && input[i] !== '\n') i += 1;
      out += '\n';
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < input.length && !(input[i] === '*' && input[i + 1] === '/')) i += 1;
      i += 1;
      continue;
    }

    out += ch;
  }
  return out;
}

/** 去掉对象/数组末尾多余的逗号（JSON.parse 不接受）。 */
export function stripTrailingCommas(input) {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];

    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }

    if (ch === ',') {
      let j = i + 1;
      while (j < input.length && /\s/.test(input[j])) j += 1;
      if (input[j] === '}' || input[j] === ']') continue;
    }

    out += ch;
  }
  return out;
}

/** 大小写不敏感地取属性（Kestrel 的配置是大小写不敏感的）。 */
function pick(object, name) {
  if (!object || typeof object !== 'object') return undefined;
  if (name in object) return object[name];
  const lower = name.toLowerCase();
  for (const key of Object.keys(object)) {
    if (key.toLowerCase() === lower) return object[key];
  }
  return undefined;
}

function resolvePath(base, value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const trimmed = value.trim();
  return path.isAbsolute(trimmed) ? trimmed : path.resolve(base, trimmed);
}

/**
 * @returns {{ cert: string, key: string } | { pfx: true } | { error: string }}
 */
export function inspectServerCert(configPath) {
  let raw;
  try {
    raw = fs.readFileSync(configPath, 'utf8');
  } catch (error) {
    return { error: '读不到配置文件：' + configPath };
  }

  // Windows 编辑器容易留下 BOM，JSON.parse 会直接失败
  const withoutBom = raw.replace(/^\uFEFF/, '');
  const cleaned = stripTrailingCommas(stripJsonComments(withoutBom));

  let config;
  try {
    config = JSON.parse(cleaned);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // 把出错位置附近的原文带出来，便于肉眼定位
    const position = /position (\d+)/.exec(message);
    let snippet = '';
    if (position) {
      const at = Number(position[1]);
      const from = Math.max(0, at - 40);
      snippet = ' 附近内容：' + JSON.stringify(cleaned.slice(from, at + 40));
    }
    return { error: 'JSON 解析失败（' + message + '）' + snippet };
  }

  const kestrel = pick(config, 'Kestrel');
  if (!kestrel) return { error: '配置里没有 Kestrel 段，可能不是 SyncClipboard 服务端的配置' };

  let entry = pick(pick(kestrel, 'Certificates'), 'Default');

  if (!entry) {
    // 端点级证书：Endpoints.https.Certificate
    const endpoints = pick(kestrel, 'Endpoints');
    if (endpoints && typeof endpoints === 'object') {
      for (const name of Object.keys(endpoints)) {
        const endpoint = endpoints[name];
        if (!endpoint || typeof endpoint !== 'object') continue;
        const url = String(pick(endpoint, 'Url') || '');
        if (!url.toLowerCase().startsWith('https')) continue;
        const certificate = pick(endpoint, 'Certificate');
        if (certificate) {
          entry = certificate;
          break;
        }
      }
    }
  }

  if (!entry) {
    return {
      error:
        '没有找到证书配置：既没有 Kestrel:Certificates:Default，也没有 Endpoints.<https>.Certificate。' +
        '如果 HTTPS 是通过环境变量（ASPNETCORE_Kestrel__Certificates__Default__Path）配置的，请用 --tls-cert/--tls-key 直接指定',
    };
  }

  const base = path.dirname(path.resolve(configPath));

  if (pick(entry, 'Password') && !pick(entry, 'KeyPath')) {
    return { pfx: true };
  }

  const cert = resolvePath(base, pick(entry, 'Path'));
  const key = resolvePath(base, pick(entry, 'KeyPath'));
  if (!cert || !key) {
    return { error: '证书配置缺少 Path 或 KeyPath' };
  }

  // 顺带把服务端账号带出来，装 BFF 时直接注入，省掉手动填 UPSTREAM_USER/PASS
  const appSettings = pick(config, 'AppSettings');
  const user = appSettings ? pick(appSettings, 'UserName') : undefined;
  const pass = appSettings ? pick(appSettings, 'Password') : undefined;

  return {
    cert,
    key,
    user: typeof user === 'string' ? user : '',
    pass: typeof pass === 'string' ? pass : '',
  };
}

/** 兼容旧接口：成功返回 {cert,key} 或 {pfx:true}，失败返回 null。 */
export function readServerCert(configPath) {
  const result = inspectServerCert(configPath);
  if ('error' in result) return null;
  return result;
}

const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (invokedDirectly) {
  const target = process.argv[2];
  if (!target) {
    console.error('用法：node scripts/read-server-cert.mjs /path/to/appsettings.json');
    process.exit(2);
  }

  const result = inspectServerCert(target);

  if ('error' in result) {
    console.error(result.error);
    process.exit(1);
  }

  if ('pfx' in result) {
    console.error('服务端使用 PFX 证书（Path + Password），BFF 需要 PEM，请先转换：');
    console.error('  openssl pkcs12 -in cert.pfx -clcerts -nokeys -out tls.crt');
    console.error('  openssl pkcs12 -in cert.pfx -nocerts -nodes -out tls.key');
    process.exit(1);
  }

  if (!fs.existsSync(result.cert) || !fs.existsSync(result.key)) {
    console.error('配置里的证书文件不存在：' + result.cert + ' / ' + result.key);
    process.exit(1);
  }

  // 四行输出：证书 / 私钥 / 服务端账号 / 服务端密码（后两行可能为空）
  console.log(result.cert);
  console.log(result.key);
  console.log(result.user || '');
  console.log(result.pass || '');
}
