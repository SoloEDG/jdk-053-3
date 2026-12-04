// 多帧错相前向模型：A_k = D_k ∘ B_σ
// B_σ：HR 网格上的高斯模糊（零边距、对称核 → 算子自伴，A^T 可严格复用）
// D_k：相位偏移的 S×S 积分窗面积加权下采样（支持任意亚像素偏移）
import { gaussianKernel } from './mathx';
import type { GrayImage, PhaseCaseSpec, Vec2 } from './types';

export interface FrameGeometry {
  H: number; W: number; S: number; pad: number;
  Gh: number; Gw: number;
  lrCount: number;
  /** 每个 LR 像素在 flat 贡献表中的区间 */
  offset: Int32Array; // length lrCount+1
  cellIndex: Int32Array; // HR 线性索引
  weight: Float32Array; // 面积权重（每个 LR 行权重和为 1）
  shift: Vec2;
}

/** 对称（零填充）可分离高斯模糊；核对称 ⇒ 矩阵自伴 */
export function blurSymmetric(src: Float32Array, h: number, w: number, sigma: number): Float32Array {
  if (sigma <= 1e-6) return src.slice();
  const { kernel, radius } = gaussianKernel(sigma);
  const tmp = new Float32Array(h * w);
  const out = new Float32Array(h * w);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let t = -radius; t <= radius; t++) {
        const xx = x + t;
        if (xx >= 0 && xx < w) acc += src[row + xx] * kernel[t + radius];
      }
      tmp[row + x] = acc;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let t = -radius; t <= radius; t++) {
        const yy = y + t;
        if (yy >= 0 && yy < h) acc += tmp[yy * w + x] * kernel[t + radius];
      }
      out[y * w + x] = acc;
    }
  }
  return out;
}

/** 构造某一帧的偏移积分窗几何（面积权重稀疏表） */
export function buildGeometry(spec: PhaseCaseSpec, shift: Vec2): FrameGeometry {
  const { H, W, S, pad } = spec;
  const Gh = S * (H + 2 * pad);
  const Gw = S * (W + 2 * pad);
  const lrCount = H * W;
  const offset = new Int32Array(lrCount + 1);
  const cellIndex: number[] = [];
  const weight: number[] = [];
  for (let i = 0; i < H; i++) {
    for (let j = 0; j < W; j++) {
      const li = i * W + j;
      offset[li] = cellIndex.length;
      // 积分窗（LR 坐标）
      const wy0 = i + shift.y;
      const wy1 = i + 1 + shift.y;
      const wx0 = j + shift.x;
      const wx1 = j + 1 + shift.x;
      // 覆盖的 HR 单元格范围
      const uStart = Math.max(0, Math.floor((wy0 + pad) * S) - 0);
      const uEnd = Math.min(Gh, Math.ceil((wy1 + pad) * S));
      const vStart = Math.max(0, Math.floor((wx0 + pad) * S));
      const vEnd = Math.min(Gw, Math.ceil((wx1 + pad) * S));
      for (let u = uStart; u < uEnd; u++) {
        const cy0 = -pad + u / S;
        const cy1 = -pad + (u + 1) / S;
        const oly = Math.min(wy1, cy1) - Math.max(wy0, cy0);
        if (oly <= 1e-12) continue;
        for (let v = vStart; v < vEnd; v++) {
          const cx0 = -pad + v / S;
          const cx1 = -pad + (v + 1) / S;
          const olx = Math.min(wx1, cx1) - Math.max(wx0, cx0);
          if (olx <= 1e-12) continue;
          const a = oly * olx; // 窗面积为 1 LR²，权重即面积分数
          if (a > 1e-9) {
            cellIndex.push(u * Gw + v);
            weight.push(a);
          }
        }
      }
    }
  }
  offset[lrCount] = cellIndex.length;
  return {
    H, W, S, pad, Gh, Gw, lrCount,
    offset,
    cellIndex: Int32Array.from(cellIndex),
    weight: Float32Array.from(weight),
    shift,
  };
}

/** D：HR 模糊图 → LR 观测 */
export function downSample(bx: Float32Array, g: FrameGeometry, yOut?: Float32Array): Float32Array {
  const y = yOut ?? new Float32Array(g.lrCount);
  const { offset, cellIndex, weight } = g;
  for (let li = 0; li < g.lrCount; li++) {
    let acc = 0;
    for (let c = offset[li]; c < offset[li + 1]; c++) {
      acc += weight[c] * bx[cellIndex[c]];
    }
    y[li] = acc;
  }
  return y;
}

/** D^T：LR 向量 → HR 散射（D 的严格转置） */
export function upScatter(y: Float32Array, g: FrameGeometry, out?: Float32Array): Float32Array {
  const x = out ?? new Float32Array(g.Gh * g.Gw);
  if (!out) x.fill(0);
  const { offset, cellIndex, weight } = g;
  for (let li = 0; li < g.lrCount; li++) {
    const yv = y[li];
    if (yv === 0) continue;
    for (let c = offset[li]; c < offset[li + 1]; c++) {
      x[cellIndex[c]] += weight[c] * yv;
    }
  }
  return x;
}

/** A_k x = D_k B_σ x（返回 LR 图） */
export function applyA(x: Float32Array, g: FrameGeometry, sigmaLr: number): Float32Array {
  const sigmaHr = sigmaLr * g.S;
  const bx = blurSymmetric(x, g.Gh, g.Gw, sigmaHr);
  return downSample(bx, g);
}

/** A_k^T y = B_σ D_k^T y（B 自伴） */
export function applyAT(y: Float32Array, g: FrameGeometry, sigmaLr: number): Float32Array {
  const dt = upScatter(y, g);
  return blurSymmetric(dt, g.Gh, g.Gw, sigmaLr * g.S);
}

/**
 * 每帧 HR 观测支撑图 c_k = B D_k^T 1：
 * 数值越大表示该 HR 位置被此帧观测路径覆盖越强（含 PSF 展布）。
 */
export function frameCoverage(g: FrameGeometry, sigmaLr: number): Float32Array {
  const ones = new Float32Array(g.lrCount).fill(1);
  return applyAT(ones, g, sigmaLr);
}

/** 把扩展网格中的 FOV 裁剪为 HR 裁剪图 */
export function cropExtended(xExt: Float32Array, spec: PhaseCaseSpec): GrayImage {
  const { S, pad, H, W } = spec;
  const Gh = S * (H + 2 * pad);
  const Gw = S * (W + 2 * pad);
  const h = H * S;
  const w = W * S;
  const data = new Float32Array(h * w);
  const u0 = pad * S;
  const v0 = pad * S;
  for (let u = 0; u < h; u++) {
    data.set(xExt.subarray((u0 + u) * Gw + v0, (u0 + u) * Gw + v0 + w), u * w);
  }
  return { h, w, data };
}

/** Neumann 型离散梯度能量算子 L（‖∇x‖² 的正规算子），边界只计存在的邻接 */
export function regularizerL(src: Float32Array, h: number, w: number, out?: Float32Array): Float32Array {
  const L = out ?? new Float32Array(h * w);
  for (let yy = 0; yy < h; yy++) {
    for (let xx = 0; xx < w; xx++) {
      const i = yy * w + xx;
      // Lx = Σ_edges (x_i - x_j) 对 x_i 的导数 = deg*x_i - Σ邻居 x_j
      const deg = (yy > 0 ? 1 : 0) + (yy < h - 1 ? 1 : 0) + (xx > 0 ? 1 : 0) + (xx < w - 1 ? 1 : 0);
      let acc = deg * src[i];
      if (yy > 0) acc -= src[i - w];
      if (yy < h - 1) acc -= src[i + w];
      if (xx > 0) acc -= src[i - 1];
      if (xx < w - 1) acc -= src[i + 1];
      L[i] = acc;
    }
  }
  return L;
}
