import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { AnalyticsDatabase, QueryResult } from '../api/types';
import { AlertIcon, DatabaseIcon, SparkIcon } from '../components/Icons';
import { QuestionInput } from '../components/QuestionInput';
import { ResultCard } from '../components/ResultCard';
import { Spinner } from '../components/Spinner';

interface Turn {
  id: number;
  question: string;
  result?: QueryResult;
  error?: string;
}

const EXAMPLES = [
  'What is the total revenue and average order value?',
  'Show monthly revenue for 2026',
  'Top 5 products by revenue',
  'Revenue by category',
  'How many orders are in each status?',
  'Which payment methods are used most often?',
];

export function AnalyticsPage() {
  const [databases, setDatabases] = useState<AnalyticsDatabase[]>([]);
  const [databaseId, setDatabaseId] = useState<string>('');
  const [dbError, setDbError] = useState<string | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const nextId = useRef(1);
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api
      .databases()
      .then(({ items }) => {
        setDatabases(items);
        setDatabaseId((current) => current || items[0]?.id || '');
      })
      .catch((e: unknown) => setDbError(e instanceof ApiError ? e.message : 'Could not load databases'));
  }, []);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [turns]);

  const ask = async (question: string) => {
    if (!databaseId) return;
    const id = nextId.current++;
    setTurns((t) => [...t, { id, question }]);
    setBusy(true);
    try {
      const result = await api.runQuery({ question, databaseId });
      setTurns((t) => t.map((turn) => (turn.id === id ? { ...turn, result } : turn)));
    } catch (e) {
      const message = e instanceof ApiError ? e.message : 'Something went wrong';
      setTurns((t) => t.map((turn) => (turn.id === id ? { ...turn, error: message } : turn)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center justify-between border-b border-slate-200 bg-white px-8 py-3">
        <div>
          <h1 className="text-base font-semibold">Ask your data</h1>
          <p className="text-xs text-slate-500">Questions are translated to read-only SQL and run against the selected database.</p>
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          <DatabaseIcon className="text-slate-400" />
          <span className="sr-only">Database</span>
          <select
            value={databaseId}
            onChange={(e) => setDatabaseId(e.target.value)}
            className="rounded-md border border-slate-300 bg-white px-2 py-1 text-sm"
            disabled={databases.length === 0}
          >
            {databases.map((d) => (
              <option key={d.id} value={d.id}>{d.displayName}</option>
            ))}
          </select>
        </label>
      </header>

      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-4xl space-y-8 px-6 py-8">
          {dbError && <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">{dbError}</p>}
          {turns.length === 0 && <EmptyState onPick={ask} disabled={busy || !databaseId} />}
          {turns.map((turn) => (
            <section key={turn.id} className="space-y-3">
              <div className="flex justify-end">
                <p className="max-w-[80%] rounded-2xl rounded-br-sm bg-blue-600 px-4 py-2 text-[15px] text-white">{turn.question}</p>
              </div>
              {turn.result && <ResultCard result={turn.result} />}
              {turn.error && (
                <div className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700" role="alert">
                  <AlertIcon className="shrink-0" /> {turn.error}
                </div>
              )}
              {!turn.result && !turn.error && (
                <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-500" aria-live="polite">
                  <Spinner className="h-5 w-5 text-blue-600" />
                  Generating SQL, running it and summarizing the results…
                </div>
              )}
            </section>
          ))}
          <div ref={bottom} />
        </div>
      </div>

      <div className="border-t border-slate-200 bg-slate-50/80 px-6 py-4 backdrop-blur">
        <div className="mx-auto max-w-4xl">
          <QuestionInput onSubmit={ask} busy={busy || !databaseId} />
        </div>
      </div>
    </div>
  );
}

function EmptyState({ onPick, disabled }: { onPick: (q: string) => void; disabled: boolean }) {
  return (
    <div className="py-10 text-center">
      <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
        <SparkIcon width={24} height={24} />
      </div>
      <h2 className="text-xl font-semibold tracking-tight">What would you like to know?</h2>
      <p className="mt-1 text-sm text-slate-500">Ask in plain English. You will see the SQL, the results and a chart.</p>
      <div className="mx-auto mt-6 grid max-w-2xl gap-2 sm:grid-cols-2">
        {EXAMPLES.map((q) => (
          <button
            key={q}
            type="button"
            disabled={disabled}
            onClick={() => onPick(q)}
            className="rounded-lg border border-slate-200 bg-white px-4 py-3 text-left text-sm text-slate-700 hover:border-blue-300 hover:bg-blue-50/50 disabled:opacity-50"
          >
            {q}
          </button>
        ))}
      </div>
    </div>
  );
}
