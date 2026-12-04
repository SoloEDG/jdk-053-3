import { useEffect, useMemo, useRef, useState } from 'react';
import type { PhaseResult, Rect } from '../lib/types';
import { evidenceCompositeRgba, grayRgba, mapRgba, residualToRgbaLR } from '../lib/colormap';
import { trustHeatmap } from '../lib/metrics';

export type ViewMode = 'baseline' | 'sr' | 'wipe' | 'trust' | 'evidence' | 'residual' | 'mask';

function paintToCanvas(canvas: HTMLCanvasElement, result: PhaseResult, view: ViewMode) {
  const { sr, baseline, spec } = result;
  const w = sr.w;
  const h = sr.h;
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  let rgba: Uint8ClampedArray;
  switch (view) {
    case 'baseline':
      rgba = grayRgba(baseline.data, baseline.w, baseline.h);
      // baseline 与 sr 同尺寸（S×H）
      break;
    case 'sr':
    case 'wipe':
      rgba = grayRgba(sr.data, w, h);
      break;
    case 'trust': {
      const heat = trustHeatmap(result.trust, h, w, result.spec.S);
      rgba = mapRgba(heat, w, h, 'trust', { min: 0.9, max: 1 });
      break;
    }
    case 'mask': {
      const g = new Float32Array(w * h);
      for (let i = 0; i < w * h; i++) g[i] = result.verifiableMask[i] / 255;
      rgba = mapRgba(g, w, h, 'trust', { min: 0, max: 1 });
      break;
    }
    case 'evidence':
      rgba = evidenceCompositeRgba(result.evidence, w, h, result.evidence.length / (spec.S * spec.S));
      break;
    case 'residual':
      rgba = residualToRgbaLR(
        result.validation.residual, spec.H, spec.W, spec.S, h, w,
      );
      break;
  }
  const img = ctx.createImageData(w, h);
  img.data.set(rgba);
  ctx.putImageData(img, 0, 0);
}

interface DragState {
  mode: 'roi' | 'wipe' | null;
  startHr?: { y: number; x: number };
  curHr?: { y: number; x: number };
}

export function PhaseCanvas(props: {
  result: PhaseResult | null;
  view: ViewMode;
  zoom: number;
  drawRoi: boolean;
  roi: Rect;
  onRoiDrawn: (r: Rect) => void;
  click: { y: number; x: number } | null;
  onPick: (p: { y: number; x: number }) => void;
  wipe: number;
  onWipe: (v: number) => void;
  pending: boolean;
  progressDetail?: string;
}) {
  const { result, view, zoom, drawRoi, roi, onRoiDrawn, click, onPick, wipe, onWipe, pending, progressDetail } = props;
  const surfaceRef = useRef<HTMLDivElement>(null);
  const figureRef = useRef<HTMLDivElement>(null);
  const baseCanvasRef = useRef<HTMLCanvasElement>(null);
  const topCanvasRef = useRef<HTMLCanvasElement>(null);
  const [fit, setFit] = useState({ w: 560, h: 560 });
  const [draft, setDraft] = useState<Rect | null>(null);
  const dragRef = useRef<DragState>({ mode: null });

  useEffect(() => {
    const el = surfaceRef.current!;
    const update = () => {
      const r = el.getBoundingClientRect();
      setFit({ w: Math.max(180, r.width - 56), h: Math.max(180, r.height - 70) });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const disp = useMemo(() => {
    if (!result) return { w: fit.w, h: fit.h };
    const ar = result.sr.w / result.sr.h;
    let w = fit.w;
    let h = w / ar;
    if (h > fit.h) { h = fit.h; w = h * ar; }
    return { w: Math.round(w * zoom), h: Math.round(h * zoom) };
  }, [result, fit, zoom]);

  useEffect(() => {
    if (!result || !baseCanvasRef.current) return;
    paintToCanvas(baseCanvasRef.current, result, view === 'wipe' ? 'baseline' : view);
    if (topCanvasRef.current && view === 'wipe') paintToCanvas(topCanvasRef.current, result, 'sr');
  }, [result, view, disp.w, disp.h]);

  const toHr = (clientX: number, clientY: number) => {
    const rect = figureRef.current!.getBoundingClientRect();
    const hrW = result!.sr.w;
    const hrH = result!.sr.h;
    return {
      x: ((clientX - rect.left) / rect.width) * hrW,
      y: ((clientY - rect.top) / rect.height) * hrH,
    };
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (!result) return;
    (e.target as Element).setPointerCapture?.(e.pointerId);
    const p = toHr(e.clientX, e.clientY);
    if (drawRoi) {
      dragRef.current = { mode: 'roi', startHr: p, curHr: p };
      setDraft(hrRectToLR(p, p, result.spec.S));
    } else if (view === 'wipe') {
      dragRef.current = { mode: 'wipe' };
      updateWipe(e.clientX);
    } else {
      dragRef.current = { mode: null, startHr: p };
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!result || !d.mode) return;
    const p = toHr(e.clientX, e.clientY);
    if (d.mode === 'roi' && d.startHr) {
      d.curHr = p;
      setDraft(hrRectToLR(d.startHr, p, result.spec.S));
    } else if (d.mode === 'wipe') {
      updateWipe(e.clientX);
    }
  };

  const updateWipe = (clientX: number) => {
    const rect = figureRef.current!.getBoundingClientRect();
    onWipe(Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100)));
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!result) return;
    if (d.mode === 'roi' && d.startHr && d.curHr) {
      const r = hrRectToLR(d.startHr, d.curHr, result.spec.S);
      if (r.w >= 8 && r.h >= 8) onRoiDrawn(r);
      setDraft(null);
    } else if (!drawRoi && view !== 'wipe' && d.startHr) {
      const p = toHr(e.clientX, e.clientY);
      onPick({ y: Math.max(0, Math.min(result.sr.h - 1, p.y)), x: Math.max(0, Math.min(result.sr.w - 1, p.x)) });
    }
    dragRef.current = { mode: null };
  };

  const S = result?.spec.S ?? 1;
  const hrRect = (r: Rect) => ({ x: r.x * S, y: r.y * S, w: r.w * S, h: r.h * S });
  const roiHr = hrRect(roi);
  const draftHr = draft ? hrRect(draft) : null;
  const conflictHr = result?.validation.conflictRegions.map(hrRect) ?? [];

  return (
    <div className="ps-canvas-surface" ref={surfaceRef}>
      <div className="ps-scroll-area" style={{ minWidth: disp.w + 48, minHeight: disp.h + 40 }}>
        <div
          className={`ps-figure ${drawRoi ? 'is-drawing' : ''} ${view === 'wipe' ? 'is-wipe' : ''}`}
          ref={figureRef}
          style={{ width: disp.w, height: disp.h }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => { dragRef.current = { mode: null }; setDraft(null); }}
        >
          <canvas ref={baseCanvasRef} className="ps-canvas" style={{ width: '100%', height: '100%' }} />
          {view === 'wipe' && (
            <>
              <div className="ps-wipe-top" style={{ clipPath: `inset(0 ${100 - wipe}% 0 0)` }}>
                <canvas ref={topCanvasRef} className="ps-canvas" style={{ width: '100%', height: '100%' }} />
              </div>
              <div className="ps-wipe-divider" style={{ left: `${wipe}%` }}>
                <span className="ps-wipe-handle">⇔</span>
              </div>
            </>
          )}
          {/* 矢量叠加层 */}
          {result && (
            <svg className="ps-overlay" viewBox={`0 0 ${result.sr.w} ${result.sr.h}`} preserveAspectRatio="none">
              {conflictHr.map((r, i) => (
                <rect key={`c${i}`} x={r.x} y={r.y} width={r.w} height={r.h}
                  fill="rgba(242,172,152,0.16)" stroke="#f2ac98" strokeWidth={2.2} strokeDasharray="7 5" />
              ))}
              <rect x={roiHr.x} y={roiHr.y} width={roiHr.w} height={roiHr.h}
                fill="none" stroke="#a7e8c3" strokeWidth={1.6} strokeDasharray="6 4" opacity={0.9} />
              {draftHr && (
                <rect x={draftHr.x} y={draftHr.y} width={draftHr.w} height={draftHr.h}
                  fill="rgba(167,232,195,0.14)" stroke="#c1f4d6" strokeWidth={2} />
              )}
              {click && (
                <g>
                  <circle cx={click.x} cy={click.y} r={Math.max(7, result.sr.w * 0.012)}
                    fill="none" stroke="#ffe9a8" strokeWidth={2} />
                  <line x1={click.x - 12} y1={click.y} x2={click.x + 12} y2={click.y} stroke="#ffe9a8" strokeWidth={1.4} />
                  <line x1={click.x} y1={click.y - 12} x2={click.x} y2={click.y + 12} stroke="#ffe9a8" strokeWidth={1.4} />
                </g>
              )}
            </svg>
          )}
          {pending && (
            <div className="ps-pending">
              <span className="ps-spinner" />
              <div>
                <strong>流水线运行中</strong>
                <p>{progressDetail ?? '正在计算…'}</p>
              </div>
            </div>
          )}
        </div>
      </div>
      {!result && !pending && <div className="ps-empty">正在准备照片组…</div>}
    </div>
  );
}

function hrRectToLR(a: { y: number; x: number }, b: { y: number; x: number }, S: number): Rect {
  const y0 = Math.min(a.y, b.y) / S;
  const x0 = Math.min(a.x, b.x) / S;
  const y1 = Math.max(a.y, b.y) / S;
  const x1 = Math.max(a.x, b.x) / S;
  return {
    y: Math.max(0, Math.round(y0)),
    x: Math.max(0, Math.round(x0)),
    h: Math.max(1, Math.round(y1 - y0)),
    w: Math.max(1, Math.round(x1 - x0)),
  };
}
