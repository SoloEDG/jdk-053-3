// 三组交付案例的参数定义与照片生成
import { mulberry32, gaussian, clamp01 } from './mathx';
import { buildGeometry, downSample } from './operator';
import { gaussianBlur } from './mathx';
import { renderTruth } from './target';
import type { GrayImage, PhaseCaseSpec, FrameMeta } from './types';

const F = (
  index: number, file: string, name: string, role: FrameMeta['role'],
  dy: number, dx: number, seed: number,
): FrameMeta => ({ index, file, name, role, nominal: { y: dy, x: dx }, seed });

/** 案例 A：只有水平方向有效错相（4 张，零相位基准帧留作保留验证） */
export const CASE_H_ONLY: PhaseCaseSpec = {
  id: 'h_only',
  title: '组一 · 仅水平错相',
  subtitle: '4 帧 · dx = 0 / +0.25 / +0.50 / +0.75 LR px，dy 恒为 0',
  description: '错相只沿水平方向分布：重建应能更好地分开竖直细线（水平剖面增益），但竖直方向没有新的采样多样性，不能凭空分开横细线。',
  H: 128, W: 128, S: 4, pad: 3,
  sigma: 0.42, noise: 0.01, ssaa: 4,
  layout: 'directional',
  roi: { y: 0, x: 0, h: 128, w: 128 },
  reg: 0.002, cgIter: 120,
  frames: [
    F(0, 'frame_00.png', 'A0 零相位基准 · 保留', 'holdout', 0, 0, 1101),
    F(1, 'frame_01.png', 'A1 水平错相 +0.25', 'train', 0, 0.25, 1102),
    F(2, 'frame_02.png', 'A2 水平错相 +0.50', 'train', 0, 0.5, 1103),
    F(3, 'frame_03.png', 'A3 水平错相 +0.75', 'train', 0, 0.75, 1104),
  ],
  plannedPhases: [
    { y: 0, x: 0, label: 'A0 (0,0)', role: 'holdout' },
    { y: 0, x: 0.25, label: 'A1 (0,+¼)' },
    { y: 0, x: 0.5, label: 'A2 (0,+½)' },
    { y: 0, x: 0.75, label: 'A3 (0,+¾)' },
  ],
  critical: { xPair: 0, yPair: 0 },
};

/** 案例 B：二维 3×3 错相拍齐，右下角 (+⅔,+⅔) 槽位缺一张；中心帧保留 */
export const CASE_GRID_MISSING: PhaseCaseSpec = {
  id: 'grid_missing_corner',
  title: '组二 · 二维齐拍 · 边角缺帧',
  subtitle: '计划 3×3 = 9 个相位，实拍 8 张；缺失右下角 (+0.67,+0.67)，中心 (0,0) 留作保留',
  description: 'x/y 双向错相齐全，中心区域拥有完整二维证据；右下角相位槽缺失且该角几何覆盖最弱，可信度图与中心明显不同。',
  H: 128, W: 128, S: 3, pad: 3,
  sigma: 0.42, noise: 0.01, ssaa: 4,
  layout: 'grid2d',
  roi: { y: 0, x: 0, h: 128, w: 128 },
  reg: 0.002, cgIter: 120,
  frames: [
    F(0, 'frame_00.png', 'B0 中心相位 · 保留', 'holdout', 0, 0, 2201),
    F(1, 'frame_01.png', 'B1 (−⅔,−⅔) 左上', 'train', -2 / 3, -2 / 3, 2202),
    F(2, 'frame_02.png', 'B2 (−⅔, 0) 上中', 'train', -2 / 3, 0, 2203),
    F(3, 'frame_03.png', 'B3 (−⅔,+⅔) 右上', 'train', -2 / 3, 2 / 3, 2204),
    F(4, 'frame_04.png', 'B4 (0,−⅔) 左中', 'train', 0, -2 / 3, 2205),
    F(5, 'frame_05.png', 'B5 (0,+⅔) 右中', 'train', 0, 2 / 3, 2206),
    F(6, 'frame_06.png', 'B6 (+⅔,−⅔) 左下', 'train', 2 / 3, -2 / 3, 2207),
    F(7, 'frame_07.png', 'B7 (+⅔, 0) 下中', 'train', 2 / 3, 0, 2208),
    // 缺失槽位 (+⅔,+⅔)：不生成文件，仅在 manifest / 相位平面图中标注
  ],
  plannedPhases: [
    { y: -2 / 3, x: -2 / 3, label: 'B1 左上' },
    { y: -2 / 3, x: 0, label: 'B2 上中' },
    { y: -2 / 3, x: 2 / 3, label: 'B3 右上' },
    { y: 0, x: -2 / 3, label: 'B4 左中' },
    { y: 0, x: 0, label: 'B0 中心·保留', role: 'holdout' },
    { y: 0, x: 2 / 3, label: 'B5 右中' },
    { y: 2 / 3, x: -2 / 3, label: 'B6 左下' },
    { y: 2 / 3, x: 0, label: 'B7 下中' },
    { y: 2 / 3, x: 2 / 3, label: '缺失：右下', missing: true },
  ],
  critical: { xPair: 0, yPair: 0 },
};

/** 案例 C：冲突自检——水平组之外多一张保留帧，其局部场景被改动 */
export const CASE_CONFLICT: PhaseCaseSpec = {
  id: 'conflict',
  title: '附例 · 保留帧冲突',
  subtitle: '4 张水平错相训练帧 + 1 张保留帧；保留帧在 (97,75) 附近多出一块高亮区域',
  description: '重建只使用训练帧；保留帧前向投影对不上时，系统判定冲突，导出结论回退到原采样基准并显示冲突区域。',
  H: 128, W: 128, S: 4, pad: 3,
  sigma: 0.42, noise: 0.01, ssaa: 4,
  layout: 'directional',
  roi: { y: 0, x: 0, h: 128, w: 128 },
  reg: 0.002, cgIter: 120,
  frames: [
    F(0, 'frame_00.png', 'C0 零相位基准（原采样）', 'train', 0, 0, 3301),
    F(1, 'frame_01.png', 'C1 水平错相 +0.25', 'train', 0, 0.25, 3302),
    F(2, 'frame_02.png', 'C2 水平错相 +0.50', 'train', 0, 0.5, 3303),
    F(3, 'frame_03.png', 'C3 水平错相 +0.75', 'train', 0, 0.75, 3304),
    F(4, 'frame_04_holdout.png', 'C4 保留照片（局部异常）', 'holdout', 0, 0, 3305),
  ],
  plannedPhases: [
    { y: 0, x: 0, label: 'C0 (0,0)' },
    { y: 0, x: 0.25, label: 'C1' },
    { y: 0, x: 0.5, label: 'C2' },
    { y: 0, x: 0.75, label: 'C3' },
    { y: 0, x: 0, label: 'C4 保留（异常）', role: 'holdout' },
  ],
  conflictRect: { y: 60, x: 88, h: 12, w: 12 },
  critical: { xPair: 0, yPair: 0 },
};

export const ALL_CASES: PhaseCaseSpec[] = [CASE_H_ONLY, CASE_GRID_MISSING, CASE_CONFLICT];

/** 按规格确定性生成全部 LR 照片（浮点；写 PNG 由调用方量化） */
export function generateFrames(spec: PhaseCaseSpec): GrayImage[] {
  const truthClean = renderTruth(spec, false);
  const truthAltered = spec.conflictRect ? renderTruth(spec, true) : undefined;
  return spec.frames.map(meta => {
    const useAltered = spec.id === 'conflict' && meta.role === 'holdout' && truthAltered !== undefined;
    const truth: GrayImage = useAltered && truthAltered ? truthAltered : truthClean;
    const blurred = gaussianBlur(truth, spec.sigma * spec.S);
    const geom = buildGeometry(spec, meta.nominal);
    const lr = downSample(blurred.data, geom);
    const rnd = mulberry32(meta.seed ?? 1);
    const gain = 1 + (rnd() - 0.5) * 0.03;
    const offset = (rnd() - 0.5) * 0.01;
    const out = new Float32Array(lr.length);
    for (let i = 0; i < lr.length; i++) {
      out[i] = clamp01(lr[i] * gain + offset + gaussian(rnd) * spec.noise);
    }
    return { h: spec.H, w: spec.W, data: out };
  });
}

/** 把浮点 LR 帧量化为 8-bit 灰度字节（PNG 写入用） */
export function quantizeFrame(frame: GrayImage): Uint8Array {
  const px = new Uint8Array(frame.h * frame.w);
  for (let i = 0; i < frame.data.length; i++) {
    px[i] = Math.max(0, Math.min(255, Math.round(frame.data[i] * 255)));
  }
  return px;
}
