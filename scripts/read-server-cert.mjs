#!/usr/bin/env node
/**
 * 从 SyncClipboard 服务端的 appsettings.json 里读出 TLS 证书路径。
 *
 * 官方非 Docker 部署的配置形如：
 *   "Kestrel": {
 *     "Endpoints": { "https": { "Url": "https://*:5033" } },
 *     "Certificates": { "Default": { "Path": "/path/to/pem", "KeyPath": "/path/to/pem_key" } }
 *   }
 *
 * 输出（stdout，两行）：证书绝对路径 / 私钥绝对路径
 * 退出码：0 成功，1 没配证书或读不出来，2 用法错误
 *
 * 直接运行：node scripts/read-server-cert.mjs /path/to/appsettings.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * 去掉 JSONC 注释，但不碰字符串里的 //（例如 "https://..."）。
 * 逐字符扫描，比正则可靠。
 */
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

/**
 * @returns {{ cert: string, key: string } | { pfx: true } | null}
 */
export function readServerCert(configPath) {
  let raw;
  try {
    raw = fs.readFileSync(configPath, 'utf8');
  } catch {
    return null;
  }

  let config;
  try {
    config = JSON.parse(stripJsonComments(raw));
  } catch {
    return null;
  }

  const entry = config?.Kestrel?.Certificates?.Default;
  if (!entry) return null;

  const base = path.dirname(path.resolve(configPath));
  const resolve = (value) =>
    typeof value === 'string' && value.trim()
      ? path.isAbsolute(value.trim())
        ? value.trim()
        : path.resolve(base, value.trim())
      : null;

  // PFX 用 Path + Password，没有 KeyPath
  if (entry.Password && !entry.KeyPath) return { pfx: true };

  const cert = resolve(entry.Path);
  const key = resolve(entry.KeyPath);
  if (!cert || !key) return null;
  return { cert, key };
}

const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (invokedDirectly) {
  const target = process.argv[2];
  if (!target) {
    console.error('用法：node scripts/read-server-cert.mjs /path/to/appsettings.json');
    process.exit(2);
  }
  const result = readServerCert(target);
  if (!result) process.exit(1);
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
  console.log(result.cert);
  console.log(result.key);
}
