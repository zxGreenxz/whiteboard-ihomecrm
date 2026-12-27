// Biên bản tài sản theo hợp đồng, phòng và từng món. Ghi chỉ qua RPC record_asset_handover_v1 / void_asset_handover_v1:
// biên bản đã ghi thì không sửa được, sai thì lập bản mới hoặc huỷ kèm lý do.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useOrganization } from '@/contexts/OrganizationContext';
import { supabase } from '@/integrations/supabase/client';
import {
  assetLinesPayload, latestCheckOut, parseAssetLines, suggestedAssetLines,
  type AssetHandoverRecord, type AssetHandoverType, type AssetLine,
} from '@/lib/assetHandover';
import { FinancialWorkflowError } from '@/lib/financialWorkflowError';
import { recordWriteMessage, repeatableWrite } from '@/lib/recordWriteOutcome';

const COLUMNS = 'id,contract_id,room_id,type,handover_date,created_at,room_name,building_name,customer_name,actor_name,notes,items,photos,voided_at,void_reason,exit_case_id';
/** Lịch sử dài hơn mức này thì màn nói rõ chỉ hiện phần gần nhất. */
export const HANDOVER_HISTORY_LIMIT = 100;

type HandoverRow = Omit<AssetHandoverRecord, 'type' | 'lines' | 'photos'> & { type: string; items: unknown; photos: unknown };

export const readHandover = ({ items, photos, ...row }: HandoverRow): AssetHandoverRecord => ({
  ...row,
  type: row.type === 'CHECK_OUT' || row.type === 'AGREED' ? row.type : 'CHECK_IN',
  lines: parseAssetLines(items),
  photos: Array.isArray(photos) ? photos.filter((url): url is string => typeof url === 'string' && !!url) : [],
});

function readHandovers(data: unknown, error: unknown): AssetHandoverRecord[] {
  if (error) throw error;
  if (!Array.isArray(data)) throw new Error('Chưa xác nhận được danh sách biên bản tài sản. Tải lại để kiểm tra.');
  return (data as HandoverRow[]).map(readHandover);
}

const latest = (org: string) => supabase.from('asset_handovers').select(COLUMNS).eq('organization_id', org)
  .order('handover_date', { ascending: false }).order('created_at', { ascending: false }).limit(HANDOVER_HISTORY_LIMIT);

/** `fresh`: luôn tải lại khi mở, không dùng bản dưới 60 giây trong bộ nhớ đệm. Dành cho hộp lập biên bản, vì lưu rồi không sửa được. */
interface ReadOptions { fresh?: boolean }
const freshness = ({ fresh }: ReadOptions) => (fresh ? { staleTime: 0 } : {});

export function useContractAssetHandovers(contractId: string | null | undefined, enabled = true, options: ReadOptions = {}) {
  const { selectedOrganizationId: org } = useOrganization();
  return useQuery({
    queryKey: ['asset-handovers', org, 'contract', contractId], enabled: !!org && !!contractId && enabled, meta: { feedback: 'inline' }, ...freshness(options),
    queryFn: async () => { const { data, error } = await latest(org!).eq('contract_id', contractId!); return readHandovers(data, error); },
  });
}

export function useRoomAssetHandovers(roomId: string | null | undefined, enabled = true) {
  const { selectedOrganizationId: org } = useOrganization();
  return useQuery({
    queryKey: ['asset-handovers', org, 'room', roomId], enabled: !!org && !!roomId && enabled, meta: { feedback: 'inline' },
    queryFn: async () => { const { data, error } = await latest(org!).eq('room_id', roomId!); return readHandovers(data, error); },
  });
}

/** Biên bản có nhắc tới một món. */
export function useAssetHandoverHistory(assetId: string | null | undefined, enabled = true) {
  const { selectedOrganizationId: org } = useOrganization();
  return useQuery({
    queryKey: ['asset-handovers', org, 'asset', assetId], enabled: !!org && !!assetId && enabled, meta: { feedback: 'inline' },
    queryFn: async () => {
      const { data, error } = await latest(org!).contains('items', { items: [{ asset_id: assetId }] });
      return readHandovers(data, error);
    },
  });
}

/** Biên bản mới nhất của cả công ty, cho tab «Lịch sử bàn giao» ở trang Tài sản. */
export function useRecentAssetHandovers(buildingId: string | null, enabled = true) {
  const { selectedOrganizationId: org } = useOrganization();
  return useQuery({
    queryKey: ['asset-handovers', org, 'recent', buildingId], enabled: !!org && enabled, meta: { feedback: 'inline' },
    queryFn: async () => {
      const query = latest(org!);
      const { data, error } = await (buildingId ? query.eq('building_id', buildingId) : query);
      return readHandovers(data, error);
    },
  });
}

/** Danh sách gợi ý khi khách sắp nhận phòng: đồ trong kho của phòng, phủ kết quả lần trả phòng gần nhất. */
export function useSuggestedAssetLines(roomId: string | null | undefined, enabled = true, options: ReadOptions = {}) {
  const { selectedOrganizationId: org } = useOrganization();
  return useQuery({
    queryKey: ['assets', org, 'suggested-lines', roomId], enabled: !!org && !!roomId && enabled, meta: { feedback: 'inline' }, ...freshness(options),
    queryFn: async () => {
      const [assets, handovers] = await Promise.all([
        supabase.from('assets').select('id,name,quantity,condition,updated_at').eq('organization_id', org!).eq('room_id', roomId!).is('deleted_at', null)
          .order('created_at', { ascending: true }).order('id', { ascending: true }),
        latest(org!).eq('room_id', roomId!).eq('type', 'CHECK_OUT').is('voided_at', null),
      ]);
      if (assets.error) throw assets.error;
      return suggestedAssetLines(assets.data ?? [], latestCheckOut(readHandovers(handovers.data, handovers.error), roomId));
    },
  });
}

/** Máy chủ viết sẵn câu tiếng Việt cho người bấm ở ba mã này; các mã khác (kể cả thiếu quyền) để bộ dịch chung lo. */
function refuse(error: { code?: string; message?: string }): never {
  if (error.message && ['22023', '55000', '23505'].includes(error.code ?? '')) throw new FinancialWorkflowError(error.message, 'failure', []);
  throw error;
}

export interface RecordAssetHandoverInput {
  contractId: string; roomId: string; type: AssetHandoverType; date: string; lines: readonly AssetLine[]; photos?: readonly string[]; notes?: string;
  /** Giữ nguyên giữa các lần bấm lại của cùng một biên bản, để máy chủ không ghi hai lần. */
  requestId: string;
}

/** Lập biên bản. Không tự báo lỗi: nơi gọi hiện lỗi tại chỗ và cho bấm lại với đúng `requestId`. */
export function useRecordAssetHandover() {
  const client = useQueryClient();
  const { selectedOrganizationId: org } = useOrganization();
  return useMutation({
    meta: { handlesFeedback: true },
    mutationFn: (input: RecordAssetHandoverInput): Promise<AssetHandoverRecord> => repeatableWrite('lập biên bản tài sản', async () => {
      if (!org) throw new Error('Cần chọn công ty');
      const { data, error } = await supabase.rpc('record_asset_handover_v1', {
        p_organization_id: org, p_contract_id: input.contractId, p_room_id: input.roomId, p_type: input.type, p_handover_date: input.date,
        p_items: assetLinesPayload(input.lines, input.type), p_photos: [...(input.photos ?? [])], p_notes: input.notes?.trim() ?? '', p_request_id: input.requestId,
      });
      if (error) refuse(error);
      return readHandover(data as unknown as HandoverRow);
    }),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ['asset-handovers'] });
      void client.invalidateQueries({ queryKey: ['assets'] });
      void client.invalidateQueries({ queryKey: ['room-detail-assets'] });
    },
  });
}

export function useVoidAssetHandover() {
  const client = useQueryClient();
  const { selectedOrganizationId: org } = useOrganization();
  return useMutation({
    meta: { handlesFeedback: true },
    mutationFn: ({ id, reason }: { id: string; reason: string }) => repeatableWrite('huỷ biên bản tài sản', async () => {
      if (!org) throw new Error('Cần chọn công ty');
      const { error } = await supabase.rpc('void_asset_handover_v1', { p_organization_id: org, p_handover_id: id, p_reason: reason.trim() });
      if (error) refuse(error);
    }),
    onSuccess: () => { toast.success('Đã huỷ biên bản tài sản'); },
    onError: (error: unknown) => { toast.error(recordWriteMessage(error, 'huỷ biên bản tài sản')); },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ['asset-handovers'] });
      // Danh sách gợi ý của phòng phủ kết quả lần trả gần nhất còn hiệu lực, nên huỷ biên bản trả cũng làm nó đổi.
      void client.invalidateQueries({ queryKey: ['assets'] });
    },
  });
}
