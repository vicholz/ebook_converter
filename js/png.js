import pako from '../vendor/pdf-lib/pako.js';

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[i] = c >>> 0;
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function concat(parts) {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function u32(value) {
  return Uint8Array.of((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
}

function chunk(type, data) {
  const name = Uint8Array.of(type.charCodeAt(0), type.charCodeAt(1), type.charCodeAt(2), type.charCodeAt(3));
  const body = concat([name, data]);
  return concat([u32(data.length), body, u32(crc32(body))]);
}

/**
 * Encode an 8-bit image as a PNG. `channels` is 1 (gray), 3 (RGB), or 4 (RGBA).
 * @param {number} width
 * @param {number} height
 * @param {Uint8Array|Uint8ClampedArray} pixels
 * @param {number} channels
 */
export function encodePng(width, height, pixels, channels) {
  if (!width || !height) throw new Error('Could not encode an empty image.');
  if (channels !== 1 && channels !== 3 && channels !== 4) throw new Error('Unsupported image channels.');
  const stride = width * channels;
  const raw = new Uint8Array((stride + 1) * height);
  const src = pixels instanceof Uint8Array ? pixels : new Uint8Array(pixels);
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1);
    raw[row] = 0;
    raw.set(src.subarray(y * stride, y * stride + stride), row + 1);
  }
  const color = channels === 1 ? 0 : channels === 3 ? 2 : 6;
  const ihdr = concat([u32(width), u32(height), Uint8Array.of(8, color, 0, 0, 0)]);
  const idat = pako.deflate(raw);
  const signature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
  return concat([signature, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', new Uint8Array())]);
}
