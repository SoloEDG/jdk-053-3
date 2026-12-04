// 选区 QC：亚像素偏移（相位相关 + 抛物线细化）、模糊 σ（边缘 ESF 拟合）、重叠范围
import { fft2d, isPowerOfTwo, sampleBilinear } from './mathx';
import type { GrayImage, QcReport, Rect, ShiftEstimate, Vec2 } from './types';

function hann2d(h: number, w: number): Float32Array {
  const win = new Float32Array(h * w);
  for (let y = 0; y < h; y++) {
    const hy = 0.5 * (1 - Math.cos((2 * Math.PI * y) / Math.max(1, h - 1)));
    for (let x = 0; x < w; x++) {
      const hx = 0.5 * (1 - Math.cos((2 * Math.PI * x) / Math.max(1, w - 1)));
      win[y * w + x] = hy * hx;
    }
  }
  return win;
}

/** 从 ROI 中取居中的最大 2 的幂方形核对窗 */
export function registrationWindow(roi: Rect, H: number, W: number): { y0: number; x0: number; n: number } {
  const maxN = Math.min(roi.h, roi.w, H, W);
  let n = 1;
  while (n * 2 <= maxN) n *= 2;
  if (!isPowerOfTwo(n)) n = 32;
  const y0 = Math.round(roi.y + (roi.h - n) / 2);
  const x0 = Math.round(roi.x + (roi.w - n) / 2);
  return { y0: Math.max(0, Math.min(H - n, y0)), x0: Math.max(0, Math.min(W - n, x0)), n };
}

function cropWindow(img: GrayImage, y0: number, x0: number, n: number): GrayImage {
  const data = new Float32Array(n * n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) data[y * n + x] = img.data[(y0 + y) * img.w + (x0 + x)];
  }
  return { h: n, w: n, data };
}

/**
 * 相位相关 + 直接 NCC 亚像素细化。
 * 返回值采用前向模型约定 s=(dy,dx)：帧 k 相对参考格网的积分窗平移。
 * 经验证（scripts/phase-build 断言）：FFT 相关峰居中滞后即该约定；
 * 亚像素残差用与前向一致的 warp 关系做 NCC 网格精搜。
 */
export function estimateShift(ref: GrayImage, frame: GrayImage, roi: Rect): {
  shift: Vec2; confidence: number; peakRatio: number; peak: number;
} {
  const { y0, x0, n } = registrationWindow(roi, ref.h, ref.w);
  const a = cropWindow(ref, y0, x0, n);
  const b = cropWindow(frame, y0, x0, n);
  const hann = hann2d(n, n);
  const reA = new Float64Array(n * n);
  const imA = new Float64Array(n * n);
  const reB = new Float64Array(n * n);
  const imB = new Float64Array(n * n);
  for (let i = 0; i < n * n; i++) {
    const w = hann[i];
    reA[i] = a.data[i] * w;
    reB[i] = b.data[i] * w;
  }
  fft2d(reA, imA, n, n, false);
  fft2d(reB, imB, n, n, false);
  // 互功率谱 G = F_ref · conj(F_k)，归一化
  const reC = new Float64Array(n * n);
  const imC = new Float64Array(n * n);
  for (let i = 0; i < n * n; i++) {
    const ar = reA[i], ai = imA[i];
    const br = reB[i], bi = imB[i];
    const cr = ar * br + ai * bi; // A * conj(B)
    const ci = ai * br - ar * bi;
    const mag = Math.hypot(cr, ci) || 1e-12;
    reC[i] = cr / mag;
    imC[i] = ci / mag;
  }
  fft2d(reC, imC, n, n, true);
  // 找峰（逆变换结果实部即相关面）
  let pk = 0;
  let pkVal = -Infinity;
  for (let i = 0; i < n * n; i++) {
    const v = reC[i];
    if (v > pkVal) { pkVal = v; pk = i; }
  }
  const py = Math.floor(pk / n);
  const px = pk % n;
  // 抛物线亚像素初估（环绕取邻）
  const at = (yy: number, xx: number) => reC[((yy + n) % n) * n + ((xx + n) % n)];
  const parab = (left: number, center: number, right: number) => {
    const denom = left - 2 * center + right;
    if (Math.abs(denom) < 1e-9) return 0;
    const d = 0.5 * (left - right) / denom;
    return Math.max(-1, Math.min(1, d));
  };
  const dySub = parab(at(py - 1, px), pkVal, at(py + 1, px));
  const dxSub = parab(at(py, px - 1), pkVal, at(py, px + 1));
  // FFT 索引 → 居中滞后（该滞后即前向模型相位约定）
  const initY = py <= n / 2 ? py + dySub : py - n + dySub;
  const initX = px <= n / 2 ? px + dxSub : px - n + dxSub;

  // ---- NCC 细搜索：warp(k, s)[i,j] = bilinear(k, i - sy, j - sx) ----
  const refineNcc = (s0y: number, s0x: number, range: number, step: number): Vec2 => {
    const r0 = 3;
    const i0 = r0;
    const i1 = n - r0;
    const refVals = new Float32Array((i1 - i0) * (i1 - i0));
    let refMean = 0;
    let q = 0;
    for (let y = i0; y < i1; y++) for (let x = i0; x < i1; x++) {
      refVals[q++] = a.data[y * n + x];
      refMean += a.data[y * n + x];
    }
    refMean /= refVals.length;
    const refC = new Float32Array(refVals.length);
    let refNorm = 0;
    for (let i = 0; i < refVals.length; i++) { refC[i] = refVals[i] - refMean; refNorm += refC[i] * refC[i]; }
    refNorm = Math.sqrt(refNorm) || 1e-9;
    let best = { sy: s0y, sx: s0x, score: -Infinity };
    const steps = Math.round(range / step);
    for (let iy = -steps; iy <= steps; iy++) {
      const sy = s0y + iy * step;
      for (let ix = -steps; ix <= steps; ix++) {
        const sx = s0x + ix * step;
        let wMean = 0;
        const wVals = new Float32Array(refVals.length);
        let qq = 0;
        for (let y = i0; y < i1; y++) for (let x = i0; x < i1; x++) {
          const wv = sampleBilinear(b, y - sy, x - sx);
          wVals[qq++] = wv;
          wMean += wv;
        }
        wMean /= wVals.length;
        let num = 0;
        let wNorm2 = 0;
        for (let i = 0; i < wVals.length; i++) {
          const wc = wVals[i] - wMean;
          num += refC[i] * wc;
          wNorm2 += wc * wc;
        }
        const score = num / (refNorm * Math.sqrt(wNorm2) || 1e-9);
        if (score > best.score) best = { sy, sx, score };
      }
    }
    return { y: best.sy, x: best.sx };
  };
  const coarse = refineNcc(initY, initX, 0.4, 0.05);
  const fine = refineNcc(coarse.y, coarse.x, 0.05, 0.01);
  const shift: Vec2 = fine;

  // 置信度与锐度
  const vals: number[] = [];
  for (let i = 0; i < n * n; i++) vals.push(Math.abs(reC[i]));
  vals.sort((p, q) => p - q);
  const bg = vals[Math.floor(vals.length * 0.5)];
  const rms = Math.sqrt(vals.reduce((s, v) => s + v * v, 0) / vals.length);
  const confidence = Math.max(0, Math.min(1, (pkVal - bg) / Math.max(1e-6, pkVal)));
  const peakRatio = pkVal / Math.max(1e-6, rms);
  return { shift, confidence, peakRatio, peak: pkVal };
}

function erf(x: number): number {
  // Abramowitz-Stegun 7.1.26
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
  return sign * y;
}

/** 边缘 ESF 拟合等效高斯 σ（已做像素孔径方差修正，返回光学 σ_LR） */
export function estimateBlurSigma(img: GrayImage, roi: Rect): { sigmaOptical: number; sigmaObserved: number } {
  // 在 ROI 裁剪上做 Sobel
  const x0 = Math.max(0, Math.floor(roi.x));
  const y0 = Math.max(0, Math.floor(roi.y));
  const w = Math.min(img.w - x0, Math.ceil(roi.w));
  const h = Math.min(img.h - y0, Math.ceil(roi.h));
  const crop: GrayImage = { h, w, data: new Float32Array(h * w) };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) crop.data[y * w + x] = img.data[(y0 + y) * img.w + (x0 + x)];

  const gx = new Float32Array(h * w);
  const gy = new Float32Array(h * w);
  const mag = new Float32Array(h * w);
  let maxMag = 0;
  const at = (y: number, x: number) => crop.data[Math.max(0, Math.min(h - 1, y)) * w + Math.max(0, Math.min(w - 1, x))];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const sx = -at(y - 1, x - 1) - 2 * at(y, x - 1) - at(y + 1, x - 1)
        + at(y - 1, x + 1) + 2 * at(y, x + 1) + at(y + 1, x + 1);
      const sy = -at(y - 1, x - 1) - 2 * at(y - 1, x) - at(y - 1, x + 1)
        + at(y + 1, x - 1) + 2 * at(y + 1, x) + at(y + 1, x + 1);
      gx[y * w + x] = sx;
      gy[y * w + x] = sy;
      const m = Math.hypot(sx, sy);
      mag[y * w + x] = m;
      if (m > maxMag) maxMag = m;
    }
  }
  // 选强边缘点（梯度前 ~12% 且超过绝对下限）
  const candidates: Array<{ y: number; x: number; ny: number; nx: number }> = [];
  const threshold = Math.max(0.18, maxMag * 0.28);
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const m = mag[y * w + x];
      if (m < threshold) continue;
      candidates.push({ y, x, ny: gy[y * w + x] / (m || 1), nx: gx[y * w + x] / (m || 1) });
    }
  }
  // 网格剖面 t ∈ [-2.5, 2.5]，步长 0.1
  const ts: number[] = [];
  for (let t = -2.5; t <= 2.5001; t += 0.1) ts.push(Math.round(t * 10) / 10);
  const profiles: Float32Array[] = [];
  const step = 2;
  for (let ei = 0; ei < candidates.length; ei += step) {
    const e = candidates[ei];
    const p = new Float32Array(ts.length);
    for (let i = 0; i < ts.length; i++) {
      const t = ts[i];
      // 沿法向采样（crop 坐标）
      p[i] = sampleBilinear(crop, e.y + e.ny * t, e.x + e.nx * t);
    }
    // 方向归一：使剖面随 t 单调上升
    if (p[ts.length - 1] < p[0]) for (let i = 0; i < p.length; i++) p[i] = -p[i];
    // 中点过零对齐边缘中心
    const lo = p[0];
    const hi = p[ts.length - 1];
    const mid = (lo + hi) / 2;
    let centerT = 0;
    for (let i = 0; i < ts.length - 1; i++) {
      if ((p[i] - mid) * (p[i + 1] - mid) <= 0 && p[i + 1] !== p[i]) {
        const frac = (mid - p[i]) / (p[i + 1] - p[i]);
        centerT = ts[i] + frac * (ts[i + 1] - ts[i]);
        break;
      }
    }
    // 重采样到以边缘为 0 的网格
    const aligned = new Float32Array(ts.length);
    for (let i = 0; i < ts.length; i++) {
      const tt = ts[i] + centerT; // 原始坐标中边缘在 centerT，平移使边缘到 0
      const idx = (tt - ts[0]) / (ts[1] - ts[0]);
      const i0 = Math.max(0, Math.min(ts.length - 2, Math.floor(idx)));
      const f = idx - i0;
      aligned[i] = p[i0] * (1 - f) + p[i0 + 1] * f;
    }
    profiles.push(aligned);
    if (profiles.length >= 240) break;
  }
  if (profiles.length < 8) return { sigmaOptical: 0.72, sigmaObserved: 0.78 };
  const esfp = new Float32Array(ts.length);
  for (const p of profiles) for (let i = 0; i < ts.length; i++) esfp[i] += p[i] / profiles.length;

  // 网格搜索 σ_obs，模型 p = α + β Φ(t/σ)
  let best = { sse: Infinity, sigma: 0.78, alpha: 0, beta: 1 };
  for (let sigma = 0.35; sigma <= 1.7; sigma += 0.02) {
    const E = new Float32Array(ts.length);
    for (let i = 0; i < ts.length; i++) E[i] = 0.5 * (1 + erf(ts[i] / (sigma * Math.SQRT2)));
    // 最小二乘 α,β
    let sE = 0, sP = 0, sEE = 0, sEP = 0;
    for (let i = 0; i < ts.length; i++) { sE += E[i]; sP += esfp[i]; sEE += E[i] * E[i]; sEP += E[i] * esfp[i]; }
    const n = ts.length;
    const det = n * sEE - sE * sE || 1e-9;
    const beta = (n * sEP - sE * sP) / det;
    const alpha = (sP - beta * sE) / n;
    let sse = 0;
    for (let i = 0; i < ts.length; i++) {
      const r = esfp[i] - (alpha + beta * E[i]);
      sse += r * r;
    }
    if (sse < best.sse) best = { sse, sigma, alpha, beta };
  }
  const sigmaObserved = best.sigma;
  // 像素积分孔径（1×1 方窗）方差 1/12 与光学高斯卷积
  const sigmaOptical = Math.sqrt(Math.max(0.02, sigmaObserved * sigmaObserved - 1 / 12));
  return { sigmaOptical, sigmaObserved };
}

/** 计算某相位相对参考格网的 FOV 重叠矩形 */
export function overlapForShift(shift: Vec2, H: number, W: number): Rect {
  const y0 = Math.max(0, shift.y);
  const y1 = Math.min(H, H + shift.y);
  const x0 = Math.max(0, shift.x);
  const x1 = Math.min(W, W + shift.x);
  return { y: y0, x: x0, h: Math.max(0, y1 - y0), w: Math.max(0, x1 - x0) };
}

export function runQc(frames: GrayImage[], roi: Rect): QcReport {
  const reference = frames[0];
  const frameEstimates: ShiftEstimate[] = [];
  let sigmaSum = 0;
  for (let k = 0; k < frames.length; k++) {
    const est = k === 0
      ? { shift: { y: 0, x: 0 }, confidence: 1, peakRatio: 1, peak: 1 }
      : estimateShift(reference, frames[k], roi);
    const blur = estimateBlurSigma(frames[k], roi);
    const overlap = overlapForShift(est.shift, reference.h, reference.w);
    const overlapFraction = (overlap.h * overlap.w) / (reference.h * reference.w);
    frameEstimates.push({
      frameIndex: k,
      shift: est.shift,
      confidence: est.confidence,
      peakRatio: est.peakRatio,
      blurSigma: blur.sigmaOptical,
      overlap,
      overlapFraction,
    });
    sigmaSum += blur.sigmaOptical;
  }
  // 公共重叠
  let y0 = 0, y1 = reference.h, x0 = 0, x1 = reference.w;
  for (const e of frameEstimates) {
    y0 = Math.max(y0, e.overlap.y);
    y1 = Math.min(y1, e.overlap.y + e.overlap.h);
    x0 = Math.max(x0, e.overlap.x);
    x1 = Math.min(x1, e.overlap.x + e.overlap.w);
  }
  const commonOverlap: Rect = { y: y0, x: x0, h: Math.max(0, y1 - y0), w: Math.max(0, x1 - x0) };
  const { n } = registrationWindow(roi, reference.h, reference.w);
  return {
    roi,
    windowSize: { h: n, w: n },
    referenceIndex: 0,
    frames: frameEstimates,
    commonOverlap,
    commonOverlapFraction: (commonOverlap.h * commonOverlap.w) / (reference.h * reference.w),
    blurSigmaMedian: sigmaSum / frames.length,
  };
}
