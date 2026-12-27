import {notifyActionError} from '@/lib/actionFeedback';
import {readRecord} from '@/lib/accountProfitReadModels';
// =============================================================================
// useUiPreferences — tuỳ chọn hiển thị UI theo từng user, LƯU TRÊN SERVER.
// Lưu ở cột profiles.ui_preferences (jsonb) → GIỮ qua F5 và đồng bộ đa thiết bị.
// Mỗi key là một tuỳ chọn nhỏ (vd 'pd_hideStatCards'). Ghi merge từng key để
// không đè các key khác. Cập nhật lạc quan (optimistic) cho phản hồi tức thì.
// =============================================================================
import { useQuery, useMutation, useMutationState, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type { Json } from '@/integrations/supabase/types';
import { getSessionUserId } from '@/lib/authSession';
import { openingProfile } from '@/lib/openingReads';

export type UiPreferences = Record<string, unknown>;

const QK = ['ui-preferences'] as const;
const MUTATION_KEY = ['set-ui-preference'] as const;
const optimisticOwners = new WeakMap<QueryClient, Map<string, symbol>>();

function getOptimisticOwners(queryClient: QueryClient): Map<string, symbol> {
  const current = optimisticOwners.get(queryClient);
  if (current) return current;
  const created = new Map<string, symbol>();
  optimisticOwners.set(queryClient, created);
  return created;
}

const readUiPreferences = (userId: string): Promise<{ ui_preferences?: unknown } | null> =>
  openingProfile.share(userId, 'ui-preferences', async () => {
    const { data, error } = await supabase.from('profiles').select('*').eq('id', userId).single();
    if (error) throw error;
    return data;
  });

/** Đọc toàn bộ tuỳ chọn UI của user hiện tại (rỗng nếu chưa đăng nhập). */
export const useUiPreferences = (opts?: { enabled?: boolean }) =>
  useQuery({
    queryKey: QK,
    enabled: opts?.enabled ?? true,
    queryFn: async (): Promise<UiPreferences> => {
      const userId = await getSessionUserId();
      if (!userId) return {};
      const data = await readUiPreferences(userId);
      if(!data||!readRecord(data.ui_preferences))throw new TypeError('Chưa đọc được tùy chọn giao diện.');
      return data.ui_preferences;
    },
    staleTime: 5 * 60 * 1000,
  });

/** Lấy 1 tuỳ chọn boolean kèm mặc định. */
export const useUiPrefBool = (key: string, fallback = false): boolean => {
  const { data } = useUiPreferences();
  const v = data?.[key];
  return typeof v === 'boolean' ? v : fallback;
};

/**
 * Các lệnh ghi MỘT key còn dang dở, mỗi phần tử là «đang nằm chờ mạng hay không».
 * Đọc từ kho mutation chung nên thấy cả lệnh phát từ một màn đã rời đi rồi quay
 * lại; `isPending` của useSetUiPreference chỉ biết lệnh của đúng lần mount đó.
 */
export const usePendingUiPreferenceSaves = (key: string): boolean[] =>
  useMutationState({
    filters: {
      mutationKey: MUTATION_KEY,
      status: 'pending',
      predicate: (mutation) => {
        const variables: unknown = mutation.state.variables;
        return readRecord(variables) && variables.key === key;
      },
    },
    select: (mutation) => mutation.state.isPaused,
  });

/** Ghi atomic 1 key qua RPC để hai thiết bị không ghi đè các preference khác. */
export const useSetUiPreference = (options: {inlineError?:boolean} = {}) => {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: MUTATION_KEY,
    meta: {handlesFeedback:true},
    mutationFn: async ({ key, value }: { key: string; value: unknown }) => {
      openingProfile.forget();
      const { data, error } = await supabase.rpc('set_my_ui_preference', {
        p_key: key,
        p_value: value as Json,
      });
      if (error) throw error;
      const canonical=(value:unknown)=>JSON.stringify(value,(_key,item:unknown)=>readRecord(item)?Object.fromEntries(Object.entries(item).sort(([a],[b])=>a.localeCompare(b))):item);
      if(!readRecord(data)||!Object.prototype.hasOwnProperty.call(data,key)||canonical(data[key])!==canonical(value))throw new TypeError('Chưa xác nhận được tùy chọn giao diện đã lưu.');
      return data;
    },
    onMutate: async ({ key, value }) => {
      await qc.cancelQueries({ queryKey: QK });
      const previous = qc.getQueryData<UiPreferences>(QK);
      const hadPrevious = Object.prototype.hasOwnProperty.call(previous ?? {}, key);
      const optimisticOwner = Symbol(key);
      getOptimisticOwners(qc).set(key, optimisticOwner);
      let optimisticPreferences: UiPreferences | undefined;
      qc.setQueryData<UiPreferences>(QK, (current) => {
        optimisticPreferences = { ...(current ?? {}), [key]: value };
        return optimisticPreferences;
      });
      return {
        key,
        previousValue: previous?.[key],
        hadPrevious,
        optimisticValue: value,
        optimisticOwner,
        optimisticPreferences,
      };
    },
    onError: (error, _variables, context) => {
      if(!options.inlineError)notifyActionError(error,'Chưa lưu được tùy chọn giao diện');
      if (!context) return;
      const owners = getOptimisticOwners(qc);
      if (owners.get(context.key) !== context.optimisticOwner) return;
      qc.setQueryData<UiPreferences>(QK, (current) => {
        if (!current) return current;
        const stillOwnsKey = current === context.optimisticPreferences
          || Object.is(current[context.key], context.optimisticValue);
        if (!stillOwnsKey) return current;

        const next = { ...current };
        if (context.hadPrevious) next[context.key] = context.previousValue;
        else delete next[context.key];
        return next;
      });
      owners.delete(context.key);
    },
    onSuccess: (preferences, { key }, context) => {
      qc.setQueryData<UiPreferences>(QK, (current) => ({
        ...preferences,
        ...(current ?? {}),
      }));
      const owners = getOptimisticOwners(qc);
      if (context && owners.get(key) === context.optimisticOwner) owners.delete(key);
    },
    onSettled: () => {
      if (qc.isMutating({ mutationKey: MUTATION_KEY }) === 1) {
        return qc.invalidateQueries({ queryKey: QK });
      }
    },
  });
};
