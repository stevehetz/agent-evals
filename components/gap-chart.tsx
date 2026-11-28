'use client';

// One gap's median and p90 over time: two lines on one duration axis, a crosshair and tooltip
// per day or week, and a table view. The page shows one per gap as small multiples, with one
// legend above them. Empty days or weeks break the lines.
import { useState } from 'react';
import { short_duration } from '@/lib/format';

export interface GapPoint {
    start: string;
    label: string;
    items: number;
    median: number | null;
    p90: number | null;
}

const W = 320;
const H = 150;
const PAD = { top: 10, right: 10, bottom: 22, left: 40 };

const MIN = 60_000;
const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440, 2880, 7200, 14400].map(
    m => m * MIN
);

/** The smallest round duration at or above `ms`, for the axis top. */
function nice_duration(ms: number): number {
    if (ms <= 0) return MIN;
    return (
        STEPS.find(s => s >= ms) ??
        Math.ceil(ms / STEPS[STEPS.length - 1]) * STEPS[STEPS.length - 1]
    );
}

export const MEDIAN_COLOR = 'var(--series-1)';
export const P90_COLOR = 'var(--series-2)';

export function GapChart({ title, points }: { title: string; points: GapPoint[] }) {
    const [hover, setHover] = useState<number | null>(null);
    const max = nice_duration(Math.max(0, ...points.map(p => p.p90 ?? p.median ?? 0)));
    const plot_w = W - PAD.left - PAD.right;
    const plot_h = H - PAD.top - PAD.bottom;
    const step = points.length > 1 ? plot_w / (points.length - 1) : 0;
    const x = (i: number) => PAD.left + (points.length > 1 ? i * step : plot_w / 2);
    const y = (v: number) => PAD.top + plot_h - (v / max) * plot_h;
    const label_every = Math.ceil(points.length / 5);
    const slot = points.length > 1 ? step : plot_w;

    /** A line through the points that have a value, broken at the ones that don't. */
    function path(key: 'median' | 'p90'): string {
        let d = '';
        let open = false;
        points.forEach((p, i) => {
            const v = p[key];
            if (v === null) {
                open = false;
                return;
            }
            d += `${open ? 'L' : 'M'}${x(i)},${y(v)}`;
            open = true;
        });
        return d;
    }

    return (
        <div className="chart" onMouseLeave={() => setHover(null)}>
            <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title}>
                {[0, max / 2, max].map(t => (
                    <g key={t}>
                        <line
                            className={t === 0 ? 'baseline' : 'gridline'}
                            x1={PAD.left}
                            x2={W - PAD.right}
                            y1={y(t)}
                            y2={y(t)}
                        />
                        <text className="tick" x={PAD.left - 6} y={y(t) + 4} textAnchor="end">
                            {short_duration(t)}
                        </text>
                    </g>
                ))}
                {points.map(
                    (p, i) =>
                        i % label_every === 0 && (
                            <text
                                key={p.start}
                                className="tick"
                                x={x(i)}
                                y={H - 6}
                                textAnchor="middle"
                            >
                                {p.label}
                            </text>
                        )
                )}
                {hover !== null && (
                    <line
                        className="crosshair"
                        x1={x(hover)}
                        x2={x(hover)}
                        y1={PAD.top}
                        y2={PAD.top + plot_h}
                    />
                )}
                {(['p90', 'median'] as const).map(key => (
                    <g key={key}>
                        <path
                            className="series-line"
                            d={path(key)}
                            stroke={key === 'median' ? MEDIAN_COLOR : P90_COLOR}
                        />
                        {points.map((p, i) =>
                            p[key] === null ? null : (
                                <circle
                                    key={p.start}
                                    className="series-dot"
                                    cx={x(i)}
                                    cy={y(p[key] as number)}
                                    r={hover === i ? 4.5 : 3}
                                    fill={key === 'median' ? MEDIAN_COLOR : P90_COLOR}
                                />
                            )
                        )}
                    </g>
                ))}
                {points.map((p, i) => (
                    <rect
                        key={p.start}
                        className="hit-col"
                        x={x(i) - slot / 2}
                        y={PAD.top}
                        width={slot}
                        height={plot_h}
                        onMouseEnter={() => setHover(i)}
                        onFocus={() => setHover(i)}
                        onBlur={() => setHover(null)}
                        tabIndex={0}
                        aria-label={`${p.label}: median ${short_duration(p.median)}, p90 ${short_duration(p.p90)}, ${p.items} items`}
                    />
                ))}
            </svg>
            {hover !== null && (
                <div
                    className="tooltip"
                    style={{
                        left: `${Math.min(Math.max((x(hover) / W) * 100 - 20, 0), 50)}%`,
                        top: 8
                    }}
                >
                    <div className="tooltip-title">{points[hover].label}</div>
                    <div className="tooltip-row">
                        <span>
                            <span className="swatch" style={{ background: MEDIAN_COLOR }} />
                            Median
                        </span>
                        <span className="num">{short_duration(points[hover].median)}</span>
                    </div>
                    <div className="tooltip-row">
                        <span>
                            <span className="swatch" style={{ background: P90_COLOR }} />
                            p90
                        </span>
                        <span className="num">{short_duration(points[hover].p90)}</span>
                    </div>
                    <div className="tooltip-row">
                        <span>Items</span>
                        <span className="num">{points[hover].items}</span>
                    </div>
                </div>
            )}
            <details className="data-table">
                <summary>Show as a table</summary>
                <div className="table-wrap">
                    <table>
                        <thead>
                            <tr>
                                <th>From</th>
                                <th className="r">Items</th>
                                <th className="r">Median</th>
                                <th className="r">p90</th>
                            </tr>
                        </thead>
                        <tbody>
                            {points.map(p => (
                                <tr key={p.start}>
                                    <td>{p.label}</td>
                                    <td className="r num">{p.items}</td>
                                    <td className="r num">{short_duration(p.median)}</td>
                                    <td className="r num">{short_duration(p.p90)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </details>
        </div>
    );
}
