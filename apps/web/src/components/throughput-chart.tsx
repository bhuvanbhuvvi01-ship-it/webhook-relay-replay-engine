'use client';

import { useState } from 'react';
import type { Stats } from '@/lib/api';

const SERIES = [
  { key: 'received', label: 'Received', color: 'var(--accent)' },
  { key: 'succeeded', label: 'Delivered', color: 'var(--ok)' },
  { key: 'dead', label: 'Dead-lettered', color: 'var(--err)' },
] as const;

/** Grouped hourly bar chart in plain SVG (no chart library). */
export function ThroughputChart({ series }: { series: Stats['series'] }) {
  const [hover, setHover] = useState<number | null>(null);
  const width = 1000;
  const height = 260;
  const pad = { top: 12, right: 8, bottom: 24, left: 32 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const max = Math.max(1, ...series.flatMap((s) => [s.received, s.succeeded, s.dead]));
  const niceMax = Math.ceil(max / 5) * 5 || 5;
  const slot = innerW / Math.max(1, series.length);
  const barW = Math.max(2, (slot - 4) / SERIES.length);
  const y = (v: number) => pad.top + innerH - (v / niceMax) * innerH;
  const ticks = [0, niceMax / 2, niceMax];
  const label = (iso: string) => iso.slice(11, 16);
  const h = hover !== null ? series[hover] : undefined;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-4 text-xs text-muted">
        {SERIES.map((s) => (
          <span key={s.key} className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-sm" style={{ background: s.color }} />
            {s.label}
            {h && <span className="font-medium tabular-nums text-fg">{h[s.key]}</span>}
          </span>
        ))}
        {h && <span className="ml-auto tabular-nums">{label(h.hour)} UTC</span>}
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} className="h-auto w-full" role="img" aria-label="Hourly webhook throughput">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.left} x2={width - pad.right} y1={y(t)} y2={y(t)} stroke="var(--border)" strokeDasharray="3 3" />
            <text x={pad.left - 6} y={y(t) + 3} textAnchor="end" fontSize="10" fill="var(--muted)">
              {t}
            </text>
          </g>
        ))}
        {series.map((s, i) => {
          const x0 = pad.left + i * slot + 2;
          return (
            <g key={s.hour} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={pad.left + i * slot} y={pad.top} width={slot} height={innerH} fill={hover === i ? 'var(--surface-2)' : 'transparent'} />
              {SERIES.map((ser, j) => {
                const v = s[ser.key];
                return v > 0 ? (
                  <rect key={ser.key} x={x0 + j * barW} y={y(v)} width={barW - 1} height={pad.top + innerH - y(v)} rx={1.5} fill={ser.color} />
                ) : null;
              })}
              {i % 4 === 0 && (
                <text x={pad.left + i * slot + slot / 2} y={height - 6} textAnchor="middle" fontSize="10" fill="var(--muted)">
                  {label(s.hour)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
