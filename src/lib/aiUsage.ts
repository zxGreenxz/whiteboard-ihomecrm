import { z } from 'zod';
import { supabase } from '@/integrations/supabase/client';

const limit = 1000;
const columns = 'feature,provider,status,prompt_tokens,completion_tokens,total_tokens,created_at,latency_ms';
const amount = z.number().int().nonnegative();
const logs = z.array(z.object({
  feature: z.string(), provider: z.string(), status: z.string(),
  prompt_tokens: amount, completion_tokens: amount, total_tokens: z.number().int().nullable(),
  created_at: z.string().datetime({ offset: true }), latency_ms: amount.nullable(),
}));
type Log = z.infer<typeof logs>[number];

function counters() {
  return { calls: 0, errors: 0, pending: 0, missing: 0, tokens: 0,
    last: null as Pick<Log, 'created_at' | 'latency_ms'> | null };
}
export type UsageCounts = ReturnType<typeof counters>;
type Group = UsageCounts & Pick<Log, 'feature' | 'provider'> & { local: boolean };

function add(counts: UsageCounts, log: Log, local = false) {
  counts.calls++;
  if (log.status === 'ok' || log.status === 'success') {
    // Truy vấn đã xếp mới nhất trước. Không giữ dòng gốc trong kết quả.
    if (!counts.last) counts.last = { created_at: log.created_at, latency_ms: log.latency_ms };
  } else if (['error', 'upstream_error', 'expired', 'finalize_error'].includes(log.status)) counts.errors++;
  else counts.pending++;
  const tokens = log.total_tokens != null && log.total_tokens > 0 ? log.total_tokens : log.prompt_tokens + log.completion_tokens;
  if (tokens > 0) counts.tokens += tokens;
  else if (!local) counts.missing++;
}

export async function readAiUsage(organizationId: string, signal: AbortSignal) {
  if (!organizationId) throw Error('Missing organization');
  const until = new Date();
  const from = new Date(until.getTime() - 24 * 60 * 60 * 1000);
  const { data, error, status, count } = await supabase.from('ai_usage_logs')
    .select(columns, { count: 'exact' }).eq('organization_id', organizationId)
    .gte('created_at', from.toISOString()).lte('created_at', until.toISOString())
    .order('created_at', { ascending: false }).limit(limit).abortSignal(signal);
  if (status === 401 || status === 403 || error?.code === '42501') return { denied: true } as const;
  if (error) throw error;
  const rows = logs.parse(data);
  if (!rows.length && count != null && count > 0) throw Error('Incomplete response');
  const totals = counters();
  const groups = new Map<string, Group>();
  for (const row of rows) {
    const key = JSON.stringify([row.feature, row.provider]);
    let group = groups.get(key);
    if (!group) {
      const local = row.provider === 'local' && row.feature === 'work_ai_day';
      group = { ...counters(), feature: row.feature, provider: row.provider, local };
      groups.set(key, group);
    }
    add(group, row, group.local);
    if (!group.local) add(totals, row);
  }
  const limited = count == null ? rows.length === limit : count > rows.length;
  return { denied: false, until, limited, lines: rows.length, totals, groups: [...groups.values()] } as const;
}
