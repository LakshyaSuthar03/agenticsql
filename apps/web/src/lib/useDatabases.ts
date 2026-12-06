import { useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { AnalyticsDatabase } from '../api/types';

/** The tenant's databases plus the current selection (first one by default). */
export function useDatabases() {
  const [databases, setDatabases] = useState<AnalyticsDatabase[]>([]);
  const [databaseId, setDatabaseId] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .databases()
      .then(({ items }) => {
        setDatabases(items);
        setDatabaseId((current) => current || items[0]?.id || '');
      })
      .catch((e: unknown) => setError(e instanceof ApiError ? e.message : 'Could not load databases'));
  }, []);

  return { databases, databaseId, setDatabaseId, error };
}
