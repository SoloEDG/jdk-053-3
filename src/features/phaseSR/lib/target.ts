// 合成拍摄目标：分辨率靶 + 定向细线对 + 二维细节簇
// 所有几何坐标均为 LR 像素单位（FOV [0,H)×[0,W)），渲染在带边距的 HR 网格上，
// 每个 HR 像素再做 ssaa² 超采样以保证细线抗锯齿。
//
// 尺度设计（与 sigma≈0.42 LR 的光学模糊 + 1×1 像素孔径匹配）：
//  - LR Nyquist = 0.5 cycles/LR（pitch 2）；原采样 + 模糊对 pitch≤1.6 的条组对比很弱；
//  - 像素孔径 MTF 在 f=1 cycles/LR（pitch=1）处有零点，故可恢复尺度取 pitch≥1.05、线距≥0.9；
//  - 水平错相只能扩展 x 方向（竖线）的采样多样性；竖直方向（横线）不获得新证据。
import type { GrayImage, PhaseCaseSpec, Rect } from './types';

export interface XGroupSpec {
  k: number; cx: number; y0: number; y1: number; pitch: number;
}
export interface YGroupSpec {
  k: number; cy: number; x0: number; x1: number; pitch: number;
}
export interface PairSpec {
  k: number; c: number; d: number; hw: number;
  /** 沿线方向的跨度 */
  a0: number; a1: number;
  /** 剖面平均带（避开交叉） */
  band0: number; band1: number;
}
export interface ChipSpec {
  id: string;
  box: Rect;
  checker: Rect;
  checkerCell: number;
  vPair: PairSpec; // 竖细线对：剖面沿 x，平均沿 y（band 为 y 区间）
  hPair: PairSpec; // 横细线对：剖面沿 y，平均沿 x（band 为 x 区间）
}
export interface TargetLayout {
  xGroups: XGroupSpec[];
  yGroups: YGroupSpec[];
  xPairs: PairSpec[];
  yPairs: PairSpec[];
  chips: ChipSpec[];
  circle: { cy: number; cx: number; r: number };
  checkerPatch: Rect & { cell: number };
  grayPatches: Rect[];
}

/** 条带周期（LR px）：由粗到细，末组接近像素孔径零点 */
export const PITCHES = [2.4, 2.0, 1.6, 1.3, 1.05];
/** 细线对间距（LR px）：d≈1.15 是主证物（原采样合并、水平错相后可分） */
export const PAIR_D = [1.4, 1.15, 0.95, 0.8];

function buildDirectionalLayout(): TargetLayout {
  // 顶部条组带（竖条 → x 剖面），位于右上区域，避开左侧横条带
  const xGroupCenters = [40, 54, 68, 82, 96];
  const xGroups: XGroupSpec[] = PITCHES.map((pitch, k) => ({
    k, cx: xGroupCenters[k], y0: 10, y1: 28, pitch,
  }));
  // 左侧条组带（横条 → y 剖面），位于左下区域
  const yGroupCenters = [40, 54, 68, 82, 96];
  const yGroups: YGroupSpec[] = PITCHES.map((pitch, k) => ({
    k, cy: yGroupCenters[k], x0: 10, x1: 28, pitch,
  }));
  // 竖细线对：底部独立短段（y 100–118），四个间距
  const xPairCenters = [42, 56, 70, 84];
  const xPairs: PairSpec[] = PAIR_D.map((d, k) => ({
    k, c: xPairCenters[k], d, hw: 0.07, a0: 100, a1: 118, band0: 102, band1: 116,
  }));
  // 横细线对：右侧独立短段（x 100–118），与竖线对区域不相交
  const yPairCenters = [42, 56, 70, 84];
  const yPairs: PairSpec[] = PAIR_D.map((d, k) => ({
    k, c: yPairCenters[k], d, hw: 0.07, a0: 100, a1: 118, band0: 102, band1: 116,
  }));
  return {
    xGroups, yGroups, xPairs, yPairs, chips: [],
    circle: { cy: 18, cx: 110, r: 8 },
    checkerPatch: { y: 100, x: 100, h: 16, w: 16, cell: 1.0 },
    grayPatches: [
      { y: 30, x: 40, h: 5, w: 5 },
      { y: 30, x: 46, h: 5, w: 5 },
      { y: 30, x: 52, h: 5, w: 5 },
      { y: 30, x: 58, h: 5, w: 5 },
    ],
  };
}

function buildGrid2dLayout(): TargetLayout {
  const base = buildDirectionalLayout();
  // 二维细节芯片：18×18 LR，内含 1.0 格棋盘 + d=1.3 的竖/横细线对
  // （d=1.0 恰在像素孔径 MTF 零点 f=1，故主证物取 d=1.3，落在错相可恢复区间）
  const makeChip = (id: string, oy: number, ox: number): ChipSpec => ({
    id,
    box: { y: oy, x: ox, h: 18, w: 18 },
    checker: { y: oy + 0.5, x: ox + 0.5, h: 8, w: 8 },
    checkerCell: 1.0,
    vPair: {
      k: 0, c: ox + 13.5, d: 1.3, hw: 0.08,
      a0: oy + 1, a1: oy + 17, band0: oy + 1, band1: oy + 13,
    },
    hPair: {
      k: 0, c: oy + 16.5, d: 1.3, hw: 0.08,
      a0: ox + 1, a1: ox + 17, band0: ox + 1, band1: ox + 10,
    },
  });
  const center = makeChip('center', 56, 56);   // 中心约 (65,65)
  const corner = makeChip('corner_br', 110, 110); // 右下角，外缘齐 128
  return { ...base, xPairs: [], yPairs: [], chips: [center, corner] };
}

export function getLayout(spec: Pick<PhaseCaseSpec, 'layout'>): TargetLayout {
  return spec.layout === 'grid2d' ? buildGrid2dLayout() : buildDirectionalLayout();
}

const INSIDE = (y: number, x: number, r: Rect) =>
  y >= r.y && y < r.y + r.h && x >= r.x && x < r.x + r.w;

function pairLineValue(y: number, x: number, p: PairSpec, orientation: 'x' | 'y'): number {
  // orientation='x': 竖线，沿 y 延伸，剖面坐标是 x（p.c 为中心 x）
  if (orientation === 'x') {
    if (y < p.a0 || y > p.a1) return 0;
    return Math.abs(x - p.c - p.d / 2) <= p.hw || Math.abs(x - p.c + p.d / 2) <= p.hw ? 1 : 0;
  }
  // orientation='y': 横线，沿 x 延伸，剖面坐标是 y（p.c 为中心 y）
  if (x < p.a0 || x > p.a1) return 0;
  return Math.abs(y - p.c - p.d / 2) <= p.hw || Math.abs(y - p.c + p.d / 2) <= p.hw ? 1 : 0;
}

function chipValue(y: number, x: number, chip: ChipSpec): number {
  let v = 0;
  const ck = chip.checker;
  if (INSIDE(y, x, ck)) {
    const iy = Math.floor((y - ck.y) / chip.checkerCell);
    const ix = Math.floor((x - ck.x) / chip.checkerCell);
    v = (iy + ix) % 2 === 0 ? 0.88 : 0.1;
  }
  if (pairLineValue(y, x, chip.vPair, 'x') > 0) v = 0.95;
  if (pairLineValue(y, x, chip.hPair, 'y') > 0) v = 0.95;
  return v;
}

/** 连续场景在 LR 坐标 (y,x) 处的反射率 */
export function sceneAt(
  y: number, x: number, layout: TargetLayout,
  extra?: { conflictRect?: Rect },
): number {
  // 底色 + 极轻微渐变，避免纯平场
  let v = 0.06 + 0.018 * ((y + x) / 256);

  // 顶部：竖直条组（竖线，沿 y）
  for (const g of layout.xGroups) {
    if (y >= g.y0 && y <= g.y1) {
      const rel = x - g.cx;
      const period = g.pitch;
      const phase = ((rel + 1.5 * period) % period + period) % period;
      const bar = phase < period / 2;
      const within = Math.abs(rel) <= 1.5 * period + 1e-9;
      if (within && bar) v = 0.92;
    }
  }
  // 左侧：水平条组（横线，沿 x）
  for (const g of layout.yGroups) {
    if (x >= g.x0 && x <= g.x1) {
      const rel = y - g.cy;
      const period = g.pitch;
      const phase = ((rel + 1.5 * period) % period + period) % period;
      const bar = phase < period / 2;
      const within = Math.abs(rel) <= 1.5 * period + 1e-9;
      if (within && bar) v = 0.92;
    }
  }
  // 定向细线对
  for (const p of layout.xPairs) {
    if (pairLineValue(y, x, p, 'x') > 0) v = 0.96;
  }
  for (const p of layout.yPairs) {
    if (pairLineValue(y, x, p, 'y') > 0) v = 0.96;
  }
  // 二维芯片簇
  for (const chip of layout.chips) {
    if (INSIDE(y, x, chip.box)) v = Math.max(v, chipValue(y, x, chip));
  }
  // 右上角同心圆靶
  const c = layout.circle;
  const dr = Math.hypot(y - c.cy, x - c.cx);
  if (dr <= c.r) {
    if (dr > c.r - 1.2) v = 0.85;
    else if (dr > 5.0 && dr <= 6.2) v = 0.12;
    else if (dr <= 2.2) v = 0.12;
    else v = 0.78;
  }
  // 棋盘贴片（右下角）
  const cp = layout.checkerPatch;
  if (INSIDE(y, x, cp)) {
    const iy = Math.floor((y - cp.y) / cp.cell);
    const ix = Math.floor((x - cp.x) / cp.cell);
    v = (iy + ix) % 2 === 0 ? 0.85 : 0.08;
  }
  // 灰阶片
  const grayLevels = [0.22, 0.45, 0.68, 0.9];
  layout.grayPatches.forEach((r, i) => {
    if (INSIDE(y, x, r)) v = grayLevels[i] ?? 0.5;
  });
  // 冲突篡改：保留帧中局部多出的高亮方块（模拟场景变化/拍摄异常）
  if (extra?.conflictRect && INSIDE(y, x, extra.conflictRect)) {
    v = 0.97;
  }
  return Math.max(0, Math.min(1, v));
}

/**
 * 渲染扩展 HR 真值网格（含 pad 边距），并做 SSAA。
 * 返回图像尺寸 = S*(H+2pad) × S*(W+2pad)。
 */
export function renderTruth(spec: PhaseCaseSpec, altered = false): GrayImage {
  const layout = getLayout(spec);
  const Gh = spec.S * (spec.H + 2 * spec.pad);
  const Gw = spec.S * (spec.W + 2 * spec.pad);
  const data = new Float32Array(Gh * Gw);
  const R = spec.ssaa;
  const extra = altered && spec.conflictRect ? { conflictRect: spec.conflictRect } : undefined;
  for (let u = 0; u < Gh; u++) {
    for (let v = 0; v < Gw; v++) {
      let acc = 0;
      for (let a = 0; a < R; a++) {
        const y = -spec.pad + (u + (a + 0.5) / R) / spec.S;
        for (let b = 0; b < R; b++) {
          const x = -spec.pad + (v + (b + 0.5) / R) / spec.S;
          acc += sceneAt(y, x, layout, extra);
        }
      }
      data[u * Gw + v] = acc / (R * R);
    }
  }
  return { h: Gh, w: Gw, data };
}

/** 从扩展网格中裁剪出 FOV 对应的 HR 子图 */
export function cropFov(img: GrayImage, spec: PhaseCaseSpec): GrayImage {
  const u0 = spec.pad * spec.S;
  const v0 = spec.pad * spec.S;
  const h = spec.H * spec.S;
  const w = spec.W * spec.S;
  const data = new Float32Array(h * w);
  for (let u = 0; u < h; u++) {
    data.set(img.data.subarray((u0 + u) * img.w + v0, (u0 + u) * img.w + v0 + w), u * w);
  }
  return { h, w, data };
}
