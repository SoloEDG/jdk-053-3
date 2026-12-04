// 纯数学工具：确定性随机、高斯核、二维 FFT、统计量
import type { GrayImage } from './types';

/** 确定性伪随机数（mulberry32），保证 Node 生成与浏览器重建完全一致 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) | t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Box-Muller 高斯随机数（使用传入的均匀随机函数） */
export function gaussian(rnd: () => number): number {
  let u = 0;
  let v = 0;
  while (u === 0) u = rnd();
  while (v === 0) v = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function mean(arr: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < arr.length; i++) s += arr[i];
  return s / arr.length;
}

export function median(arr: number[]): number {
  if (arr.length === 0) return 0;
  const a = arr.slice().sort((p, q) => p - q);
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

export function robustSigma(residual: Float32Array): number {
  const med = median(Array.from(residual));
  const dev = new Float32Array(residual.length);
  for (let i = 0; i < residual.length; i++) dev[i] = Math.abs(residual[i] - med);
  return 1.4826 * median(Array.from(dev));
}

/** 一维归一化高斯核（半径按 3σ 截断） */
export function gaussianKernel(sigma: number): { kernel: Float32Array; radius: number } {
  const radius = Math.max(1, Math.ceil(3 * sigma));
  const k = new Float32Array(radius * 2 + 1);
  const twoSig2 = 2 * sigma * sigma;
  let sum = 0;
  for (let i = -radius; i <= radius; i++) {
    const v = Math.exp(-(i * i) / twoSig2);
    k[i + radius] = v;
    sum += v;
  }
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  return { kernel: k, radius };
}

/** 可分离高斯模糊（边界按最近像素钳制，核归一化，故常值图不变） */
export function gaussianBlur(src: GrayImage, sigma: number): GrayImage {
  if (sigma <= 1e-6) return { h: src.h, w: src.w, data: src.data.slice() };
  const { kernel, radius } = gaussianKernel(sigma);
  const { h, w } = src;
  const tmp = new Float32Array(h * w);
  const out = new Float32Array(h * w);
  // 水平方向
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let t = -radius; t <= radius; t++) {
        let xx = x + t;
        if (xx < 0) xx = 0;
        else if (xx >= w) xx = w - 1;
        acc += src.data[row + xx] * kernel[t + radius];
      }
      tmp[row + x] = acc;
    }
  }
  // 竖直方向
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let t = -radius; t <= radius; t++) {
        let yy = y + t;
        if (yy < 0) yy = 0;
        else if (yy >= h) yy = h - 1;
        acc += tmp[yy * w + x] * kernel[t + radius];
      }
      out[y * w + x] = acc;
    }
  }
  return { h, w, data: out };
}

/** 双三次（Catmull-Rom 风格）放大，用于「原采样」基准展示与导出 */
export function bicubicUpscale(src: GrayImage, scale: number): GrayImage {
  const dh = src.h * scale;
  const dw = src.w * scale;
  const out = new Float32Array(dh * dw);
  const cubic = (tSigned: number) => {
    // Catmull-Rom 基函数（a=-0.5），核为偶函数，按 |t| 取值
    const t = Math.abs(tSigned);
    const a = -0.5;
    if (t < 1) return (a + 2) * t * t * t - (a + 3) * t * t + 1;
    if (t < 2) return a * t * t * t - 5 * a * t * t + 8 * a * t - 4 * a;
    return 0;
  };
  const at = (y: number, x: number) => {
    const yy = Math.max(0, Math.min(src.h - 1, y));
    const xx = Math.max(0, Math.min(src.w - 1, x));
    return src.data[yy * src.w + xx];
  };
  for (let oy = 0; oy < dh; oy++) {
    const sy = (oy + 0.5) / scale - 0.5;
    const y0 = Math.floor(sy);
    const fy = sy - y0;
    for (let ox = 0; ox < dw; ox++) {
      const sx = (ox + 0.5) / scale - 0.5;
      const x0 = Math.floor(sx);
      const fx = sx - x0;
      let acc = 0;
      for (let ty = -1; ty <= 2; ty++) {
        const wy = cubic(fy - ty);
        if (wy === 0) continue;
        for (let tx = -1; tx <= 2; tx++) {
          const wx = cubic(fx - tx);
          if (wx === 0) continue;
          acc += wy * wx * at(y0 + ty, x0 + tx);
        }
      }
      out[oy * dw + ox] = acc;
    }
  }
  return { h: dh, w: dw, data: out };
}

// ---------------- FFT（radix-2 迭代实现，复数） ----------------

export class ComplexArray {
  re: Float64Array;
  im: Float64Array;
  constructor(public n: number) {
    this.re = new Float64Array(n);
    this.im = new Float64Array(n);
  }
}

/** 一维原位 FFT；inverse=true 时做逆变换（含 1/n） */
export function fft1d(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length;
  // 位逆序置换
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (2 * Math.PI / len) * (inverse ? 1 : -1);
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cwr = 1;
      let cwi = 0;
      for (let k = 0; k < half; k++) {
        const uR = re[i + k];
        const uI = im[i + k];
        const vR = re[i + k + half] * cwr - im[i + k + half] * cwi;
        const vI = re[i + k + half] * cwi + im[i + k + half] * cwr;
        re[i + k] = uR + vR;
        im[i + k] = uI + vI;
        re[i + k + half] = uR - vR;
        im[i + k + half] = uI - vI;
        const nwr = cwr * wr - cwi * wi;
        cwi = cwr * wi + cwi * wr;
        cwr = nwr;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

/** 二维 FFT（行后列），输入输出可为同一组 ComplexArray */
export function fft2d(re: Float64Array, im: Float64Array, h: number, w: number, inverse: boolean): void {
  const rowRe = new Float64Array(w);
  const rowIm = new Float64Array(w);
  for (let y = 0; y < h; y++) {
    const off = y * w;
    rowRe.set(re.subarray(off, off + w));
    rowIm.set(im.subarray(off, off + w));
    fft1d(rowRe, rowIm, inverse);
    re.set(rowRe, off);
    im.set(rowIm, off);
  }
  const colRe = new Float64Array(h);
  const colIm = new Float64Array(h);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      colRe[y] = re[y * w + x];
      colIm[y] = im[y * w + x];
    }
    fft1d(colRe, colIm, inverse);
    for (let y = 0; y < h; y++) {
      re[y * w + x] = colRe[y];
      im[y * w + x] = colIm[y];
    }
  }
}

export function isPowerOfTwo(n: number): boolean {
  return n > 0 && (n & (n - 1)) === 0;
}

/** 线性插值采样（双线性，边界钳制），用于移位核对等 */
export function sampleBilinear(img: GrayImage, y: number, x: number): number {
  const y0 = Math.floor(y);
  const x0 = Math.floor(x);
  const fy = y - y0;
  const fx = x - x0;
  const ya = Math.max(0, Math.min(img.h - 1, y0));
  const yb = Math.max(0, Math.min(img.h - 1, y0 + 1));
  const xa = Math.max(0, Math.min(img.w - 1, x0));
  const xb = Math.max(0, Math.min(img.w - 1, x0 + 1));
  const v00 = img.data[ya * img.w + xa];
  const v01 = img.data[ya * img.w + xb];
  const v10 = img.data[yb * img.w + xa];
  const v11 = img.data[yb * img.w + xb];
  return (v00 * (1 - fx) + v01 * fx) * (1 - fy) + (v10 * (1 - fx) + v11 * fx) * fy;
}
