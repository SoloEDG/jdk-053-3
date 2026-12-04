import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2, AlertTriangle, Crosshair, Download, FileJson, Image as ImageIcon,
  Map as MapIcon, ShieldCheck, Layers,
} from 'lucide-react';
import type { InspectorEvidence, PhaseResult, Rect } from '../lib/types';
import { FRAME_PALETTE, residualToRgbaLR } from '../lib/colormap';
import { DirectionChart, PairProfileChart } from './Charts';

function PanelCard({ title, icon, extra, children, className = '' }: {
  title: string; icon?: React.ReactNode; extra?: React.ReactNode; children: React.ReactNode; className?: string;
}) {
  return (
    <section className={`ps-card ${className}`}>
      <header className="ps-card-head">
        <span className="ps-card-title">{icon}{title}</span>
        {extra}
      </header>
      <div className="ps-card-body">{children}</div>
    </section>
  );
}

const fmt = (v: number, d = 3) => (v >= 0 ? '+' : '') + v.toFixed(d);

/** 流水线结论摘要（报告 notes，含方向/中心-边角/冲突结论） */
export function NotesPanel({ result }: { result: PhaseResult }) {
  return (
    <PanelCard title="本轮结论" icon={<CheckCircle2 size={15} />}>
      <ul className="ps-notes">
        {result.report.notes.map((n, i) => (
          <li key={i} className={result.report.conflict && i >= result.report.notes.length - 2 ? 'note-warn' : ''}>{n}</li>
        ))}
      </ul>
    </PanelCard>
  );
}

/** 选区 QC：各帧偏移 / 模糊 / 重叠 */
export function QcPanel({ result, drawRoi, onToggleDraw, onResetRoi }: {
  result: PhaseResult;
  drawRoi: boolean;
  onToggleDraw: () => void;
  onResetRoi: () => void;
}) {
  const { qc, spec } = result;
  return (
    <PanelCard title="选区核对 · 偏移 / 模糊 / 重叠" icon={<Crosshair size={15} />}
      extra={<span className="ps-mono ps-muted">{qc.windowSize.w}² 窗</span>}>
      <div className="ps-roi-line mono">
        ROI y{qc.roi.y}·x{qc.roi.x} {qc.roi.h}×{qc.roi.w} LRpx
      </div>
      <div className="ps-qc-actions">
        <button type="button" className={`ps-btn ${drawRoi ? 'is-active' : ''}`} onClick={onToggleDraw}>
          <Crosshair size={13} /> {drawRoi ? '在画布拖框…' : '框选核对区'}
        </button>
        <button type="button" className="ps-btn ghost" onClick={onResetRoi}>默认选区</button>
      </div>
      <table className="ps-qc-table">
        <thead>
          <tr><th>帧</th><th>Δy</th><th>Δx</th><th>σ模糊</th><th>重叠</th><th>置信</th></tr>
        </thead>
        <tbody>
          {qc.frames.map((f) => {
            const meta = spec.frames[f.frameIndex];
            const hold = meta?.role === 'holdout';
            return (
              <tr key={f.frameIndex} className={hold ? 'is-hold' : ''} title={meta?.name}>
                <td><span className="ps-frame-dot" style={{ background: hold ? '#8fc4ff' : '#a7e8c3' }} />{String(f.frameIndex).padStart(2, '0')}{hold ? ' 留' : ''}</td>
                <td className="mono">{fmt(f.shift.y)}</td>
                <td className="mono">{fmt(f.shift.x)}</td>
                <td className="mono">{f.blurSigma.toFixed(2)}</td>
                <td className="mono">{(f.overlapFraction * 100).toFixed(1)}%</td>
                <td className="mono">{(f.confidence * 100).toFixed(0)}%</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="ps-hint">公共重叠 {(qc.commonOverlapFraction * 100).toFixed(1)}%；σ 为边缘 ESF 拟合的等效光学高斯（已扣除像素孔径）。偏移由选区内相位相关测得，重建使用估计值。</p>
    </PanelCard>
  );
}

/** 方向证据曲线 + 细线对判定表 + 单对剖面 */
export function DirectionPanel({ result }: { result: PhaseResult }) {
  const [tab, setTab] = useState<'x' | 'y'>('x');
  const [pairId, setPairId] = useState<string | null>(null);
  const curve = result.curves.find(c => c.orientation === tab)!;
  const pairs = result.pairs;
  const shownPair = pairId ? pairs.find(p => p.id === pairId) ?? null : null;
  const criticalIds = result.spec.id === 'grid_missing_corner'
    ? ['center-v', 'corner_br-v', 'center-h', 'corner_br-h']
    : [`x-pair-${result.spec.critical.xPair}`, `y-pair-${result.spec.critical.yPair}`];
  return (
    <PanelCard title="方向分辨力证据" icon={<Layers size={15} />}>
      <div className="ps-seg">
        <button type="button" aria-pressed={tab === 'x'} onClick={() => setTab('x')}>水平剖面 · 竖线</button>
        <button type="button" aria-pressed={tab === 'y'} onClick={() => setTab('y')}>竖直剖面 · 横线</button>
      </div>
      <DirectionChart curve={curve} scale={result.spec.S} />
      <div className="ps-pair-list">
        {pairs.map(p => {
          const hot = criticalIds.includes(p.id);
          return (
            <button type="button" key={p.id} className={`ps-pair-row ${pairId === p.id ? 'is-open' : ''} ${hot ? 'is-hot' : ''}`}
              onClick={() => setPairId(pairId === p.id ? null : p.id)}>
              <span className="ps-pair-name">
                {p.orientation === 'x' ? '竖线对' : '横线对'} {p.id.replace(/^(x|y)-pair-|chip-?/, '').replace('-v', '·竖').replace('-h', '·横')}
                <span className="ps-mono ps-muted"> d={p.separation.toFixed(2)}</span>
              </span>
              <span className="ps-pair-badges">
                <Badge ok={p.baseline.separated} label="原采样" />
                <Badge ok={p.sr.separated} label={`×${result.spec.S}重建`} strong />
              </span>
              <span className="ps-pair-val mono">
                谷比 {p.baseline.valleyRatio.toFixed(2)} → {p.sr.valleyRatio.toFixed(2)}
              </span>
            </button>
          );
        })}
      </div>
      {shownPair && (
        <div className="ps-pair-detail">
          <div className="ps-legend">
            <span><i className="ps-lg ps-lg-base" />原采样</span>
            <span><i className="ps-lg ps-lg-sr" />重建</span>
            {result.truth && <span><i className="ps-lg ps-lg-truth" />真值</span>}
          </div>
          <PairProfileChart result={result} pair={shownPair} />
          <p className="ps-hint">
            {shownPair.sr.separated
              ? `重建后两峰可分（实测间距 ${shownPair.sr.measuredSeparation?.toFixed(2)} LRpx，谷比 ${shownPair.sr.valleyRatio.toFixed(2)}）。`
              : `重建后仍未形成双峰（谷比 ${shownPair.sr.valleyRatio.toFixed(2)}）——该方向没有足够的错相多样性，系统不制造分离。`}
          </p>
        </div>
      )}
    </PanelCard>
  );
}

function Badge({ ok, label, strong }: { ok: boolean; label: string; strong?: boolean }) {
  return (
    <span className={`ps-badge ${ok ? 'ok' : 'no'} ${strong ? 'strong' : ''}`} title={ok ? '剖面出现可分双峰' : '剖面仍为单峰/浅谷'}>
      {ok ? <CheckCircle2 size={11} /> : <AlertTriangle size={11} />}{label}
    </span>
  );
}

/** 点击局部后的证据归因 */
export function EvidenceInspector({ result, ev, onJump }: {
  result: PhaseResult;
  ev: InspectorEvidence | null;
  onJump?: (lrY: number, lrX: number) => void;
}) {
  const jumps = result.spec.id === 'grid_missing_corner'
    ? [{ label: '中心簇 (65,65)', y: 65, x: 65 }, { label: '右下角 (123,123)', y: 123, x: 123 }]
    : [{ label: '竖线对 (y109,x42)', y: 109, x: 42 }, { label: '横线对 (y42,x109)', y: 42, x: 109 }];
  return (
    <PanelCard title="局部证据归因" icon={<MapIcon size={15} />}
      extra={ev ? <span className="ps-mono ps-muted">LR ({ev.lrPoint.y.toFixed(1)}, {ev.lrPoint.x.toFixed(1)})</span> : undefined}>
      <div className="ps-jump-row">
        {jumps.map(j => (
          <button key={j.label} type="button" className="ps-btn tiny" onClick={() => onJump?.(j.y, j.x)}>{j.label}</button>
        ))}
      </div>
      {!ev ? (
        <p className="ps-hint">在中间画布单击任意位置，这里会指出该点的新细节由哪张照片、哪个方向的错相提供；也可用上方按钮定位关键证物。</p>
      ) : (
        <div className="ps-ev">
          <div className="ps-dir-flags">
            <span className={`ps-dir-flag ${ev.direction.xEffective ? 'on' : 'off'}`}>
              水平错相 {ev.direction.xPhaseCount} 相位 · 跨度 {ev.xPhaseSpan.toFixed(2)}
              <b>{ev.direction.xEffective ? '竖线可增分辨' : '无有效水平错相'}</b>
            </span>
            <span className={`ps-dir-flag ${ev.direction.yEffective ? 'on' : 'off'}`}>
              竖直错相 {ev.direction.yPhaseCount} 相位 · 跨度 {ev.yPhaseSpan.toFixed(2)}
              <b>{ev.direction.yEffective ? '横线可增分辨' : '无有效竖直错相'}</b>
            </span>
          </div>
          <div className="ps-trust-line">
            可信度 <b className="mono">{(ev.trust * 100).toFixed(0)}%</b>
            <span className="ps-trust-bar"><i style={{ width: `${Math.round(ev.trust * 100)}%` }} /></span>
          </div>
          <ul className="ps-share-list">
            {ev.shares.map((s) => {
              const ki = result.evidenceFrameIndices.indexOf(s.frameIndex);
              const color = FRAME_PALETTE[ki % FRAME_PALETTE.length];
              return (
                <li key={s.frameIndex}>
                  <span className="ps-share-color" style={{ background: `rgb(${color[0]},${color[1]},${color[2]})` }} />
                  <span className="ps-share-name">{s.name}</span>
                  <span className="ps-share-phase mono">Δy {fmt(s.dy, 2)} · Δx {fmt(s.dx, 2)}</span>
                  <span className="ps-share-bar"><i style={{ width: `${(s.share * 100).toFixed(1)}%`, background: `rgb(${color[0]},${color[1]},${color[2]})` }} /></span>
                  <span className="ps-share-pct mono">{(s.share * 100).toFixed(0)}%</span>
                </li>
              );
            })}
          </ul>
          <p className="ps-hint">贡献份额由前向算子在该点邻域的观测支撑计算（非拟合权重黑箱）；颜色与「证据」视图的帧配色一致。</p>
        </div>
      )}
    </PanelCard>
  );
}

function ResidualThumb({ result }: { result: PhaseResult }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const rgba = residualToRgbaLR(result.validation.residual, result.spec.H, result.spec.W, result.spec.S, result.spec.H, result.spec.W);
    c.width = result.spec.W;
    c.height = result.spec.H;
    const ctx = c.getContext('2d')!;
    const img = ctx.createImageData(result.spec.W, result.spec.H);
    img.data.set(rgba);
    ctx.putImageData(img, 0, 0);
  }, [result]);
  return <canvas ref={ref} className="ps-residual-thumb" style={{ width: 96, height: 96, imageRendering: 'pixelated' }} />;
}

/** 保留照片验证与冲突结论 */
export function ValidationPanel({ result }: { result: PhaseResult }) {
  const v = result.validation;
  const conflict = result.report.conflict;
  return (
    <PanelCard title="保留照片验证" icon={<ShieldCheck size={15} />}
      extra={<span className={`ps-status-pill ${conflict ? 'bad' : 'good'}`}>{conflict ? '冲突' : '通过'}</span>}>
      <div className="ps-val-head">
        <ResidualThumb result={result} />
        <div className="ps-val-metrics">
          <div><span>保留帧</span><b className="mono">{v.holdoutFile}</b></div>
          <div><span>NRMSE</span><b className="mono">{v.nrmse.toFixed(4)}</b></div>
          <div><span>PSNR</span><b className="mono">{v.psnrDb.toFixed(1)} dB</b></div>
          <div><span>相关系数</span><b className="mono">{v.correlation.toFixed(4)}</b></div>
          <div><span>残差 σ</span><b className="mono">{v.residualSigma.toFixed(4)}</b></div>
        </div>
      </div>
      {conflict ? (
        <div className="ps-conflict-banner">
          <AlertTriangle size={16} />
          <div>
            <strong>保留照片与重建对不上：检出 {v.conflictTiles.length} 个冲突块。</strong>
            <p>已按策略保留「原采样」结论（双三次基准），高采样结果标记为待核查，冲突区域在画布以红框显示。</p>
            <ul>
              {v.conflictRegions.map((r: Rect, i: number) => (
                <li key={i} className="mono">冲突区 y{r.y} x{r.x} {r.h}×{r.w} LRpx</li>
              ))}
            </ul>
          </div>
        </div>
      ) : (
        <div className="ps-ok-banner">
          <CheckCircle2 size={16} />
          <span>保留帧前向投影与重建一致（阈值 NRMSE&lt;0.05 且无局部残差块），重建结果可采信。</span>
        </div>
      )}
    </PanelCard>
  );
}

/** 导出 */
export function ExportPanel({ result, assetUrls, onExport }: {
  result: PhaseResult;
  assetUrls: string[];
  onExport: (kind: 'sr' | 'baseline' | 'mask' | 'trust' | 'report' | 'frames') => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const click = (kind: Parameters<typeof onExport>[0]) => {
    setBusy(kind);
    setTimeout(() => { onExport(kind); setBusy(null); }, 30);
  };
  const artifacts = [
    { label: 'sr.png', href: `phase-sets/${result.spec.id}/output/sr.png` },
    { label: 'baseline.png', href: `phase-sets/${result.spec.id}/output/baseline.png` },
    { label: 'trust.png', href: `phase-sets/${result.spec.id}/output/trust.png` },
    { label: 'verifiable_mask.png', href: `phase-sets/${result.spec.id}/output/verifiable_mask.png` },
    { label: 'report.json', href: `phase-sets/${result.spec.id}/output/report.json` },
  ];
  return (
    <PanelCard title="导出高采样成品与可验证区域" icon={<Download size={15} />}>
      <div className="ps-export-grid">
        <button type="button" className="ps-btn primary" disabled={busy !== null} onClick={() => click('sr')}>
          <ImageIcon size={14} /> 高采样成品 ×{result.spec.S}
        </button>
        <button type="button" className="ps-btn" disabled={busy !== null} onClick={() => click('baseline')}>
          <ImageIcon size={14} /> 原采样结论 PNG
        </button>
        <button type="button" className="ps-btn" disabled={busy !== null} onClick={() => click('mask')}>
          <ShieldCheck size={14} /> 可验证区域掩码
        </button>
        <button type="button" className="ps-btn" disabled={busy !== null} onClick={() => click('trust')}>
          <MapIcon size={14} /> 可信度图
        </button>
        <button type="button" className="ps-btn" disabled={busy !== null} onClick={() => click('report')}>
          <FileJson size={14} /> 验证报告 JSON
        </button>
        <button type="button" className="ps-btn ghost" disabled={busy !== null || assetUrls.length === 0} onClick={() => click('frames')}>
          <Download size={14} /> 导出本组原片
        </button>
      </div>
      <div className={`ps-conclusion ${result.report.conflict ? 'bad' : 'good'}`}>
        本次结论：<b>{result.report.conclusion === 'phase_sr' ? `采用错相高采样图（可验证 ${(result.report.verifiableFraction * 100).toFixed(1)}%）` : '回退原采样结论（存在冲突）'}</b>
      </div>
      <details className="ps-artifacts">
        <summary>磁盘上的已校验产物（Node 流水线）</summary>
        <ul>
          {artifacts.map(a => (
            <li key={a.label}><a href={a.href} target="_blank" rel="noreferrer">{a.label}</a></li>
          ))}
        </ul>
      </details>
    </PanelCard>
  );
}
