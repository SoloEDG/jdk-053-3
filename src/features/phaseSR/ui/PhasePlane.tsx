import type { PhaseCaseSpec } from '../lib/types';

/** 错相分布相位平面图：横轴 dx（水平），纵轴 dy（竖直，向下为正），缺失槽位红虚环 */
export function PhasePlane({ spec, size = 232 }: { spec: PhaseCaseSpec; size?: number }) {
  const c = size / 2;
  const scale = size * 0.34; // 1 LR px 对应的 SVG 像素
  const toX = (dx: number) => c + dx * scale;
  const toY = (dy: number) => c + dy * scale; // y 向下
  const ticks = [-2 / 3, -0.5, 0, 0.5, 2 / 3];
  return (
    <svg viewBox={`0 0 ${size} ${size}`} className="ps-phase-plane" role="img"
      aria-label={`${spec.title} 错相分布平面图`}>
      <rect x={1} y={1} width={size - 2} height={size - 2} rx={8} fill="#141917" stroke="#344037" />
      {/* 网格 */}
      {ticks.map(t => (
        <g key={`g${t}`} stroke="#2a352e" strokeWidth={1}>
          <line x1={toX(t)} y1={10} x2={toX(t)} y2={size - 10} />
          <line x1={10} y1={toY(t)} x2={size - 10} y2={toY(t)} />
        </g>
      ))}
      {/* 坐标轴 */}
      <line x1={10} y1={c} x2={size - 12} y2={c} stroke="#5d7064" strokeWidth={1.2} />
      <line x1={c} y1={10} x2={c} y2={size - 12} stroke="#5d7064" strokeWidth={1.2} />
      <text x={size - 14} y={c - 5} textAnchor="end" className="ps-pp-axis">dx → 水平</text>
      <text x={c + 6} y={size - 12} className="ps-pp-axis">dy ↓ 竖直</text>
      {/* 相位点 */}
      {spec.plannedPhases.map((p, i) => {
        const px = toX(p.x);
        const py = toY(p.y);
        if (p.missing) {
          return (
            <g key={`m${i}`}>
              <circle cx={px} cy={py} r={9} fill="none" stroke="#f2ac98" strokeWidth={1.6} strokeDasharray="3 3" />
              <line x1={px - 5} y1={py - 5} x2={px + 5} y2={py + 5} stroke="#f2ac98" strokeWidth={1.6} />
              <line x1={px + 5} y1={py - 5} x2={px - 5} y2={py + 5} stroke="#f2ac98" strokeWidth={1.6} />
              <text x={px + 12} y={py + 3} className="ps-pp-missing">{p.label}</text>
            </g>
          );
        }
        const hold = p.role === 'holdout';
        return (
          <g key={`p${i}`}>
            <circle cx={px} cy={py} r={hold ? 6.5 : 5}
              fill={hold ? '#8fc4ff' : '#a7e8c3'}
              stroke={hold ? '#dcecff' : '#e6fff0'} strokeWidth={1} />
            <text x={px + (p.x >= 0 ? 9 : -9)} y={py - 8}
              textAnchor={p.x >= 0 ? 'start' : 'end'} className={hold ? 'ps-pp-hold' : 'ps-pp-label'}>
              {p.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
