import { useEffect } from 'react';
import { focusManager, onlineManager, useMutation, useQuery, useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query';
import { z } from 'zod';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from './useAuth';
import { FEE_KINDS } from './useFeeConfigMatrix';

const db = supabase as unknown as {
  rpc(fn: string, args: Record<string, unknown>): Promise<{ data: unknown; error: unknown }>;
};

const settingsRoot = 'profit-alert-settings';
const sources = new Set(['buildings', 'fee-config-matrix', 'special-fee-prices', 'spend-engine',
  'income-expense-types', 'my-permissions', 'profit-close-state']);

function affectsSettings(source: QueryKey, [, org, , period, building]: QueryKey) {
  const [name, key, scope] = source;
  if (name === 'my-permissions') return key === org;
  if (name === 'profit-close-state') return key === org && scope === period;
  if (name === 'spend-engine') return scope === org && ['status','commitments','switches'].includes(String(key));
  if (name === 'fee-config-matrix' || name === 'special-fee-prices') {
    return !building || !Array.isArray(key) || key.includes(building);
  }
  return true;
}

// Biểu mẫu, báo cáo và bảng chốt cùng quan sát một cache. Bám tín hiệu do các
// thao tác ghi và hub realtime đã phát, không mở thêm kênh hay đọc payload.
const watchers = new WeakMap<QueryClient, { count: number; stop: () => void }>();
function watchSettings(client: QueryClient) {
  let watcher = watchers.get(client);
  if (!watcher) {
    let pending: QueryKey[] = [];
    const refresh = (changes?: QueryKey[]) => {
      if (!watchers.has(client) || !focusManager.isFocused() || !onlineManager.isOnline()) return;
      void client.refetchQueries({
        queryKey: [settingsRoot], type: 'active',
        predicate: q => !changes || changes.some(key => affectsSettings(key, q.queryKey)),
      }, { cancelRefetch: false });
    };
    const unsubscribe = client.getQueryCache().subscribe(event => {
      if (event.type !== 'updated' || event.action.type !== 'invalidate' ||
          !sources.has(String(event.query.queryKey[0])) || !event.query.isActive()) return;
      pending.push(event.query.queryKey);
      if (pending.length === 1) queueMicrotask(() => {
        const changes = pending;
        pending = [];
        if (changes.length) refresh(changes);
      });
    });
    // Quy tắc riêng của chủ nhà không phát realtime. Một nhịp chung cho tất cả
    // nơi đang dùng, không đọc khi tab ẩn, tự kiểm lại khi quay về.
    const timer = setInterval(() => refresh(), 60_000);
    watcher = { count: 0, stop: () => { pending = []; unsubscribe(); clearInterval(timer); } };
    watchers.set(client, watcher);
  }
  const shared = watcher;
  shared.count++;
  return () => {
    if (--shared.count) return;
    shared.stop();
    watchers.delete(client);
  };
}
const entry = z.object({
  feeCategory: z.string(), applicable: z.boolean().nullable(), suggestedAmount: z.number().positive().nullable(),
  dueDay: z.number().int().min(1).max(31).nullable(),
});
const row = entry.extend({
  buildingId: z.string(), defaultAmount: z.number().nullable(), notApplicable: z.boolean(),
  ruleId: z.string(), version: z.string().min(1), locked: z.boolean(), historyIncomplete: z.boolean(),
  canReadLimits: z.boolean(), ceilingRatioPending: z.boolean(),
  publishedAmount: z.number().nullable().optional(),
  basis: z.enum(['SUGGESTION','PUBLISHED','COMMITMENT','CEILING','UNVERIFIED']), amount: z.number().nullable(),
});
const result = z.object({
  org: z.string(), month: z.string(), canManage: z.boolean(), rows: z.array(row),
  history: z.array(entry.extend({ month: z.string(), at: z.string(), by: z.string().nullable(), reason: z.string() })),
});
export type ProfitReminderSetting = z.infer<typeof row> & {
  ruleVersion: string;
  defaultAmount: number | null;
  dueDay: number | null;
};
export function parseAlertSettings(data: unknown, org: string, month: string, house?: string) {
  const value = result.parse(data);
  if (value.org !== org || value.month !== month) throw new Error('Căn cứ cảnh báo sai công ty hoặc kỳ.');
  const keys = new Set([...FEE_KINDS.map(f => String(f.key)), 'meter', 'invoice']);
  const seen = new Set<string>();
  const buildings = new Set<string>();
  for (const item of value.rows) {
    const id = item.buildingId + ':' + item.feeCategory;
    if ((house && item.buildingId !== house) || !keys.has(item.feeCategory) || seen.has(id) ||
        (!item.canReadLimits && (item.basis === 'COMMITMENT' || item.basis === 'CEILING'))) {
      throw new Error('Căn cứ cảnh báo không hợp lệ.');
    }
    seen.add(id);
    buildings.add(item.buildingId);
  }
  if ((house && !buildings.size) || seen.size !== buildings.size * keys.size) throw new Error('Thiếu căn cứ của tòa.');
  return { ...value, rows: value.rows.map((r): ProfitReminderSetting => ({
    ...r, ruleVersion: r.version, defaultAmount: r.defaultAmount ?? null, dueDay: r.dueDay ?? null,
  })) };
}
export function useProfitReminderSettings(period: string, enabled: boolean, organizationId?: string | null, house?: string) {
  const auth = useAuth();
  const client = useQueryClient();
  const month = period.slice(0, 7) + '-01';
  const active = enabled && !!organizationId && !!auth.data?.id && auth.isSuccess;
  useEffect(() => active ? watchSettings(client) : undefined, [active, client]);
  const q = useQuery({
    queryKey: [settingsRoot, organizationId, auth.data?.id, month, house ?? null],
    meta: { label: 'Lịch nhắc và mức đối chiếu', errorDisplay: 'inline' },
    enabled: active, staleTime: 0, refetchOnMount: true, refetchOnWindowFocus: true, refetchOnReconnect: true,
    queryFn: async () => {
      if (!active || !organizationId) throw new Error('Chưa xác nhận công ty.');
      const { data, error } = await db.rpc('profit_alert_settings_v1', { p_org: organizationId, p_month: month, p_house: house });
      if (error) throw error;
      return parseAlertSettings(data, organizationId, month, house);
    },
  });
  const valid = active && q.isSuccess && !q.isPlaceholderData;
  const isLoading = enabled && (auth.isLoading || (active && q.isLoading));
  const isError = enabled && !isLoading && (!valid || q.fetchStatus === 'paused');
  return {
    data: valid && !isError ? q.data?.rows : undefined, history: valid ? q.data?.history : undefined,
    canManage: valid && q.data?.canManage === true, isError, isLoading,
    isFetching: active && q.isFetching,
    refetch: () => active ? q.refetch({ cancelRefetch: false }) : auth.refetch(),
  };
}
export function useSaveAlertRule(org: string, house: string, month: string) {
  const qc = useQueryClient();
  return useMutation({
    meta: { handlesFeedback: true }, networkMode: 'always',
    mutationFn: async (change: Pick<ProfitReminderSetting,'feeCategory'|'applicable'|'dueDay'|'suggestedAmount'|'ruleId'> & { reason: string }) => {
      const { data, error } = await db.rpc('profit_alert_rule_save_v1', {
        p_org: org, p_house: house, p_month: month.slice(0, 7) + '-01', p_fee: change.feeCategory,
        p_due: change.dueDay, p_amount: change.suggestedAmount, p_active: change.applicable,
        p_reason: change.reason, p_expected: change.ruleId,
      });
      if (error) throw error;
      if (typeof data !== 'string' || !data) throw new Error('Chưa xác nhận phiên bản quy tắc.');
      return data;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: [settingsRoot, org] }),
  });
}
