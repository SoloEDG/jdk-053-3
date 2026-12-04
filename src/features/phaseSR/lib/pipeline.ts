// 流水线编排：QC → 多帧重建 → 裁剪 → 基准/度量/可信度 → 保留验证 → 报告
import { bicubicUpscale, median } from './mathx';
import { cropExtended } from './operator';
import { runQc } from './register';
import { reconstruct } from './reconstruct';
import { getLayout, cropFov } from './target';
import { validateHoldout } from './validate';
import { buildCurves, buildPairs, buildTrust, cornerTrustStats } from './metrics';
import type {
  GrayImage, PhaseResult, PhaseCaseSpec, PipelineReport,
} from './types';

export interface PipelineInput {
  spec: PhaseCaseSpec;
  /** 与 spec.frames 顺序对齐的 LR 照片（浮点灰度） */
  frames: GrayImage[];
  /** 可选真值 HR 裁剪图（仅离线核对） */
  truthCrop?: GrayImage;
  roi?: PhaseCaseSpec['roi'];
  reg?: number;
  onProgress?: (stage: string, detail?: string) => void;
}

export function runPhasePipeline(input: PipelineInput): PhaseResult {
  const { spec: spec0, frames, truthCrop, onProgress } = input;
  const spec: PhaseCaseSpec = {
    ...spec0,
    roi: input.roi ?? spec0.roi,
    reg: input.reg ?? spec0.reg,
  };
  const layout = getLayout(spec);
  const trainIndices = spec.frames.map((f, i) => (f.role === 'train' ? i : -1)).filter(i => i >= 0);
  const holdoutIndex = spec.frames.findIndex(f => f.role === 'holdout');

  onProgress?.('qc', '在选区核对偏移 / 模糊 / 重叠…');
  const qc = runQc(frames, spec.roi);
  const sigmas = qc.frames.map(f => f.blurSigma).sort((a, b) => a - b);
  const sigmaLr = median(sigmas);

  onProgress?.('reconstruct', `CG 重建 ${trainIndices.length} 个训练帧（S=${spec.S}）…`);
  const rec = reconstruct(spec, frames, qc, trainIndices, sigmaLr, {
    onProgress: (it, rel) => onProgress?.('cg', `迭代 ${it} · 残差 ${rel.toExponential(1)}`),
  });

  const sr = cropExtended(rec.xExt, spec);
  const baseline = bicubicUpscale(frames[0], spec.S);

  onProgress?.('metrics', '计算方向剖面与细线分离指标…');
  const curves = buildCurves(spec, layout, sr, baseline, truthCrop);
  const pairs = buildPairs(spec, layout, sr, baseline, truthCrop);

  // 证据图裁剪到 FOV HR 网格（原始 Float32 数组，供着色与归因直接索引）
  const evidence = rec.evidenceExt.map(cExt => cropExtended(cExt, spec).data);
  const trustPack = buildTrust(spec, evidence, trainIndices, layout, sr, pairs);
  const cornerStats = cornerTrustStats(trustPack.trust, spec);

  onProgress?.('validate', '用保留照片前向投影核对…');
  const holdoutShift = qc.frames[holdoutIndex]?.shift ?? { y: 0, x: 0 };
  const validation = validateHoldout(spec, rec.xExt, frames[holdoutIndex], holdoutShift, sigmaLr);
  validation.holdoutIndex = holdoutIndex;
  validation.holdoutFile = spec.frames[holdoutIndex]?.file ?? '';

  // 冲突区域从可验证掩码中剔除
  let verifiableMask = trustPack.verifiableMask;
  let verifiableFraction = trustPack.verifiableFraction;
  if (validation.conflictRegions.length > 0) {
    verifiableMask = trustPack.verifiableMask.slice();
    let ver = 0;
    for (let u = 0; u < sr.h; u++) {
      for (let v = 0; v < sr.w; v++) {
        const ly = (u + 0.5) / spec.S;
        const lx = (v + 0.5) / spec.S;
        const inConflict = validation.conflictRegions.some(r =>
          ly >= r.y && ly < r.y + r.h && lx >= r.x && lx < r.x + r.w);
        if (inConflict) verifiableMask[u * sr.w + v] = 0;
        else if (verifiableMask[u * sr.w + v] === 255) ver++;
      }
    }
    verifiableFraction = ver / (sr.h * sr.w);
  }

  const conflict = !validation.passed;
  const conclusion: PipelineReport['conclusion'] = conflict
    ? 'original_sampling_fallback'
    : 'phase_sr';

  const notes: string[] = [];
  const xCurve = curves.find(c => c.orientation === 'x')!;
  const yCurve = curves.find(c => c.orientation === 'y')!;
  const fineX = xCurve.points[xCurve.points.length - 1];
  const fineY = yCurve.points[yCurve.points.length - 1];
  notes.push(`水平方向最细条组（pitch=${fineX.pitch} LRpx）调制度：原采样 ${fineX.baselineMod.toFixed(3)} → 重建 ${fineX.srMod.toFixed(3)}。`);
  notes.push(`竖直方向最细条组（pitch=${fineY.pitch} LRpx）调制度：原采样 ${fineY.baselineMod.toFixed(3)} → 重建 ${fineY.srMod.toFixed(3)}。`);
  if (spec.id === 'h_only') {
    notes.push('本组 dy 全为 0：竖直方向没有新增错相证据，横细线不应被“凭空分开”；以剖面峰/谷指标为准。');
  }
  if (spec.id === 'grid_missing_corner') {
    const center = trustPack.clusters.find(c => c.id === 'center');
    const corner = trustPack.clusters.find(c => c.id === 'corner_br');
    if (center && corner) {
      notes.push(`中心簇可信度 ${(center.trustMean * 100).toFixed(1)}%（直接覆盖帧 ${center.directFrames}/${trainIndices.length}）；右下角簇 ${(corner.trustMean * 100).toFixed(1)}%（直接覆盖帧 ${corner.directFrames}/${trainIndices.length}），差异来自缺失的 (+⅔,+⅔) 相位槽与边角覆盖。`);
    }
    const cs = cornerStats.map(c => `${c.id} ${(c.trustMean * 100).toFixed(1)}%`).join(' / ');
    const minC = cornerStats.reduce((a, b) => (b.trustMean < a.trustMean ? b : a));
    notes.push(`图像四角可信度（12 LR 角块）：${cs}；最低角为 ${minC.id}，缺失相位 (+⅔,+⅔) 正对应图像右下角 BR。`);
  }
  if (conflict) {
    notes.push(`保留帧核对未通过：NRMSE=${validation.nrmse.toFixed(4)}，检出 ${validation.conflictTiles.length} 个冲突块；导出结论回退为原采样基准。`);
  } else {
    notes.push(`保留帧核对通过：NRMSE=${validation.nrmse.toFixed(4)}，PSNR=${validation.psnrDb.toFixed(1)} dB，相关系数 ${validation.correlation.toFixed(4)}。`);
  }
  notes.push(`可验证区域占 HR 画面 ${(verifiableFraction * 100).toFixed(1)}%（覆盖阈值 + 保留帧一致性）。`);

  const report: PipelineReport = {
    caseId: spec.id,
    caseTitle: spec.title,
    scale: spec.S,
    lrSize: { h: spec.H, w: spec.W },
    hrSize: { h: sr.h, w: sr.w },
    trainIndices,
    holdoutIndex,
    usedEstimatedShifts: true,
    reg: spec.reg,
    cgIterationsUsed: rec.iterations,
    cgResidual: rec.relResidual,
    qc,
    validation,
    curves,
    pairs,
    clusters: trustPack.clusters,
    cornerStats,
    verifiableFraction,
    verifiablePixels: Math.round(verifiableFraction * sr.h * sr.w),
    conclusion,
    conflict,
    notes,
  };

  return {
    spec, lrFrames: frames, qc,
    sr, baseline, truth: truthCrop,
    evidence, evidenceFrameIndices: trainIndices,
    trust: trustPack.trust, support: trustPack.support,
    verifiableMask,
    validation, pairs, curves, clusters: trustPack.clusters,
    report, xExt: rec.xExt,
  };
}

/** 报告 JSON 序列化时去掉大块类型数组（保留统计与区域） */
export function serializeReport(result: PhaseResult): string {
  const r = result.report;
  const v = r.validation;
  const json = {
    ...r,
    validation: {
      ...v,
      residual: undefined,
      conflictMask: undefined,
      // 掩码以 PNG 产物另存
    },
    qc: {
      ...r.qc,
      frames: r.qc.frames.map(f => ({ ...f, shift: { ...f.shift }, overlap: { ...f.overlap } })),
      commonOverlap: { ...r.qc.commonOverlap },
      roi: { ...r.qc.roi },
      windowSize: { ...r.qc.windowSize },
    },
  };
  return JSON.stringify(json, null, 2);
}

export { cropFov };
