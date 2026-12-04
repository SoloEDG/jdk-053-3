// 亚像素错相超分（Phase-Shift Super-Resolution）核心类型定义
// 约定：所有坐标均以「原采样 LR 像素」为单位；LR 像素 (i 行=y, j 列=x)
// 的中心位于场景坐标 (y=i+0.5, x=j+0.5)，FOV 矩形为 [0,H) × [0,W)。
// 帧相位 s=(dy,dx) 表示该帧积分窗相对零相位格网平移：
//   帧 k 的 LR 像素 (i,j) 观测窗 = [i+dy, i+1+dy] × [j+dx, j+1+dx]。

export type Vec2 = { y: number; x: number };
export type Rect = { y: number; x: number; h: number; w: number };

export interface GrayImage {
  readonly h: number;
  readonly w: number;
  data: Float32Array; // 行优先，值域约 [0,1]
}

export interface FrameMeta {
  index: number;
  file: string;
  name: string;
  role: 'train' | 'holdout';
  /** 拍摄时的名义相位（LR 像素），仅用于合成数据核对与相位平面图 */
  nominal: Vec2;
  /** 该帧是否为「计划拍摄但缺失」的槽位（不对应文件） */
  missing?: boolean;
  seed?: number;
}

export interface PhaseCaseSpec {
  id: 'h_only' | 'grid_missing_corner' | 'conflict';
  title: string;
  subtitle: string;
  description: string;
  H: number;
  W: number;
  /** 高采样倍数：HR 网格相对 LR 的密度倍数 */
  S: number;
  /** FOV 外侧为反演未知量保留的边距（LR 像素） */
  pad: number;
  /** 光学高斯模糊 σ（LR 像素单位） */
  sigma: number;
  /** 传感器加性噪声标准差（[0,1] 灰度尺度） */
  noise: number;
  /** 场景渲染的超采样倍数（相对 HR 网格） */
  ssaa: number;
  layout: 'directional' | 'grid2d';
  /** 默认核对选区（LR 坐标） */
  roi: Rect;
  /** Tikhonov 正则强度系数（相对数据项尺度） */
  reg: number;
  /** CG 最大迭代数 */
  cgIter: number;
  frames: FrameMeta[];
  /** 相位平面上的完整计划分布（含缺失槽位） */
  plannedPhases: Array<Vec2 & { label: string; missing?: boolean; role?: FrameMeta['role'] }>;
  /** 冲突演练中保留帧被篡改的局部区域（LR 坐标） */
  conflictRect?: Rect;
  /** 关键剖面对象选择（metrics 使用） */
  critical: {
    xPair: number; // directional 布局中 X_PAIRS 的下标
    yPair: number; // directional 布局中 Y_PAIRS 的下标
  };
}

export interface ShiftEstimate {
  frameIndex: number;
  /** 估计相位（与前向模型同约定），相对参考帧 frames[0] */
  shift: Vec2;
  /** 相位相关峰峰值/置信度 [0,1] */
  confidence: number;
  /** 相关面主峰附近的锐度 */
  peakRatio: number;
  /** 边缘拟合得到的等效高斯模糊 σ（LR 像素） */
  blurSigma: number;
  /** 该帧相对参考格网的重叠矩形（LR 坐标，FOV 内） */
  overlap: Rect;
  overlapFraction: number;
}

export interface QcReport {
  roi: Rect;
  windowSize: { h: number; w: number };
  referenceIndex: number;
  frames: ShiftEstimate[];
  /** 所有帧的公共重叠范围（LR 坐标） */
  commonOverlap: Rect;
  commonOverlapFraction: number;
  blurSigmaMedian: number;
}

export interface TileConflict {
  y: number;
  x: number;
  h: number;
  w: number;
  rms: number;
  meanAbs: number;
}

export interface ValidationReport {
  holdoutIndex: number;
  holdoutFile: string;
  nrmse: number;
  psnrDb: number;
  correlation: number;
  residualSigma: number;
  threshold: number;
  passed: boolean;
  conflictTiles: TileConflict[];
  conflictRegions: Rect[];
  /** 冲突区域（LR 网格掩码，1=冲突） */
  conflictMask: Uint8Array;
  /** 残差图（LR，有符号，减过均值？保留原始差） */
  residual: Float32Array;
}

export interface PairMetric {
  id: string;
  orientation: 'x' | 'y'; // x = 沿水平剖面（对应竖细线）；y = 沿竖直剖面（对应横细线）
  center: number; // LR 坐标
  separation: number; // 名义线间距（LR）
  baseline: ProfileSeparation;
  sr: ProfileSeparation;
  truth?: ProfileSeparation;
}

export interface ProfileSeparation {
  peaks: number[]; // 峰位置（LR 坐标）
  peakValues: number[];
  valley: number;
  valleyRatio: number; // 谷值 / 两峰均值；越小越分开
  separated: boolean;
  measuredSeparation: number | null;
  contrast: number;
}

export interface DirectionCurvePoint {
  pitch: number; // 条带周期（LR 像素）
  frequency: number; // cycles / LR pixel
  baselineMod: number;
  srMod: number;
  truthMod?: number;
}

export interface DirectionCurve {
  orientation: 'x' | 'y';
  label: string;
  points: DirectionCurvePoint[];
}

export interface ClusterTrust {
  id: string;
  center: Vec2;
  box: Rect;
  trustMean: number;
  supportMean: number;
  directFrames: number;
  pair?: PairMetric;
}

export interface CornerTrust {
  id: 'TL' | 'TR' | 'BL' | 'BR';
  center: Vec2;
  trustMean: number;
}

export interface PipelineReport {
  caseId: PhaseCaseSpec['id'];
  caseTitle: string;
  scale: number;
  lrSize: { h: number; w: number };
  hrSize: { h: number; w: number };
  trainIndices: number[];
  holdoutIndex: number;
  usedEstimatedShifts: boolean;
  reg: number;
  cgIterationsUsed: number;
  cgResidual: number;
  qc: QcReport;
  validation: ValidationReport;
  curves: DirectionCurve[];
  pairs: PairMetric[];
  clusters: ClusterTrust[];
  cornerStats: CornerTrust[];
  verifiableFraction: number;
  verifiablePixels: number;
  conclusion: 'phase_sr' | 'original_sampling_fallback';
  conflict: boolean;
  notes: string[];
}

export interface PhaseResult {
  spec: PhaseCaseSpec;
  lrFrames: GrayImage[]; // 解码后的原采样照片
  qc: QcReport;
  /** 重建的高采样图（FOV 裁剪，HR 网格） */
  sr: GrayImage;
  /** 原采样基准：参考/保留帧双三次放大到 HR */
  baseline: GrayImage;
  /** 真值 HR（仅合成数据离线核对用；浏览器加载 PNG 资产时可能缺失） */
  truth?: GrayImage;
  /** 每帧在 HR 裁剪网格上的观测支撑图 c_k */
  evidence: Float32Array[];
  evidenceFrameIndices: number[]; // 与 evidence 对应的训练帧 index
  /** 综合可信度 [0,1]（HR 裁剪网格） */
  trust: Float32Array;
  /** 原始覆盖支撑 C/K（HR 裁剪网格） */
  support: Float32Array;
  /** 可验证区域掩码（HR 裁剪网格，1=可验证） */
  verifiableMask: Uint8Array;
  /** 保留帧残差（LR） */
  validation: ValidationReport;
  pairs: PairMetric[];
  curves: DirectionCurve[];
  clusters: ClusterTrust[];
  report: PipelineReport;
  /** 重建扩展网格（供需要时复核） */
  xExt?: Float32Array;
}

export interface InspectorEvidence {
  point: Vec2; // HR 裁剪坐标（数组索引坐标，y=行）
  lrPoint: Vec2; // LR 坐标
  patchRadiusHr: number;
  shares: Array<{ frameIndex: number; name: string; dy: number; dx: number; share: number; support: number }>;
  distinctDx: number[];
  distinctDy: number[];
  xPhaseSpan: number;
  yPhaseSpan: number;
  direction: {
    xEffective: boolean; // 水平方向存在有效错相多样性
    yEffective: boolean;
    xPhaseCount: number;
    yPhaseCount: number;
  };
  trust: number;
  support: number;
}
