import type { SchemaContext } from '../api/types';

const REASONS: Record<SchemaContext['tables'][number]['reason'], { label: string; title: string }> = {
  semantic: { label: 'match', title: 'Retrieved by semantic similarity to the question' },
  definition: { label: 'definition', title: 'Required by a retrieved business definition' },
  reference: { label: 'referenced', title: 'Referenced by a matching foreign-key column (holds the labels)' },
  relationship: { label: 'join path', title: 'Added to join the other tables (foreign-key path)' },
};

/** Shows what the SQL generator was given: retrieved tables, join bridges, definitions. */
export function SchemaContextPanel({ context }: { context: SchemaContext }) {
  return (
    <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm">
      <div>
        <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-slate-500">Tables</p>
        <ul className="flex flex-wrap gap-2">
          {context.tables.map((t) => (
            <li
              key={t.name}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 font-mono text-xs ${
                t.reason === 'relationship' ? 'border-dashed border-slate-300 text-slate-600' : 'border-slate-300 bg-white text-slate-800'
              }`}
              title={REASONS[t.reason].title}
            >
              {t.name}
              <span className="font-sans text-[11px] text-slate-500">
                {t.reason === 'semantic' ? `match ${t.score?.toFixed(2) ?? '—'}` : REASONS[t.reason].label}
              </span>
            </li>
          ))}
        </ul>
      </div>
      {context.glossaryTerms.length > 0 && (
        <div>
          <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-slate-500">Business definitions</p>
          <ul className="flex flex-wrap gap-2">
            {context.glossaryTerms.map((g) => (
              <li key={g} className="rounded-md bg-blue-50 px-2 py-1 text-xs text-blue-800 ring-1 ring-inset ring-blue-200">{g}</li>
            ))}
          </ul>
        </div>
      )}
      {context.relationships.length > 0 && (
        <div>
          <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-slate-500">Join paths</p>
          <ul className="space-y-0.5 font-mono text-xs text-slate-700">
            {context.relationships.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-xs text-slate-500">Schema index version {context.schemaVersion}</p>
    </div>
  );
}
