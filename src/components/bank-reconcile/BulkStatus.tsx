import { useCallback, useState, type ReactNode } from 'react';
import { messages } from '@/lib/bank-reconcile/messages';

import { BulkReport } from '@/lib/bank-reconcile/transfer';

export function BulkStatus({ compact, children }: { compact: boolean; children: ReactNode }) {
  const [rows, setRows] = useState<Record<string, string>>({});
  const report = useCallback((key: string, state?: string) => setRows(old => {
    if (old[key] === state) return old;
    const next = { ...old };
    if (state) next[key] = state;
    else delete next[key];
    return next;
  }), []);
  const counts = Object.values(rows).reduce<Record<string, number>>((out, state) => {
    out[state] = (out[state] ?? 0) + 1;
    return out;
  }, {});
  return <BulkReport.Provider value={compact ? report : null}>
    {compact && !!Object.keys(counts).length && <div data-bank-status role="status"
      className="flex flex-wrap gap-x-4 rounded-lg bg-muted px-3 py-2 text-sm">
      {Object.entries(counts).map(([state, count]) => <span key={state}>{count} dòng · {messages[state]}</span>)}
    </div>}
    {children}
  </BulkReport.Provider>;
}
