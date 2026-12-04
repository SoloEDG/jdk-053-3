import { useMemo, useState } from 'react';
import type { DirectionCurve, PairMetric, PhaseResult } from '../lib/types';
import { getLayout } from '../lib/target';
import { profileX, profileY } from '../lib/metrics';

const W = 320;
const H = 168;
const PAD = { l: 34, r: 12, t: 14, b: 26 };

function pathFor(xs: number[], ys: number[], xMax: number, yMax: number): string {
  const iw = W - PAD.l - PAD.r;
  const ih = H - PAD.t - PAD.b;
  return xs.map((x, i) => {
    const px = PAD.l + (x / xMax) * iw;
    const py = PAD.t + ih - Math.min(1, ys[i] / yMax) * ih;
    return `${i === 0 ? 'M' : 'L'}${px.toFixed(1)},${py.toFixed(1)}`;
  }).join(' ');
}

/** 条带调制度-频率曲线：原采样 vs 重建（vs 真值） */
export function DirectionChart({ curve, scale }: { curve: DirectionCurve; scale: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const points = curve.points;
  const xMax = Math.max(...points.map(p => p.frequency)) * 1.05;
  const yMax = Math.max(0.2, ...points.flatMap(p => [p.baselineMod, p.srMod, p.truthMod ?? 0])) * 1.1;
  const xs = points.map(p => p.frequency);
  const basePath = pathFor(xs, points.map(p => p.baselineMod), xMax, yMax);
  const srPath = pathFor(xs, points.map(p => p.srMod), xMax, yMax);
  const truthPath = points.some(p => p.truthMod !== undefined)
    ? pathFor(xs, points.map(p => p.truthMod ?? 0), xMax, yMax) : null;
  const iw = W - PAD.l - PAD.r;
  const ih = H - PAD.t - PAD.b;
  return (
    <div className="ps-chart-wrap">
      <svg viewBox={`0 0 ${W} ${H}`} className="ps-chart"
        onMouseLeave={() => setHover(null)}
        onMouseMove={e => {
          const rect = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
          const mx = ((e.clientX - rect.left) / rect.width) * W;
          const fx = ((mx - PAD.l) / iw) * xMax;
          let best = 0;
          let bd = Infinity;
          points.forEach((p, i) => { const d = Math.abs(p.frequency - fx); if (d < bd) { bd = d; best = i; } });
          setHover(best);
        }}>
        {[0, 0.25, 0.5, 0.75, 1].map(t => {
          const y = PAD.t + ih - t * ih;
          return <g key={t}>
            <line x1={PAD.l} y1={y} x2={W - PAD.r} y2={y} stroke="#2a352e" strokeWidth={1} />
            <text x={PAD.l - 5} y={y + 3} textAnchor="end" className="ps-chart-axis">{t.toFixed(2)}</text>
          </g>;
        })}
        {points.map((p, i) => {
          const x = PAD.l + (p.frequency / xMax) * iw;
          return <text key={i} x={x} y={H - 8} textAnchor="middle" className="ps-chart-axis">
            {p.pitch.toFixed(2)}
          </text>;
        })}
        <text x={PAD.l + iw / 2} y={H - 0} textAnchor="middle" className="ps-chart-title">条带周期 pitch（LR px，越右越细）</text>
        <text x={12} y={PAD.t + ih / 2} textAnchor="middle" className="ps-chart-title" transform={`rotate(-90 12 ${PAD.t + ih / 2})`}>调制度</text>
        {truthPath && <path d={truthPath} fill="none" stroke="#e8eee9" strokeWidth={1.4} strokeDasharray="4 3" opacity={0.8} />}
        <path d={basePath} fill="none" stroke="#8fa397" strokeWidth={1.8} />
        <path d={srPath} fill="none" stroke="#a7e8c3" strokeWidth={2.2} />
        {points.map((p, i) => {
          const x = PAD.l + (p.frequency / xMax) * iw;
          const yB = PAD.t + ih - Math.min(1, p.baselineMod / yMax) * ih;
          const yS = PAD.t + ih - Math.min(1, p.srMod / yMax) * ih;
          return <g key={`d${i}`}>
            <circle cx={x} cy={yB} r={2.6} fill="#8fa397" />
            <circle cx={x} cy={yS} r={3} fill="#a7e8c3" />
            {hover === i && <line x1={x} y1={PAD.t} x2={x} y2={PAD.t + ih} stroke="#6f8578" strokeDasharray="2 3" />}
          </g>;
        })}
      </svg>
      <div className="ps-legend">
        <span><i className="ps-lg ps-lg-base" />原采样双三次</span>
        <span><i className="ps-lg ps-lg-sr" />错相重建 ×{scale}</span>
        {truthPath && <span><i className="ps-lg ps-lg-truth" />真值</span>}
      </div>
      {hover !== null && points[hover] && (
        <div className="ps-chart-tip mono">
          pitch {points[hover].pitch.toFixed(2)} · f {points[hover].frequency.toFixed(2)}
          {' '}｜原 {points[hover].baselineMod.toFixed(3)} → 重建 {points[hover].srMod.toFixed(3)}
          {points[hover].truthMod !== undefined ? ` · 真值 ${points[hover].truthMod!.toFixed(3)}` : ''}
        </div>
      )}
    </div>
  );
}

/** 单个细线对的剖面对比（原采样 vs 重建） */
export function PairProfileChart({ result, pair }: { result: PhaseResult; pair: PairMetric }) {
  const layout = useMemo(() => getLayout(result.spec), [result.spec]);
  const prof = useMemo(() => {
    const id = pair.id;
    let pSpec: { c: number; d: number; band0: number; band1: number; orientation: 'x' | 'y' } | null = null;
    for (const p of layout.xPairs) if (`x-pair-${p.k}` === id) pSpec = { ...p, orientation: 'x' };
    for (const p of layout.yPairs) if (`y-pair-${p.k}` === id) pSpec = { ...p, orientation: 'y' };
    for (const ch of layout.chips) {
      if (`${ch.id}-v` === id) pSpec = { ...ch.vPair, orientation: 'x' };
      if (`${ch.id}-h` === id) pSpec = { ...ch.hPair, orientation: 'y' };
    }
    if (!pSpec) return null;
    const S = result.spec.S;
    const baseProf = pSpec.orientation === 'x'
      ? profileX(result.baseline, S, pSpec.band0, pSpec.band1)
      : profileY(result.baseline, S, pSpec.band0, pSpec.band1);
    const srProf = pSpec.orientation === 'x'
      ? profileX(result.sr, S, pSpec.band0, pSpec.band1)
      : profileY(result.sr, S, pSpec.band0, pSpec.band1);
    const truthProf = result.truth
      ? (pSpec.orientation === 'x'
        ? profileX(result.truth, S, pSpec.band0, pSpec.band1)
        : profileY(result.truth, S, pSpec.band0, pSpec.band1))
      : null;
    const baseCoords = 'xs' in baseProf ? baseProf.xs : baseProf.ys;
    const srCoords = 'xs' in srProf ? srProf.xs : srProf.ys;
    const truthCoords = truthProf ? ('xs' in truthProf ? truthProf.xs : truthProf.ys) : null;
    const half = Math.max(0.7, pSpec.d * 2);
    const lo = pSpec.c - half;
    const hi = pSpec.c + half;
    const cut = (coords: Float64Array, p: Float32Array) => {
      const xs: number[] = [];
      const ys: number[] = [];
      for (let i = 0; i < coords.length; i++) if (coords[i] >= lo && coords[i] <= hi) { xs.push(coords[i]); ys.push(p[i]); }
      return { xs, ys };
    };
    return {
      c: pSpec.c, d: pSpec.d,
      base: cut(baseCoords, baseProf.p),
      sr: cut(srCoords, srProf.p),
      truth: truthProf && truthCoords ? cut(truthCoords, truthProf.p) : null,
    };
  }, [result, pair.id, layout]);
  if (!prof) return null;
  const allY = [...prof.base.ys, ...prof.sr.ys, ...(prof.truth?.ys ?? [])];
  const yMax = Math.max(0.3, ...allY) * 1.05;
  const xMax = prof.c + Math.max(0.7, prof.d * 2);
  const xMin = prof.c - Math.max(0.7, prof.d * 2);
  const XW = W - PAD.l - PAD.r;
  const IH = 120 - PAD.t - PAD.b;
  const path = (xs: number[], ys: number[]) => xs.map((x, i) => {
    const px = PAD.l + ((x - xMin) / (xMax - xMin)) * XW;
    const py = PAD.t + IH - Math.min(1, ys[i] / yMax) * IH;
    return `${i === 0 ? 'M' : 'L'}${px.toFixed(1)},${py.toFixed(1)}`;
  }).join(' ');
  const peakXs = [prof.c - prof.d / 2, prof.c + prof.d / 2];
  return (
    <svg viewBox={`0 0 ${W} 120`} className="ps-chart">
      {[0, 0.5, 1].map(t => {
        const y = PAD.t + IH - t * IH;
        return <line key={t} x1={PAD.l} y1={y} x2={W - PAD.r} y2={y} stroke="#2a352e" />;
      })}
      {peakXs.map((x, i) => {
        const px = PAD.l + ((x - xMin) / (xMax - xMin)) * XW;
        return <line key={i} x1={px} y1={PAD.t} x2={px} y2={PAD.t + IH} stroke="#5d7064" strokeDasharray="3 3" />;
      })}
      {prof.truth && <path d={path(prof.truth.xs, prof.truth.ys)} fill="none" stroke="#e8eee9" strokeWidth={1.3} strokeDasharray="4 3" />}
      <path d={path(prof.base.xs, prof.base.ys)} fill="none" stroke="#8fa397" strokeWidth={1.6} />
      <path d={path(prof.sr.xs, prof.sr.ys)} fill="none" stroke="#a7e8c3" strokeWidth={2} />
      <text x={PAD.l + XW / 2} y={116} textAnchor="middle" className="ps-chart-title">
        剖面坐标（LR px）· 虚线为名义线位 ±d/2 = {prof.d.toFixed(2)}
      </text>
    </svg>
  );
}
