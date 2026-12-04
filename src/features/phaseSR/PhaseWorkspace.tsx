import { useCallback, useEffect, useRef, useState } from 'react';
import { Maximize, Minus, Plus, RotateCcw } from 'lucide-react';
import { ALL_CASES } from './lib/cases';
import { inspectPoint } from './lib/metrics';
import { serializeReport } from './lib/pipeline';
import { encodePngGray, encodePngRgba, downloadBytes } from './lib/png';
import { mapRgba } from './lib/colormap';
import { trustHeatmap } from './lib/metrics';
import type { InspectorEvidence, PhaseResult, Rect } from './lib/types';
import type { WorkerMessage } from './model/protocol';
import { loadCaseAssets } from './model/loadAssets';
import { PhaseCanvas, type ViewMode } from './ui/PhaseCanvas';
import { FrameThumb } from './ui/FrameThumb';
import { PhasePlane } from './ui/PhasePlane';
import { DirectionPanel, EvidenceInspector, ExportPanel, NotesPanel, QcPanel, ValidationPanel } from './ui/SidePanels';
import './phase.css';

const VIEW_LABELS: Array<{ id: ViewMode; label: string }> = [
  { id: 'baseline', label: '原采样' },
  { id: 'sr', label: '高采样重建' },
  { id: 'wipe', label: '左右擦拭' },
  { id: 'trust', label: '可信度' },
  { id: 'evidence', label: '帧证据' },
  { id: 'residual', label: '保留残差' },
  { id: 'mask', label: '可验证区' },
];

type RunState = { phase: 'idle' | 'running' | 'done' | 'error'; detail?: string; error?: string };

export function PhaseWorkspace({ onOpenFocus }: { onOpenFocus: () => void }) {
  const [caseId, setCaseId] = useState<string>(ALL_CASES[0].id);
  const spec = ALL_CASES.find(c => c.id === caseId) ?? ALL_CASES[0];
  const [result, setResult] = useState<PhaseResult | null>(null);
  const [runState, setRunState] = useState<RunState>({ phase: 'idle' });
  const [view, setView] = useState<ViewMode>('sr');
  const [zoom, setZoom] = useState(1);
  const [wipe, setWipe] = useState(50);
  const [drawRoi, setDrawRoi] = useState(false);
  const [roi, setRoi] = useState<Rect>(spec.roi);
  const [click, setClick] = useState<{ y: number; x: number } | null>(null);
  const [evidence, setEvidence] = useState<InspectorEvidence | null>(null);
  const [assetUrls, setAssetUrls] = useState<string[]>([]);
  const [sourceKind, setSourceKind] = useState<'asset' | 'generated'>('asset');

  const workerRef = useRef<Worker | null>(null);
  const reqIdRef = useRef(0);
  const sourceRef = useRef<{ kind: 'asset'; frames: Array<{ h: number; w: number; data: Float32Array }> } | { kind: 'generated' }>({ kind: 'generated' });
  const caseRef = useRef(caseId);
  caseRef.current = caseId;

  useEffect(() => {
    const worker = new Worker(new URL('./model/phaseWorker.ts', import.meta.url), { type: 'module' });
    workerRef.current = worker;
    worker.onmessage = (e: MessageEvent<WorkerMessage>) => {
      const msg = e.data;
      if (msg.reqId !== reqIdRef.current) return;
      if (msg.kind === 'progress') {
        setRunState({ phase: 'running', detail: msg.detail ?? msg.stage });
      } else if (msg.kind === 'done') {
        setResult(msg.result);
        setRoi(msg.result.spec.roi);
        setRunState({ phase: 'done' });
      } else {
        setRunState({ phase: 'error', error: msg.message });
      }
    };
    return () => worker.terminate();
  }, []);

  const postRun = useCallback((roiOverride?: Rect) => {
    const worker = workerRef.current;
    if (!worker) return;
    const reqId = ++reqIdRef.current;
    const useRoi = roiOverride ?? roi;
    setRunState({ phase: 'running', detail: '排队…' });
    if (sourceRef.current.kind === 'asset') {
      worker.postMessage({
        kind: 'runAsset', reqId, spec,
        frames: sourceRef.current.frames.map(f => ({ h: f.h, w: f.w, data: f.data })),
        roi: useRoi,
      });
    } else {
      worker.postMessage({ kind: 'runGenerated', reqId, spec, roi: useRoi });
    }
  }, [roi, spec]);

  // 切换案例：优先加载 public 下的照片文件，失败则回退到浏览器内确定性合成
  useEffect(() => {
    let cancelled = false;
    setResult(null);
    setClick(null);
    setEvidence(null);
    setView('sr');
    setZoom(1);
    setDrawRoi(false);
    setRoi(spec.roi);
    setAssetUrls([]);
    setRunState({ phase: 'running', detail: '加载照片组…' });
    (async () => {
      try {
        const assets = await loadCaseAssets(caseId);
        if (cancelled) return;
        setAssetUrls(assets.urls);
        sourceRef.current = { kind: 'asset', frames: assets.frames.map(f => ({ h: f.h, w: f.w, data: f.data })) };
        setSourceKind('asset');
        reqIdRef.current++;
        const reqId = reqIdRef.current;
        workerRef.current?.postMessage({
          kind: 'runAsset', reqId, spec: assets.spec,
          frames: assets.frames.map(f => ({ h: f.h, w: f.w, data: f.data })),
          roi: assets.spec.roi,
        });
        setRunState({ phase: 'running', detail: '已载入照片，开始 QC…' });
      } catch (err) {
        if (cancelled) return;
        console.warn('静态照片资产不可用，改用浏览器内合成：', err);
        sourceRef.current = { kind: 'generated' };
        setSourceKind('generated');
        reqIdRef.current++;
        const reqId = reqIdRef.current;
        workerRef.current?.postMessage({ kind: 'runGenerated', reqId, spec, roi: spec.roi });
        setRunState({ phase: 'running', detail: '浏览器内合成照片…' });
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caseId]);

  const switchCase = (id: string) => setCaseId(id);

  const handleRoiDrawn = (r: Rect) => {
    setRoi(r);
    setDrawRoi(false);
    // 等 state 生效后用新 ROI 重跑
    setTimeout(() => {
      const worker = workerRef.current;
      if (!worker) return;
      const reqId = ++reqIdRef.current;
      setRunState({ phase: 'running', detail: `按新选区 ${r.h}×${r.w} 重新核对…` });
      if (sourceRef.current.kind === 'asset') {
        worker.postMessage({
          kind: 'runAsset', reqId, spec,
          frames: sourceRef.current.frames.map(f => ({ h: f.h, w: f.w, data: f.data })),
          roi: r,
        });
      } else {
        worker.postMessage({ kind: 'runGenerated', reqId, spec, roi: r });
      }
    }, 0);
  };

  const handlePick = (p: { y: number; x: number }) => {
    setClick(p);
    if (result) setEvidence(inspectPoint(result, p.y, p.x));
  };

  /** 由 LR 坐标定位点击取证点 */
  const jumpToLR = useCallback((ly: number, lx: number) => {
    if (!result) return;
    const S = result.spec.S;
    const py = Math.max(0, Math.min(result.sr.h - 1, Math.round(ly * S - 0.5)));
    const px = Math.max(0, Math.min(result.sr.w - 1, Math.round(lx * S - 0.5)));
    setClick({ y: py, x: px });
    setEvidence(inspectPoint(result, py, px));
  }, [result]);

  // 每次新结果到达后，默认把取证点放到该案例的关键证物位置
  useEffect(() => {
    if (!result) return;
    const S = result.spec.S;
    const target = result.spec.id === 'grid_missing_corner'
      ? { y: 123, x: 123 }      // 右下角缺帧角
      : result.spec.id === 'conflict'
        ? { y: 66, x: 94 }      // 冲突篡改区中心
        : { y: 109, x: 42 };    // 组一主证物：d=1.4 竖线对
    const py = Math.max(0, Math.min(result.sr.h - 1, Math.round(target.y * S - 0.5)));
    const px = Math.max(0, Math.min(result.sr.w - 1, Math.round(target.x * S - 0.5)));
    setClick({ y: py, x: px });
    setEvidence(inspectPoint(result, py, px));
  }, [result]);

  const regenerateInBrowser = () => {
    sourceRef.current = { kind: 'generated' };
    setSourceKind('generated');
    postRun(roi);
  };

  const handleExport = (kind: 'sr' | 'baseline' | 'mask' | 'trust' | 'report' | 'frames') => {
    if (!result) return;
    const tag = result.spec.id;
    if (kind === 'sr') {
      downloadBytes(encodePngGray(result.sr.data, result.sr.w, result.sr.h), `phase-${tag}-sr-x${result.spec.S}.png`);
    } else if (kind === 'baseline') {
      downloadBytes(encodePngGray(result.baseline.data, result.baseline.w, result.baseline.h), `phase-${tag}-original-sampling.png`);
    } else if (kind === 'mask') {
      downloadBytes(encodePngGray(result.verifiableMask, result.sr.w, result.sr.h), `phase-${tag}-verifiable-mask.png`);
    } else if (kind === 'trust') {
      const heat = trustHeatmap(result.trust, result.sr.h, result.sr.w, result.spec.S);
      const rgba = mapRgba(heat, result.sr.w, result.sr.h, 'trust', { min: 0.9, max: 1 });
      downloadBytes(encodePngRgba(rgba, result.sr.w, result.sr.h), `phase-${tag}-trust.png`);
    } else if (kind === 'report') {
      downloadBytes(new TextEncoder().encode(serializeReport(result)), `phase-${tag}-report.json`, 'application/json');
    } else if (kind === 'frames') {
      assetUrls.forEach((url, i) => {
        setTimeout(() => {
          const a = document.createElement('a');
          a.href = url;
          a.download = result.spec.frames[i]?.file ?? `frame_${i}.png`;
          document.body.appendChild(a);
          a.click();
          a.remove();
        }, i * 220);
      });
    }
  };

  const pending = runState.phase === 'running' || runState.phase === 'idle';
  const statusText = runState.phase === 'error'
    ? `流水线错误：${runState.error ?? ''}`
    : runState.phase === 'done'
      ? `完成 · CG ${result?.report.cgIterationsUsed ?? '-'} 次迭代 · 保留帧 ${result?.report.validation.passed ? '核对通过' : '冲突'}`
      : runState.detail ?? '准备中';

  return (
    <div className="ps-app">
      <header className="ps-masthead">
        <div className="ps-brand">
          <span className="ps-brand-symbol">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <path d="M6 18h12" /><path d="M8 18v-3a4 4 0 0 1 8 0v3" /><circle cx="12" cy="8" r="3.2" /><path d="M12 4.8V3" />
            </svg>
          </span>
          <div>
            <h1>焦栈 · 错相超分台</h1>
            <p>同焦位亚像素错相拍摄 → 选区核对 → 保留照片验证 → 证据可溯的高采样图</p>
          </div>
        </div>
        <nav className="ps-topnav" aria-label="工作台切换">
          <button type="button" onClick={onOpenFocus}>焦点合成台</button>
          <button type="button" aria-pressed="true" className="active">错相超分</button>
        </nav>
        <div className="ps-case-tabs" role="tablist" aria-label="照片组">
          {ALL_CASES.map(c => (
            <button key={c.id} type="button" role="tab" aria-selected={caseId === c.id}
              className={caseId === c.id ? 'active' : ''} onClick={() => switchCase(c.id)}>
              {c.title}
            </button>
          ))}
        </div>
      </header>

      <main className="ps-work-area">
        <aside className="ps-left">
          <section className="ps-card ps-case-card">
            <h2>{spec.title}</h2>
            <p className="ps-case-sub">{spec.subtitle}</p>
            <p className="ps-case-desc">{spec.description}</p>
            <PhasePlane spec={spec} size={218} />
            <div className="ps-case-meta mono">
              <span>LR {spec.H}×{spec.W}</span><span>HR ×{spec.S} → {spec.H * spec.S}²</span>
              <span>σ {spec.sigma}px</span><span>噪声 {spec.noise}</span>
            </div>
            {sourceKind === 'generated' && <p className="ps-warnline">未发现静态照片文件，当前为浏览器内确定性合成照片（与 Node 生成同参数同种子）。</p>}
            <button type="button" className="ps-btn ghost full" onClick={regenerateInBrowser} disabled={pending}>
              <RotateCcw size={13} /> 用内置合成器重新生成并重建
            </button>
          </section>

          <section className="ps-card">
            <header className="ps-card-head"><span className="ps-card-title">照片序列（{spec.frames.length} 张）</span></header>
            <ul className="ps-frame-list">
              {spec.frames.map((meta, i) => {
                const frame = result?.lrFrames[i];
                const qf = result?.qc.frames[i];
                return (
                  <li key={meta.file} className={meta.role === 'holdout' ? 'is-hold' : ''}>
                    <div className="ps-thumb">
                      {frame ? <FrameThumb frame={frame} width={74} height={74} /> : <div className="ps-thumb-ph" />}
                    </div>
                    <div className="ps-frame-info">
                      <span className="ps-frame-name">{meta.name}</span>
                      <span className="ps-frame-phase mono">dy {meta.nominal.y.toFixed(2)} · dx {meta.nominal.x.toFixed(2)}</span>
                      {qf && <span className="ps-frame-qc mono">实测 Δy {qf.shift.y.toFixed(2)} / Δx {qf.shift.x.toFixed(2)}</span>}
                    </div>
                    {meta.role === 'holdout' && <span className="ps-role-tag hold">保留</span>}
                    {meta.role === 'train' && <span className="ps-role-tag train">训练</span>}
                  </li>
                );
              })}
            </ul>
            {spec.id === 'grid_missing_corner' && (
              <p className="ps-missing-note">计划 9 个相位，右下角 (+0.67,+0.67) 槽位无照片（相位图红虚环）。</p>
            )}
          </section>
        </aside>

        <section className="ps-center">
          <div className="ps-toolbar">
            <div className="ps-seg ps-view-seg" role="tablist" aria-label="预览视图">
              {VIEW_LABELS.map(v => (
                <button key={v.id} type="button" role="tab" aria-pressed={view === v.id}
                  className={view === v.id ? 'active' : ''} onClick={() => setView(v.id)}>{v.label}</button>
              ))}
            </div>
            <div className="ps-zoom">
              <button type="button" className="ps-icon-btn" aria-label="缩小" disabled={zoom <= 0.5} onClick={() => setZoom(z => Math.max(0.5, +(z - 0.25).toFixed(2)))}><Minus size={14} /></button>
              <output className="mono">{Math.round(zoom * 100)}%</output>
              <button type="button" className="ps-icon-btn" aria-label="放大" disabled={zoom >= 3} onClick={() => setZoom(z => Math.min(3, +(z + 0.25).toFixed(2)))}><Plus size={14} /></button>
              <button type="button" className="ps-icon-btn" aria-label="适应画布" onClick={() => setZoom(1)}><Maximize size={14} /></button>
            </div>
          </div>
          <PhaseCanvas
            result={result}
            view={view}
            zoom={zoom}
            drawRoi={drawRoi}
            roi={roi}
            onRoiDrawn={handleRoiDrawn}
            click={click}
            onPick={handlePick}
            wipe={wipe}
            onWipe={setWipe}
            pending={pending}
            progressDetail={runState.detail}
          />
          <div className="ps-view-footer">
            <span className="ps-status-dot" data-ok={runState.phase === 'done'} />
            <span className="ps-status-text" role="status">{statusText}</span>
            <span className="mono ps-size">{result ? `HR ${result.sr.w}×${result.sr.h}` : `LR ${spec.H}×${spec.W}`}</span>
          </div>
          {runState.phase === 'error' && (
            <div className="ps-error-box">{runState.error}</div>
          )}
        </section>

        <aside className="ps-right">
          {result && (
            <>
              <NotesPanel result={result} />
              <QcPanel result={result} drawRoi={drawRoi} onToggleDraw={() => setDrawRoi(d => !d)} onResetRoi={() => { setRoi(spec.roi); handleRoiDrawn(spec.roi); }} />
              <DirectionPanel result={result} />
              <EvidenceInspector result={result} ev={evidence} onJump={jumpToLR} />
              <ValidationPanel result={result} />
              <ExportPanel result={result} assetUrls={assetUrls} onExport={handleExport} />
            </>
          )}
          {!result && runState.phase !== 'error' && (
            <div className="ps-right-loading">
              <span className="ps-spinner big" />
              <p>{runState.detail ?? '正在初始化…'}</p>
              <p className="ps-hint">首次重建包含 FFT 配准与 CG 反演，约数秒。</p>
            </div>
          )}
        </aside>
      </main>

      <footer className="ps-footer">
        <span className="mono">PHASE-SHIFT SR · EVIDENCE TRACEABLE</span>
        <span>{spec.frames.length} 张照片{spec.id === 'grid_missing_corner' ? '（计划 9 · 缺 1）' : ''} · 训练 {result?.report.trainIndices.length ?? spec.frames.filter(f => f.role === 'train').length} 帧 · 保留 1 帧</span>
        <span className={result?.report.conflict ? 'ps-footer-conflict' : 'ps-footer-ok'}>
          {result ? (result.report.conflict ? '冲突：已保留原采样结论' : `验证通过 · 可验证区域 ${(result.report.verifiableFraction * 100).toFixed(1)}%`) : '等待运行'}
        </span>
      </footer>
    </div>
  );
}
