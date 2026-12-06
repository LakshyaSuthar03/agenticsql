import { useState } from 'react';
import type { QueryResult } from '../api/types';
import { formatDuration, plural } from '../lib/format';
import { AlertIcon, ChevronIcon, SparkIcon } from './Icons';
import { ResultChart } from './ResultChart';
import { ResultTable } from './ResultTable';
import { SqlViewer } from './SqlViewer';
import { StatusBadge } from './StatusBadge';

const ERROR_HINTS: Record<string, string> = {
  QUESTION_NOT_ANSWERABLE: 'Try rephrasing using the data available: orders, products, categories, customers and payments.',
  QUERY_TIMEOUT: 'Try narrowing the question, for example to a shorter time range.',
  LLM_NOT_CONFIGURED: 'Set OPENAI_API_KEY for the AI service and restart it.',
  AI_SERVICE_UNAVAILABLE: 'The AI service may be starting up. Try again in a moment.',
};

export function ResultCard({ result }: { result: QueryResult }) {
  const chartable = result.chart !== null && result.chart.type !== 'table' && result.rows.length > 0;
  const [view, setView] = useState<'chart' | 'table'>(chartable ? 'chart' : 'table');
  const [sqlOpen, setSqlOpen] = useState(result.status === 'failed');

  return (
    <article className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="space-y-4 p-5">
        {result.status === 'failed' && result.error && (
          <div className="flex gap-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm" role="alert">
            <AlertIcon className="mt-0.5 shrink-0 text-red-600" />
            <div>
              <p className="font-medium text-red-800">{result.error.message}</p>
              <p className="mt-0.5 text-red-700">
                <span className="font-mono text-xs">{result.error.code}</span>
                {ERROR_HINTS[result.error.code] && <> · {ERROR_HINTS[result.error.code]}</>}
              </p>
            </div>
          </div>
        )}

        {result.explanation && (
          <div className="flex gap-3 text-[15px] leading-relaxed text-slate-700">
            <SparkIcon className="mt-1 shrink-0 text-blue-600" />
            <p>{result.explanation}</p>
          </div>
        )}

        {result.status === 'completed' && (
          <div>
            <div className="mb-3 flex items-center gap-1 border-b border-slate-200" role="tablist">
              {chartable && <Tab active={view === 'chart'} onClick={() => setView('chart')}>Chart</Tab>}
              <Tab active={view === 'table'} onClick={() => setView('table')}>
                Table <span className="text-slate-400">({result.rowCount ?? 0})</span>
              </Tab>
            </div>
            {view === 'chart' && chartable && result.chart ? (
              <ResultChart columns={result.columns} rows={result.rows} spec={result.chart} />
            ) : (
              <ResultTable columns={result.columns} rows={result.rows} />
            )}
            {result.truncated && (
              <p className="mt-2 text-xs text-amber-700">
                Results were limited to the first {result.rowCount} rows.
              </p>
            )}
          </div>
        )}

        {result.generatedSql && (
          <div>
            <button
              type="button"
              onClick={() => setSqlOpen((o) => !o)}
              className="inline-flex items-center gap-1 text-sm font-medium text-slate-600 hover:text-slate-900"
              aria-expanded={sqlOpen}
            >
              <ChevronIcon width={16} height={16} className={`transition-transform ${sqlOpen ? 'rotate-90' : ''}`} />
              Generated SQL
            </button>
            {sqlOpen && <div className="mt-2"><SqlViewer sql={result.generatedSql} /></div>}
          </div>
        )}
      </div>

      <footer className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-slate-100 bg-slate-50 px-5 py-2 text-xs text-slate-500">
        <StatusBadge status={result.status} />
        {result.rowCount !== null && <span>{plural(result.rowCount, 'row')}</span>}
        <span title="Database execution time">DB {formatDuration(result.executionTimeMs)}</span>
        <span title="End-to-end time including LLM calls">Total {formatDuration(result.totalTimeMs)}</span>
        {result.tokenUsage && result.tokenUsage.totalTokens > 0 && <span>{plural(result.tokenUsage.totalTokens, 'token')}</span>}
        {result.model && <span className="ml-auto font-mono">{result.model} · prompt {result.promptVersion}</span>}
      </footer>
    </article>
  );
}

function Tab({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`-mb-px border-b-2 px-3 py-1.5 text-sm font-medium ${active ? 'border-blue-600 text-blue-700' : 'border-transparent text-slate-500 hover:text-slate-800'}`}
    >
      {children}
    </button>
  );
}
