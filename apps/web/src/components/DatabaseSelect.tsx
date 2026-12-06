import type { AnalyticsDatabase } from '../api/types';
import { DatabaseIcon } from './Icons';

export function DatabaseSelect({
  databases,
  value,
  onChange,
}: {
  databases: AnalyticsDatabase[];
  value: string;
  onChange: (id: string) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-sm text-slate-600">
      <DatabaseIcon className="text-slate-400" />
      <span className="sr-only">Database</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="rounded-md border border-slate-300 bg-white px-2 py-1 text-sm"
        disabled={databases.length === 0}
      >
        {databases.map((d) => (
          <option key={d.id} value={d.id}>{d.displayName}</option>
        ))}
      </select>
    </label>
  );
}
