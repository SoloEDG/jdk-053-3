// 多帧错相超分重建：矩阵自由的 Tikhonov + 梯度正则，预条件共轭梯度
import { applyAT, applyA, buildGeometry, frameCoverage, regularizerL, type FrameGeometry } from './operator';
import type { GrayImage, PhaseCaseSpec, QcReport } from './types';

export interface ReconstructResult {
  xExt: Float32Array;
  geometries: FrameGeometry[];
  evidenceExt: Float32Array[]; // 每个训练帧在扩展网格上的支撑图
  iterations: number;
  relResidual: number;
}

export interface ReconstructOptions {
  reg?: number;      // 相对 K 的正则系数（λ = reg * K）
  maxIter?: number;
  tol?: number;
  onProgress?: (iter: number, rel: number) => void;
}

export function reconstruct(
  spec: PhaseCaseSpec,
  frames: GrayImage[],
  qc: QcReport,
  trainIndices: number[],
  sigmaLr: number,
  options: ReconstructOptions = {},
): ReconstructResult {
  const reg = options.reg ?? spec.reg;
  const maxIter = options.maxIter ?? spec.cgIter;
  const tol = options.tol ?? 1e-6;
  const K = trainIndices.length;
  const lambda = reg * K; // 数据项为 K 帧求和，正则按帧数归一尺度

  const Gh = spec.S * (spec.H + 2 * spec.pad);
  const Gw = spec.S * (spec.W + 2 * spec.pad);
  const N = Gh * Gw;

  const geometries: FrameGeometry[] = trainIndices.map(fi =>
    buildGeometry(spec, qc.frames[fi]?.shift ?? { y: 0, x: 0 }));

  // b = Σ A_k^T y_k
  const b = new Float32Array(N);
  const evidenceExt: Float32Array[] = [];
  trainIndices.forEach((fi, k) => {
    const g = geometries[k];
    const at = applyAT(frames[fi].data, g, sigmaLr);
    for (let i = 0; i < N; i++) b[i] += at[i];
    evidenceExt.push(frameCoverage(g, sigmaLr));
  });

  // Jacobi 预条件对角近似：d ≈ Σ c_k + λ·deg（H 的行和/对角尺度）
  const d = new Float32Array(N);
  for (let u = 0; u < Gh; u++) {
    for (let v = 0; v < Gw; v++) {
      const i = u * Gw + v;
      const deg = (u > 0 ? 1 : 0) + (u < Gh - 1 ? 1 : 0) + (v > 0 ? 1 : 0) + (v < Gw - 1 ? 1 : 0);
      let cov = 0;
      for (const c of evidenceExt) cov += c[i];
      d[i] = Math.max(1e-6, cov + lambda * deg);
    }
  }

  const matvec = (x: Float32Array): Float32Array => {
    const Hx = new Float32Array(N);
    for (let k = 0; k < K; k++) {
      const av = applyA(x, geometries[k], sigmaLr);
      const atv = applyAT(av, geometries[k], sigmaLr);
      for (let i = 0; i < N; i++) Hx[i] += atv[i];
    }
    const Lx = regularizerL(x, Gh, Gw);
    for (let i = 0; i < N; i++) Hx[i] += lambda * Lx[i];
    return Hx;
  };

  // 预条件 CG
  const x = new Float32Array(N);
  const r = b.slice(); // x0=0
  const z = new Float32Array(N);
  const p = new Float32Array(N);
  for (let i = 0; i < N; i++) { z[i] = r[i] / d[i]; p[i] = z[i]; }
  let rz = 0;
  let bNorm = 0;
  for (let i = 0; i < N; i++) { rz += r[i] * z[i]; bNorm += b[i] * b[i]; }
  bNorm = Math.sqrt(bNorm) || 1;
  let iterations = 0;
  let rel = 1;
  for (let it = 0; it < maxIter; it++) {
    iterations = it + 1;
    const Hp = matvec(p);
    let pHp = 0;
    for (let i = 0; i < N; i++) pHp += p[i] * Hp[i];
    const alpha = rz / Math.max(1e-12, pHp);
    for (let i = 0; i < N; i++) { x[i] += alpha * p[i]; r[i] -= alpha * Hp[i]; }
    let rNorm = 0;
    for (let i = 0; i < N; i++) rNorm += r[i] * r[i];
    rel = Math.sqrt(rNorm) / bNorm;
    options.onProgress?.(iterations, rel);
    if (rel < tol) break;
    for (let i = 0; i < N; i++) z[i] = r[i] / d[i];
    let rzNew = 0;
    for (let i = 0; i < N; i++) rzNew += r[i] * z[i];
    const beta = rzNew / Math.max(1e-12, rz);
    for (let i = 0; i < N; i++) p[i] = z[i] + beta * p[i];
    rz = rzNew;
  }
  return { xExt: x, geometries, evidenceExt, iterations, relResidual: rel };
}
