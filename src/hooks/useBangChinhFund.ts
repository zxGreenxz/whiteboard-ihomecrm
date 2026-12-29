/**
 * Truy vấn riêng của mặt «Quỹ và vận hành» ở Bảng chính. Số nào đã có hook của trang khác thì dùng hook đó; ở đây chỉ có
 * phần mà trang khác chưa đọc, hoặc đọc nặng hơn mức một ô cần. Khoá truy vấn bắt đầu bằng gốc mà bộ nghe thay đổi tức
 * thời đang làm mới, nên phiếu, hoá đơn, công tơ, công việc đổi ở máy khác thì ô đổi theo.
 */
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type { Database } from '@/integrations/supabase/types';
import { OPEN_INVOICE_STATUSES } from '@/hooks/useDebtChart';
import { fetchOrganizationMembers } from '@/hooks/useOrganizationAuthorization';
import { financialReadNumber, financialReadRows } from '@/lib/financialReadValidation';
import { parseNetworkCenterFleet, type NetworkCenterFleetItemDto } from '@/lib/network-center/dto';
import { fetchAllRows } from '@/lib/supabaseFetchAll';
import { addDaysISO, vnTodayISO } from '@/lib/vnDate';

const inline = (label: string) => ({ errorDisplay: 'inline', label });
const sorted = (ids: readonly string[]) => [...ids].sort();
/** Mốc 0 giờ của một ngày theo giờ Việt Nam. */
const midnight = (day: string) => `${day}T00:00:00+07:00`;
const dayAfter = (day: string) => midnight(addDaysISO(day, 1) ?? day);

/** Sổ đứng tên chủ công ty: tiền ở đó đã về công ty, không phải tiền quản lý đang cầm. */
export function useOwnerCashbooks(organizationId: string) {
  return useQuery({
    queryKey: ['accounts-with-balance', 'bang-chinh-so-cua-chu', organizationId],
    enabled: !!organizationId,
    staleTime: 10 * 60_000,
    meta: inline('sổ quỹ của chủ công ty'),
    queryFn: async (): Promise<string[]> => {
      const { organizationId: listed, members } = await fetchOrganizationMembers();
      const owners = members.filter((member) => member.memberType === 'OWNER').map((member) => member.userId);
      // Không biết ai là chủ mà coi như chủ không có sổ thì tiền của chủ bị cộng vào tiền quản lý đang cầm.
      if (listed !== organizationId || !owners.length) throw new Error('Chưa xác định được sổ của chủ công ty.');
      const { data, error } = await supabase
        .from('accounts').select('id').eq('organization_id', organizationId).in('user_id', owners).limit(1000);
      if (error) throw error;
      return data.map((row) => row.id);
    },
  });
}

export interface OldDebt {
  id: string;
  month: string;
  owed: number;
  roomId: string | null;
  roomName: string | null;
  buildingId: string | null;
  buildingName: string;
  customer: string;
}

interface OpenInvoiceRow {
  id: string;
  billing_month: string | null;
  building_id: string | null;
  room_id: string | null;
  rooms: { name: string | null } | null;
  buildings: { name: string | null } | null;
  contracts: { contract_customers: { is_representative: boolean | null; customers: { full_name: string | null } | null }[] } | null;
}
type EffectiveDebtRow = Database['public']['Functions']['invoice_effective_outstanding_v1']['Returns'][number];

/**
 * Hoá đơn của các tháng trước `month` còn nợ. CÙNG định nghĩa với biểu đồ công nợ (`useDebtChart`): hoá đơn đã duyệt,
 * thu một phần hoặc quá hạn, chưa xoá, tính nợ thực để nợ đã dồn sang hoá đơn sau chỉ tính một lần. Phải gửi CẢ tập
 * hoá đơn còn nợ rồi mới lọc theo tháng: bỏ bớt trước thì mất chỗ nối giữa hai hoá đơn và cộng trùng.
 */
export function useOldDebts(organizationId: string, buildingIds: readonly string[], month: string) {
  const ids = sorted(buildingIds);
  return useQuery({
    queryKey: ['invoices', 'bang-chinh-no-cu', organizationId, ids, month],
    enabled: !!organizationId && ids.length > 0,
    staleTime: 60_000,
    meta: inline('nợ các tháng trước'),
    queryFn: async (): Promise<OldDebt[]> => {
      const invoices = financialReadRows(await fetchAllRows<OpenInvoiceRow>((first, last) => supabase
        .from('invoices')
        .select(`id, billing_month, building_id, room_id, rooms(name), buildings(name),
          contracts(contract_customers(is_representative, customers(full_name)))`)
        .eq('organization_id', organizationId)
        .in('building_id', ids)
        .in('status', [...OPEN_INVOICE_STATUSES])
        .is('deleted_at', null)
        .gt('remaining_amount', 0)
        .order('id', { ascending: true })
        .range(first, last), { label: 'bang-chinh.no-cu' }));
      if (!invoices.length) return [];
      const all = invoices.map((row) => row.id);
      const owed = new Map(financialReadRows(await fetchAllRows<EffectiveDebtRow>((first, last) => supabase
        .rpc('invoice_effective_outstanding_v1', { p_invoice_ids: all })
        .order('invoice_id').range(first, last), { label: 'bang-chinh.no-thuc' }))
        .map((row) => [row.invoice_id, financialReadNumber(row.effective_outstanding)]));
      if (all.some((id) => !owed.has(id))) throw new Error('Công nợ vừa thay đổi. Hãy tải lại.');
      return invoices.flatMap((row): OldDebt[] => {
        const amount = owed.get(row.id) ?? 0;
        if (!row.billing_month || row.billing_month >= month || amount <= 0) return [];
        const people = row.contracts?.contract_customers ?? [];
        const main = people.find((person) => person.is_representative) ?? people[0];
        return [{
          id: row.id, month: row.billing_month, owed: amount, roomId: row.room_id, roomName: row.rooms?.name ?? null,
          buildingId: row.building_id, buildingName: row.buildings?.name ?? '', customer: main?.customers?.full_name?.trim() ?? '',
        }];
      });
    },
  });
}

export interface OldDebtPayment {
  id: string;
  invoiceId: string;
  amount: number;
  roomName: string | null;
  buildingId: string | null;
  buildingName: string;
}
interface PaymentRow {
  id: string;
  amount: number;
  invoices: {
    id: string; building_id: string | null; rooms: { name: string | null } | null; buildings: { name: string | null } | null;
  };
}

/** Tiền thu trong ngày cho hoá đơn của các tháng trước `month`. */
export function useOldDebtPayments(organizationId: string, buildingIds: readonly string[], month: string, day: string) {
  const ids = sorted(buildingIds);
  return useQuery({
    queryKey: ['invoices', 'bang-chinh-thu-no-cu', organizationId, ids, month, day],
    enabled: !!organizationId && ids.length > 0,
    meta: inline('nợ cũ thu trong ngày'),
    queryFn: async (): Promise<OldDebtPayment[]> => financialReadRows(await fetchAllRows<PaymentRow>((first, last) => supabase
      .from('payments')
      .select('id, amount, invoices!payments_invoice_id_fkey!inner(id, building_id, rooms(name), buildings(name))')
      .eq('organization_id', organizationId)
      .eq('payment_date', day)
      .is('reversed_at', null)
      .lt('invoices.billing_month', month)
      .in('invoices.building_id', ids)
      .order('id', { ascending: true })
      .range(first, last), { label: 'bang-chinh.thu-no-cu' })).map((row) => ({
      id: row.id, invoiceId: row.invoices.id, amount: financialReadNumber(row.amount), roomName: row.invoices.rooms?.name ?? null,
      buildingId: row.invoices.building_id, buildingName: row.invoices.buildings?.name ?? '',
    })),
  });
}

export interface MeterFact {
  id: string;
  type: string;
  buildingId: string;
  roomId: string | null;
  installationDate?: string | null;
}
export interface ReadingFact {
  meterId: string;
  /** Ngày nhập vào máy. Ngày ghi trên chỉ số thường để cuối kỳ, không nói được hôm nay đã ghi tới đâu. */
  day: string;
}

/**
 * Công tơ đang dùng và chỉ số đã ghi cho một tháng. Đọc thẳng hai bảng: hàm thống kê của trang Ghi chỉ số chỉ đếm phần
 * do chính người đang xem ghi.
 */
export function useMonthMeters(organizationId: string, buildingIds: readonly string[], month: string) {
  const ids = sorted(buildingIds);
  return useQuery({
    queryKey: ['unrecorded-meters', 'bang-chinh', organizationId, ids, month],
    enabled: !!organizationId && ids.length > 0,
    meta: inline('công tơ chưa ghi'),
    queryFn: async (): Promise<{ meters: MeterFact[]; readings: ReadingFact[] }> => {
      const [meters, readings] = await Promise.all([
        fetchAllRows<{ id: string; meter_type: string; building_id: string; room_id: string | null; installation_date: string | null }>((first, last) => supabase
          .from('meters')
          .select('id, meter_type, building_id, room_id, installation_date')
          .eq('organization_id', organizationId)
          .in('building_id', ids)
          .eq('status', 'ACTIVE')
          .is('deleted_at', null)
          .order('id', { ascending: true })
          .range(first, last), { label: 'bang-chinh.cong-to' }),
        fetchAllRows<{ id: string; meter_id: string; created_at: string }>((first, last) => supabase
          .from('meter_readings')
          .select('id, meter_id, created_at')
          .eq('organization_id', organizationId)
          .in('building_id', ids)
          .eq('settlement_month', month)
          .or('reading_code.is.null,and(reading_code.not.like.CPH*,reading_code.not.like.TLY*)')
          .is('deleted_at', null)
          .order('id', { ascending: true })
          .range(first, last), { label: 'bang-chinh.chi-so' }),
      ]);
      if (!meters || !readings) throw new Error('Chưa đọc đủ công tơ và chỉ số.');
      return {
        meters: meters.map((row) => ({
          id: row.id, type: row.meter_type, buildingId: row.building_id, roomId: row.room_id, installationDate: row.installation_date,
        })),
        readings: readings.map((row) => ({ meterId: row.meter_id, day: vnTodayISO(new Date(row.created_at)) })),
      };
    },
  });
}

/** Hoá đơn tiền phòng của `month` được lập trong ngày `day`. */
export function useInvoicesMadeOn(organizationId: string, buildingIds: readonly string[], month: string, day: string) {
  const ids = sorted(buildingIds);
  return useQuery({
    queryKey: ['invoices', 'bang-chinh-vua-lap', organizationId, ids, month, day],
    enabled: !!organizationId && ids.length > 0,
    meta: inline('hoá đơn vừa lập'),
    queryFn: async (): Promise<number> => {
      const { count, error } = await supabase
        .from('invoices')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId)
        .in('building_id', ids)
        .eq('billing_month', month)
        .eq('kind', 'MONTHLY')
        .neq('status', 'CANCELLED')
        .is('deleted_at', null)
        .gte('created_at', midnight(day))
        .lt('created_at', dayAfter(day));
      if (error) throw error;
      if (count === null) throw new Error('Chưa đếm được hoá đơn vừa lập.');
      return count;
    },
  });
}

export interface JobDue {
  id: string;
  title: string;
  done: boolean;
  buildingId: string | null;
}

/** Việc có hạn đúng ngày `day`, cả việc đã xong; việc đang tạm hoãn thì không tính. */
export function useJobsDueOn(organizationId: string, day: string) {
  return useQuery({
    queryKey: ['jobs', 'bang-chinh-den-han', organizationId, day],
    enabled: !!organizationId,
    meta: inline('việc đến hạn trong ngày'),
    queryFn: async (): Promise<JobDue[]> => {
      const rows = await fetchAllRows<{ id: string; title: string; status: string; building_id: string | null }>(
        (first, last) => supabase
          .from('jobs')
          .select('id, title, status, building_id')
          .eq('organization_id', organizationId)
          .gte('deadline', midnight(day))
          .lt('deadline', dayAfter(day))
          .is('held_reason', null)
          .order('id', { ascending: true })
          .range(first, last),
        { label: 'bang-chinh.viec-den-han' },
      );
      if (!rows) throw new Error('Chưa đọc đủ việc đến hạn.');
      return rows.map((row) => ({ id: row.id, title: row.title, done: row.status === 'COMPLETED', buildingId: row.building_id }));
    },
  });
}

/**
 * Tình trạng đường mạng của từng toà, đúng một lệnh. Không dùng `useNetworkCenter`: hook đó mở kênh riêng và hỏi thêm
 * chi tiết từng toà, quá nặng cho một ô.
 */
export function useNetworkFleet(organizationId: string) {
  return useQuery({
    queryKey: ['network-center', 'bang-chinh', organizationId],
    enabled: !!organizationId,
    staleTime: 60_000,
    refetchInterval: 120_000,
    refetchIntervalInBackground: false,
    meta: inline('tình trạng mạng các toà'),
    queryFn: async (): Promise<NetworkCenterFleetItemDto[]> => {
      const { data, error } = await supabase.rpc('network_center_list_fleet_v1');
      if (error) throw error;
      return parseNetworkCenterFleet(data).items;
    },
  });
}
