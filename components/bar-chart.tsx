'use client';

// Bars per day, stacked by series, with a hover tooltip per day and a table view. Server
// pages hand it plain numbers; colours are CSS tokens.
import { useState } from 'react';

export interface Series {
    key: string;
    label: string;
    color: string;
}

export interface BarDay {
    day: string;
    label: string;
    values: Record<string, number>;
}

const W = 640;
const H = 200;
const PAD = { top: 8, right: 8, bottom: 22, left: 40 };
const GAP = 2; // surface gap between stacked segments and between bars

function nice_max(v: number): number {
    if (v <= 0) return 1;
    const p = 10 ** Math.floor(Math.log10(v));
    const n = v / p;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

const FORMATS = {
    count: (v: number) => String(Math.round(v)),
    money: (v: number) => `$${v < 10 && v !== 0 ? v.toFixed(2) : Math.round(v)}`
};

export function BarChart({
    days,
    series,
    unit = 'count',
    title
}: {
    days: BarDay[];
    series: Series[];
    unit?: keyof typeof FORMATS;
    title: string;
}) {
    const [hover, setHover] = useState<number | null>(null);
    const format = FORMATS[unit];
    const totals = days.map(d => series.reduce((s, x) => s + (d.values[x.key] || 0), 0));
    const max = nice_max(Math.max(0, ...totals));
    const plot_w = W - PAD.left - PAD.right;
    const plot_h = H - PAD.top - PAD.bottom;
    const slot = plot_w / Math.max(days.length, 1);
    const bar_w = Math.max(2, Math.min(28, slot - GAP));
    const y = (v: number) => PAD.top + plot_h - (v / max) * plot_h;
    const ticks = [0, max / 2, max];
    const label_every = Math.ceil(days.length / 8);

    return (
        <div className="chart" onMouseLeave={() => setHover(null)}>
            {series.length > 1 && (
                <div className="legend">
                    {series.map(s => (
                        <span key={s.key}>
                            <span className="swatch" style={{ background: s.color }} />
                            {s.label}
                        </span>
                    ))}
                </div>
            )}
            <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title}>
                {ticks.map(t => (
                    <g key={t}>
                        <line
                            className={t === 0 ? 'baseline' : 'gridline'}
                            x1={PAD.left}
                            x2={W - PAD.right}
                            y1={y(t)}
                            y2={y(t)}
                        />
                        <text className="tick" x={PAD.left - 6} y={y(t) + 4} textAnchor="end">
                            {format(t)}
                        </text>
                    </g>
                ))}
                {days.map((d, i) => {
                    const x = PAD.left + i * slot + (slot - bar_w) / 2;
                    let base = 0;
                    const present = series.filter(s => (d.values[s.key] || 0) > 0);
                    return (
                        <g key={d.day}>
                            {present.map((s, j) => {
                                const v = d.values[s.key] || 0;
                                const top = y(base + v);
                                const bottom = y(base);
                                base += v;
                                const last = j === present.length - 1;
                                // Keep a surface gap between segments; round only the data end
                                const h = Math.max(1, bottom - top - (j > 0 ? GAP : 0));
                                const r = last ? Math.min(4, bar_w / 2, h) : 0;
                                return (
                                    <path
                                        key={s.key}
                                        d={rounded_top(x, top, bar_w, h, r)}
                                        fill={s.color}
                                    />
                                );
                            })}
                            {i % label_every === 0 && (
                                <text
                                    className="tick"
                                    x={x + bar_w / 2}
                                    y={H - 6}
                                    textAnchor="middle"
                                >
                                    {d.label}
                                </text>
                            )}
                            <rect
                                className={`hit${hover === i ? ' on' : ''}`}
                                x={PAD.left + i * slot}
                                y={PAD.top}
                                width={slot}
                                height={plot_h}
                                onMouseEnter={() => setHover(i)}
                                onFocus={() => setHover(i)}
                                onBlur={() => setHover(null)}
                                tabIndex={0}
                                aria-label={`${d.label}: ${format(totals[i])}`}
                            />
                        </g>
                    );
                })}
            </svg>
            {hover !== null && (
                <div
                    className="tooltip"
                    style={{
                        left: `${Math.min(((PAD.left + (hover + 0.5) * slot) / W) * 100, 70)}%`,
                        top: 24
                    }}
                >
                    <div className="tooltip-title">{days[hover].label}</div>
                    {series.length > 1 &&
                        series
                            .filter(s => (days[hover].values[s.key] || 0) > 0)
                            .map(s => (
                                <div className="tooltip-row" key={s.key}>
                                    <span>
                                        <span className="swatch" style={{ background: s.color }} />
                                        {s.label}
                                    </span>
                                    <span className="num">{format(days[hover].values[s.key])}</span>
                                </div>
                            ))}
                    <div className="tooltip-row">
                        <span>Total</span>
                        <span className="num">{format(totals[hover])}</span>
                    </div>
                </div>
            )}
            <details className="data-table">
                <summary>Show as a table</summary>
                <div className="table-wrap">
                    <table>
                        <thead>
                            <tr>
                                <th>Day</th>
                                {series.map(s => (
                                    <th key={s.key} className="r">
                                        {s.label}
                                    </th>
                                ))}
                                {series.length > 1 && <th className="r">Total</th>}
                            </tr>
                        </thead>
                        <tbody>
                            {days.map((d, i) => (
                                <tr key={d.day}>
                                    <td>{d.label}</td>
                                    {series.map(s => (
                                        <td key={s.key} className="r num">
                                            {format(d.values[s.key] || 0)}
                                        </td>
                                    ))}
                                    {series.length > 1 && (
                                        <td className="r num">{format(totals[i])}</td>
                                    )}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </details>
        </div>
    );
}

/** A bar with only its top corners rounded (the data end). */
function rounded_top(x: number, y: number, w: number, h: number, r: number): string {
    if (r <= 0) return `M${x},${y}h${w}v${h}h${-w}Z`;
    return (
        `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}` +
        `H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`
    );
}
