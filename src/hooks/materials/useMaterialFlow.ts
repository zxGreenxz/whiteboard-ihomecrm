// Khung hợp đồng — phiên B viết phần thân. Hook React Query của luồng kho vật tư.
import type { QueryClient, UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import type {
  FlowDecideInput, FlowDecideResult, JobAnswerInput, JobAnswerResult, MaterialFlowInbox, MaterialFlowSettings,
  MaterialMatchData, ReceiveVoucherInput, ReceiveVoucherResult, UnreceiveVoucherResult,
} from '@/types/materialFlow';

export const materialFlowKeys = {
  all: ['material-flow'] as const,
  inbox: (organizationId: string | null) => ['material-flow', 'inbox', organizationId] as const,
  counts: (organizationId: string | null) => ['material-flow', 'counts', organizationId] as const,
  match: (organizationId: string | null) => ['material-flow', 'match', organizationId] as const,
  vouchers: (organizationId: string | null, ids: readonly string[]) => ['material-flow', 'vouchers', organizationId, [...ids].sort().join(',')] as const,
  jobs: (organizationId: string | null, ids: readonly string[]) => ['material-flow', 'jobs', organizationId, [...ids].sort().join(',')] as const,
};

/** Làm mới mọi màn đọc kho sau khi ghi: luồng này, danh mục, phiếu nhập, phiếu xuất. */
export function refreshMaterialFlow(_queryClient: QueryClient): void {
  throw new Error('CHUA_VIET');
}

/** Danh sách «Cần ghi» của công ty đang chọn. */
export function useMaterialFlowInbox(_options?: { enabled?: boolean }): UseQueryResult<MaterialFlowInbox, Error> {
  throw new Error('CHUA_VIET');
}
/** Chỉ số đếm và cài đặt, giữ 5 phút, không tải lại khi quay về tab. */
export function useMaterialFlowCounts(_options?: { enabled?: boolean }): UseQueryResult<MaterialFlowInbox, Error> {
  throw new Error('CHUA_VIET');
}
export function useMaterialMatchData(_options?: { enabled?: boolean }): UseQueryResult<MaterialMatchData, Error> {
  throw new Error('CHUA_VIET');
}
/** Đọc đích danh vài phiếu chi (mở từ phiếu vừa lập, chi tiết phiếu, tab Phiếu nhập). */
export function useMaterialFlowVouchers(_voucherIds: readonly string[], _options?: { enabled?: boolean }): UseQueryResult<MaterialFlowInbox, Error> {
  throw new Error('CHUA_VIET');
}
/** Đọc đích danh một việc, kèm phiếu chi chưa nhập của cùng phòng. */
export function useMaterialFlowJob(_jobId: string | null, _options?: { enabled?: boolean }): UseQueryResult<MaterialFlowInbox, Error> {
  throw new Error('CHUA_VIET');
}

/** Các hook ghi KHÔNG tự hiện thông báo; màn gọi tự báo. Lỗi ném ra có `message` là câu tiếng Việt đọc được. */
export function useReceiveVoucher(): UseMutationResult<ReceiveVoucherResult, Error, ReceiveVoucherInput> {
  throw new Error('CHUA_VIET');
}
export function useUnreceiveVoucher(): UseMutationResult<UnreceiveVoucherResult, Error, { voucherId: string; purchaseId: string }> {
  throw new Error('CHUA_VIET');
}
export function useAnswerJobMaterials(): UseMutationResult<JobAnswerResult, Error, JobAnswerInput> {
  throw new Error('CHUA_VIET');
}
export function useDecideMaterialFlow(): UseMutationResult<FlowDecideResult, Error, FlowDecideInput> {
  throw new Error('CHUA_VIET');
}
export function useSaveMaterialFlowSettings(): UseMutationResult<MaterialFlowSettings, Error, Omit<MaterialFlowSettings, 'is_default'>> {
  throw new Error('CHUA_VIET');
}

/** Quyền kho vật tư của người đang đăng nhập trong công ty đang chọn. */
export function useMaterialFlowAccess(): { ready: boolean; canView: boolean; canCreate: boolean; canEdit: boolean; canDelete: boolean } {
  throw new Error('CHUA_VIET');
}
