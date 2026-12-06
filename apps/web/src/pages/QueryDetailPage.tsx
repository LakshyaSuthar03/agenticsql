import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError } from '../api/client';
import type { QueryResult } from '../api/types';
import { ResultCard } from '../components/ResultCard';
import { Spinner } from '../components/Spinner';

export function QueryDetailPage() {
  const { id = '' } = useParams();
  const [result, setResult] = useState<QueryResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setResult(null);
    setError(null);
    api
      .getQuery(id)
      .then(setResult)
      .catch((e: unknown) => setError(e instanceof ApiError ? e.message : 'Could not load query'));
  }, [id]);

  return (
    <div className="mx-auto max-w-4xl space-y-4 px-6 py-8">
      <Link to="/history" className="text-sm font-medium text-blue-600 hover:underline">← Back to history</Link>
      {error && <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">{error}</p>}
      {!result && !error && <Spinner className="h-5 w-5 text-slate-400" />}
      {result && (
        <>
          <div>
            <h1 className="text-xl font-semibold tracking-tight">{result.question}</h1>
            <p className="mt-1 text-xs text-slate-500">
              Asked {new Date(result.createdAt).toLocaleString()} · {result.databaseId}
            </p>
          </div>
          <ResultCard result={result} />
        </>
      )}
    </div>
  );
}
