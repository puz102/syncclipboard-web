import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  inspectServerCert,
  readServerCert,
  stripJsonComments,
  stripTrailingCommas,
} from '../../scripts/read-server-cert.mjs';

let dir = '';

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scw-cert-'));
  fs.writeFileSync(path.join(dir, 'tls.crt'), 'cert');
  fs.writeFileSync(path.join(dir, 'tls.key'), 'key');
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function writeConfig(name: string, body: string): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, body);
  return file;
}

describe('stripJsonComments', () => {
  it('removes line and block comments', () => {
    const input = '{\n  // 端口\n  "a": 1, /* 行内 */ "b": 2\n}';
    expect(JSON.parse(stripJsonComments(input))).toEqual({ a: 1, b: 2 });
  });

  it('keeps // inside strings (URLs)', () => {
    const input = '{"Url": "https://*:5033"}';
    expect(JSON.parse(stripJsonComments(input))).toEqual({ Url: 'https://*:5033' });
  });

  it('handles escaped quotes inside strings', () => {
    const input = '{"note": "say \\"hi\\" // not a comment"}';
    expect(JSON.parse(stripJsonComments(input)).note).toBe('say "hi" // not a comment');
  });
});

describe('stripTrailingCommas', () => {
  it('drops commas before } and ]', () => {
    expect(JSON.parse(stripTrailingCommas('{"a": [1, 2, ], }'))).toEqual({ a: [1, 2] });
  });

  it('keeps commas inside strings', () => {
    expect(JSON.parse(stripTrailingCommas('{"a": "x, }", }'))).toEqual({ a: 'x, }' });
  });
});

describe('inspectServerCert', () => {
  it('reads absolute Path and KeyPath', () => {
    const file = writeConfig(
      'abs.json',
      JSON.stringify({
        Kestrel: { Certificates: { Default: { Path: path.join(dir, 'tls.crt'), KeyPath: path.join(dir, 'tls.key') } } },
      }),
    );
    expect(inspectServerCert(file)).toMatchObject({
      cert: path.join(dir, 'tls.crt'),
      key: path.join(dir, 'tls.key'),
    });
  });

  it('also exposes AppSettings credentials', () => {
    const file = writeConfig(
      'creds.json',
      JSON.stringify({
        Kestrel: { Certificates: { Default: { Path: 'tls.crt', KeyPath: 'tls.key' } } },
        AppSettings: { UserName: 'alice', Password: 's3cret' },
      }),
    );
    expect(inspectServerCert(file)).toMatchObject({ user: 'alice', pass: 's3cret' });
  });

  it('resolves relative paths against the config directory', () => {
    const file = writeConfig(
      'rel.json',
      JSON.stringify({ Kestrel: { Certificates: { Default: { Path: 'tls.crt', KeyPath: 'tls.key' } } } }),
    );
    expect(readServerCert(file)).toMatchObject({
      cert: path.join(dir, 'tls.crt'),
      key: path.join(dir, 'tls.key'),
    });
  });

  it('parses the official jsonc template with comments and trailing commas', () => {
    const file = writeConfig(
      'jsonc.json',
      [
        '{',
        '  "Kestrel": {',
        '    "Endpoints": { "https": { "Url": "https://*:5033" } },',
        '    //"https": { "Url": "https://*:5033" }',
        '    "Certificates": {',
        '      "Default": { "Path": "tls.crt", "KeyPath": "tls.key" }, // 证书',
        '    },',
        '  },',
        '}',
      ].join('\n'),
    );
    expect(readServerCert(file)).toMatchObject({ cert: path.join(dir, 'tls.crt'), key: path.join(dir, 'tls.key') });
  });

  it('is case-insensitive about Kestrel keys', () => {
    const file = writeConfig(
      'case.json',
      JSON.stringify({ kestrel: { certificates: { default: { path: 'tls.crt', keypath: 'tls.key' } } } }),
    );
    expect(readServerCert(file)).toMatchObject({ cert: path.join(dir, 'tls.crt'), key: path.join(dir, 'tls.key') });
  });

  it('supports endpoint-level certificates', () => {
    const file = writeConfig(
      'endpoint.json',
      JSON.stringify({
        Kestrel: {
          Endpoints: {
            http: { Url: 'http://*:5032' },
            https: { Url: 'https://*:5033', Certificate: { Path: 'tls.crt', KeyPath: 'tls.key' } },
          },
        },
      }),
    );
    expect(readServerCert(file)).toMatchObject({ cert: path.join(dir, 'tls.crt'), key: path.join(dir, 'tls.key') });
  });

  it('reports PFX configs instead of pretending success', () => {
    const file = writeConfig(
      'pfx.json',
      JSON.stringify({ Kestrel: { Certificates: { Default: { Path: 'cert.pfx', Password: 'secret' } } } }),
    );
    expect(inspectServerCert(file)).toEqual({ pfx: true });
  });

  it('explains why it failed', () => {
    const noCert = writeConfig('none.json', JSON.stringify({ Kestrel: { Endpoints: { http: { Url: 'http://*:5032' } } } }));
    const result = inspectServerCert(noCert);
    expect('error' in result && result.error).toContain('没有找到证书配置');

    const broken = writeConfig('broken.json', '{ not json');
    const brokenResult = inspectServerCert(broken);
    expect('error' in brokenResult && brokenResult.error).toContain('JSON 解析失败');

    expect(readServerCert(path.join(dir, 'missing.json'))).toBeNull();
  });
});
