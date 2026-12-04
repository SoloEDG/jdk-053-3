// 方向性质证度量：剖面提取、细线对分离判定、条带调制度曲线、可信度簇统计、局部证据聚合
import type {
  ClusterTrust, CornerTrust, DirectionCurve, DirectionCurvePoint, GrayImage,
  InspectorEvidence, PairMetric, PhaseCaseSpec, ProfileSeparation,
  Rect,
} from './types';
import type { TargetLayout, PairSpec } from './target';

/** HR 裁剪图沿 x 方向取剖面（对 y 区间 [by0,by1] LR 求平均） */
export function profileX(img: GrayImage, S: number, by0: number, by1: number): { xs: Float64Array; p: Float32Array } {
  const u0 = Math.max(0, Math.floor(by0 * S));
  const u1 = Math.min(img.h, Math.ceil(by1 * S));
  const n = img.w;
  const xs = new Float64Array(n);
  const p = new Float32Array(n);
  const rows = Math.max(1, u1 - u0);
  for (let v = 0; v < n; v++) {
    let acc = 0;
    for (let u = u0; u < u1; u++) acc += img.data[u * n + v];
    p[v] = acc / rows;
    xs[v] = (v + 0.5) / S;
  }
  return { xs, p };
}

/** HR 裁剪图沿 y 方向取剖面（对 x 区间 [bx0,bx1] LR 求平均） */
export function profileY(img: GrayImage, S: number, bx0: number, bx1: number): { ys: Float64Array; p: Float32Array } {
  const v0 = Math.max(0, Math.floor(bx0 * S));
  const v1 = Math.min(img.w, Math.ceil(bx1 * S));
  const n = img.h;
  const ys = new Float64Array(n);
  const p = new Float32Array(n);
  const cols = Math.max(1, v1 - v0);
  for (let u = 0; u < n; u++) {
    let acc = 0;
    for (let v = v0; v < v1; v++) acc += img.data[u * img.w + v];
    p[u] = acc / cols;
    ys[u] = (u + 0.5) / S;
  }
  return { ys, p };
}

function smooth3(p: Float32Array): Float32Array {
  const out = new Float32Array(p.length);
  for (let i = 0; i < p.length; i++) {
    const a = p[Math.max(0, i - 1)];
    const b = p[i];
    const c = p[Math.min(p.length - 1, i + 1)];
    out[i] = 0.25 * a + 0.5 * b + 0.25 * c;
  }
  return out;
}

/** 在剖面上判定 c±d/2 的一对细线是否真的被分开（几何感知的谷峰判据） */
export function analyzePair(
  coords: Float64Array, p: Float32Array, c: number, d: number, S: number,
): ProfileSeparation {
  void S;
  const sp = smooth3(p);
  // 只在目标对附近取样
  const wLo = c - d / 2 - 0.4;
  const wHi = c + d / 2 + 0.4;
  const idx: number[] = [];
  for (let i = 0; i < coords.length; i++) if (coords[i] >= wLo && coords[i] <= wHi) idx.push(i);
  if (idx.length < 5) return { peaks: [], peakValues: [], valley: 1, valleyRatio: 1, separated: false, measuredSeparation: null, contrast: 0 };

  const valueAt = (lr: number) => {
    // 线性插值取剖面值
    let lo = 0;
    let hi = coords.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (coords[mid] < lr) lo = mid + 1; else hi = mid; }
    const i1 = lo;
    const i0 = Math.max(0, i1 - 1);
    if (i1 >= coords.length) return sp[sp.length - 1];
    const t = (lr - coords[i0]) / Math.max(1e-9, coords[i1] - coords[i0]);
    return sp[i0] * (1 - t) + sp[i1] * t;
  };
  // 在名义线位附近 ±0.22 LR 窗口内找各自峰位
  const findPeakNear = (target: number) => {
    let bestI = -1;
    let bestV = -Infinity;
    for (const i of idx) {
      if (Math.abs(coords[i] - target) <= 0.22 && sp[i] > bestV) { bestV = sp[i]; bestI = i; }
    }
    return bestI >= 0 ? { i: bestI, v: bestV, x: coords[bestI] } : { i: -1, v: valueAt(target), x: target };
  };
  const left = findPeakNear(c - d / 2);
  const right = findPeakNear(c + d / 2);
  // 两峰之间的谷（避开峰窗）
  const vLo = c - d / 2 + 0.1;
  const vHi = c + d / 2 - 0.1;
  let valley = Infinity;
  for (const i of idx) if (coords[i] >= vLo && coords[i] <= vHi) valley = Math.min(valley, sp[i]);
  if (!Number.isFinite(valley)) valley = Math.min(left.v, right.v);
  const meanPeak = (left.v + right.v) / 2;
  const valleyRatio = valley / Math.max(1e-6, meanPeak);
  const measuredSeparation = Math.abs(right.x - left.x);
  // 判据（经合成靶标定）：谷值低于峰均 90%，且两峰间距与名义线距相容。
  // 合并的单峰剖面谷比通常 ≥0.99；真实分开的双线在低噪声平均剖面下 ≤0.90。
  const separated = valleyRatio < 0.9 &&
    measuredSeparation > d * 0.55 && measuredSeparation < d * 1.7;
  // 同时列出剖面中的局部极大（供 UI/调试）
  const minDistIdx = Math.max(2, Math.round(S * 0.12));
  const cand: Array<{ i: number; v: number }> = [];
  for (let k = 1; k < idx.length - 1; k++) {
    const i = idx[k];
    if (sp[i] >= sp[i - 1] && sp[i] >= sp[i + 1]) cand.push({ i, v: sp[i] });
  }
  cand.sort((a, b) => b.v - a.v);
  const picked: Array<{ i: number; v: number }> = [];
  for (const cd of cand) {
    if (picked.every(q => Math.abs(q.i - cd.i) >= minDistIdx)) picked.push(cd);
    if (picked.length >= 3) break;
  }
  picked.sort((a, b) => a.i - b.i);
  return {
    peaks: [left.x, right.x],
    peakValues: [left.v, right.v],
    valley, valleyRatio, separated,
    measuredSeparation: separated ? measuredSeparation : (picked.length >= 2 ? Math.abs(coords[picked[1].i] - coords[picked[0].i]) : null),
    contrast: (meanPeak - valley) / Math.max(1e-6, meanPeak),
  };
}

function modulationAt(coords: Float64Array, p: Float32Array, freq: number): number {
  let dc = 0;
  let re = 0;
  let im = 0;
  for (let i = 0; i < coords.length; i++) {
    dc += p[i];
    const ang = 2 * Math.PI * freq * coords[i];
    re += p[i] * Math.cos(ang);
    im += p[i] * Math.sin(ang);
  }
  const n = coords.length;
  dc /= n;
  const amp = (2 * Math.hypot(re, im)) / n;
  return amp / Math.max(1e-6, dc);
}

export function buildCurves(
  spec: PhaseCaseSpec, layout: TargetLayout, sr: GrayImage, baseline: GrayImage, truth?: GrayImage,
): DirectionCurve[] {
  const curves: DirectionCurve[] = [];
  // 竖直条组 → 沿 x 剖面 → 衡量分离竖细线的水平方向采样
  const xPoints: DirectionCurvePoint[] = layout.xGroups.map(g => {
    const half = 1.5 * g.pitch + 0.15;
    const cut = (img: GrayImage) => {
      const { xs, p } = profileX(img, spec.S, g.y0, g.y1);
      // 限定组的 x 范围
      const m = xs.map((x, i) => (x >= g.cx - half && x <= g.cx + half ? i : -1)).filter(i => i >= 0);
      const xs2 = new Float64Array(m.length);
      const p2 = new Float32Array(m.length);
      m.forEach((ii, k) => { xs2[k] = xs[ii]; p2[k] = p[ii]; });
      return modulationAt(xs2, p2, 1 / g.pitch);
    };
    return {
      pitch: g.pitch, frequency: 1 / g.pitch,
      baselineMod: cut(baseline), srMod: cut(sr),
      truthMod: truth ? cut(truth) : undefined,
    };
  });
  curves.push({ orientation: 'x', label: '水平剖面 · 分离竖细线', points: xPoints });

  // 水平条组 → 沿 y 剖面 → 衡量分离横细线的竖直方向采样
  const yPoints: DirectionCurvePoint[] = layout.yGroups.map(g => {
    const half = 1.5 * g.pitch + 0.15;
    const cut = (img: GrayImage) => {
      const { ys, p } = profileY(img, spec.S, g.x0, g.x1);
      const m = ys.map((y, i) => (y >= g.cy - half && y <= g.cy + half ? i : -1)).filter(i => i >= 0);
      const ys2 = new Float64Array(m.length);
      const p2 = new Float32Array(m.length);
      m.forEach((ii, k) => { ys2[k] = ys[ii]; p2[k] = p[ii]; });
      return modulationAt(ys2, p2, 1 / g.pitch);
    };
    return {
      pitch: g.pitch, frequency: 1 / g.pitch,
      baselineMod: cut(baseline), srMod: cut(sr),
      truthMod: truth ? cut(truth) : undefined,
    };
  });
  curves.push({ orientation: 'y', label: '竖直剖面 · 分离横细线', points: yPoints });
  return curves;
}

function metricForPair(
  id: string, orientation: 'x' | 'y', p: PairSpec, spec: PhaseCaseSpec,
  sr: GrayImage, baseline: GrayImage, truth?: GrayImage,
): PairMetric {
  const run = (img: GrayImage): ProfileSeparation => {
    if (orientation === 'x') {
      const { xs, p: pj } = profileX(img, spec.S, p.band0, p.band1);
      return analyzePair(xs, pj, p.c, p.d, spec.S);
    }
    const { ys, p: pj } = profileY(img, spec.S, p.band0, p.band1);
    return analyzePair(ys, pj, p.c, p.d, spec.S);
  };
  return {
    id, orientation, center: p.c, separation: p.d,
    baseline: run(baseline), sr: run(sr), truth: truth ? run(truth) : undefined,
  };
}

export function buildPairs(
  spec: PhaseCaseSpec, layout: TargetLayout, sr: GrayImage, baseline: GrayImage, truth?: GrayImage,
): PairMetric[] {
  const out: PairMetric[] = [];
  layout.xPairs.forEach(p => out.push(metricForPair(`x-pair-${p.k}`, 'x', p, spec, sr, baseline, truth)));
  layout.yPairs.forEach(p => out.push(metricForPair(`y-pair-${p.k}`, 'y', p, spec, sr, baseline, truth)));
  for (const chip of layout.chips) {
    out.push(metricForPair(`${chip.id}-v`, 'x', chip.vPair, spec, sr, baseline, truth));
    out.push(metricForPair(`${chip.id}-h`, 'y', chip.hPair, spec, sr, baseline, truth));
  }
  return out;
}

function rectMean(map: Float32Array, h: number, w: number, S: number, r: Rect): number {
  const u0 = Math.max(0, Math.floor(r.y * S));
  const u1 = Math.min(h, Math.ceil((r.y + r.h) * S));
  const v0 = Math.max(0, Math.floor(r.x * S));
  const v1 = Math.min(w, Math.ceil((r.x + r.w) * S));
  let s = 0;
  let n = 0;
  for (let u = u0; u < u1; u++) for (let v = v0; v < v1; v++) { s += map[u * w + v]; n++; }
  return n ? s / n : 0;
}

/** 可信度图 = 归一化观测支撑；并统计芯片簇的中心/边角差异 */
export function buildTrust(
  spec: PhaseCaseSpec,
  evidenceCrop: Float32Array[],
  trainIndices: number[],
  layout: TargetLayout,
  sr: GrayImage,
  pairs: PairMetric[],
): { trust: Float32Array; support: Float32Array; clusters: ClusterTrust[]; verifiableMask: Uint8Array; verifiableFraction: number } {
  const { h, w } = sr;
  const K = evidenceCrop.length;
  const support = new Float32Array(h * w);
  for (const c of evidenceCrop) for (let i = 0; i < h * w; i++) support[i] += c[i];
  // 归一到「每帧满覆盖 = 1」（D^T1 内含 1/S² 面积权重），并裁到 [0,1]
  const norm = spec.S * spec.S / Math.max(1, K);
  for (let i = 0; i < h * w; i++) support[i] = Math.max(0, Math.min(1, support[i] * norm));
  const trust = support.slice();
  const mask = new Uint8Array(h * w);
  let ver = 0;
  for (let i = 0; i < h * w; i++) {
    // 可验证 = 证据覆盖充分（≥0.9 满覆盖尺度）；冲突区在 pipeline 中另行剔除
    if (trust[i] >= 0.9) { mask[i] = 255; ver++; }
  }
  const clusters: ClusterTrust[] = layout.chips.map(chip => {
    const box = chip.box;
    const trustMean = rectMean(trust, h, w, spec.S, box);
    const supportMean = rectMean(support, h, w, spec.S, box);
    let direct = 0;
    evidenceCrop.forEach((c, ki) => {
      const m = rectMean(c, h, w, spec.S, box) * spec.S * spec.S;
      if (m > 0.25) direct++;
      void ki;
    });
    const pair = pairs.find(p => p.id === `${chip.id}-v`);
    return {
      id: chip.id,
      center: { y: box.y + box.h / 2, x: box.x + box.w / 2 },
      box, trustMean, supportMean, directFrames: direct, pair,
    };
  });
  return { trust, support, clusters, verifiableMask: mask, verifiableFraction: ver / (h * w) };
}

/** 四个图像角部（boxLR 见方）的平均可信度，用于把缺失相位对应到具体角落 */
export function cornerTrustStats(trust: Float32Array, spec: PhaseCaseSpec, boxLR = 12): CornerTrust[] {
  const { H, W, S } = spec;
  const b = Math.min(boxLR, Math.floor(H / 4), Math.floor(W / 4));
  const boxes: Array<[CornerTrust['id'], Rect]> = [
    ['TL', { y: 0, x: 0, h: b, w: b }],
    ['TR', { y: 0, x: W - b, h: b, w: b }],
    ['BL', { y: H - b, x: 0, h: b, w: b }],
    ['BR', { y: H - b, x: W - b, h: b, w: b }],
  ];
  return boxes.map(([id, r]) => ({
    id,
    center: { y: r.y + r.h / 2, x: r.x + r.w / 2 },
    trustMean: rectMean(trust, H * S, W * S, S, r),
  }));
}

/** 点击点的局部证据归因：各训练帧贡献份额 + 方向多样性 */
export function inspectPoint(
  result: {
    spec: PhaseCaseSpec; sr: GrayImage; evidence: Float32Array[]; evidenceFrameIndices: number[];
    qc: { frames: Array<{ frameIndex: number; shift: { y: number; x: number } }> };
    trust: Float32Array; support: Float32Array;
  },
  hy: number, hx: number, patchRadiusHr = 6,
): InspectorEvidence {
  const { spec, sr, evidence, evidenceFrameIndices } = result;
  const y0 = Math.max(0, Math.floor(hy - patchRadiusHr));
  const y1 = Math.min(sr.h, Math.ceil(hy + patchRadiusHr));
  const x0 = Math.max(0, Math.floor(hx - patchRadiusHr));
  const x1 = Math.min(sr.w, Math.ceil(hx + patchRadiusHr));
  const shares = evidence.map((c, ki) => {
    let s = 0;
    for (let u = y0; u < y1; u++) for (let v = x0; v < x1; v++) s += c[u * sr.w + v];
    const fi = evidenceFrameIndices[ki];
    const qf = result.qc.frames.find(f => f.frameIndex === fi);
    return { frameIndex: fi, name: `帧 ${String(fi).padStart(2, '0')}`, dy: qf?.shift.y ?? 0, dx: qf?.shift.x ?? 0, share: s, support: 0 };
  });
  const total = shares.reduce((s, q) => s + q.share, 0) || 1;
  shares.forEach(q => { q.share = q.share / total; });
  const lrPoint = { y: (hy + 0.5) / spec.S, x: (hx + 0.5) / spec.S };
  // 方向相位多样性：以 0.12 LR 为去重容差
  const dxSet = new Set<number>();
  const dySet = new Set<number>();
  for (const q of shares) {
    if (q.share > 0.03) {
      dxSet.add(Math.round(q.dx * 100) / 100);
      dySet.add(Math.round(q.dy * 100) / 100);
    }
  }
  const dxs = Array.from(dxSet).sort((a, b) => a - b);
  const dys = Array.from(dySet).sort((a, b) => a - b);
  const xSpan = dxs.length ? Math.max(...dxs) - Math.min(...dxs) : 0;
  const ySpan = dys.length ? Math.max(...dys) - Math.min(...dys) : 0;
  const trustIdx = Math.max(0, Math.min(sr.h - 1, Math.round(hy))) * sr.w + Math.max(0, Math.min(sr.w - 1, Math.round(hx)));
  return {
    point: { y: hy, x: hx }, lrPoint, patchRadiusHr,
    shares: shares.sort((a, b) => b.share - a.share),
    distinctDx: dxs, distinctDy: dys,
    xPhaseSpan: xSpan, yPhaseSpan: ySpan,
    direction: {
      xEffective: dxs.length >= 2 && xSpan >= 0.12,
      yEffective: dys.length >= 2 && ySpan >= 0.12,
      xPhaseCount: dxs.length, yPhaseCount: dys.length,
    },
    trust: result.trust[trustIdx] ?? 0,
    support: result.support[trustIdx] ?? 0,
  };
}

/** 冲突掩码在 HR 裁剪网格上的最近邻放大（用于叠加显示） */
export function upsampleMaskLR(maskLR: Uint8Array, spec: PhaseCaseSpec, h: number, w: number): Uint8Array {
  const out = new Uint8Array(h * w);
  for (let u = 0; u < h; u++) {
    const iy = Math.min(spec.H - 1, Math.floor(u / spec.S));
    for (let v = 0; v < w; v++) {
      const ix = Math.min(spec.W - 1, Math.floor(v / spec.S));
      out[u * w + v] = maskLR[iy * spec.W + ix] ? 255 : 0;
    }
  }
  return out;
}

/**
 * 分块可信度热图：按 tileLR 个 LR 像素（= tileLR*S 个 HR 像素）分块取均值，
 * 再最近邻铺回 HR 网格。覆盖度差异在几何上集中于边框/角部，分块后成为可读的热力色块。
 */
export function trustHeatmap(trust: Float32Array, h: number, w: number, S: number, tileLR = 8): Float32Array {
  const t = Math.max(1, Math.round(tileLR * S));
  const tilesY = Math.ceil(h / t);
  const tilesX = Math.ceil(w / t);
  const sums = new Float64Array(tilesY * tilesX);
  const counts = new Uint32Array(tilesY * tilesX);
  for (let u = 0; u < h; u++) {
    const ty = Math.min(tilesY - 1, Math.floor(u / t));
    for (let v = 0; v < w; v++) {
      const tx = Math.min(tilesX - 1, Math.floor(v / t));
      const ti = ty * tilesX + tx;
      sums[ti] += trust[u * w + v];
      counts[ti]++;
    }
  }
  const tileMean = new Float32Array(tilesY * tilesX);
  for (let i = 0; i < tileMean.length; i++) tileMean[i] = counts[i] ? sums[i] / counts[i] : 0;
  const out = new Float32Array(h * w);
  for (let u = 0; u < h; u++) {
    const ty = Math.min(tilesY - 1, Math.floor(u / t));
    for (let v = 0; v < w; v++) {
      const tx = Math.min(tilesX - 1, Math.floor(v / t));
      out[u * w + v] = tileMean[ty * tilesX + tx];
    }
  }
  return out;
}
