import type { QueryResult } from '../api/types';
import { AlertIcon, CheckIcon } from './Icons';
import { Spinner } from './Spinner';

const styles: Record<QueryResult['status'], string> = {
  running: 'bg-blue-50 text-blue-700 ring-blue-200',
  completed: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  failed: 'bg-red-50 text-red-700 ring-red-200',
};

const labels: Record<QueryResult['status'], string> = {
  running: 'Running',
  completed: 'Completed',
  failed: 'Failed',
};

/** Status is always icon + label, never color alone. */
export function StatusBadge({ status }: { status: QueryResult['status'] }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${styles[status]}`}>
      {status === 'running' && <Spinner className="h-3 w-3" />}
      {status === 'completed' && <CheckIcon width={12} height={12} strokeWidth={2.5} />}
      {status === 'failed' && <AlertIcon width={12} height={12} strokeWidth={2.5} />}
      {labels[status]}
    </span>
  );
}
