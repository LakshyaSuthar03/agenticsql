import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { SchemaColumn, SchemaInfo, SchemaSyncResult } from '../api/types';
import { DatabaseSelect } from '../components/DatabaseSelect';
import { AlertIcon, CheckIcon, RefreshIcon } from '../components/Icons';
import { Spinner } from '../components/Spinner';
import { formatDuration, plural } from '../lib/format';
import { useDatabases } from '../lib/useDatabases';

export function SchemaPage() {
  const { databases, databaseId, setDatabaseId, error: dbError } = useDatabases();
  const [schema, setSchema] = useState<SchemaInfo | null>(null);
  const [notIndexed, setNotIndexed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastSync, setLastSync] = useState<SchemaSyncResult | null>(null);

  const load = useCallback(async (id: string) => {
    setLoading(true);
    setError(null);
    try {
      setSchema(await api.schema(id));
      setNotIndexed(false);
    } catch (e) {
      setSchema(null);
      if (e instanceof ApiError && e.code === 'SCHEMA_NOT_INDEXED') setNotIndexed(true);
      else setError(e instanceof ApiError ? e.message : 'Could not load the schema');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (databaseId) void load(databaseId);
  }, [databaseId, load]);

  const sync = async (force: boolean) => {
    setSyncing(true);
    setError(null);
    try {
      setLastSync(await api.syncSchema(databaseId, force));
      await load(databaseId);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Schema sync failed');
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center justify-between border-b border-slate-200 bg-white px-8 py-3">
        <div>
          <h1 className="text-base font-semibold">Schema index</h1>
          <p className="text-xs text-slate-500">
            Metadata and approved definitions embedded for retrieval. Data rows are never indexed.
          </p>
        </div>
        <DatabaseSelect databases={databases} value={databaseId} onChange={setDatabaseId} />
      </header>

      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-6xl space-y-6 px-6 py-6">
          {(dbError || error) && (
            <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">{dbError ?? error}</p>
          )}

          {lastSync && (
            <p className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800" role="status">
              <CheckIcon className="shrink-0" />
              {lastSync.status === 'unchanged'
                ? `No schema changes detected. Index v${lastSync.version.version} is up to date (checked in ${formatDuration(lastSync.durationMs)}).`
                : `Built index v${lastSync.version.version} with ${plural(lastSync.version.documentCount, 'document')} in ${formatDuration(lastSync.durationMs)}.`}
            </p>
          )}

          <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white p-5">
            {schema ? (
              <dl className="grid grid-cols-2 gap-x-8 gap-y-1 text-sm sm:grid-cols-5">
                <Stat label="Active version" value={`v${schema.active.version}`} />
                <Stat label="Documents" value={schema.active.documentCount.toLocaleString()} />
                <Stat label="Embedding model" value={schema.active.embeddingModel} mono />
                <Stat label="Indexed" value={new Date(schema.active.activatedAt ?? schema.active.createdAt).toLocaleString()} />
                <Stat label="Built by" value={TRIGGER_LABELS[schema.active.syncTrigger] ?? schema.active.syncTrigger} />
              </dl>
            ) : (
              <p className="text-sm text-slate-600">
                {loading ? 'Loading…' : notIndexed ? 'This database has not been indexed yet. The first question builds the index automatically, or build it now.' : '—'}
              </p>
            )}
            <div className="flex gap-2">
              <button
                type="button"
                disabled={syncing || !databaseId}
                onClick={() => void sync(false)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:bg-slate-300"
              >
                {syncing ? <Spinner /> : <RefreshIcon width={16} height={16} />}
                {schema ? 'Sync' : 'Build index'}
              </button>
              {schema && (
                <button
                  type="button"
                  disabled={syncing}
                  onClick={() => void sync(true)}
                  title="Re-embed even if the metadata fingerprint is unchanged"
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  Force re-index
                </button>
              )}
            </div>
          </section>

          {schema && schema.glossaryWarnings.length > 0 && (
            <div className="flex gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" role="alert">
              <AlertIcon className="mt-0.5 shrink-0 text-amber-600" />
              <div>
                <p className="font-medium">The business glossary refers to tables that no longer exist</p>
                <ul className="mt-1 list-disc pl-5">
                  {schema.glossaryWarnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
                <p className="mt-1 text-amber-800">Update the glossary file (e.g. after a rename), then sync.</p>
              </div>
            </div>
          )}

          {schema && (
            <div className="grid gap-6 lg:grid-cols-[1fr_18rem]">
              <div className="space-y-4">
                {schema.tables.map((table) => (
                  <article key={table.name} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
                    <header className="border-b border-slate-100 px-4 py-3">
                      <h2 className="font-mono text-sm font-semibold text-slate-900">{table.name}</h2>
                      {table.description && <p className="mt-0.5 text-sm text-slate-600">{table.description}</p>}
                    </header>
                    <table className="w-full text-sm">
                      <tbody className="divide-y divide-slate-100">
                        {table.columns.map((c) => (
                          <ColumnRow key={c.name} column={c} />
                        ))}
                      </tbody>
                    </table>
                  </article>
                ))}
              </div>

              <aside className="space-y-4">
                <SideCard title="Relationships">
                  <ul className="space-y-1 font-mono text-xs text-slate-700">
                    {schema.relationships.map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ul>
                </SideCard>
                <SideCard title="Business glossary">
                  <ul className="flex flex-wrap gap-1.5">
                    {schema.glossaryTerms.map((g) => (
                      <li key={g} className="rounded-md bg-blue-50 px-2 py-0.5 text-xs text-blue-800 ring-1 ring-inset ring-blue-200">{g}</li>
                    ))}
                  </ul>
                </SideCard>
                <SideCard title="Versions">
                  <ul className="space-y-2 text-xs">
                    {schema.versions.map((v) => (
                      <li key={v.versionId} className="space-y-0.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-slate-800">v{v.version}</span>
                          <span className="font-mono text-slate-400" title={v.fingerprint}>{v.fingerprint.slice(0, 8)}</span>
                          <span className={v.status === 'active' ? 'text-emerald-700' : 'text-slate-500'}>{v.status}</span>
                        </div>
                        <p className="text-slate-500">
                          {TRIGGER_LABELS[v.syncTrigger] ?? v.syncTrigger} · {new Date(v.createdAt).toLocaleString()}
                        </p>
                      </li>
                    ))}
                  </ul>
                </SideCard>
              </aside>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const TRIGGER_LABELS: Record<string, string> = {
  manual: 'manual sync',
  lazy: 'first question',
  ddl_event: 'auto: schema change',
  reconcile: 'auto: startup check',
  model_change: 'embedding model changed',
};

function Stat({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div>
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className={`font-medium text-slate-900 ${mono ? 'font-mono text-xs leading-5' : ''}`}>{value}</dd>
    </div>
  );
}

function SideCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4">
      <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-slate-500">{title}</h3>
      {children}
    </section>
  );
}

function ColumnRow({ column: c }: { column: SchemaColumn }) {
  return (
    <tr className="align-top">
      <td className="w-48 whitespace-nowrap px-4 py-2 font-mono text-xs text-slate-900">
        {c.name}
        {c.isPrimaryKey && <span className="ml-1.5 rounded bg-amber-100 px-1 py-px font-sans text-[10px] font-medium text-amber-800">PK</span>}
      </td>
      <td className="w-36 whitespace-nowrap px-2 py-2 font-mono text-xs text-slate-500">
        {c.dataType}
        {c.nullable && <span className="text-slate-400"> null</span>}
      </td>
      <td className="px-4 py-2 text-xs text-slate-600">
        {c.references && <span className="mr-2 font-mono text-blue-700">→ {c.references}</span>}
        {c.description}
        {c.allowedValues.length > 0 && (
          <span className="mt-1 flex flex-wrap gap-1">
            {c.allowedValues.map((v) => (
              <code key={v} className="rounded bg-slate-100 px-1 text-[11px] text-slate-700">{v}</code>
            ))}
          </span>
        )}
      </td>
    </tr>
  );
}
