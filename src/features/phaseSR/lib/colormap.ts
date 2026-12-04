// 地图着色：灰度 / 可信度（深绿→薄荷→亮黄）/ 残差（发散蓝-白-红）/ 证据 RGB 合成

export type Cmap = 'gray' | 'trust' | 'residual' | 'coverage';

const TRUST_STOPS: Array<[number, [number, number, number]]> = [
  [0.0, [26, 32, 29]],
  [0.35, [38, 84, 66]],
  [0.65, [86, 168, 124]],
  [0.85, [167, 232, 195]],
  [1.0, [244, 255, 214]],
];

const RESID_STOPS: Array<[number, [number, number, number]]> = [
  [0.0, [39, 96, 170]],   // 负残差 蓝
  [0.5, [238, 242, 238]], // 零 近白
  [1.0, [196, 58, 44]],   // 正残差 红
];

function ramp(stops: Array<[number, [number, number, number]]>, t: number): [number, number, number] {
  t = Math.max(0, Math.min(1, t));
  for (let i = 0; i < stops.length - 1; i++) {
    const [p0, c0] = stops[i];
    const [p1, c1] = stops[i + 1];
    if (t >= p0 && t <= p1) {
      const f = (t - p0) / Math.max(1e-9, p1 - p0);
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * f),
        Math.round(c0[1] + (c1[1] - c0[1]) * f),
        Math.round(c0[2] + (c1[2] - c0[2]) * f),
      ];
    }
  }
  return stops[stops.length - 1][1];
}

export function grayRgba(values: Float32Array, w: number, h: number, gain = 1): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const g = Math.max(0, Math.min(255, Math.round(values[i] * gain * 255)));
    rgba[i * 4] = g; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = g; rgba[i * 4 + 3] = 255;
  }
  return rgba;
}

export function mapRgba(values: Float32Array, w: number, h: number, cmap: Cmap, range?: { min: number; max: number }): Uint8ClampedArray {
  let min = range?.min ?? Infinity;
  let max = range?.max ?? -Infinity;
  if (!range) for (const v of values) { if (v < min) min = v; if (v > max) max = v; }
  const span = Math.max(1e-9, max - min);
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    let t: number;
    let rgb: [number, number, number];
    if (cmap === 'residual') {
      // 以 0 为中心的发散色
      const m = Math.max(Math.abs(min), Math.abs(max), 1e-6);
      t = 0.5 + values[i] / (2 * m);
      rgb = ramp(RESID_STOPS, t);
    } else {
      t = (values[i] - min) / span;
      rgb = cmap === 'trust' ? ramp(TRUST_STOPS, t) : ramp(TRUST_STOPS, t * 0.9);
    }
    rgba[i * 4] = rgb[0]; rgba[i * 4 + 1] = rgb[1]; rgba[i * 4 + 2] = rgb[2]; rgba[i * 4 + 3] = 255;
  }
  return rgba;
}

/** 残差（LR 网格）放大为 HR RGBA（最近邻），供画布叠加 */
export function residualToRgbaLR(residual: Float32Array, H: number, W: number, S: number, hrH: number, hrW: number): Uint8ClampedArray {
  let m = 1e-6;
  for (const v of residual) m = Math.max(m, Math.abs(v));
  const rgba = new Uint8ClampedArray(hrH * hrW * 4);
  for (let u = 0; u < hrH; u++) {
    const iy = Math.min(H - 1, Math.floor(u / S));
    for (let v = 0; v < hrW; v++) {
      const ix = Math.min(W - 1, Math.floor(v / S));
      const val = residual[iy * W + ix];
      const t = 0.5 + val / (2 * m);
      const rgb = ramp(RESID_STOPS, t);
      const o = (u * hrW + v) * 4;
      rgba[o] = rgb[0]; rgba[o + 1] = rgb[1]; rgba[o + 2] = rgb[2]; rgba[o + 3] = 255;
    }
  }
  return rgba;
}

/** 证据 RGB 合成：每帧一种颜色，亮度按该帧支撑份额 */
const FRAME_COLORS: Array<[number, number, number]> = [
  [167, 232, 195], // mint
  [120, 190, 255], // blue
  [255, 205, 110], // amber
  [240, 140, 220], // magenta
  [140, 230, 230], // cyan
  [255, 150, 120], // coral
  [190, 170, 255], // violet
];

export function evidenceCompositeRgba(evidence: Float32Array[], w: number, h: number, coverageNorm = 1): Uint8ClampedArray {
  const K = evidence.length;
  const rgba = new Uint8ClampedArray(w * h * 4);
  const totals = new Float32Array(h * w);
  for (let k = 0; k < K; k++) {
    const c = evidence[k];
    for (let i = 0; i < h * w; i++) totals[i] += c[i];
  }
  for (let i = 0; i < h * w; i++) {
    let r = 18, g = 22, b = 20;
    const tot = totals[i] || 1e-9;
    let accR = 0, accG = 0, accB = 0;
    for (let k = 0; k < K; k++) {
      const share = evidence[k][i] / tot;
      const col = FRAME_COLORS[k % FRAME_COLORS.length];
      accR += col[0] * share;
      accG += col[1] * share;
      accB += col[2] * share;
    }
    // 整体亮度按覆盖强度（归一到满覆盖）
    const intensity = Math.max(0, Math.min(1, (totals[i] / Math.max(1e-9, coverageNorm))));
    r = Math.round(r + (accR - r) * intensity);
    g = Math.round(g + (accG - g) * intensity);
    b = Math.round(b + (accB - b) * intensity);
    const o = i * 4;
    rgba[o] = r; rgba[o + 1] = g; rgba[o + 2] = b; rgba[o + 3] = 255;
  }
  return rgba;
}

export const FRAME_PALETTE = FRAME_COLORS;

/** 自适应色程（百分位），让只占小范围的可信度梯度（如边角）在色图中可见 */
export function autoRange(values: Float32Array, lowPct = 2, highPct = 99): { min: number; max: number } {
  const sorted = Array.from(values).sort((a, b) => a - b);
  const lo = sorted[Math.floor((sorted.length * lowPct) / 100)] ?? 0;
  const hi = sorted[Math.min(sorted.length - 1, Math.floor((sorted.length * highPct) / 100))] ?? 1;
  return { min: lo, max: Math.max(hi, lo + 1e-6) };
}
