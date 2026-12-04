// 极简 PNG 编码器（8-bit 灰度 / RGBA，zlib 存储块，无第三方依赖，浏览器与 Node 通用）

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  const MOD = 65521;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % MOD;
    b = (b + a) % MOD;
  }
  return ((b << 16) | a) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new TextEncoder().encode(type);
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  out.set(typeBytes, 4);
  out.set(data, 8);
  const crcInput = out.subarray(4, 8 + data.length);
  dv.setUint32(8 + data.length, crc32(crcInput));
  return out;
}

/** 用 stored deflate 块封装原始扫描线数据（每 scanline 前需含 filter 字节） */
function zlibStored(raw: Uint8Array): Uint8Array {
  const blocks: Uint8Array[] = [];
  // zlib 头：CMF=0x78（deflate, 32K 窗口），FLG=0x01（最快压缩/无预设）
  blocks.push(new Uint8Array([0x78, 0x01]));
  let offset = 0;
  const MAX = 65535;
  let first = true;
  while (offset < raw.length || first) {
    const len = Math.min(MAX, raw.length - offset);
    const final = offset + len >= raw.length;
    const header = new Uint8Array(5);
    header[0] = final ? 0x01 : 0x00; // BFINAL + BTYPE=00
    header[1] = len & 0xff;
    header[2] = (len >> 8) & 0xff;
    header[3] = (~len) & 0xff;
    header[4] = ((~len) >> 8) & 0xff;
    blocks.push(header);
    if (len > 0) blocks.push(raw.subarray(offset, offset + len));
    offset += len;
    first = false;
    if (final) break;
  }
  const adler = new Uint8Array(4);
  new DataView(adler.buffer).setUint32(0, adler32(raw));
  blocks.push(adler);
  const total = blocks.reduce((s, b) => s + b.length, 0);
  const out = new Uint8Array(total);
  let p = 0;
  for (const b of blocks) { out.set(b, p); p += b.length; }
  return out;
}

function encodePng(width: number, height: number, colorType: number, channels: number, pixels: ArrayLike<number>): Uint8Array {
  const stride = width * channels;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    for (let x = 0; x < stride; x++) raw[y * (stride + 1) + 1 + x] = pixels[y * stride + x];
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colorType; // 0 gray, 2 RGB, 6 RGBA
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const parts = [sig, chunk('IHDR', ihdr), chunk('IDAT', zlibStored(raw)), chunk('IEND', new Uint8Array(0))];
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let p = 0;
  for (const part of parts) { out.set(part, p); p += part.length; }
  return out;
}

export function encodePngGray(values: Float32Array | Uint8Array | Uint8ClampedArray, w: number, h: number, scale = 255): Uint8Array {
  const px = new Uint8Array(w * h);
  if (values instanceof Float32Array) {
    for (let i = 0; i < w * h; i++) px[i] = Math.max(0, Math.min(255, Math.round(values[i] * scale)));
  } else {
    for (let i = 0; i < w * h; i++) px[i] = values[i];
  }
  return encodePng(w, h, 0, 1, px);
}

export function encodePngRgba(rgba: Uint8Array | Uint8ClampedArray, w: number, h: number): Uint8Array {
  return encodePng(w, h, 6, 4, rgba);
}

export function downloadBytes(bytes: Uint8Array, filename: string, mime = 'image/png'): void {
  const blob = new Blob([bytes as BlobPart], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
