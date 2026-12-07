import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 回归防线：源码与静态资源里不允许出现任何具体域名。
 * 域名只允许出现在部署期配置（config.json / 环境变量）里，
 * 否则换服务器、换域名就得改代码重新构建。
 */
const ROOT = path.resolve(__dirname, '..', '..');
const SCAN_DIRS = ['src', 'public'];
const ALLOWED_EXT = new Set(['.ts', '.tsx', '.json', '.js', '.mjs', '.html', '.css', '.webmanifest', '.svg']);
const FORBIDDEN = [/\bexample\.(com|org|net)\b/i, /\bclip\.[a-z0-9-]+\.(com|org|net)\b/i];

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (ALLOWED_EXT.has(path.extname(full))) out.push(full);
  }
  return out;
}

describe('no hardcoded deployment host', () => {
  it('keeps concrete domains out of src/ and public/', () => {
    const offenders: string[] = [];
    for (const dir of SCAN_DIRS) {
      for (const file of walk(path.join(ROOT, dir))) {
        const text = readFileSync(file, 'utf8');
        for (const pattern of FORBIDDEN) {
          if (pattern.test(text)) offenders.push(path.relative(ROOT, file) + ' → ' + pattern);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('builds the app with a relative base so any path works', () => {
    const viteConfig = readFileSync(path.join(ROOT, 'vite.config.ts'), 'utf8');
    expect(viteConfig).toMatch(/base:\s*process\.env\.VITE_BASE\s*\|\|\s*'\.\/'/);
  });
});
