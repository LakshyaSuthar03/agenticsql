import type { CellValue } from '../api/types';

const MONEY_NAME = /(revenue|amount|price|sales|spend|value|aov|total)/i;

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const integer = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const decimal = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const isMoneyColumn = (name: string) => MONEY_NAME.test(name);

export function formatNumber(value: number, column = ''): string {
  if (isMoneyColumn(column)) return decimal.format(value);
  return Number.isInteger(value) ? integer.format(value) : decimal.format(value);
}

export function formatAxisNumber(value: number): string {
  return Math.abs(value) >= 10_000 ? compact.format(value) : integer.format(value);
}

export function formatCell(value: CellValue, column: string): string {
  if (value === null) return '—';
  if (typeof value === 'number') return formatNumber(value, column);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') {
    // ISO timestamps at midnight UTC are dates in practice.
    const midnight = /^(\d{4}-\d{2}-\d{2})T00:00:00(\.0+)?(\+00:00|Z)$/.exec(value);
    if (midnight) return midnight[1] as string;
    return value;
  }
  return JSON.stringify(value);
}

export const isNumericColumn = (rows: CellValue[][], index: number) =>
  rows.some((r) => typeof r[index] === 'number') &&
  rows.every((r) => r[index] === null || typeof r[index] === 'number');

export function formatDuration(ms: number | null): string {
  if (ms === null) return '—';
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

export function timeAgo(iso: string, now = Date.now()): string {
  const seconds = Math.round((now - new Date(iso).getTime()) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return new Date(iso).toLocaleDateString();
}

export const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
