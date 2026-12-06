import { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { CellValue, ChartSpec } from '../api/types';
import { buildChartData, type ChartData, type Series } from '../lib/chartData';
import { formatAxisNumber, formatCell, formatNumber } from '../lib/format';

const AXIS_TICK = { fill: 'var(--viz-text-secondary)', fontSize: 12 };
const DIRECT_LABEL_MAX = 4;

interface Props {
  columns: string[];
  rows: CellValue[][];
  spec: ChartSpec;
}

export function ResultChart({ columns, rows, spec }: Props) {
  const [kind, setKind] = useState<'bar' | 'line'>(spec.type === 'line' ? 'line' : 'bar');
  const data = useMemo(() => buildChartData(columns, rows, spec), [columns, rows, spec]);

  if (spec.type === 'metric') {
    // One row of measures: a stat tile per numeric column, not a chart.
    const row = rows[0] ?? [];
    const tiles = columns.map((c, i) => [c, row[i] ?? null] as const).filter(([, v]) => typeof v === 'number');
    return (
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {tiles.map(([label, value]) => (
          <MetricTile key={label} label={label} value={value} />
        ))}
      </div>
    );
  }
  if (!data || data.points.length === 0) return null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Legend series={data.series} single={data.series.length === 1} yLabel={data.yLabel} />
        <div className="inline-flex rounded-md border border-slate-200 bg-white p-0.5 text-xs" role="group" aria-label="Chart type">
          {(['bar', 'line'] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setKind(k)}
              aria-pressed={kind === k}
              className={`rounded px-2.5 py-1 capitalize ${kind === k ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}`}
            >
              {k}
            </button>
          ))}
        </div>
      </div>
      <div className="h-80 w-full" style={{ background: 'var(--viz-surface)' }}>
        <ResponsiveContainer width="100%" height="100%">
          {kind === 'line' ? <LineView data={data} /> : <BarView data={data} />}
        </ResponsiveContainer>
      </div>
      {data.hiddenSeries > 0 && (
        <p className="text-xs text-slate-500">
          Showing the {data.series.length} largest series; {data.hiddenSeries} more are in the table view.
        </p>
      )}
    </div>
  );
}

function MetricTile({ label, value }: { label: string; value: CellValue }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-6">
      <p className="text-sm font-medium text-slate-500">{humanize(label)}</p>
      <p className="mt-1 text-4xl font-semibold tracking-tight tabular-nums text-slate-900">
        {typeof value === 'number' ? formatNumber(value, label) : formatCell(value, label)}
      </p>
    </div>
  );
}

function Legend({ series, single, yLabel }: { series: Series[]; single: boolean; yLabel: string }) {
  // A single series needs no legend box; the caption names the measure.
  if (single) return <p className="text-sm font-medium text-slate-600">{humanize(yLabel)}</p>;
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
      {series.map((s) => (
        <li key={s.key} className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} aria-hidden="true" />
          {s.label}
        </li>
      ))}
    </ul>
  );
}

interface TooltipProps {
  active?: boolean;
  payload?: readonly { dataKey?: unknown; value?: unknown }[];
  label?: unknown;
  data: ChartData;
}

function ChartTooltip({ active, payload, label, data }: TooltipProps) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-lg">
      <p className="mb-1 font-medium text-slate-900">{String(label ?? '')}</p>
      {payload.map((p) => {
        const series = data.series.find((s) => s.key === p.dataKey);
        return (
          <p key={String(p.dataKey)} className="flex items-center gap-2 text-slate-600">
            <span className="h-2 w-2 rounded-sm" style={{ background: series?.color }} aria-hidden="true" />
            <span>{series && data.series.length > 1 ? series.label : humanize(data.yLabel)}</span>
            <span className="ml-auto pl-3 font-medium tabular-nums text-slate-900">
              {typeof p.value === 'number' ? formatNumber(p.value, data.yLabel) : '—'}
            </span>
          </p>
        );
      })}
    </div>
  );
}

const longLabels = (data: ChartData) =>
  data.points.reduce((sum, p) => sum + String(p.x).length, 0) / data.points.length > 10;

function BarView({ data }: { data: ChartData }) {
  // Long category names read better as horizontal bars.
  const horizontal = data.series.length === 1 && longLabels(data);
  const tooltip = <Tooltip cursor={{ fill: '#f1f5f9' }} content={(props) => <ChartTooltip active={props.active} payload={props.payload} label={props.label} data={data} />} />;

  if (horizontal) {
    return (
      <BarChart data={data.points} layout="vertical" margin={{ top: 4, right: 16, bottom: 4, left: 8 }} barCategoryGap={4}>
        <CartesianGrid horizontal={false} stroke="var(--viz-grid)" />
        <XAxis type="number" tick={AXIS_TICK} tickFormatter={formatAxisNumber} axisLine={false} tickLine={false} />
        <YAxis type="category" dataKey="x" tick={AXIS_TICK} width={180} axisLine={false} tickLine={false} interval={0} />
        {tooltip}
        {data.series.map((s) => (
          <Bar key={s.key} dataKey={s.key} fill={s.color} radius={[0, 4, 4, 0]} maxBarSize={28} />
        ))}
      </BarChart>
    );
  }
  return (
    <BarChart data={data.points} margin={{ top: 8, right: 16, bottom: 4, left: 0 }} barGap={2}>
      <CartesianGrid vertical={false} stroke="var(--viz-grid)" />
      <XAxis dataKey="x" tick={AXIS_TICK} axisLine={{ stroke: 'var(--viz-grid)' }} tickLine={false} minTickGap={8} />
      <YAxis tick={AXIS_TICK} tickFormatter={formatAxisNumber} axisLine={false} tickLine={false} width={56} />
      {tooltip}
      {data.series.map((s) => (
        <Bar key={s.key} dataKey={s.key} fill={s.color} radius={[4, 4, 0, 0]} maxBarSize={48} />
      ))}
    </BarChart>
  );
}

function LineView({ data }: { data: ChartData }) {
  const last = data.points.length - 1;
  const directLabels = data.series.length > 1 && data.series.length <= DIRECT_LABEL_MAX;
  return (
    <LineChart data={data.points} margin={{ top: 12, right: directLabels ? 96 : 28, bottom: 4, left: 0 }}>
      <CartesianGrid vertical={false} stroke="var(--viz-grid)" />
      <XAxis dataKey="x" tick={AXIS_TICK} axisLine={{ stroke: 'var(--viz-grid)' }} tickLine={false} minTickGap={16} />
      <YAxis tick={AXIS_TICK} tickFormatter={formatAxisNumber} axisLine={false} tickLine={false} width={56} />
      <Tooltip cursor={{ stroke: '#94a3b8', strokeDasharray: '3 3' }} content={(props) => <ChartTooltip active={props.active} payload={props.payload} label={props.label} data={data} />} />
      {data.series.map((s) => (
        <Line
          key={s.key}
          dataKey={s.key}
          stroke={s.color}
          strokeWidth={2}
          dot={data.points.length <= 24 ? { r: 3, strokeWidth: 2, fill: 'var(--viz-surface)' } : false}
          activeDot={{ r: 5, strokeWidth: 2, stroke: 'var(--viz-surface)' }}
          connectNulls
          isAnimationActive={false}
          label={
            directLabels
              ? ({ x, y, index }: { x?: number | string; y?: number | string; index?: number }) =>
                  index === last ? (
                    <text x={Number(x) + 8} y={Number(y)} dy={4} fontSize={12} fill="var(--viz-text-primary)">
                      {s.label}
                    </text>
                  ) : null
              : false
          }
        />
      ))}
    </LineChart>
  );
}

export function humanize(name: string): string {
  const spaced = name.replace(/_/g, ' ').trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}
