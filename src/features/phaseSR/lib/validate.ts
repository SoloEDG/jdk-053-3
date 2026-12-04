// 保留照片验证：把重建结果前向投影到保留帧，计算残差与局部冲突
import { robustSigma } from './mathx';
import { applyA, buildGeometry } from './operator';
import type { PhaseCaseSpec, ValidationReport } from './types';

export const TILE = 16; // LR 像素 tiles

export function validateHoldout(
  spec: PhaseCaseSpec,
  xExt: Float32Array,
  holdout: { data: Float32Array; h: number; w: number },
  holdoutShift: { y: number; x: number },
  sigmaLr: number,
): ValidationReport {
  const geom = buildGeometry(spec, holdoutShift);
  const pred = applyA(xExt, geom, sigmaLr);
  const n = holdout.data.length;
  const residual = new Float32Array(n);
  let se = 0;
  let sumP = 0;
  let sumT = 0;
  let sumP2 = 0;
  let sumT2 = 0;
  for (let i = 0; i < n; i++) {
    const r = holdout.data[i] - pred[i];
    residual[i] = r;
    se += r * r;
    sumP += pred[i];
    sumT += holdout.data[i];
    sumP2 += pred[i] * pred[i];
    sumT2 += holdout.data[i] * holdout.data[i];
  }
  const mse = se / n;
  const rmse = Math.sqrt(mse);
  const tMin = Math.min(...Array.from(holdout.data));
  const tMax = Math.max(...Array.from(holdout.data));
  const nrmse = rmse / Math.max(1e-6, tMax - tMin);
  const psnrDb = mse > 1e-12 ? 10 * Math.log10(1 / mse) : 99;
  // Pearson 相关
  const mp = sumP / n;
  const mt = sumT / n;
  let cov = 0;
  for (let i = 0; i < n; i++) cov += (pred[i] - mp) * (holdout.data[i] - mt);
  const vp = Math.max(1e-12, sumP2 - n * mp * mp);
  const vt = Math.max(1e-12, sumT2 - n * mt * mt);
  const correlation = cov / Math.sqrt(vp * vt);

  const sigmaR = robustSigma(residual);
  const threshold = Math.max(0.03, 5 * sigmaR);

  // 分块残差
  const tilesY = Math.ceil(spec.H / TILE);
  const tilesX = Math.ceil(spec.W / TILE);
  const conflictMask = new Uint8Array(spec.H * spec.W);
  const conflictTiles: ValidationReport['conflictTiles'] = [];
  const tileFlag: boolean[][] = [];
  for (let ty = 0; ty < tilesY; ty++) {
    tileFlag.push([]);
    for (let tx = 0; tx < tilesX; tx++) {
      const y0 = ty * TILE;
      const x0 = tx * TILE;
      const h = Math.min(TILE, spec.H - y0);
      const w = Math.min(TILE, spec.W - x0);
      let sq = 0;
      let ab = 0;
      let cnt = 0;
      for (let y = y0; y < y0 + h; y++) {
        for (let x = x0; x < x0 + w; x++) {
          const r = residual[y * spec.W + x];
          sq += r * r;
          ab += Math.abs(r);
          cnt++;
          if (Math.abs(r) > threshold) conflictMask[y * spec.W + x] = 1;
        }
      }
      const rms = Math.sqrt(sq / cnt);
      const meanAbs = ab / cnt;
      const flag = rms > threshold;
      tileFlag[ty].push(flag);
      if (flag) {
        conflictTiles.push({ y: y0, x: x0, h, w, rms, meanAbs });
      }
    }
  }

  // 连通域合并（4 邻接 tile）→ 冲突区域矩形
  const visited = Array.from({ length: tilesY }, () => new Array<boolean>(tilesX).fill(false));
  const conflictRegions: ValidationReport['conflictRegions'] = [];
  for (let ty = 0; ty < tilesY; ty++) {
    for (let tx = 0; tx < tilesX; tx++) {
      if (!tileFlag[ty][tx] || visited[ty][tx]) continue;
      const stack = [[ty, tx]];
      visited[ty][tx] = true;
      let minY = ty * TILE, minX = tx * TILE, maxY = Math.min(spec.H, (ty + 1) * TILE), maxX = Math.min(spec.W, (tx + 1) * TILE);
      while (stack.length) {
        const [cy, cx] = stack.pop()!;
        for (const [dy, dx] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const ny = cy + dy, nx = cx + dx;
          if (ny < 0 || nx < 0 || ny >= tilesY || nx >= tilesX) continue;
          if (!tileFlag[ny][nx] || visited[ny][nx]) continue;
          visited[ny][nx] = true;
          stack.push([ny, nx]);
          minY = Math.min(minY, ny * TILE);
          minX = Math.min(minX, nx * TILE);
          maxY = Math.max(maxY, Math.min(spec.H, (ny + 1) * TILE));
          maxX = Math.max(maxX, Math.min(spec.W, (nx + 1) * TILE));
        }
      }
      conflictRegions.push({ y: minY, x: minX, h: maxY - minY, w: maxX - minX });
    }
  }

  const passed = conflictTiles.length === 0 && nrmse < 0.05;
  return {
    holdoutIndex: -1, // 由 pipeline 填充
    holdoutFile: '',
    nrmse, psnrDb, correlation, residualSigma: sigmaR, threshold,
    passed, conflictTiles, conflictRegions, conflictMask, residual,
  };
}
