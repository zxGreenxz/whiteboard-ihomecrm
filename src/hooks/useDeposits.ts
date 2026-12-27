import {financialReadNumber,financialReadRows} from '@/lib/financialReadValidation';
import { reservationErrorMessage } from "@/lib/reservationIdentityRpc";
import { readContractRoomDeposits, readReservationReceivedFacts } from "@/lib/reservationDepositReceived";
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { getSessionUser } from "@/lib/authSession";
import { useToast } from '@/hooks/use-toast';
import { useOrganization } from '@/contexts/OrganizationContext';
import { withOrg } from '@/lib/orgPayload';
import { demTrangDau, fetchAllRows } from '@/lib/supabaseFetchAll';
import type { Database } from '@/integrations/supabase/types';
import { invokeReservationSettlementRpc, reservationSettlementListArgs, reservationSettlementListSchema, reservationSettlementSchema, type ReservationSettlementCursor, type ReservationSettlementRpcInvoker } from '@/lib/reservationSettlementRpc';

const settlementRpc = (supabase.rpc as unknown as ReservationSettlementRpcInvoker).bind(supabase);
export const RESERVATION_SETTLED_EMBED = 'settled:reservation_deposit_settlements!reservation_deposit_settlements_source_voucher_id_fkey ( id )';
const RESERVATION_MANAGEMENT_EXCLUSION_EMBED = 'management_exclusion:deposit_management_exclusions!deposit_management_exclusions_voucher_id_fkey ( voucher_id )';

type Deposit = Database['public']['Tables']['deposits']['Row'];
type DepositInsert = Database['public']['Tables']['deposits']['Insert'];

export interface DepositWithRelations extends Deposit {
  tenant?: {
    id: string;
    full_name: string;
    phone: string;
  };
  room?: {
    id: string;
    name: string;
    code: string | null;
    building?: { id: string; name: string } | null;
  };
}

export function useContractRoomDeposits(roomId?: string, startDate?: string) {
  const { selectedOrganizationId } = useOrganization();
  return useQuery({
    queryKey: ['orphan-deposit-vouchers', selectedOrganizationId, roomId, startDate],
    enabled: !!selectedOrganizationId && !!roomId,
    queryFn: async () => {
      if (!roomId || !selectedOrganizationId) throw new Error('Chọn phòng và tổ chức để đọc cọc.');
      const snapshot = await readContractRoomDeposits(selectedOrganizationId, roomId);
      const cutoff = startDate ? new Date(startDate + 'T00:00:00Z') : null;
      if (cutoff) cutoff.setUTCDate(cutoff.getUTCDate() + 7);
      const latest = cutoff && Number.isFinite(cutoff.getTime()) ? cutoff.toISOString().slice(0,10) : null;
      const vouchers = snapshot.vouchers.map(voucher => ({
        ...voucher, outsideWindow: !!latest && voucher.voucher_date > latest,
      }));
      return {hold: snapshot.hold, vouchers};
    },
  });
}

export type ReservationStatus = 'UNAPPROVED' | 'APPROVED' | 'CANCELLED';

export interface ReservationDepositRow {
  id: string;
  code: string | null;
  name: string;
  payer_name: string | null;
  total_amount: number;
  /** Additive facts; absence is unknown, never the voucher face value. */
  received_amount?: number;
  reservation_id?: string | null;
  received_fact_status?: 'VERIFIED' | 'UNKNOWN';
  voucher_date: string;
  approval_status: ReservationStatus;
  /** Phiên bản duyệt — nút Duyệt gửi kèm để phiếu vừa bị sửa không bị duyệt nhầm. */
  approval_version: number;
  building_id: string;
  building_name: string;
  room_id: string | null;
  room_name: string | null;
  /** Trạng thái nghiệp vụ riêng; không dùng approval_status để biểu diễn bỏ cọc. */
  settlement_status: 'UNSETTLED' | 'SETTLED';
  settlement: {
    id: string;
    depositAmount: number;
    retainedAmount: number;
    refundAmount: number;
    refundedAmount: number;
    refundRemaining: number;
    refundState: 'NOT_REQUIRED' | 'PENDING' | 'PAID';
    roomReleased: boolean;
  } | null;
}

/**
 * Cọc giữ chỗ TOÀN HỆ THỐNG — NGUỒN THỐNG NHẤT cho mọi đường tạo cọc giữ chỗ
 * (trang Phòng trống / Thu-chi / nút "Tạo đặt cọc"): phiếu thu CỌC mồ côi =
 * income_expenses type=INCOME, contract_id NULL, item có
 * income_expense_types.is_deposit=TRUE. Trường thống nhất chính là cờ
 * `is_deposit`. KHÁC useContractRoomDeposits ở chỗ: không giới hạn theo phòng
 * và KHÔNG dùng cửa sổ voucher_date+7 (cửa sổ đó chỉ dành cho auto-link HĐ).
 * Lấy cả CANCELLED để hiện "Đã huỷ"; phiếu đã chuyển HĐ (contract_id != NULL)
 * tự rớt khỏi danh sách (đã thành cọc HĐ — xem tab Đủ/Thiếu cọc).
 * Phiếu có loại trừ quản lý chỉ ẩn tại đây; vẫn giữ nguyên dữ liệu và đường gắn HĐ.
 */
export const useReservationDeposits = (buildingIds?: string[]) => {
  const { selectedOrganizationId } = useOrganization();
  return useQuery({
    queryKey: ['reservation-deposits', selectedOrganizationId, buildingIds ?? []],
    enabled: !!selectedOrganizationId,
    queryFn: async (context): Promise<ReservationDepositRow[]> => {
      if (!selectedOrganizationId) throw new Error('Chưa chọn tổ chức để đọc cọc giữ chỗ.');
      const signal = context?.signal;
      // hermes-parity:begin deposit-reservation-vouchers — Hermes chép vùng này (public.deposit_reservation_vouchers_v1)
      // PAGED: phiếu cọc giữ chỗ tích luỹ mãi → phân trang (order voucher_date + id).
      const data = await fetchAllRows<any>(
        async (from, to) => {
          const readPage = (withCount: boolean) => {
            signal?.throwIfAborted();
            let query = supabase
              .from('income_expenses')
              .select(
                `id, code, name, payer_name, total_amount, voucher_date,
                 approval_status, approval_version, building_id, room_id,
                 building:buildings!income_expenses_building_id_fkey ( id, name ),
                 room:rooms!income_expenses_room_id_fkey ( id, name ),
                 ${RESERVATION_SETTLED_EMBED},
                 ${RESERVATION_MANAGEMENT_EXCLUSION_EMBED},
                 income_expense_items!inner ( id, amount, income_expense_types!inner ( is_deposit ) )`,
                withCount ? demTrangDau(from) : undefined,
              )
              .eq('organization_id', selectedOrganizationId)
              .is('contract_id', null)
              .is('deleted_at', null)
              .is('management_exclusion', null)
              .eq('type', 'INCOME')
              .in('approval_status', ['APPROVED', 'UNAPPROVED', 'CANCELLED'])
              .eq('income_expense_items.income_expense_types.is_deposit', true)
              .order('voucher_date', { ascending: false })
              .order('id', { ascending: true });
            if (buildingIds && buildingIds.length > 0) {
              query = query.in('building_id', buildingIds);
            }
            if (signal) query.abortSignal(signal);
            return query.range(from, to);
          };
          let page = await readPage(true);
          signal?.throwIfAborted();
          // Nếu phép đọc kèm tổng quá hạn, chỉ đọc lại trang đầu một lần, cùng bộ lọc.
          // Không có tổng thì fetchAllRows vẫn đi tới trang rỗng, kể cả sau trang ngắn.
          if (from === 0 && page.error?.code === '57014' && /statement timeout/i.test(page.error.message)) {
            console.warn('Đọc phiếu giữ chỗ quá hạn, đang tải từng trang không kèm tổng số dòng.');
            page = await readPage(false);
            signal?.throwIfAborted();
          }
          return page;
        },
        { label: 'deposits.reservation' },
      );
      if (data === null) throw new Error('Lỗi tải cọc giữ chỗ');

      const neededSettlementSources = new Set((data ?? [])
        .filter((voucher: { id: string; settled?: unknown }) => voucher.settled)
        .map((voucher: { id: string }) => voucher.id));
      const settlementBuildings = [...new Set<string>(data
        .filter(voucher => neededSettlementSources.has(voucher.id))
        .map(voucher => voucher.building_id))];
      const settlementBySource = new Map<string, NonNullable<ReservationDepositRow['settlement']>>();
      let settlementCursor: ReservationSettlementCursor | null = null;
      while (neededSettlementSources.size > settlementBySource.size) {
        signal?.throwIfAborted();
        const result: ReturnType<typeof reservationSettlementListSchema.parse> = await invokeReservationSettlementRpc(settlementRpc, 'get_reservation_settlements_v1',
          { ...reservationSettlementListArgs({ cursor: settlementCursor }), p_building_ids: settlementBuildings }, reservationSettlementListSchema);
        for (const row of result.rows) {
          if (neededSettlementSources.has(row.sourceVoucherId)) {
            const settlement = reservationSettlementSchema.parse(row);
            settlementBySource.set(row.sourceVoucherId, {
              id: settlement.id!, depositAmount: settlement.depositAmount!, retainedAmount: settlement.retainedAmount!,
              refundAmount: settlement.refundAmount!, refundedAmount: settlement.refundedAmount!, refundRemaining: settlement.refundRemaining!,
              refundState: settlement.refundState!, roomReleased: settlement.roomReleased!,
            });
          }
        }
        if (!result.nextCursor) break;
        settlementCursor = result.nextCursor;
      }
      // !inner có thể nhân dòng nếu phiếu có >1 item cọc → dedupe theo id.
      const seen = new Set<string>();
      const rows: ReservationDepositRow[] = [];
      for (const v of (data ?? []) as any[]) {
        if (seen.has(v.id)) continue;
        seen.add(v.id);
        if(!['UNAPPROVED','APPROVED','CANCELLED'].includes(v.approval_status)) throw new TypeError('Chưa đọc được trạng thái phiếu cọc.');
        // Số CỌC = Σ item cọc (embed đã lọc is_deposit) — không đếm thừa phần
        // không-cọc nếu phiếu trộn nhập tay.
        const depositSum = financialReadRows(v.income_expense_items).reduce<number>(
          (s: number, it: any) => s + financialReadNumber(it.amount),
          0,
        );
        rows.push({
          id: v.id,
          code: v.code ?? null,
          name: v.name,
          payer_name: v.payer_name ?? null,
          total_amount: depositSum,
          voucher_date: v.voucher_date,
          approval_status: v.approval_status,
          approval_version: Number(v.approval_version ?? 1),
          building_id: v.building?.id ?? v.building_id ?? '',
          building_name: v.building?.name ?? '—',
          room_id: v.room?.id ?? v.room_id ?? null,
          room_name: v.room?.name ?? null,
          settlement_status: v.settled ? 'SETTLED' : 'UNSETTLED',
          settlement: settlementBySource.get(v.id) ?? null,
        });
      }
      // hermes-parity:end deposit-reservation-vouchers
      signal?.throwIfAborted();
      const received = await readReservationReceivedFacts(
        supabase,
        selectedOrganizationId, rows.map(row => row.id),
      );
      return rows.map(row => {
        const fact = received.get(row.id);
        return {
          ...row, reservation_id: fact?.reservation_id ?? null,
          received_amount: fact?.received_amount ?? 0,
          received_fact_status: fact ? 'VERIFIED' as const : 'UNKNOWN' as const,
        };
      });
    },
  });
};

export interface ReservationDepositSummary {
  holdingAmount: number;
  approvedCount: number;
  unapprovedCount: number;
  cancelledCount: number;
}

/** Tổng cọc giữ chỗ — RPC SQL aggregate (miễn nhiễm cap-1000). */
export const useReservationDepositSummary = (buildingIds?: string[]) => {
  const { selectedOrganizationId } = useOrganization();
  return useQuery({
    enabled: !!selectedOrganizationId,
    queryKey: ['reservation-deposits', 'summary', selectedOrganizationId, buildingIds ?? []],
    meta:{errorDisplay:'inline',label:'tổng cọc giữ chỗ'},
    queryFn: async (): Promise<ReservationDepositSummary> => {
      // hermes-parity:begin deposit-reservation-vouchers
      if (!selectedOrganizationId) throw new Error('Chưa chọn tổ chức để đọc tổng cọc giữ chỗ.');
      // Một thủ quỹ có thể thấy phiếu qua RLS của sổ ở toà mình không được đọc. Lấy phạm vi từ chính
      // phiếu của công ty đang chọn. RPC tổng cũ chỉ nhận toà, [] là phạm vi rỗng.
      const scopedBuildings = new Set<string>();
      let lastBuilding: string | undefined;
      for (;;) {
        let query = supabase.from('income_expenses').select('building_id')
          .eq('organization_id',selectedOrganizationId).eq('type','INCOME')
          .is('contract_id',null).is('deleted_at',null).order('building_id').limit(1000);
        if (buildingIds?.length) query = query.in('building_id',buildingIds);
        if (lastBuilding) query = query.gt('building_id',lastBuilding);
        const { data: receipts, error } = await query;
        if (error) throw error;
        const page = financialReadRows(receipts);
        const lastReceipt = page.at(-1);
        if (!lastReceipt) break;
        for (const row of page) scopedBuildings.add(row.building_id);
        // Chỉ cần mã toà. Bỏ qua các phiếu tiếp theo của cùng toà, kể cả khi toà có hơn 1.000 phiếu.
        lastBuilding = lastReceipt.building_id;
      }
      const { data, error } = await supabase.rpc('get_reservation_deposit_summary', {
        p_building_ids: [...scopedBuildings],
      });
      // hermes-parity:end deposit-reservation-vouchers
      if (error) throw error;
      const d = (data ?? {}) as any;
      return {
        holdingAmount: financialReadNumber(d.holding_amount),
        approvedCount: financialReadNumber(d.approved_count),
        unapprovedCount: financialReadNumber(d.unapproved_count),
        cancelledCount: financialReadNumber(d.cancelled_count),
      };
    },
  });
};

export const useDeposits = (filters?: {
  status?: string;
  tenant_id?: string;
}) => {
  return useQuery({
    queryKey: ['deposits', filters],
    queryFn: async (): Promise<DepositWithRelations[]> => {
      const user = await getSessionUser();
      if (!user) throw new Error('Not authenticated');

      let query = supabase
        .from('deposits')
        .select(`
          *,
          tenant:tenants!deposits_tenant_id_fkey (
            id, full_name, phone
          ),
          room:rooms!deposits_room_id_fkey (
            id, name, code,
            building:buildings!rooms_building_id_fkey ( id, name )
          )
        `)
        .order('created_at', { ascending: false });

      if (filters?.status) {
        query = query.eq('status', filters.status as any);
      }
      if (filters?.tenant_id) {
        query = query.eq('tenant_id', filters.tenant_id);
      }

      const { data, error } = await query;
      if (error) throw error;
      return financialReadRows(data) as DepositWithRelations[];
    },
  });
};

export const useCreateDeposit = (options: { silent?: boolean } = {}) => {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { selectedOrganizationId } = useOrganization();

  return useMutation({
    // `user_id` do CHÍNH hook này điền từ phiên đăng nhập (ngay dưới), nên đòi
    // caller truyền vào là mô tả sai hợp đồng: hoặc họ để trống và TypeScript kêu,
    // hoặc họ tự điền và có hai nguồn cho cùng một giá trị.
    mutationFn: async (data: Omit<DepositInsert, 'user_id'>) => {
      const user = await getSessionUser();
      if (!user) throw new Error('Not authenticated');

      const { data: deposit, error } = await supabase
        .from('deposits')
        .insert(withOrg({
          ...data,
          user_id: user.id,
        }, selectedOrganizationId))
        .select()
        .single();

      if (error) throw error;
      if(!deposit?.id)throw new TypeError('Chưa xác nhận được phiếu cọc đã tạo.');
      return deposit;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['deposits'] });
      queryClient.invalidateQueries({ queryKey: ['rooms'] });
      if (!options.silent) toast({
        title: 'Đặt cọc đã được tạo thành công',
        description: 'Thông tin đặt cọc đã được lưu.',
      });
    },
    onError: (error: Error) => {
      if (!options.silent) toast({
        variant: 'destructive',
        title: 'Có lỗi xảy ra khi tạo đặt cọc',
        description: reservationErrorMessage(error),
      });
    },
  });
};

// Update deposit
export const useUpdateDeposit = () => {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: async ({ id, ...data }: Partial<Deposit> & { id: string }) => {
      const { data: deposit, error } = await supabase
        .from('deposits')
        .update(data)
        .eq('id', id)
        .select()
        .single();

      if (error) throw error;
      return deposit;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['deposits'] });
      queryClient.invalidateQueries({ queryKey: ['rooms'] });
      toast({
        title: 'Đặt cọc đã được cập nhật thành công',
        description: 'Thông tin đặt cọc đã được cập nhật.',
      });
    },
    onError: (error: Error) => {
      toast({
        variant: 'destructive',
        title: 'Có lỗi xảy ra khi cập nhật đặt cọc',
        description: reservationErrorMessage(error),
      });
    },
  });
};

// Delete deposit
export const useDeleteDeposit = () => {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase
        .from('deposits')
        .delete()
        .eq('id', id);

      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['deposits'] });
      queryClient.invalidateQueries({ queryKey: ['rooms'] });
      toast({
        title: 'Đặt cọc đã được xóa thành công',
        description: 'Phiếu đặt cọc đã được xóa.',
      });
    },
    onError: (error: Error) => {
      toast({
        variant: 'destructive',
        title: 'Có lỗi xảy ra khi xóa đặt cọc',
        description: reservationErrorMessage(error),
      });
    },
  });
};
