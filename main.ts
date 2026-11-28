// PNG squeezer: losslessly re-encodes each 1280x720 RGBA screenshot as the smallest
// valid PNG it can, in one run over the whole set. Strategy: colour-type reduction
// (palette / grey / RGB / RGBA / tRNS key), per-row brute-force filter choice, and
// zlib level 9. Deterministic: no clock, no environment, no randomness.
import { deflateSync, inflateSync } from 'node:zlib';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------- CRC32 ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ---------- PNG writing ----------
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}
function ihdr(width: number, height: number, colourType: number): Uint8Array {
  const d = new Uint8Array(13);
  const dv = new DataView(d.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  d[8] = 8;
  d[9] = colourType;
  d[10] = 0;
  d[11] = 0;
  d[12] = 0;
  return d;
}
function pngOf(parts: [string, Uint8Array][]): Uint8Array {
  const list: Uint8Array[] = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])];
  for (const [t, d] of parts) list.push(chunk(t, d));
  const total = list.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of list) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// ---------- PNG filters ----------
function paeth(left: number, up: number, upLeft: number): number {
  const p = left + up - upLeft;
  const a = Math.abs(p - left);
  const b = Math.abs(p - up);
  const c = Math.abs(p - upLeft);
  if (a <= b && a <= c) return left;
  if (b <= c) return up;
  return upLeft;
}
// Filter one row (cur) given the row above (prev, null for row 0) into out.
function filterRow(type: number, cur: Uint8Array, prev: Uint8Array | null, bpp: number, out: Uint8Array): void {
  const n = cur.length;
  if (type === 0) {
    out.set(cur);
    return;
  }
  for (let x = 0; x < n; x++) {
    const left = x >= bpp ? cur[x - bpp] : 0;
    const up = prev !== null ? prev[x] : 0;
    const upLeft = prev !== null && x >= bpp ? prev[x - bpp] : 0;
    let v: number;
    if (type === 1) v = cur[x] - left;
    else if (type === 2) v = cur[x] - up;
    else if (type === 3) v = cur[x] - ((left + up) >> 1);
    else v = cur[x] - paeth(left, up, upLeft);
    out[x] = v & 0xff;
  }
}
// Undo one filtered row into out (cur) given the row above (prev, null for row 0).
function unfilterRow(type: number, row: Uint8Array, prev: Uint8Array | null, bpp: number, out: Uint8Array): void {
  const n = row.length;
  for (let x = 0; x < n; x++) {
    const left = x >= bpp ? out[x - bpp] : 0;
    const up = prev !== null ? prev[x] : 0;
    const upLeft = prev !== null && x >= bpp ? prev[x - bpp] : 0;
    let v = row[x];
    if (type === 1) v += left;
    else if (type === 2) v += up;
    else if (type === 3) v += (left + up) >> 1;
    else if (type === 4) v += paeth(left, up, upLeft);
    out[x] = v & 0xff;
  }
}

// ---------- PNG decoding (to RGBA) ----------
function decodePng(bytes: Uint8Array): { width: number; height: number; rgba: Uint8Array } {
  if (bytes.length < 8) throw new Error('short png');
  let pos = 8;
  let width = 0;
  let height = 0;
  let colourType = 6;
  let bitDepth = 8;
  const idat: Uint8Array[] = [];
  let plte: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  while (pos + 8 <= bytes.length) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const len = dv.getUint32(pos);
    const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
    const data = bytes.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = dv.getUint32(pos + 8);
      height = dv.getUint32(pos + 12);
      bitDepth = data[8];
      colourType = data[9];
    } else if (type === 'PLTE') {
      plte = data;
    } else if (type === 'tRNS') {
      trns = data;
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  if (bitDepth !== 8) throw new Error('bit depth ' + bitDepth);
  const total = idat.reduce((a, p) => a + p.length, 0);
  const z = new Uint8Array(total);
  let o = 0;
  for (const p of idat) {
    z.set(p, o);
    o += p.length;
  }
  const raw = inflateSync(z);
  const ch = colourType === 0 ? 1 : colourType === 2 ? 3 : colourType === 3 ? 1 : colourType === 4 ? 2 : 4;
  const bpp = colourType === 3 ? 1 : ch;
  const stride = width * ch;
  const rgba = new Uint8Array(width * height * 4);
  const row = new Uint8Array(stride);
  const prev = new Uint8Array(stride);
  let rp = 0;
  for (let y = 0; y < height; y++) {
    const ft = raw[rp++];
    const filt = raw.subarray(rp, rp + stride);
    rp += stride;
    unfilterRow(ft, filt, y === 0 ? null : prev, bpp, row);
    prev.set(row);
    const base = y * width * 4;
    if (colourType === 6) {
      rgba.set(row, base);
    } else if (colourType === 2) {
      for (let x = 0; x < width; x++) {
        rgba[base + x * 4] = row[x * 3];
        rgba[base + x * 4 + 1] = row[x * 3 + 1];
        rgba[base + x * 4 + 2] = row[x * 3 + 2];
        rgba[base + x * 4 + 3] = 255;
      }
    } else if (colourType === 0) {
      for (let x = 0; x < width; x++) {
        const g = row[x];
        rgba[base + x * 4] = g;
        rgba[base + x * 4 + 1] = g;
        rgba[base + x * 4 + 2] = g;
        rgba[base + x * 4 + 3] = 255;
      }
    } else if (colourType === 4) {
      for (let x = 0; x < width; x++) {
        const g = row[x * 2];
        rgba[base + x * 4] = g;
        rgba[base + x * 4 + 1] = g;
        rgba[base + x * 4 + 2] = g;
        rgba[base + x * 4 + 3] = row[x * 2 + 1];
      }
    } else if (colourType === 3) {
      for (let x = 0; x < width; x++) {
        const idx = row[x];
        rgba[base + x * 4] = plte![idx * 3];
        rgba[base + x * 4 + 1] = plte![idx * 3 + 1];
        rgba[base + x * 4 + 2] = plte![idx * 3 + 2];
        rgba[base + x * 4 + 3] = trns && idx < trns.length ? trns[idx] : 255;
      }
    }
  }
  return { width, height, rgba };
}

// ---------- Image analysis ----------
function analyse(rgba: Uint8Array): { opaque: boolean; grey: boolean; colours: { r: number; g: number; b: number; a: number; word: number; count: number }[] | null } {
  const n = rgba.length >>> 2;
  let opaque = true;
  let grey = true;
  const counts = new Map<number, number>();
  let many = false;
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    if (rgba[d + 3] !== 255) opaque = false;
    if (rgba[d] !== rgba[d + 1] || rgba[d] !== rgba[d + 2]) grey = false;
    if (!many) {
      const word = (rgba[d] << 24) | (rgba[d + 1] << 16) | (rgba[d + 2] << 8) | rgba[d + 3];
      const k = counts.get(word);
      if (k === undefined) {
        if (counts.size === 256) many = true;
        else counts.set(word, 1);
      } else counts.set(word, k + 1);
    }
  }
  let colours: { r: number; g: number; b: number; a: number; word: number; count: number }[] | null = null;
  if (!many) {
    colours = [];
    for (const [word, count] of counts) {
      colours.push({ r: (word >>> 24) & 0xff, g: (word >>> 16) & 0xff, b: (word >>> 8) & 0xff, a: word & 0xff, word, count });
    }
  }
  return { opaque, grey, colours };
}

// The one fully transparent value the image may key by tRNS instead of an alpha channel.
function transparentKey(rgba: Uint8Array, grey: boolean): number | null {
  let key = -1;
  for (let d = 0; d < rgba.length; d += 4) {
    const a = rgba[d + 3];
    if (a === 255) continue;
    if (a !== 0) return null;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (key === -1) key = v;
    else if (key !== v) return null;
  }
  if (key === -1) return null;
  for (let d = 0; d < rgba.length; d += 4) {
    if (rgba[d + 3] !== 255) continue;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (v === key) return null;
  }
  return key;
}

function samplesOf(rgba: Uint8Array, ct: number): Uint8Array {
  const n = rgba.length >>> 2;
  if (ct === 6) return rgba;
  const ch = ct === 0 ? 1 : ct === 4 ? 2 : 3;
  const out = new Uint8Array(n * ch);
  for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += ch) {
    if (ct === 0) out[s] = rgba[d];
    else if (ct === 4) {
      out[s] = rgba[d];
      out[s + 1] = rgba[d + 3];
    } else {
      out[s] = rgba[d];
      out[s + 1] = rgba[d + 1];
      out[s + 2] = rgba[d + 2];
    }
  }
  return out;
}

// ---------- Filter choice ----------
// Sum of absolute values of signed bytes (PNG spec 12.8 heuristic).
function signedSum(row: Uint8Array): number {
  let s = 0;
  for (let i = 0; i < row.length; i++) {
    const v = row[i];
    s += v < 128 ? v : 256 - v;
  }
  return s;
}

const BRUTE_CONTEXT = 32768;
// Filter every row of `samples` (height rows of width*bpp) by `choice`:
// a fixed filter (0-4), 'minsum' (smallest signed sum per row), or 'brute'
// (the filter whose row compresses smallest after the preceding 32 KiB).
function filtered(samples: Uint8Array, width: number, height: number, bpp: number, choice: number | string): Uint8Array {
  const stride = width * bpp;
  const raw = new Uint8Array(height * (stride + 1));
  const trials: Uint8Array[] = [];
  for (let t = 0; t < 5; t++) trials.push(new Uint8Array(stride + 1));
  for (let y = 0; y < height; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    const at = y * (stride + 1);
    if (typeof choice === 'number') {
      raw[at] = choice;
      filterRow(choice, cur, prev, bpp, raw.subarray(at + 1, at + 1 + stride));
      continue;
    }
    const before = raw.subarray(Math.max(0, at - BRUTE_CONTEXT), at);
    let type = 0;
    let best = Infinity;
    for (let t = 0; t < 5; t++) {
      trials[t][0] = t;
      filterRow(t, cur, prev, bpp, trials[t].subarray(1));
      let cost: number;
      if (choice === 'minsum') cost = signedSum(trials[t].subarray(1));
      else cost = deflateSync(trials[t], before.length === 0 ? { level: 4, memLevel: 9 } : { level: 4, memLevel: 9, dictionary: before }).length;
      if (cost < best) {
        best = cost;
        type = t;
      }
    }
    raw.set(trials[type], at);
  }
  return raw;
}

// ---------- Encoding one image ----------
// Try the forms (palette, then channels) and the filter choices, keep the
// smallest zlib level-9 stream plus its PLTE/tRNS chunk cost.
function encode(rgba: Uint8Array, width: number, height: number): Uint8Array {
  const { opaque, grey, colours } = analyse(rgba);
  let best: { bytes: number; png: Uint8Array } | null = null;
  const consider = (colourType: number, bpp: number, samples: Uint8Array, plte: Uint8Array | null, trns: Uint8Array | null, choices: (number | string)[]): void => {
    const chunks = (plte === null ? 0 : 12 + plte.length) + (trns === null ? 0 : 12 + trns.length);
    for (const choice of choices) {
      const data = filtered(samples, width, height, bpp, choice);
      const z = deflateSync(data, { level: 9, memLevel: 9 });
      const bytes = z.length + chunks;
      if (best === null || bytes < best.bytes) {
        const parts: [string, Uint8Array][] = [['IHDR', ihdr(width, height, colourType)]];
        if (plte !== null) parts.push(['PLTE', plte]);
        if (trns !== null) parts.push(['tRNS', trns]);
        parts.push(['IDAT', new Uint8Array(z)]);
        parts.push(['IEND', new Uint8Array(0)]);
        best = { bytes, png: pngOf(parts) };
      }
    }
  };

  if (colours !== null) {
    // Palette, transparent entries first, then by count; and by luminance.
    for (const order of ['count', 'luminance'] as const) {
      const lum = (c: { r: number; g: number; b: number }): number => 299 * c.r + 587 * c.g + 114 * c.b;
      const entries = [...colours].sort((x, y) => {
        const ta = x.a === 255 ? 1 : 0;
        const tb = y.a === 255 ? 1 : 0;
        if (ta !== tb) return ta - tb;
        if (ta === 0 && x.a !== y.a) return x.a - y.a;
        if (order === 'luminance') return lum(x) - lum(y) || x.word - y.word;
        return y.count - x.count || x.word - y.word;
      });
      const index = new Map<number, number>(entries.map((c, i) => [c.word, i]));
      const plte = new Uint8Array(entries.length * 3);
      let transparent = 0;
      entries.forEach((c, i) => {
        plte[i * 3] = c.r;
        plte[i * 3 + 1] = c.g;
        plte[i * 3 + 2] = c.b;
        if (c.a !== 255) transparent = i + 1;
      });
      const trns = transparent === 0 ? null : Uint8Array.from(entries.slice(0, transparent), (c) => c.a);
      const n = rgba.length >>> 2;
      const indices = new Uint8Array(n);
      for (let i = 0, d = 0; i < n; i++, d += 4) {
        const word = (rgba[d] << 24) | (rgba[d + 1] << 16) | (rgba[d + 2] << 8) | rgba[d + 3];
        indices[i] = index.get(word)!;
      }
      consider(3, 1, indices, plte, trns, order === 'count' ? [0] : [0, 'minsum', 'brute']);
    }
    if (!grey) {
      // A palette holds it in a third of the bytes of RGB or less; skip channels.
      return best!.png;
    }
  }

  const key = opaque ? null : transparentKey(rgba, grey);
  let ct: number;
  let trns: Uint8Array | null = null;
  if (grey) {
    ct = opaque || key !== null ? 0 : 4;
    if (key !== null) trns = Uint8Array.of(0, key);
  } else {
    ct = opaque || key !== null ? 2 : 6;
    if (key !== null) trns = Uint8Array.of(0, key >>> 16, 0, (key >>> 8) & 0xff, 0, key & 0xff);
  }
  const bpp = ct === 0 ? 1 : ct === 4 ? 2 : ct === 2 ? 3 : 4;
  consider(ct, bpp, samplesOf(rgba, ct), null, trns, [0, 1, 2, 4, 'minsum', 'brute']);
  return best!.png;
}

// ---------- Main ----------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const { width, height, rgba } = decodePng(new Uint8Array(readFileSync(join(I, id, 'image.png'))));
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'image.png'), encode(rgba, width, height));
}
