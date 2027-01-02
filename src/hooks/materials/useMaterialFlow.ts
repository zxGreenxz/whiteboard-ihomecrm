// Hook React Query của luồng kho vật tư.
import type { QueryClient, UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import type {
  FlowDecideInput, FlowDecideResult, JobAnswerInput, JobAnswerResult, MaterialFlowInbox, MaterialFlowSettings,
  MaterialMatchData, ReceiveVoucherInput, ReceiveVoucherResult, UnreceiveVoucherResult,
} from '@/types/materialFlow';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useOrganization } from '@/contexts/OrganizationContext';
import { can, useMyPermissions } from '@/hooks/useMyPermissions';
import {
  answerJobMaterials, decideMaterialFlow, fetchMaterialFlowInbox, fetchMaterialMatchData,
  receiveVoucher, saveMaterialFlowSettings, unreceiveVoucher,
} from '@/lib/materials/flowApi';

export const materialFlowKeys = {
  all: ['material-flow'] as const,
  inbox: (organizationId: string | null) => ['material-flow', 'inbox', organizationId] as const,
  counts: (organizationId: string | null) => ['material-flow', 'counts', organizationId] as const,
  match: (organizationId: string | null) => ['material-flow', 'match', organizationId] as const,
  vouchers: (organizationId: string | null, ids: readonly string[]) => [
    'material-flow', 'vouchers', organizationId, [...ids].sort().join(','),
  ] as const,
  jobs: (organizationId: string | null, ids: readonly string[]) => ['material-flow', 'jobs', organizationId, [...ids].sort().join(',')] as const,
};

export function refreshMaterialFlow(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: materialFlowKeys.all });
  void queryClient.invalidateQueries({ queryKey: ['materials'] });
  void queryClient.invalidateQueries({ queryKey: ['material-purchases'] });
  void queryClient.invalidateQueries({ queryKey: ['material-usages'] });
}

type ReadOptions = { enabled?: boolean; staleTime?: number; refetchOnWindowFocus?: boolean };
function useMaterialRead<T>(
  key: readonly unknown[], fetcher: () => Promise<T>, options: ReadOptions = {},
): UseQueryResult<T, Error> {
  const { selectedOrganizationId } = useOrganization();
  return useQuery({
    queryKey: key,
    meta: { errorDisplay: 'inline' },
    networkMode: 'always',
    enabled: options.enabled !== false && !!selectedOrganizationId,
    staleTime: options.staleTime,
    refetchOnWindowFocus: options.refetchOnWindowFocus,
    queryFn: fetcher,
  });
}

/** Tải lại mọi màn hình kho; dùng khi vừa ghi nhiều phiếu bằng `refresh: false`. */
export function useRefreshMaterialFlow(): () => void {
  const queryClient = useQueryClient();
  return () => refreshMaterialFlow(queryClient);
}

function useMaterialWrite<T, V>(mutationFn: (value: V) => Promise<T>, refresh = true): UseMutationResult<T, Error, V> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    meta: { handlesFeedback: true },
    networkMode: 'always',
    onSettled: () => {
      if (refresh) refreshMaterialFlow(queryClient);
    },
  });
}

export function useMaterialFlowInbox(options: { enabled?: boolean } = {}): UseQueryResult<MaterialFlowInbox, Error> {
  const { selectedOrganizationId } = useOrganization();
  return useMaterialRead(materialFlowKeys.inbox(selectedOrganizationId), () => selectedOrganizationId
    ? fetchMaterialFlowInbox(selectedOrganizationId) : Promise.reject(new Error('Chưa chọn công ty.')), options);
}

export function useMaterialFlowCounts(options: { enabled?: boolean } = {}): UseQueryResult<MaterialFlowInbox, Error> {
  const { selectedOrganizationId } = useOrganization();
  return useMaterialRead(materialFlowKeys.counts(selectedOrganizationId), () => selectedOrganizationId
    ? fetchMaterialFlowInbox(selectedOrganizationId, { limit: 0 }) : Promise.reject(new Error('Chưa chọn công ty.')),
  { ...options, staleTime: 5 * 60_000, refetchOnWindowFocus: false });
}

export function useMaterialMatchData(options: { enabled?: boolean } = {}): UseQueryResult<MaterialMatchData, Error> {
  const { selectedOrganizationId } = useOrganization();
  return useMaterialRead(materialFlowKeys.match(selectedOrganizationId), () => selectedOrganizationId
    ? fetchMaterialMatchData(selectedOrganizationId) : Promise.reject(new Error('Chưa chọn công ty.')),
  { ...options, staleTime: 60_000 });
}

export function useMaterialFlowVouchers(
  voucherIds: readonly string[], options: { enabled?: boolean } = {},
): UseQueryResult<MaterialFlowInbox, Error> {
  const { selectedOrganizationId } = useOrganization();
  const ids = [...voucherIds];
  return useMaterialRead(materialFlowKeys.vouchers(selectedOrganizationId, ids), () => selectedOrganizationId
    ? fetchMaterialFlowInbox(selectedOrganizationId, { voucherIds: ids }) : Promise.reject(new Error('Chưa chọn công ty.')),
  { ...options, enabled: options.enabled !== false && ids.length > 0 });
}

export function useMaterialFlowJob(jobId: string | null, options: { enabled?: boolean } = {}): UseQueryResult<MaterialFlowInbox, Error> {
  const { selectedOrganizationId } = useOrganization();
  return useMaterialRead(materialFlowKeys.jobs(selectedOrganizationId, jobId ? [jobId] : []), () => selectedOrganizationId && jobId
    ? fetchMaterialFlowInbox(selectedOrganizationId, { jobIds: [jobId] }) : Promise.reject(new Error('Chưa chọn công ty hoặc việc.')),
  { ...options, enabled: options.enabled !== false && !!jobId });
}

/** `refresh: false`: không tải lại sau từng phiếu, nơi gọi tự gọi `useRefreshMaterialFlow` khi xong cả lô. */
export function useReceiveVoucher(options: { refresh?: boolean } = {}): UseMutationResult<ReceiveVoucherResult, Error, ReceiveVoucherInput> {
  return useMaterialWrite(receiveVoucher, options.refresh);
}
export function useUnreceiveVoucher(): UseMutationResult<UnreceiveVoucherResult, Error, { voucherId: string; purchaseId: string }> {
  return useMaterialWrite(input => unreceiveVoucher(input.voucherId, input.purchaseId));
}
export function useAnswerJobMaterials(): UseMutationResult<JobAnswerResult, Error, JobAnswerInput> {
  return useMaterialWrite(answerJobMaterials);
}
export function useDecideMaterialFlow(): UseMutationResult<FlowDecideResult, Error, FlowDecideInput> {
  return useMaterialWrite(decideMaterialFlow);
}
export function useSaveMaterialFlowSettings(): UseMutationResult<MaterialFlowSettings, Error, Omit<MaterialFlowSettings, 'is_default'>> {
  return useMaterialWrite(saveMaterialFlowSettings);
}

export function useMaterialFlowAccess(): { ready: boolean; canView: boolean; canCreate: boolean; canEdit: boolean; canDelete: boolean } {
  const { selectedOrganizationId, isLoading: organizationLoading } = useOrganization();
  const permissions = useMyPermissions();
  const ready = !!selectedOrganizationId && !organizationLoading && permissions.data !== undefined;
  return {
    ready,
    canView: can(permissions.data, 'materials', 'view'),
    canCreate: can(permissions.data, 'materials', 'create'),
    canEdit: can(permissions.data, 'materials', 'edit'),
    canDelete: can(permissions.data, 'materials', 'delete'),
  };
}
