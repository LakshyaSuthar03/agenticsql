import type { CellValue, ChartSpec } from '../api/types';
import { formatCell } from './format';

/** Categorical slots in fixed order. A 9th series is never a generated hue. */
export const SERIES_COLORS = Array.from({ length: 8 }, (_, i) => `var(--series-${i + 1})`);
export const MAX_SERIES = SERIES_COLORS.length;

export interface Series {
  key: string; // safe Recharts dataKey (s0, s1...) - raw labels may contain dots
  label: string;
  color: string;
}

export interface ChartData {
  points: Record<string, string | number | null>[];
  series: Series[];
  /** Series dropped because they exceeded MAX_SERIES (still visible in the table). */
  hiddenSeries: number;
  xLabel: string;
  yLabel: string;
}

const toNumber = (v: CellValue): number | null => (typeof v === 'number' ? v : null);

/**
 * Turn a result set into chart points. Long-format results (x, series, y) are
 * pivoted to one column per series; series beyond MAX_SERIES are dropped by
 * total magnitude, not folded, because the measure may not be additive.
 */
export function buildChartData(columns: string[], rows: CellValue[][], spec: ChartSpec): ChartData | null {
  if (!spec.xAxis || !spec.yAxis) return null;
  const xi = columns.indexOf(spec.xAxis);
  const yi = columns.indexOf(spec.yAxis);
  if (xi < 0 || yi < 0) return null;
  const base = { xLabel: spec.xAxis, yLabel: spec.yAxis };

  const si = spec.seriesKey ? columns.indexOf(spec.seriesKey) : -1;
  if (si < 0) {
    return {
      ...base,
      points: rows.map((r) => ({ x: formatCell(r[xi] ?? null, spec.xAxis ?? ''), s0: toNumber(r[yi] ?? null) })),
      series: [{ key: 's0', label: spec.yAxis, color: SERIES_COLORS[0] as string }],
      hiddenSeries: 0,
    };
  }

  const totals = new Map<string, number>();
  for (const r of rows) {
    const name = formatCell(r[si] ?? null, '');
    totals.set(name, (totals.get(name) ?? 0) + Math.abs(toNumber(r[yi] ?? null) ?? 0));
  }
  const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name);
  const kept = ranked.slice(0, MAX_SERIES);
  const keyOf = new Map(kept.map((name, i) => [name, `s${i}`]));

  const byX = new Map<string, Record<string, string | number | null>>();
  for (const r of rows) {
    const x = formatCell(r[xi] ?? null, spec.xAxis);
    const key = keyOf.get(formatCell(r[si] ?? null, ''));
    if (!key) continue;
    const point = byX.get(x) ?? { x };
    point[key] = toNumber(r[yi] ?? null);
    byX.set(x, point);
  }

  return {
    ...base,
    points: [...byX.values()],
    series: kept.map((label, i) => ({ key: `s${i}`, label, color: SERIES_COLORS[i] as string })),
    hiddenSeries: ranked.length - kept.length,
  };
}
