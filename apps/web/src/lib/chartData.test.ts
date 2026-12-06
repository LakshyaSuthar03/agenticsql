import { describe, expect, it } from 'vitest';
import { buildChartData, MAX_SERIES } from './chartData';
import { formatCell, formatDuration } from './format';

describe('buildChartData', () => {
  it('maps a simple x/y result', () => {
    const data = buildChartData(
      ['category', 'revenue'],
      [
        ['Books', 10],
        ['Toys', 5.5],
      ],
      { type: 'bar', xAxis: 'category', yAxis: 'revenue', seriesKey: null },
    );
    expect(data?.points).toEqual([
      { x: 'Books', s0: 10 },
      { x: 'Toys', s0: 5.5 },
    ]);
    expect(data?.series).toHaveLength(1);
  });

  it('pivots long-format results by series key', () => {
    const data = buildChartData(
      ['month', 'category', 'revenue'],
      [
        ['2026-01', 'Books', 1],
        ['2026-01', 'Toys', 9],
        ['2026-02', 'Books', 2],
      ],
      { type: 'line', xAxis: 'month', yAxis: 'revenue', seriesKey: 'category' },
    );
    // Toys has the larger total so takes slot 1.
    expect(data?.series.map((s) => s.label)).toEqual(['Toys', 'Books']);
    expect(data?.points).toEqual([
      { x: '2026-01', s0: 9, s1: 1 },
      { x: '2026-02', s1: 2 },
    ]);
  });

  it('caps series at the palette size', () => {
    const rows = Array.from({ length: 12 }, (_, i) => ['2026-01', `c${i}`, i + 1]);
    const data = buildChartData(['month', 'c', 'v'], rows, {
      type: 'line',
      xAxis: 'month',
      yAxis: 'v',
      seriesKey: 'c',
    });
    expect(data?.series).toHaveLength(MAX_SERIES);
    expect(data?.hiddenSeries).toBe(4);
    expect(data?.series[0]?.label).toBe('c11');
  });

  it('returns null when axes are missing', () => {
    expect(buildChartData(['a'], [[1]], { type: 'table', xAxis: null, yAxis: null, seriesKey: null })).toBeNull();
    expect(buildChartData(['a'], [[1]], { type: 'bar', xAxis: 'zz', yAxis: 'a', seriesKey: null })).toBeNull();
  });
});

describe('format', () => {
  it('formats cells', () => {
    expect(formatCell(null, 'x')).toBe('—');
    expect(formatCell(1234.5, 'revenue')).toBe('1,234.50');
    expect(formatCell(42, 'order_count')).toBe('42');
    expect(formatCell('2026-01-01T00:00:00+00:00', 'day')).toBe('2026-01-01');
    expect(formatDuration(1500)).toBe('1.5 s');
  });
});
