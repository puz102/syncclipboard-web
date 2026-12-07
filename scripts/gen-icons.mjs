/** 生成 PWA 图标（零依赖 PNG 编码器）。跑法：node scripts/gen-icons.mjs */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, '..', 'public');

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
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

function icon(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  let o = 0;
  const radius = size * 0.23;
  for (let y = 0; y < size; y++) {
    raw[o++] = 0;
    for (let x = 0; x < size; x++) {
      const t = (x / size) * 0.65 + (y / size) * 0.35;
      const inside =
        x > radius && x < size - radius && y > radius && y < size - radius
          ? true
          : Math.hypot(
              Math.max(radius - x, 0, x - (size - radius)),
              Math.max(radius - y, 0, y - (size - radius)),
            ) <= radius;
      if (!inside) {
        raw[o++] = 0; raw[o++] = 0; raw[o++] = 0; raw[o++] = 0;
        continue;
      }
      const r = Math.round(79 + t * (139 - 79));
      const g = Math.round(140 + t * (92 - 140));
      const b = Math.round(255 - t * (255 - 246));
      raw[o++] = r; raw[o++] = g; raw[o++] = b; raw[o++] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

for (const size of [192, 512]) {
  const file = path.join(OUT, `icon-${size}.png`);
  fs.writeFileSync(file, icon(size));
  console.log('wrote', file, fs.statSync(file).size, 'bytes');
}
