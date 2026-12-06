import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../api/client';
import type { HistoryItem } from '../api/types';
import { ChevronIcon } from '../components/Icons';
import { Spinner } from '../components/Spinner';
import { StatusBadge } from '../components/StatusBadge';
import { plural, timeAgo } from '../lib/format';

export function HistoryPage() {
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = async (after?: string) => {
    setLoading(true);
    try {
      const page = await api.history(after);
      setItems((prev) => (after ? [...prev, ...page.items] : page.items));
      setCursor(page.nextCursor);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load history');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  return (
    <div className="mx-auto max-w-4xl px-6 py-8">
      <h1 className="text-xl font-semibold tracking-tight">Query history</h1>
      <p className="mt-1 text-sm text-slate-500">Your previous questions, newest first.</p>

      {error && <p className="mt-6 rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">{error}</p>}

      {!loading && !error && items.length === 0 && (
        <div className="mt-8 rounded-xl border border-dashed border-slate-300 p-10 text-center text-sm text-slate-500">
          No questions yet. <Link to="/" className="font-medium text-blue-600 hover:underline">Ask your first one</Link>.
        </div>
      )}

      {items.length > 0 && (
        <ul className="mt-6 divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 bg-white">
          {items.map((item) => (
            <li key={item.queryId}>
              <Link to={`/queries/${item.queryId}`} className="flex items-center gap-4 px-5 py-3 hover:bg-slate-50">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-slate-900">{item.question}</p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {timeAgo(item.createdAt)}
                    {item.rowCount !== null && ` · ${plural(item.rowCount, 'row')}`}
                    {item.errorCode && ` · ${item.errorCode}`}
                  </p>
                </div>
                <StatusBadge status={item.status} />
                <ChevronIcon className="text-slate-400" />
              </Link>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-4 flex justify-center">
        {loading ? (
          <Spinner className="h-5 w-5 text-slate-400" />
        ) : (
          cursor && (
            <button type="button" onClick={() => void load(cursor)} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium hover:bg-slate-50">
              Load more
            </button>
          )
        )}
      </div>
    </div>
  );
}
