import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readServerCert, stripJsonComments } from '../../scripts/read-server-cert.mjs';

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

describe('readServerCert', () => {
  it('reads absolute Path and KeyPath', () => {
    const file = writeConfig(
      'abs.json',
      JSON.stringify({
        Kestrel: { Certificates: { Default: { Path: path.join(dir, 'tls.crt'), KeyPath: path.join(dir, 'tls.key') } } },
      }),
    );
    expect(readServerCert(file)).toEqual({
      cert: path.join(dir, 'tls.crt'),
      key: path.join(dir, 'tls.key'),
    });
  });

  it('resolves relative paths against the config directory', () => {
    const file = writeConfig(
      'rel.json',
      JSON.stringify({ Kestrel: { Certificates: { Default: { Path: 'tls.crt', KeyPath: 'tls.key' } } } }),
    );
    expect(readServerCert(file)).toEqual({
      cert: path.join(dir, 'tls.crt'),
      key: path.join(dir, 'tls.key'),
    });
  });

  it('parses the official jsonc template with trailing comments', () => {
    const file = writeConfig(
      'jsonc.json',
      [
        '{',
        '  "Kestrel": {',
        '    "Endpoints": { "https": { "Url": "https://*:5033" } },',
        '    //"https": { "Url": "https://*:5033" }',
        '    "Certificates": {',
        '      "Default": { "Path": "tls.crt", "KeyPath": "tls.key" } // 证书',
        '    }',
        '  }',
        '}',
      ].join('\n'),
    );
    const result = readServerCert(file);
    expect(result).toEqual({ cert: path.join(dir, 'tls.crt'), key: path.join(dir, 'tls.key') });
  });

  it('reports PFX configs instead of pretending success', () => {
    const file = writeConfig(
      'pfx.json',
      JSON.stringify({ Kestrel: { Certificates: { Default: { Path: 'cert.pfx', Password: 'secret' } } } }),
    );
    expect(readServerCert(file)).toEqual({ pfx: true });
  });

  it('returns null when there is no certificate section', () => {
    const file = writeConfig('none.json', JSON.stringify({ Kestrel: { Endpoints: { http: { Url: 'http://*:5032' } } } }));
    expect(readServerCert(file)).toBeNull();
  });

  it('returns null for missing or broken files', () => {
    expect(readServerCert(path.join(dir, 'missing.json'))).toBeNull();
    const broken = writeConfig('broken.json', '{ not json');
    expect(readServerCert(broken)).toBeNull();
  });
});
