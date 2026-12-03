/**
 * Decode the first frame of a GIF into RGBA pixels.
 * Interlaced frames are returned only when the browser can re-encode them;
 * this decoder handles non-interlaced GIF87a and GIF89a images.
 * @param {Uint8Array} bytes
 * @returns {{width: number, height: number, rgba: Uint8Array}|null}
 */
export function decodeGif(bytes) {
  if (!bytes || bytes.length < 13) return null;
  if (bytes[0] !== 0x47 || bytes[1] !== 0x49 || bytes[2] !== 0x46) return null;
  const packed = bytes[10];
  const gctFlag = packed >> 7;
  const gctSize = 1 << ((packed & 7) + 1);
  let i = 13;
  let palette = null;
  if (gctFlag) {
    palette = readPalette(bytes, i, gctSize);
    i += gctSize * 3;
  }
  let transparent = -1;
  while (i < bytes.length) {
    const marker = bytes[i];
    if (marker === 0x3b) return null;
    if (marker === 0x21) {
      const label = bytes[i + 1];
      i += 2;
      if (label === 0xf9 && bytes[i] >= 4) {
        const flags = bytes[i + 1];
        if (flags & 1) transparent = bytes[i + 4];
      }
      while (i < bytes.length) {
        const size = bytes[i];
        i += 1;
        if (!size) break;
        i += size;
      }
      continue;
    }
    if (marker !== 0x2c) return null;
    const width = bytes[i + 5] | (bytes[i + 6] << 8);
    const height = bytes[i + 7] | (bytes[i + 8] << 8);
    const imagePacked = bytes[i + 9];
    i += 10;
    if (!width || !height) return null;
    if (imagePacked >> 7) {
      const size = 1 << ((imagePacked & 7) + 1);
      palette = readPalette(bytes, i, size);
      i += size * 3;
    }
    if (!palette) return null;
    const interlaced = (imagePacked >> 6) & 1;
    if (interlaced) return null;
    const minCodeSize = bytes[i];
    i += 1;
    if (minCodeSize < 2 || minCodeSize > 11) return null;
    const compressed = [];
    while (i < bytes.length) {
      const size = bytes[i];
      i += 1;
      if (!size) break;
      for (let n = 0; n < size && i < bytes.length; n++) compressed.push(bytes[i++]);
    }
    const indexes = lzwDecode(Uint8Array.from(compressed), minCodeSize, width * height);
    if (!indexes || indexes.length < width * height) return null;
    const rgba = new Uint8Array(width * height * 4);
    for (let p = 0; p < width * height; p++) {
      const index = indexes[p];
      const color = palette[index] || [0, 0, 0];
      const offset = p * 4;
      rgba[offset] = color[0];
      rgba[offset + 1] = color[1];
      rgba[offset + 2] = color[2];
      rgba[offset + 3] = index === transparent ? 0 : 255;
    }
    return { width, height, rgba };
  }
  return null;
}

function readPalette(bytes, offset, size) {
  const colors = [];
  for (let i = 0; i < size; i++) {
    const at = offset + i * 3;
    colors.push([bytes[at] || 0, bytes[at + 1] || 0, bytes[at + 2] || 0]);
  }
  return colors;
}

function lzwDecode(data, minCodeSize, limit) {
  const clear = 1 << minCodeSize;
  const eoi = clear + 1;
  let codeSize = minCodeSize + 1;
  let next = eoi + 1;
  /** @type {number[][]} */
  let dict = [];
  const reset = () => {
    dict = [];
    for (let i = 0; i < clear; i++) dict[i] = [i];
    codeSize = minCodeSize + 1;
    next = eoi + 1;
  };
  reset();
  let bitPos = 0;
  const readCode = () => {
    let code = 0;
    for (let bit = 0; bit < codeSize; bit++) {
      const byte = data[bitPos >> 3];
      if (byte === undefined) return eoi;
      code |= ((byte >> (bitPos & 7)) & 1) << bit;
      bitPos += 1;
    }
    return code;
  };
  const out = [];
  let prev = null;
  while (out.length < limit && bitPos < data.length * 8 + codeSize) {
    const code = readCode();
    if (code === eoi) break;
    if (code === clear) {
      reset();
      prev = null;
      continue;
    }
    let entry;
    if (dict[code]) entry = dict[code];
    else if (code === next && prev) entry = prev.concat(prev[0]);
    else return null;
    for (const value of entry) {
      out.push(value);
      if (out.length >= limit) break;
    }
    if (prev && next < 4096) {
      dict[next] = prev.concat(entry[0]);
      next += 1;
      if (next === 1 << codeSize && codeSize < 12) codeSize += 1;
    }
    prev = entry;
  }
  return out;
}
