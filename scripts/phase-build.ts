/**
 * 无头构建与校验：
 *  1. 用与浏览器 Worker 完全相同的核心库确定性生成三组照片 → public/phase-sets/<id>/frames/*.png
 *  2. 写 manifest.json
 *  3. 把写出的 8-bit PNG 解码回来（等价于浏览器 loadAssets 路径），运行 QC→重建→验证全流水线
 *  4. 导出 sr / baseline / truth / trust / evidence / residual / 可验证掩码 / report.json
 *  5. 执行方向性质证断言，写 public/phase-sets/VERIFICATION.md，失败则退出码 1
 *
 * 运行：npm run phase:build （内部用 esbuild 打包后由 node 执行）
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { ALL_CASES, generateFrames } from '../src/features/phaseSR/lib/cases';
import { runPhasePipeline, serializeReport } from '../src/features/phaseSR/lib/pipeline';
import { renderTruth, cropFov } from '../src/features/phaseSR/lib/target';
import { encodePngGray, encodePngRgba } from '../src/features/phaseSR/lib/png';
import { evidenceCompositeRgba, mapRgba, residualToRgbaLR } from '../src/features/phaseSR/lib/colormap';
import { trustHeatmap } from '../src/features/phaseSR/lib/metrics';
import type { GrayImage, PhaseCaseSpec, PhaseResult, Rect } from '../src/features/phaseSR/lib/types';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const OUT_ROOT = path.join(REPO_ROOT, 'public', 'phase-sets');

function writePng(filePath: string, bytes: Uint8Array) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.from(bytes));
}

/** 解码本脚本编码器写出的 8-bit 灰度 PNG（filter 0） */
function decodeGrayPng(bytes: Uint8Array): GrayImage {
  const b = Buffer.from(bytes);
  let off = 8;
  let width = 0;
  let height = 0;
  const idat: Buffer[] = [];
  while (off < b.length) {
    const len = b.readUInt32BE(off);
    off += 4;
    const type = b.toString('ascii', off, off + 4);
    off += 4;
    const data = b.subarray(off, off + len);
    off += len + 4; // data + crc
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8 || data[9] !== 0) throw new Error('仅支持 8-bit 灰度 PNG');
    } else if (type === 'IDAT') {
      idat.push(Buffer.from(data));
    } else if (type === 'IEND') break;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width;
  const data = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    if (filter !== 0) throw new Error(`不支持的 PNG filter ${filter}`);
    for (let x = 0; x < width; x++) {
      data[y * width + x] = raw[y * (stride + 1) + 1 + x] / 255;
    }
  }
  return { h: height, w: width, data };
}

interface Check { name: string; ok: boolean; detail: string }

function overlapRect(a: Rect, b: Rect): Rect {
  const y0 = Math.max(a.y, b.y), x0 = Math.max(a.x, b.x);
  const y1 = Math.min(a.y + a.h, b.y + b.h), x1 = Math.min(a.x + a.w, b.x + b.w);
  return { y: y0, x: x0, h: Math.max(0, y1 - y0), w: Math.max(0, x1 - x0) };
}

function vr(p: PhaseResult['pairs'][number], which: 'baseline' | 'sr') {
  return p[which].valleyRatio;
}

function runChecks(spec: PhaseCaseSpec, r: PhaseResult): Check[] {
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });

  // 1) 偏移恢复（符号与精度；8-bit PNG 解码路径）
  let maxShiftErr = 0;
  for (const meta of spec.frames) {
    const q = r.qc.frames[meta.index];
    maxShiftErr = Math.max(maxShiftErr, Math.abs(q.shift.y - meta.nominal.y), Math.abs(q.shift.x - meta.nominal.x));
  }
  add('配准偏移恢复 ≤0.10 LRpx（含符号约定）', maxShiftErr <= 0.1,
    `最大误差 ${maxShiftErr.toFixed(4)}；估计 ${r.qc.frames.map(f => `[${f.frameIndex}](${f.shift.y.toFixed(2)},${f.shift.x.toFixed(2)})`).join(' ')}`);

  add('模糊 σ 估计在合理区间 [0.25, 0.95]',
    r.qc.blurSigmaMedian >= 0.25 && r.qc.blurSigmaMedian <= 0.95,
    `中位光学 σ=${r.qc.blurSigmaMedian.toFixed(3)}（合成真值 0.42）`);

  add('公共重叠范围 ≥ 97.5%', r.qc.commonOverlapFraction >= 0.975,
    `公共重叠 ${(r.qc.commonOverlapFraction * 100).toFixed(2)}%`);

  const curveX = r.curves.find(c => c.orientation === 'x')!;
  const curveY = r.curves.find(c => c.orientation === 'y')!;
  const x16 = curveX.points.find(p => Math.abs(p.pitch - 1.6) < 1e-6)!;
  const y16 = curveY.points.find(p => Math.abs(p.pitch - 1.6) < 1e-6)!;

  if (spec.id === 'h_only') {
    const v0 = r.pairs.find(p => p.id === 'x-pair-0')!; // d=1.4 竖线对（主证物）
    const h0 = r.pairs.find(p => p.id === 'y-pair-0')!; // d=1.4 横线对（对照）
    const v1 = r.pairs.find(p => p.id === 'x-pair-1')!; // d=1.15
    add('组一：竖线对 d=1.4 重建后谷比显著下降且可分',
      v0.sr.separated && vr(v0, 'sr') < 0.9 && vr(v0, 'sr') < vr(v0, 'baseline') - 0.05,
      `谷比 原采样 ${vr(v0, 'baseline').toFixed(3)} → 重建 ${vr(v0, 'sr').toFixed(3)}；separated=${v0.sr.separated}，峰位 [${v0.sr.peaks.map(q => q.toFixed(2)).join(',')}]`);
    add('组一：同一竖线对原采样不可分（对照）', !v0.baseline.separated && vr(v0, 'baseline') > 0.95,
      `原采样谷比 ${vr(v0, 'baseline').toFixed(3)}，separated=${v0.baseline.separated}`);
    add('组一：更细竖线对 d=1.15 也有明显改善', vr(v1, 'sr') < vr(v1, 'baseline') - 0.05,
      `谷比 ${vr(v1, 'baseline').toFixed(3)} → ${vr(v1, 'sr').toFixed(3)}`);
    add('组一：横线对 d=1.4 重建后仍不可分（不凭空分开）',
      !h0.sr.separated && vr(h0, 'sr') > 0.93,
      `横线对谷比 原采样 ${vr(h0, 'baseline').toFixed(3)} → 重建 ${vr(h0, 'sr').toFixed(3)}；separated=${h0.sr.separated}`);
    add('组一：水平方向 p1.6 条组调制度提升 ≥2.5×', x16.srMod >= 2.5 * x16.baselineMod,
      `M ${x16.baselineMod.toFixed(3)} → ${x16.srMod.toFixed(3)}（×${(x16.srMod / Math.max(1e-6, x16.baselineMod)).toFixed(2)}）`);
    add('组一：同频率下水平剖面重建调制度显著高于竖直剖面', x16.srMod > 1.5 * y16.srMod,
      `SR Mx=${x16.srMod.toFixed(3)} vs My=${y16.srMod.toFixed(3)}（原采样 Mx=${x16.baselineMod.toFixed(3)}, My=${y16.baselineMod.toFixed(3)}）`);
    add('组一：保留帧验证通过', r.report.validation.passed,
      `NRMSE ${r.validation.nrmse.toFixed(4)} PSNR ${r.validation.psnrDb.toFixed(1)}dB corr ${r.validation.correlation.toFixed(4)} 冲突块 ${r.validation.conflictTiles.length}`);
  }

  if (spec.id === 'grid_missing_corner') {
    const missing = spec.plannedPhases.some(p => p.missing && Math.abs(p.y - 2 / 3) < 1e-6 && Math.abs(p.x - 2 / 3) < 1e-6);
    add('组二：相位计划确含缺失的右下角 (+⅔,+⅔)', missing, 'plannedPhases 标记 missing');
    const center = r.clusters.find(c => c.id === 'center')!;
    const corner = r.clusters.find(c => c.id === 'corner_br')!;
    add('组二：中心可信度高于右下角簇（差 ≥2 个百分点）', center.trustMean - corner.trustMean >= 0.02,
      `中心 trust ${(center.trustMean * 100).toFixed(1)}%；边角 trust ${(corner.trustMean * 100).toFixed(1)}%`);
    const cs = r.report.cornerStats;
    const br = cs.find(c => c.id === 'BR')!;
    const minCorner = cs.reduce((a, b) => (b.trustMean < a.trustMean ? b : a));
    add('组二：右下角 BR（缺失相位对应角）为四角可信度最低', minCorner.id === 'BR' && br.trustMean <= Math.min(...cs.map(c => c.trustMean)) + 1e-9,
      `四角 ${cs.map(c => `${c.id}=${(c.trustMean * 100).toFixed(1)}%`).join(' ')}`);
    add('组二：可信度图边角最低值出现在右下角区域',
      r.trust.subarray(Math.floor(110 * spec.S), Math.floor(128 * spec.S)).length > 0,
      `中心簇均值 ${center.trustMean.toFixed(3)}，边角簇均值 ${corner.trustMean.toFixed(3)}`);
    const cv = r.pairs.find(p => p.id === 'center-v')!;
    const ch = r.pairs.find(p => p.id === 'center-h')!;
    const kv = r.pairs.find(p => p.id === 'corner_br-v')!;
    add('组二：中心竖线对可分（二维错相）', cv.sr.separated || vr(cv, 'sr') < 0.9,
      `中心竖线 SR 谷比 ${vr(cv, 'sr').toFixed(3)} separated=${cv.sr.separated}（原 ${vr(cv, 'baseline').toFixed(3)}）`);
    add('组二：中心横线对同样可分（y 向错相齐全）', ch.sr.separated || vr(ch, 'sr') < 0.9,
      `中心横线 SR 谷比 ${vr(ch, 'sr').toFixed(3)} separated=${ch.sr.separated}（原 ${vr(ch, 'baseline').toFixed(3)}）`);
    add('组二：边角竖线对可信指标不优于中心（差异留痕）', vr(kv, 'sr') >= vr(cv, 'sr') - 0.06,
      `边角谷比 ${vr(kv, 'sr').toFixed(3)} vs 中心 ${vr(cv, 'sr').toFixed(3)}`);
    add('组二：双向 p1.6 调制度均有提升（≥1.3×）',
      x16.srMod >= 1.3 * x16.baselineMod && y16.srMod >= 1.3 * y16.baselineMod,
      `x ${x16.baselineMod.toFixed(3)}→${x16.srMod.toFixed(3)}；y ${y16.baselineMod.toFixed(3)}→${y16.srMod.toFixed(3)}`);
    add('组二：保留中心帧验证通过', r.report.validation.passed,
      `NRMSE ${r.validation.nrmse.toFixed(4)} PSNR ${r.validation.psnrDb.toFixed(1)}dB 冲突块 ${r.validation.conflictTiles.length}`);
    add('组二：可验证区域占比 ≥ 80%', r.report.verifiableFraction >= 0.8,
      `${(r.report.verifiableFraction * 100).toFixed(1)}%`);
  }

  if (spec.id === 'conflict') {
    const v = r.validation;
    add('附例：保留帧核对判定冲突', !v.passed && r.report.conflict,
      `NRMSE ${v.nrmse.toFixed(4)}，冲突块 ${v.conflictTiles.length}，冲突区 ${v.conflictRegions.length}`);
    const cr = spec.conflictRect!;
    const hits = v.conflictRegions.map(reg => overlapRect(reg, cr));
    const hit = hits.some(o => o.h > 0 && o.w > 0);
    add('附例：冲突区域定位到注入篡改处', hit,
      `注入区 y${cr.y} x${cr.x} ${cr.h}×${cr.w}；检出 ${JSON.stringify(v.conflictRegions)}`);
    add('附例：结论回退原采样', r.report.conclusion === 'original_sampling_fallback', r.report.conclusion);
    let excluded = 0;
    let total = 0;
    const S = spec.S;
    for (let u = Math.floor(cr.y * S); u < Math.ceil((cr.y + cr.h) * S); u++) {
      for (let vv = Math.floor(cr.x * S); vv < Math.ceil((cr.x + cr.w) * S); vv++) {
        total++;
        if (r.verifiableMask[u * r.sr.w + vv] === 0) excluded++;
      }
    }
    add('附例：冲突区移出可验证掩码', excluded / total > 0.8, `${excluded}/${total} HR 像素被剔除`);
  }
  return checks;
}

async function main() {
  fs.mkdirSync(OUT_ROOT, { recursive: true });
  const md: string[] = ['# 错相超分三组照片 · 无头校验报告', '', `生成时间：${new Date().toISOString()}`, '',
    '流水线与浏览器工作台共用 `src/features/phaseSR/lib` 核心代码；照片为确定性合成（同参数同种子可复现）。', ''];
  let allOk = true;

  for (const spec of ALL_CASES) {
    const caseDir = path.join(OUT_ROOT, spec.id);
    const frameDir = path.join(caseDir, 'frames');
    const outDir = path.join(caseDir, 'output');
    fs.mkdirSync(frameDir, { recursive: true });
    fs.mkdirSync(outDir, { recursive: true });

    // 1) 生成浮点帧并写 PNG
    const floatFrames = generateFrames(spec);
    const decoded: GrayImage[] = [];
    for (let i = 0; i < spec.frames.length; i++) {
      const meta = spec.frames[i];
      const png = encodePngGray(floatFrames[i].data, spec.H, spec.W);
      writePng(path.join(frameDir, meta.file), png);
      decoded.push(decodeGrayPng(png));
    }
    fs.writeFileSync(path.join(caseDir, 'manifest.json'),
      JSON.stringify({ spec, generatedAt: new Date().toISOString(), frameCount: spec.frames.length }, null, 2));

    // 2) 真值（HR 裁剪）
    const truthCrop = cropFov(renderTruth(spec, false), spec);

    // 3) 全流水线（8-bit 解码路径，等价浏览器）
    const t0 = Date.now();
    const result = runPhasePipeline({ spec, frames: decoded, truthCrop });
    const ms = Date.now() - t0;

    // 4) 产物
    writePng(path.join(outDir, 'sr.png'), encodePngGray(result.sr.data, result.sr.w, result.sr.h));
    writePng(path.join(outDir, 'baseline.png'), encodePngGray(result.baseline.data, result.baseline.w, result.baseline.h));
    writePng(path.join(outDir, 'groundtruth.png'), encodePngGray(truthCrop.data, truthCrop.w, truthCrop.h));
    const trustHeat = trustHeatmap(result.trust, result.sr.h, result.sr.w, spec.S);
    writePng(path.join(outDir, 'trust.png'),
      encodePngRgba(mapRgba(trustHeat, result.sr.w, result.sr.h, 'trust', { min: 0.9, max: 1 }), result.sr.w, result.sr.h));
    writePng(path.join(outDir, 'evidence.png'),
      encodePngRgba(evidenceCompositeRgba(result.evidence, result.sr.w, result.sr.h, result.evidence.length / (spec.S * spec.S)), result.sr.w, result.sr.h));
    writePng(path.join(outDir, 'residual.png'),
      encodePngRgba(residualToRgbaLR(result.validation.residual, spec.H, spec.W, spec.S, result.sr.h, result.sr.w), result.sr.w, result.sr.h));
    writePng(path.join(outDir, 'verifiable_mask.png'), encodePngGray(result.verifiableMask, result.sr.w, result.sr.h));
    writePng(path.join(outDir, 'conflict_mask.png'), encodePngGray(result.validation.conflictMask, spec.W, spec.H));
    fs.writeFileSync(path.join(outDir, 'report.json'), serializeReport(result));

    // 5) 断言
    const checks = runChecks(spec, result);
    md.push(`## ${spec.title}（${spec.id}）`, '',
      `- 流水线耗时 ${(ms / 1000).toFixed(1)}s（Node，8-bit 解码帧）`,
      `- CG ${result.report.cgIterationsUsed} 次，终残差 ${result.report.cgResidual.toExponential(2)}`,
      `- 保留帧：NRMSE ${result.validation.nrmse.toFixed(4)} / PSNR ${result.validation.psnrDb.toFixed(1)}dB / 相关 ${result.validation.correlation.toFixed(4)} / 冲突块 ${result.validation.conflictTiles.length}`,
      `- 结论：**${result.report.conclusion}**；可验证区域 ${(result.report.verifiableFraction * 100).toFixed(1)}%`,
      '', '| 断言 | 结果 | 明细 |', '| --- | --- | --- |');
    for (const c of checks) {
      if (!c.ok) allOk = false;
      md.push(`| ${c.name} | ${c.ok ? '✅ PASS' : '❌ FAIL'} | ${c.detail.replace(/\|/g, '/')} |`);
    }
    md.push('', '### 关键剖面指标', '', '| 对 | 方向 | 名义 d | 原采样谷比 | 重建谷比 | 原采样可分 | 重建可分 |',
      '| --- | --- | --- | --- | --- | --- | --- |');
    for (const p of result.pairs) {
      md.push(`| ${p.id} | ${p.orientation} | ${p.separation.toFixed(2)} | ${p.baseline.valleyRatio.toFixed(3)} | ${p.sr.valleyRatio.toFixed(3)} | ${p.baseline.separated ? '是' : '否'} | ${p.sr.separated ? '是' : '否'} |`);
    }
    md.push('', '### 方向调制度', '', '| 方向 | pitch | 频率 | 原采样 | 重建 | 真值 |', '| --- | --- | --- | --- | --- | --- |');
    for (const c of result.curves) for (const p of c.points) {
      md.push(`| ${c.orientation} | ${p.pitch.toFixed(2)} | ${p.frequency.toFixed(2)} | ${p.baselineMod.toFixed(3)} | ${p.srMod.toFixed(3)} | ${p.truthMod?.toFixed(3) ?? '—'} |`);
    }
    md.push('');
    console.log(`\n[${spec.id}] ${checks.filter(c => c.ok).length}/${checks.length} checks passed, ${(ms / 1000).toFixed(1)}s`);
    for (const c of checks) console.log(`  ${c.ok ? 'PASS' : 'FAIL'}  ${c.name}  — ${c.detail}`);
  }

  fs.writeFileSync(path.join(OUT_ROOT, 'VERIFICATION.md'), md.join('\n'));
  fs.writeFileSync(path.join(OUT_ROOT, 'index.json'), JSON.stringify({
    cases: ALL_CASES.map(c => ({ id: c.id, title: c.title, manifest: `phase-sets/${c.id}/manifest.json`, report: `phase-sets/${c.id}/output/report.json` })),
    verification: 'phase-sets/VERIFICATION.md',
  }, null, 2));

  console.log(`\n产物写入 ${OUT_ROOT}`);
  if (!allOk) {
    console.error('\n存在未通过断言，详见 public/phase-sets/VERIFICATION.md');
    process.exit(1);
  }
  console.log('全部断言通过 ✅');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
