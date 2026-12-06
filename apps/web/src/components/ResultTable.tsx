import type { CellValue } from '../api/types';
import { formatCell, isNumericColumn } from '../lib/format';

export function ResultTable({ columns, rows }: { columns: string[]; rows: CellValue[][] }) {
  if (rows.length === 0) {
    return <p className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">The query returned no rows.</p>;
  }
  const numeric = columns.map((_, i) => isNumericColumn(rows, i));
  return (
    <div className="max-h-96 overflow-auto rounded-lg border border-slate-200">
      <table className="min-w-full text-sm">
        <thead className="sticky top-0 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
          <tr>
            {columns.map((c, i) => (
              <th key={`${c}-${i}`} scope="col" className={`whitespace-nowrap border-b border-slate-200 px-3 py-2 font-medium ${numeric[i] ? 'text-right' : 'text-left'}`}>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 bg-white">
          {rows.map((row, r) => (
            <tr key={r} className="hover:bg-slate-50">
              {row.map((cell, i) => (
                <td key={i} className={`whitespace-nowrap px-3 py-1.5 ${numeric[i] ? 'text-right tabular-nums' : 'text-slate-700'}`}>
                  {formatCell(cell, columns[i] ?? '')}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
