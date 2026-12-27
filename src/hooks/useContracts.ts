import type { QueryData } from '@supabase/supabase-js';
import { previousDebtSourceTotal } from '@/lib/previousDebtSourceTotal';
import {reconcileResidenceMembers} from '@/lib/customerResidenceHistory';
import {matchesContractMoneyReceipt} from '@/lib/contractMoneyReceipt';
import {persistentFinancialWorkflow} from '@/lib/persistentFinancialWorkflow';
import {FinancialAlreadyRecordedError,FinancialWorkflowError} from '@/lib/financialWorkflow';
import {sameContractFields,type ContractRelationWriteProgress} from '@/lib/contractEditWorkflow';
import {sameContractServices} from '@/lib/contractRelationReconcile';
import {financialReadRows,financialReadNumber} from '@/lib/financialReadValidation';
import { useQuery, useMutation, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { getSessionUser } from "@/lib/authSession";
import { fetchAllRows } from "@/lib/supabaseFetchAll";
import { isCanonicalFallbackSignal } from "@/lib/canonicalFallback";
import { toast } from "sonner";
import { contractCreateFeedback, isContractTemplateSettingError } from "@/lib/contractFeedback";
import { friendlyError } from '@/lib/friendlyError';
import { assertImportedContractRelations } from "@/lib/contractImportOutcome";
import { markLocalWrite } from "@/hooks/useRealtimeDataSync";
import { useOrganization } from "@/contexts/OrganizationContext";
import { withOrg, withOrgAll } from "@/lib/orgPayload";
import { vnTodayISO } from "@/lib/vnDate";
import {
  createContractV2,
  buildCreateContractRpcArgs,
  type ContractCreateRequest,
} from "@/lib/contractCreateRpc";
import type {
  Contract,
  ContractWithRelations,
  ContractStats,
  ContractStatus,
  ContractStatFilter,
  ContractLifecycleFilter,
  PaymentCycle,
  ContractDisplayStatus,
} from "@/types/contract";

export type {
  ContractCreatePayload,
  ContractCreatePayload as CreateContractPayload,
  ContractCreateRequest,
} from "@/lib/contractCreateRpc";

export interface UpdateContractPayload {
  room_id?: string;
  signed_date?: string;
  start_date?: string;
  end_date?: string;
  rent_price?: number;
  total_deposit?: number;
  deposit_paid?: number;
  payment_cycle?: PaymentCycle;
  start_billing_date?: string | null;
  end_billing_date?: string | null;
  contract_template_id?: string | null;
  invoice_template_id?: string | null;
  notes?: string | null;
  discounts?: { months: number; amount_per_month: number } | null;
  expected_move_out_date?: string | null;
  status?: ContractUpdate['status'];
}

// Re-export types for backward compatibility
export type { ContractWithRelations } from "@/types/contract";

// =============================================
// Supabase select string for contracts with full relations
// =============================================

// hermes-parity:begin contract-detail — Hermes chép vùng này, xem infra/hermes-broker/web-parity.json
const CONTRACT_SELECT = `
  *,
  room:rooms!contracts_room_id_fkey (
    id, name, building_id, deleted_at,
    building:buildings!rooms_building_id_fkey (
      id, name, type, organization_id, deleted_at,
      street_address, ward, district, province
    )
  ),
  contract_customers!contract_customers_contract_id_fkey (
    id, contract_id, customer_id, is_representative, notes, created_at, updated_at,
    customer:customers!contract_customers_customer_id_fkey (
      id, full_name, phone, email, id_number, id_images,
      date_of_birth, gender, id_issue_date, id_issue_place,
      province, district, ward, detailed_address,
      current_residence, permanent_address,
      occupation, workplace,
      contact_person, contact_person_phone,
      bank_account_number, bank_name,
      fingerprint_code, is_foreign
    )
  ),
  contract_services (
    id, contract_id, service_id, unit_price, initial_reading, created_at, updated_at,
    service:services (
      id, name, unit, type, pricing_type, fee_type
    )
  )
`;
// hermes-parity:end contract-detail

// =============================================
// useContracts — Query all contracts with relations
// Requirements: 2.11, 2.13, 3.1
//
// opts.statuses (optional, backward-compatible): lọc status server-side bằng
// .in('status', ...) — hộp chỉ cần HĐ ACTIVE (GenerateInvoiceDialog)
// nên truyền { statuses: ['ACTIVE'] } để không kéo cả bảng. Không truyền → giữ nguyên hành vi cũ (fetch tất cả).
// =============================================

// Select rút gọn cho GenerateInvoiceDialog: đúng cột hộp đọc, bỏ full-PII khách (CMND/STK/
// địa chỉ…) của CONTRACT_SELECT. Cần thêm cột → dùng useContract(id) (select đủ).
const CONTRACT_DIALOG_SELECT = `
  id, status, room_id, rent_price, contract_number, discounts, start_date, start_billing_date,
  room:rooms!contracts_room_id_fkey ( id, name, building_id ),
  contract_customers!contract_customers_contract_id_fkey (
    id, is_representative,
    customer:customers!contract_customers_customer_id_fkey ( id, full_name )
  ),
  contract_services (
    id, service_id, unit_price,
    service:services ( id, name, pricing_type, fee_type )
  )
`;

const dialogContracts = () => supabase.from("contracts").select(CONTRACT_DIALOG_SELECT);
export type ContractDialogRow = QueryData<ReturnType<typeof dialogContracts>>[number];

export const useContracts = (opts?: {
  statuses?: ContractStatus[];
  // enabled: cho dialog mounted-sẵn-nhưng-đóng gate fetch (vd GenerateInvoiceDialog)
  // — tránh kéo cả bảng HĐ full-PII mỗi lần tải trang. Default true.
  enabled?: boolean;
}) => {
  return useQuery({
    enabled: opts?.enabled ?? true,
    queryKey: opts?.statuses?.length
      ? ["contracts", { statuses: opts.statuses }]
      : ["contracts"],
    queryFn: async (): Promise<ContractDialogRow[]> => {
      const user = await getSessionUser();
      if (!user) throw new Error("Not authenticated");

      // PAGED: org thật tiến sát trần 1000 HĐ ACTIVE — không phân trang là
      // GenerateInvoiceDialog sinh THIẾU hoá đơn âm thầm (bug cap-1000).
      const data = await fetchAllRows<ContractDialogRow>(
        (from, to) => {
          let query = dialogContracts()
            .is("deleted_at", null);

          if (opts?.statuses?.length) {
            query = query.in("status", opts.statuses);
          }

          return query
            .order("created_at", { ascending: false })
            .order("id", { ascending: true }) // tiebreaker cho .range() ổn định
            .range(from, to);
        },
        { label: "contracts.dialog" },
      );

      // fetchAllRows fail-closed: null = lỗi query → throw cho React Query retry.
      if (data === null) throw new Error("Lỗi tải danh sách hợp đồng");
      return data;
    },
  });
};

// =============================================
// useContractsPaged — danh sách HĐ phân trang SERVER-SIDE cho ContractsPage.
//
// Một lời gọi public.contract_list_v1 (migration 20261017115636) — hàm SQL dùng
// chung với Hermes và báo cáo: bộ lọc, tìm kiếm, phạm vi quyền, nhãn hiển thị và
// tổng dòng đều tính trong SQL, trang web không tự chép công thức.
// - Hàng rút gọn: cột contracts + phòng/toà + khách (id, tên, SĐT); KHÔNG kéo
//   CMND/STK/địa chỉ khách hay contract_services. Chi tiết/sửa/in dùng useContract(id).
// - display_status/display_label do SQL tính theo ngày của công ty (mặc định giờ
//   VN); getContractDisplayStatus dùng lại giá trị này cho hàng danh sách.
// =============================================

export interface ContractPagedFilters {
  /** Tìm theo mã HĐ / tên khách / SĐT / tên phòng (SQL làm sạch chuỗi như trước). */
  search?: string;
  /** Lọc nhiều toà nhà; rỗng/undefined = tất cả. */
  building_ids?: string[];
  /** Lọc theo TÊN phòng (gộp phòng cùng tên mọi toà — giữ hành vi cũ của trang). */
  room_name?: string;
  /** ALL | ACTIVE (tất cả trừ TERMINATED) | TERMINATED. */
  lifecycle?: ContractLifecycleFilter;
  /** Ô stat đang chọn: ALL | EXPIRING | EXPIRED | TERMINATED (lọc theo chính nhãn hiển thị). */
  stat?: ContractStatFilter;
  /** 'YYYY-MM' — HĐ có khoảng hiệu lực giao với tháng này. */
  month?: string;
}

export interface ContractPagedParams {
  page: number;
  pageSize: number;
}

/** Hàng danh sách: cột contracts + nhãn hiển thị do contract_list_v1 tính. */
export type ContractListRow = ContractWithRelations & {
  display_status: ContractDisplayStatus;
  display_label: string;
};

const toLocalISODate = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Trần mỗi lượt của contract_list_v1 — bằng trần max-rows PostgREST trước đây. */
const CONTRACT_LIST_MAX_ROWS = 1000;

/** Tháng hợp lệ YYYY-MM. Giá trị lưu trong phiên (flt:contracts:month) sai dạng ⇒ bỏ lọc như web cũ. */
const MONTH_FILTER = /^[0-9]{4}-(0[1-9]|1[0-2])$/;

/** ms tới 00:00 kế tiếp giờ VN (+5 s). Giờ VN không đổi theo mùa ⇒ UTC+7 cố định. */
export const msToNextVnMidnight = (nowMs: number = Date.now()): number =>
  86_400_000 - ((nowMs + 7 * 3_600_000) % 86_400_000) + 5_000;

/**
 * Lịch đọc lại theo NGÀY cho danh sách và ô thống kê: SQL trả `today` (ngày công ty, org_today_v1).
 * - `today` cũ hơn hôm nay giờ VN (tab mở qua nửa đêm, đồng hồ lệch) ⇒ đọc lại sau 60 s;
 * - còn lại ⇒ ngay sau 00:00 giờ VN kế tiếp.
 * Cộng jitter 0–30 s để các tab không cùng gọi một lúc.
 */
export function contractDayRefetchMs(
  sqlToday: string | undefined,
  nowMs: number = Date.now(),
  random: () => number = Math.random,
): number {
  const jitter = Math.floor(random() * 30_000);
  if (sqlToday && sqlToday < vnTodayISO(new Date(nowMs))) return 60_000 + jitter;
  return msToNextVnMidnight(nowMs) + jitter;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Trang danh sách + ngày công ty mà SQL dùng để tính nhãn. */
export type ContractListPage = PaginatedData<ContractListRow> & { today: string };
/** 4 ô thống kê + ngày công ty mà SQL dùng. */
export type ContractStatsOfDay = ContractStats & { today: string };

const CONTRACT_DISPLAY_STATUSES: readonly ContractDisplayStatus[] = [
  "ACTIVE", "EXPIRING", "EXPIRED", "MOVING_OUT", "TERMINATED", "TRANSFERRED", "DRAFT",
];

/** Không biến phản hồi hỏng thành danh sách rỗng / tổng 0 / nhãn đoán. */
function readContractListPage(data: unknown): ContractListPage {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new TypeError("Chưa đọc được danh sách hợp đồng.");
  const { total, rows, today } = data as { total?: unknown; rows?: unknown; today?: unknown };
  if (typeof today !== "string" || !ISO_DAY.test(today)) throw new TypeError("Chưa xác nhận được ngày tính nhãn hợp đồng.");
  if (typeof total !== "number" || !Number.isSafeInteger(total) || total < 0) throw new TypeError("Chưa xác nhận được tổng số hợp đồng.");
  const list = financialReadRows(rows as ContractListRow[] | null | undefined);
  for (const row of list) {
    if (!row || typeof row.id !== "string" || !CONTRACT_DISPLAY_STATUSES.includes(row.display_status) || !Array.isArray(row.contract_customers)) {
      throw new TypeError("Chưa đọc được đủ thông tin hợp đồng.");
    }
  }
  return { data: list, count: total, today };
}

/** Query 1 trang (hoặc 1 khúc cho export). Dùng chung bởi useContractsPaged +
 *  fetchContractsForExport để filter luôn nhất quán. */
async function fetchContractsPagedOnce(
  filters: ContractPagedFilters | undefined,
  range: { from: number; to: number } | null,
): Promise<ContractListPage> {
  const user = await getSessionUser();
  if (!user) throw new Error("Not authenticated");

  const { data, error } = await supabase.rpc("contract_list_v1", {
    p_search: filters?.search?.trim() || undefined,
    p_building_ids: filters?.building_ids?.length ? filters.building_ids : undefined,
    p_room_name: filters?.room_name && filters.room_name !== "all" ? filters.room_name : undefined,
    p_lifecycle: filters?.lifecycle ?? "ALL",
    p_stat: filters?.stat ?? "ALL",
    p_month: filters?.month && MONTH_FILTER.test(filters.month) ? filters.month : undefined,
    p_limit: range ? Math.min(range.to - range.from + 1, CONTRACT_LIST_MAX_ROWS) : CONTRACT_LIST_MAX_ROWS,
    p_offset: range?.from ?? 0,
  });
  if (error) {
    console.error("useContractsPaged error:", error);
    throw error;
  }
  return readContractListPage(data);
}

// Options factory dùng chung cho hook + prefetch (src/lib/prefetchPages.ts)
// — queryKey/queryFn 1 nguồn duy nhất, prefetch lệch key là vô dụng.
export const contractsPagedQuery = (
  filters?: ContractPagedFilters,
  pagination?: ContractPagedParams,
) => ({
  queryKey: ["contracts", "paged", filters ?? null, pagination ?? null] as const,
  queryFn: async (): Promise<ContractListPage> => {
    const range = pagination
      ? {
          from: (pagination.page - 1) * pagination.pageSize,
          to: (pagination.page - 1) * pagination.pageSize + pagination.pageSize - 1,
        }
      : null;
    return fetchContractsPagedOnce(filters, range);
  },
});

export const useContractsPaged = (
  filters?: ContractPagedFilters,
  pagination?: ContractPagedParams,
) => {
  return useQuery({
    ...contractsPagedQuery(filters, pagination),
    // Giữ trang cũ khi đổi filter/trang để bảng không nhảy về "Đang tải".
    placeholderData: keepPreviousData,
    // Nhãn theo ngày: qua 00:00 giờ VN đọc lại (kể cả tab nền); ngày SQL đã cũ ⇒ đọc lại sau 60 s.
    refetchInterval: (query) => contractDayRefetchMs(query.state.data?.today),
    refetchIntervalInBackground: true,
  });
};

/**
 * Export Excel cần TOÀN BỘ kết quả theo filter (không chỉ trang hiện tại):
 * gọi contract_list_v1 từng khúc 1000 (trần mỗi lượt) tới khi đủ count.
 * maxRows chặn trên để không kéo vô hạn nếu dữ liệu quá lớn.
 */
export async function fetchContractsForExport(
  filters?: ContractPagedFilters,
  maxRows = 10000,
): Promise<ContractListRow[]> {
  const chunk = 1000;
  const all: ContractListRow[] = [];
  for (let from = 0; from < maxRows; from += chunk) {
    const { data, count } = await fetchContractsPagedOnce(filters, {
      from,
      to: from + chunk - 1,
    });
    all.push(...data);
    if (data.length < chunk || all.length >= count) break;
  }
  return all;
}

// =============================================
// useContractStats — 4 ô thống kê đầu trang Hợp đồng qua public.contract_stats_v2
// (migration 20261017115636): cùng RLS, cùng mốc ngày công ty (giờ VN) và cùng hàm
// nhãn với contract_list_v1 ⇒ số trên ô = tổng dòng khi bấm ô đó.
// buildingIds (tuỳ chọn) chỉ thu hẹp theo toà.
// =============================================

const contractHeadCountBase = (buildingIds?: string[]) => {
  const scoped = !!buildingIds?.length;
  let q = supabase
    .from("contracts")
    .select(
      scoped ? "id, room:rooms!contracts_room_id_fkey!inner(building_id)" : "id",
      { count: "exact", head: true },
    )
    .is("deleted_at", null);
  if (scoped) q = q.in("room.building_id", buildingIds);
  return q;
};

export const contractStatsQuery = (buildingIds?: string[]) => ({
    queryKey: ["contracts", "stats", buildingIds ?? []] as const,
    queryFn: async (): Promise<ContractStatsOfDay> => {
      const user = await getSessionUser();
      if (!user) throw new Error("Not authenticated");

      const { data, error } = await supabase.rpc("contract_stats_v2", {
        p_building_ids: buildingIds?.length ? buildingIds : undefined,
      });
      if (error) {
        console.error("useContractStats error:", error);
        throw error;
      }
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new TypeError("Chưa tải đủ thống kê hợp đồng.");
      const row = data as Record<string, unknown>;
      if (typeof row.today !== "string" || !ISO_DAY.test(row.today)) throw new TypeError("Chưa tải đủ thống kê hợp đồng.");
      return {
        total: financialReadNumber(row.total),
        expiring: financialReadNumber(row.expiring),
        expired: financialReadNumber(row.expired),
        terminated: financialReadNumber(row.terminated),
        today: row.today,
      };
    },
  });

export const useContractStats = (buildingIds?: string[]) => {
  return useQuery({
    ...contractStatsQuery(buildingIds),
    meta: { errorDisplay: 'inline', label: 'thống kê hợp đồng' },
    placeholderData: keepPreviousData,
    // Ô "sắp hết hạn"/"quá hạn" đổi theo ngày: cùng lịch đọc lại với danh sách.
    refetchInterval: (query) => contractDayRefetchMs(query.state.data?.today),
    refetchIntervalInBackground: true,
  });
};

// =============================================
// useContractDashboardCounts — số liệu khối "Tổng quan hợp đồng" trên trang
// chủ (OperationsSummary) bằng HEAD count, thay cho việc kéo cả bảng contracts.
// Lưu ý: bộ đếm "Thanh lý (tháng)" chỉ xét status TERMINATED ('ENDED' cũ
// không phải giá trị hợp lệ của enum contract_status nên bỏ).
// =============================================

export interface ContractDashboardCounts {
  active: number;
  newThisMonth: number;
  expiringSoon: number;
  terminatedThisMonth: number;
}

const confirmedContractCount = (value: unknown): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new TypeError("Chưa xác nhận được tổng số hợp đồng.");
  return value;
};

export const useContractDashboardCounts = (buildingId?: string | null) => {
  return useQuery({
    queryKey: ["contracts", "dashboard-counts", buildingId ?? null],
    meta: { errorDisplay: 'inline', label: 'tổng quan hợp đồng' },
    queryFn: async (): Promise<ContractDashboardCounts> => {
      const user = await getSessionUser();
      if (!user) throw new Error("Not authenticated");

      const buildingIds = buildingId ? [buildingId] : undefined;
      const now = new Date();
      const monthStart = toLocalISODate(
        new Date(now.getFullYear(), now.getMonth(), 1),
      );

      // "Sắp hết hạn" = đúng ô Sắp hết hạn của màn Hợp đồng (contract_stats_v2: cùng RLS, ngày
      // công ty và hàm nhãn) — không tự đếm lại theo ngày máy.
      const [results, stats] = await Promise.all([
        Promise.all([
          contractHeadCountBase(buildingIds).eq("status", "ACTIVE"),
          contractHeadCountBase(buildingIds).gte("start_date", monthStart),
          contractHeadCountBase(buildingIds)
            .eq("status", "TERMINATED")
            .gte("end_date", monthStart),
        ]),
        supabase.rpc("contract_stats_v2", { p_building_ids: buildingIds }),
      ]);

      for (const r of results) {
        if (r.error) {
          console.error("useContractDashboardCounts error:", r.error);
          throw r.error;
        }
      }
      if (stats.error) {
        console.error("useContractDashboardCounts error:", stats.error);
        throw stats.error;
      }
      if (!stats.data || typeof stats.data !== "object" || Array.isArray(stats.data)) throw new TypeError("Chưa xác nhận được tổng số hợp đồng.");

      const [active, newThisMonth, terminatedThisMonth] = results;
      return {
        active: confirmedContractCount(active.count),
        newThisMonth: confirmedContractCount(newThisMonth.count),
        expiringSoon: confirmedContractCount((stats.data as Record<string, unknown>).expiring),
        terminatedThisMonth: confirmedContractCount(terminatedThisMonth.count),
      };
    },
  });
};

// =============================================
// useContract — Query single contract with full relations
// Requirements: 3.1, 3.2
// =============================================

type CancellationInfo = { cancelled_at: string; cancelled_by: string | null };

// null khi máy chủ xác nhận không có lần huỷ. undefined khi chưa xác minh được.
async function readCancellation(id: string): Promise<CancellationInfo | null | undefined> {
  // S0 bỏ ép kiểu sau khi sinh kiểu cho cả đoàn.
  const client = supabase as unknown as {
    rpc(name: 'mistaken_contract_cancellation_info_v1', args: { p_contract_id: string }):
      PromiseLike<{ data: unknown; error: unknown }>;
  };
  try {
    const { data, error } = await client.rpc('mistaken_contract_cancellation_info_v1', { p_contract_id: id });
    if (error) return undefined;
    if (data === null) return null;
    if (typeof data !== 'object' || !('cancelled_at' in data) ||
      typeof data.cancelled_at !== 'string' || !Number.isFinite(Date.parse(data.cancelled_at))) return undefined;
    return { cancelled_at: data.cancelled_at,
      cancelled_by: 'cancelled_by' in data && typeof data.cancelled_by === 'string' ? data.cancelled_by : null };
  } catch {
    // Chưa xác minh được nên màn hình không được khẳng định hợp đồng đã huỷ.
    return;
  }
}

export const useContract = (id?: string) => {
  return useQuery({
    queryKey: ["contracts", id],
    queryFn: async (): Promise<(ContractWithRelations & { cancellation?: CancellationInfo | null }) | null> => {
      if (!id) return null;

      const user = await getSessionUser();
      if (!user) throw new Error("Not authenticated");

      // hermes-parity:begin contract-detail
      const { data, error } = await supabase
        .from("contracts")
        .select(CONTRACT_SELECT)
        .eq("id", id)
        .single();
      // hermes-parity:end contract-detail

      if (error) {
        console.error("useContract error:", error);
        throw error;
      }

      if (data.deleted_at) return { ...data, cancellation: await readCancellation(data.id) };
      return data;
    },
    enabled: !!id,
  });
};

// =============================================
// useCreateContract — Create contract + customers + services + update room
// Requirements: 2.11, 2.13, 3.3
// =============================================

/**
 * Lần gửi lại tạo hợp đồng bị máy chủ báo trùng (23505): «idempotency_key đã dùng với nội dung khác» nghĩa là mã của lần
 * trước đã được dùng, tức hợp đồng đã tạo; «Phòng đã có hợp đồng đang hiệu lực» có thể là hợp đồng của lần trước. Đọc
 * hợp đồng hiệu lực của phòng để báo mã. Đọc hỏng vẫn báo đã tạo (không tạo lần hai), chỉ thiếu mã.
 */
async function contractAlreadyCreated(roomId:string,error:unknown):Promise<FinancialAlreadyRecordedError>{
  const keyReused=/idempotency_key/i.test(String((error as {message?:unknown}|null)?.message??''));
  let found:{id:string;contract_number:string|null}|null=null;
  try{
    const {data}=await supabase.from('contracts').select('id,contract_number').eq('room_id',roomId).eq('status','ACTIVE').is('deleted_at',null).limit(1).maybeSingle();
    if(data&&typeof data.id==='string')found={id:data.id,contract_number:data.contract_number??null};
  }catch{/* Báo không kèm mã. */}
  const label=found?` ${found.contract_number||found.id}`:'';
  return new FinancialAlreadyRecordedError(keyReused
    ?`Hợp đồng${label} của phòng đã được tạo ở lần gửi trước (nội dung lúc đó khác nội dung đang lưu). Mở hợp đồng để kiểm tra; không tạo lần hai.`
    :`Phòng đã có hợp đồng${label} đang hiệu lực (có thể là hợp đồng của lần gửi trước). Mở hợp đồng để kiểm tra; không tạo lần hai.`,found?[found.id]:[]);
}

export const useCreateContract = () => {
  const queryClient = useQueryClient();
  const workflow=persistentFinancialWorkflow('contract-create',{scope:'actor'});
  return useMutation({
    mutationFn: async (request:ContractCreateRequest&{suppressErrorToast?:boolean}) => {
      // Local validation runs before the durable marker/writer.
      buildCreateContractRpcArgs(request);
      const roomId=request.payload.contract.room_id;
      // Cách B (đợt 6): create_contract_v2 (production 25/11/2026) khoá phòng FOR UPDATE và khoá công ty TRƯỚC khi tra mã;
      // cùng mã cùng nội dung ⇒ trả hợp đồng cũ; khác nội dung ⇒ 23505 «idempotency_key đã dùng với nội dung khác».
      let resend=false;
      return workflow.run(roomId,'tạo hợp đồng',async progress=>{
        let response;
        try{response=await createContractV2(async(fn,args)=>{
          const result=await supabase.rpc(fn,args);
          const raw=result.data as unknown as {contract?:{id?:unknown;contract_number?:unknown}}|null;
          if(!result.error&&typeof raw?.contract?.id==='string'&&raw.contract.id)progress.completed.push({id:raw.contract.id,label:`Đã nhận hợp đồng ${typeof raw.contract.contract_number==='string'?raw.contract.contract_number:raw.contract.id}`});
          return result;
        },{...request,idempotencyKey:progress.requestKey});}
        catch(error){
          // Gửi lại mà máy chủ báo trùng (mã đã dùng với nội dung khác, hoặc phòng đã có hợp đồng hiệu lực): lần trước đã
          // tạo. Đọc hợp đồng hiệu lực của phòng để báo mã, không tạo lần hai. Đổi ngày bắt đầu là phạm vi khoá khác của máy
          // chủ: khi đó phòng không còn trống (55000) báo trước; có hợp đồng hiệu lực thì cũng là có thể của lần trước.
          const code=String((error as {code?:unknown}|null)?.code??'');
          if(resend&&code==='23505')throw await contractAlreadyCreated(roomId,error);
          if(resend&&code==='55000'&&/Trạng thái phòng không cho phép tạo hợp đồng/.test(String((error as {message?:unknown}).message??''))){
            const created=await contractAlreadyCreated(roomId,error);
            if(created.recordIds.length)throw created;
          }
          throw error;
        }
        const receipt=response.contract;
        // Hàng rào biên nhận giữ nguyên: lệch phòng / trạng thái / tiền ⇒ chưa xác nhận, dấu giữ mã hợp đồng. Lần bấm sau
        // không gửi gì: hàm đối chiếu thấy mã hợp đồng trong dấu, báo đã tạo kèm mã rồi gỡ dấu (không khoá mãi).
        if(!receipt||typeof receipt.id!=='string'||!receipt.id||receipt.room_id!==roomId||receipt.status!=='ACTIVE')throw new TypeError('Chưa xác nhận được đúng hợp đồng và phòng vừa tạo.');
        if(!matchesContractMoneyReceipt(receipt.rent_price,request.payload.contract.rent_price)||!matchesContractMoneyReceipt(receipt.total_deposit,request.payload.contract.total_deposit))throw new TypeError('Chưa xác nhận được đúng tiền thuê và tiền cọc của hợp đồng vừa tạo.');
        return receipt;
      },async pending=>{
        // Dấu đã nhận mã hợp đồng (rồi biên nhận lệch hoặc mất bước sau): hợp đồng đã tạo; máy chủ cũng không cho phòng có hợp
        // đồng hiệu lực thứ hai. Báo kèm mã, gỡ dấu, không gửi.
        if(pending.completedIds.length)return {outcome:'already-written',message:'Hợp đồng của phòng này đã được tạo ở lần gửi trước (thông tin máy chủ trả về lúc đó chưa khớp form). Mở hợp đồng để kiểm tra; không tạo lần hai.',recordIds:pending.completedIds};
        resend=true;
        return {outcome:'not-written',serverDedupesRequestKey:true};
      });
    },
    // 15/09 (plan con B): chín lượt invalidate ở đây là lượt ĐÁNH THỨ NHẤT.
    // create_contract_v2 ghi 5 bảng có realtime (contracts, rooms, invoices,
    // income_expenses, income_expense_items), nên ~0,8s sau hub đánh lượt THỨ
    // HAI trên ~70 khoá + prefetch 3 domain — đúng lúc modal hoa hồng vừa mở.
    //
    // Giữ các khoá cần đổi ngay trên màn tạo hợp đồng:
    //   - ["contracts"]: màn đang đứng, phải đổi ngay chứ không đợi debounce.
    //   - ["rooms"]: phòng vừa thuê phải đổi trạng thái ngay, không đợi hub.
    // Bảy khoá còn lại đã nằm trong descriptor `invoices` / `income_expenses`.
    onSuccess: async (contract, request) => {
      queryClient.invalidateQueries({ queryKey: ["contracts"] });
      queryClient.invalidateQueries({ queryKey: ["contract-commission-followups"] });
      queryClient.invalidateQueries({ queryKey: ["contract-rent-support"] });
      queryClient.invalidateQueries({ queryKey: ["rooms"] });
      // Hợp đồng mới đầu tiên của phòng có thể vừa tự nối với hồ sơ trả phòng trước hạn (trigger máy chủ).
      queryClient.invalidateQueries({ queryKey: ["contract-exit-early-terms"] });
      queryClient.invalidateQueries({ queryKey: ["sale-room-inventory"] });
      // Hợp đồng kèm tài sản thì máy chủ ghi luôn biên bản và có thể thêm, sửa món trong kho của phòng.
      if (request?.payload?.assets !== undefined) {
        for (const key of ["asset-handovers", "assets", "room-detail-assets"]) queryClient.invalidateQueries({ queryKey: [key] });
      }
      markLocalWrite([
        "contracts",
        "rooms",
        "invoices",
        "income_expenses",
        "income_expense_items",
      ]);
      if (contract.contract_number) {
        toast.success(`Đã tạo hợp đồng ${contract.contract_number}`);
      } else {
        const roomId = request?.payload?.contract?.room_id;
        if (!roomId) {
          toast.success('Đã tạo hợp đồng');
        } else {
          let name:string|undefined;try{const room=await supabase.from('rooms').select('name').eq('id',roomId).maybeSingle();if(!room.error)name=room.data?.name;}catch{/* The positive contract receipt is already confirmed. */}
          toast.success(name?`Đã tạo hợp đồng cho phòng ${name}`:'Đã tạo hợp đồng');
        }
      }
    },
    onError: (error: unknown,request) => {
      if(request.suppressErrorToast)return;
      console.error("Error creating contract:", error);
      const fe = contractCreateFeedback(error);
      toast.error(fe.title, { description: fe.description,
        ...(isContractTemplateSettingError(error) ? { action: {
          label: 'Mở mẫu tài liệu',
          onClick: () => window.open('/settings/templates', '_blank', 'noopener,noreferrer'),
        } } : {}),
      });
    },
  });
};

// =============================================
// useUpdateContract — Update contract fields
// Requirements: 3.2, 3.3
// =============================================

export const useUpdateContract = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      id,
      updates,
      commissionChangeReason,
      expectedUpdatedAt,
    }: {
      id: string;
      updates: UpdateContractPayload;
      commissionChangeReason?: string;
      expectedUpdatedAt: string;
      suppressSuccessToast?: boolean;
    }) => {
      const user = await getSessionUser();
      // Đợt 7: hết phiên là từ chối rõ (chưa gửi gì), để lần sửa hợp đồng không giữ pha «đang gửi» rồi khoá.
      if (!user) throw { code: "PGRST301", message: "Not authenticated" };
      if (!expectedUpdatedAt) throw new Error("Chưa đọc được phiên bản hợp đồng lúc mở form.");
      if (updates.room_id !== undefined) throw new Error("Dùng Chuyển phòng để đổi phòng của hợp đồng đã ký.");

      const patch: ContractUpdate = { ...updates };
      if (commissionChangeReason) patch.commission_change_reason = commissionChangeReason.trim();
      const { data, error } = await supabase
        .from("contracts")
        .update(patch)
        .eq("id", id)
        .eq("updated_at", expectedUpdatedAt)
        .is("deleted_at", null)
        .select()
        .single();

      if (error?.code === "PGRST116") throw { code: "PT409", message: "Hợp đồng đã thay đổi hoặc không còn hiển thị. Đóng và mở lại trước khi lưu." };
      if (error) throw error;
      if(!data||data.id!==id||!sameContractFields(data as unknown as Record<string,unknown>,updates))throw new TypeError('Chưa xác nhận được đúng hợp đồng và thông tin vừa cập nhật.');
      return data;
    },
    onSuccess: (data, vars) => {
      queryClient.invalidateQueries({ queryKey: ["contracts"] });
      queryClient.invalidateQueries({ queryKey: ["commission-prefill"] });
      queryClient.invalidateQueries({ queryKey: ["commission-interventions"] });
      if (data?.id) {
        queryClient.invalidateQueries({ queryKey: ["contracts", data.id] });
      }
      if (!vars.suppressSuccessToast) toast.success(data.contract_number ? `Đã cập nhật hợp đồng ${data.contract_number}` : 'Đã cập nhật hợp đồng');
    },
    onError: (error: unknown,vars) => {
      if(vars.suppressSuccessToast)return;
      console.error("Error updating contract:", error);
      const feedback = friendlyError(error, 'Không cập nhật được hợp đồng', { operation: 'cập nhật hợp đồng' });
      toast.error(feedback.title, { description: feedback.description });
    },
  });
};

// =============================================
// useSyncContractCustomers — atomic differential reconciliation with original baseline.
// =============================================
export const useSyncContractCustomers = () => {
  const queryClient = useQueryClient();
  const { selectedOrganizationId } = useOrganization();
  return useMutation({
    mutationFn: async ({contractId,customers,expectedCustomers,organizationId,onPhase}: {
      contractId:string;customers:Array<{customer_id:string;is_representative:boolean;notes?:string|null}>;
    } & ContractRelationWriteProgress) => {
      const org=organizationId??selectedOrganizationId;
      if(!org||!expectedCustomers)throw new TypeError('Chưa có bản đối chiếu khách hàng của hợp đồng.');
      onPhase?.('reconciling');
      await reconcileResidenceMembers(org,contractId,expectedCustomers,customers);
      onPhase?.('done');
    },
    onSuccess: (_data, vars) => {
      queryClient.invalidateQueries({queryKey:['contracts']});
      queryClient.invalidateQueries({queryKey:['contracts',vars.contractId]});
      queryClient.invalidateQueries({queryKey:['customers']});
      queryClient.invalidateQueries({queryKey:['customer-residence']});
    },
  });
};

// =============================================
// useSyncContractServices — thay toàn bộ dịch vụ của hợp đồng khi SỬA hợp đồng.
// Luồng update không tự đụng contract_services nên `runContractEdit` gọi bước này sau khi lưu thông tin hợp đồng — giống
// useSyncContractCustomers. Đợt 10b: MỘT lời gọi `replace_contract_services_v1` (SECURITY INVOKER: RLS và trigger như ghi
// thẳng; khoá tư vấn theo hợp đồng) xoá mọi dòng cũ rồi chèn đúng danh sách trong form (loại điện, đơn giá, chỉ số đầu…)
// trong một giao dịch: hoặc chưa ghi gì, hoặc đã ghi đủ. Dùng pha `reconciling` của thao tác nguyên tử (máy chủ không so bộ
// trước như CAS của phần khách; `runContractEdit` tự đọc lại và so với lúc mở form): không chờ 2 phút,
// đọc lại thấy còn nguyên như lúc mở form thì gửi lại ngay, khớp đích thì xong, bị từ chối rõ thì `rejected`. `skipDelete` không
// còn nghĩa (hàm luôn thay nguyên tử). Không gửi organization_id: trigger suy công ty từ hợp đồng.
// =============================================

type ContractServiceTarget = { service_id: string; unit_price: number; initial_reading: number | null };
type ReplaceContractServicesRpc = (name: "replace_contract_services_v1", args: { p_contract_id: string; p_services: ContractServiceTarget[] }) =>
  PromiseLike<{ data: unknown; error: unknown }>;
export const useSyncContractServices = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      contractId,
      services,
      onPhase,
    }: {
      contractId: string;
      services: Array<{
        service_id: string;
        unit_price: number;
        initial_reading?: number | null;
      }>;
    } & ContractRelationWriteProgress) => {
      const sent: ContractServiceTarget[] = services.map((s) => ({
        service_id: s.service_id,
        unit_price: s.unit_price,
        initial_reading: s.initial_reading ?? null,
      }));
      // Chỉ cần lúc lưu: không kéo thêm module vào gói tải trang.
      const { repeatableWrite } = await import("@/lib/recordWriteOutcome");
      onPhase?.("reconciling");
      await repeatableWrite("lưu dịch vụ của hợp đồng", async () => {
        const client = supabase as unknown as { rpc: ReplaceContractServicesRpc };
        const { data, error } = await client.rpc("replace_contract_services_v1", { p_contract_id: contractId, p_services: sent });
        // Từ chối rõ đi nguyên (giữ mã lỗi) để `runContractEdit` đặt pha `rejected`; cả giao dịch đã lùi.
        if (error) throw error;
        // Biên nhận phải khớp ĐÚNG bộ đã gửi: đúng số dòng, mã dòng là chuỗi không trùng, đúng hợp đồng, cùng dịch vụ / đơn giá /
        // chỉ số đầu. Lệch hay sai dạng ⇒ chưa rõ (pha giữ `reconciling`, lần bấm sau đọc lại).
        const rows: unknown[] = Array.isArray(data) ? data : [];
        const ids = rows.map(row => (row && typeof row === "object" ? (row as { id?: unknown }).id : undefined));
        let same = false;
        try {
          same = Array.isArray(data) && rows.length === sent.length
            && ids.every(id => typeof id === "string" && id !== "") && new Set(ids).size === ids.length
            && rows.every(row => (row as { contract_id?: unknown }).contract_id === contractId)
            && sameContractServices(rows as ContractServiceTarget[], sent);
        } catch { same = false; /* Đơn giá rỗng / sai dạng: financialReadNumber ném, coi là biên nhận lệch. */ }
        if (!same) throw new FinancialWorkflowError("Chưa xác nhận được đầy đủ dịch vụ của hợp đồng.", "unknown", [], new TypeError("Mismatched contract services receipt"));
      });
      onPhase?.("done");
    },
    onSuccess: (_data, vars) => {
      queryClient.invalidateQueries({ queryKey: ["contracts"] });
      queryClient.invalidateQueries({ queryKey: ["contracts", vars.contractId] });
    },
  });
};

// =============================================
// useDeleteContract — Delete contract (check financial records first)
// Requirements: 10.1, 10.2, 10.3
// =============================================

export const useDeleteContract = () => {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (contractId: string) => {
      const user = await getSessionUser();
      if (!user) throw new Error("Not authenticated");

      // Check for associated invoices
      const { data: invoices, error: invoicesError } = await supabase
        .from("invoices")
        .select("id")
        .eq("contract_id", contractId)
        .limit(1);

      if (invoicesError) throw invoicesError;
      if (financialReadRows(invoices).length > 0) {
        throw new Error(
          "Không thể xóa hợp đồng đã có hoá đơn hoặc bản ghi thanh lý"
        );
      }

      // Check for associated termination records
      const { data: terminations, error: terminationsError } = await supabase
        .from("contract_terminations")
        .select("id")
        .eq("contract_id", contractId)
        .limit(1);

      if (terminationsError) throw terminationsError;
      if (financialReadRows(terminations).length > 0) {
        throw new Error(
          "Không thể xóa hợp đồng đã có hoá đơn hoặc bản ghi thanh lý"
        );
      }

      // Soft-delete the contract
      const { data: deleted, error } = await supabase
        .from("contracts")
        .update({ deleted_at: new Date().toISOString() } as any)
        .eq("id", contractId)
        .is("deleted_at", null)
        .select("id, contract_number, deleted_at")
        .maybeSingle();

      if (error) throw error;
      if (!deleted || deleted.id !== contractId || typeof deleted.deleted_at !== "string" || !Number.isFinite(Date.parse(deleted.deleted_at))) {
        throw new Error("Chưa xác nhận được kết quả xóa hợp đồng. Tải lại danh sách để kiểm tra.");
      }
      return deleted;
    },
    onSuccess: (deleted) => {
      queryClient.invalidateQueries({ queryKey: ["contracts"] });
      toast.success(`Đã xóa hợp đồng ${deleted.contract_number || deleted.id.slice(0, 8)}.`);
    },
    onError: (error: any) => {
      console.error("Error deleting contract:", error);
      const feedback = friendlyError(error, 'Không xóa được hợp đồng', { operation: 'xóa hợp đồng' });
      toast.error(feedback.title, { description: feedback.description });
    },
  });
};

// =============================================
// Legacy exports — backward compatibility for existing consumers
// These will be removed once all consumers are migrated
// =============================================

import type { Database } from "@/integrations/supabase/types";
import { useToast } from "@/hooks/use-toast";
import type { PaginatedData } from "@/hooks/usePagination";

type ContractRow = Database["public"]["Tables"]["contracts"]["Row"];
type ContractUpdate = Database["public"]["Tables"]["contracts"]["Update"];

/** @deprecated Use the new useContracts() instead */
export interface ContractFilters {
  status?: string;
  tenant_id?: string;
  room_id?: string;
  search?: string;
}

/** @deprecated */
export interface ContractPaginationParams {
  page?: number;
  pageSize?: number;
}

/** @deprecated */
export interface ContractTenantWithRelations {
  id: string;
  tenant_id: string;
  is_representative: boolean;
  move_in_date: string | null;
  tenant: {
    id: string;
    full_name: string;
    phone: string;
    email: string | null;
  };
}

/** @deprecated */
export interface LegacyContractWithRelations extends ContractRow {
  tenant?: {
    id: string;
    full_name: string;
    phone: string;
    email: string | null;
  };
  room?: {
    id: string;
    name: string;
    code: string | null;
    building: {
      id: string;
      name: string;
      code: string | null;
    };
  };
  contract_services?: Array<{
    id: string;
    service_id: string;
    unit_price: number;
    initial_reading: number | null;
    service: {
      id: string;
      name: string;
      type: string;
      unit: string;
    };
  }>;
  contract_tenants?: ContractTenantWithRelations[];
}

/** @deprecated */
export interface ContractTenantData {
  tenant_id: string;
  is_representative: boolean;
  move_in_date?: string;
}

/** @deprecated */
export interface CreateContractData {
  tenant_id: string;
  room_id?: string;
  signed_date: string;
  start_date: string;
  start_billing_date?: string;
  end_date: string;
  rent_price: number;
  payment_cycle: string;
  total_deposit: number;
  deposit_paid?: number;
  initial_electricity_reading?: number;
  initial_water_reading?: number;
  notes?: string;
  services?: Array<{
    service_id: string;
    unit_price: number;
    initial_reading?: number;
  }>;
  contract_template_id?: string;
  invoice_template_id?: string;
  discounts?: Array<{
    month: number;
    amount: number;
    reason?: string;
  }>;
  contract_file_url?: string;
  tenants?: ContractTenantData[];
}

const LEGACY_CONTRACT_SELECT = `
  *,
  tenant:tenants!contracts_tenant_id_fkey (
    id, full_name, phone, email
  ),
  room:rooms!contracts_room_id_fkey (
    id, name, code,
    building:buildings!rooms_building_id_fkey (
      id, name, code
    )
  ),
  contract_tenants (
    id, tenant_id, is_representative, move_in_date,
    tenant:tenants!left (
      id, full_name, phone, email
    )
  )
`;

/** @deprecated Use useContracts() instead */
export const useContractsLegacy = (
  filters?: {
    status?: string | string[];
    tenant_id?: string;
    room_id?: string;
  },
  // options.enabled: gate fetch cho caller mount SẴN khi chưa cần (dialog đóng,
  // chưa chọn phòng). Không có filter thì đây là `select *` TOÀN BỘ contracts
  // kèm `count: exact` — đắt nhất trong các query của form thu/chi. Default true.
  options?: { enabled?: boolean },
) => {
  return useQuery({
    enabled: options?.enabled ?? true,
    queryKey: ["contracts-legacy", filters],
    queryFn: async (): Promise<LegacyContractWithRelations[]> => {
      const user = await getSessionUser();
      if (!user) throw new Error("Not authenticated");

      // HĐ đã xoá mềm KHÔNG được lọt ra: writer canonical lọc `deleted_at IS
      // NULL` nên nếu form Thu/Chi tự gắn một HĐ đã xoá (effect auto-prefill chỉ
      // nhìn status='ACTIVE'), phiếu bị từ chối bằng 42501 "Hợp đồng không thuộc
      // toà/tổ chức của phiếu" — thông báo không hề nhắc tới việc HĐ đã bị xoá,
      // và người dùng không có cách nào tự gỡ. Đo được 29/07/2026 trên phòng
      // A101 DEMO (HD-2026-00016 status=ACTIVE, deleted_at=28/07).
      let query = supabase
        .from("contracts")
        .select(LEGACY_CONTRACT_SELECT, { count: "exact" })
        .is("deleted_at", null)
        .order("created_at", { ascending: false });

      if (filters?.status) {
        query = Array.isArray(filters.status)
          ? query.in("status", filters.status as any)
          : query.eq("status", filters.status as any);
      }
      if (filters?.tenant_id) query = query.eq("tenant_id", filters.tenant_id);
      if (filters?.room_id) query = query.eq("room_id", filters.room_id);

      const { data, error } = await query;
      if (error) {
        // KHÔNG nuốt lỗi: throw để React Query retry thay vì cache "rỗng-thành-công".
        // Caller (IncomeExpenseForm) đã default `= []` nên không vỡ UI khi lỗi.
        console.error("useContractsLegacy error:", error);
        throw error;
      }
      if (!Array.isArray(data)) throw new TypeError('Chưa xác nhận được danh sách hợp đồng của phòng. Tải lại để kiểm tra.');
      return data as unknown as LegacyContractWithRelations[];
    },
  });
};

// LƯU Ý: useExtendContract / useTransferContract / useTerminateContract đã bị XOÁ.
// Chúng tạo bản ghi contract_extensions DRAFT (extension_type SIMPLE, ngày bogus) /
// contract_terminations PENDING_APPROVAL mà không UI nào duyệt được → gia hạn/thanh lý
// từ trang chi tiết HĐ thành no-op âm thầm. Dùng RenewDialog/TerminateDialog (RPC
// renew_contract / terminate_contract_*) trong src/hooks/useContractOperations.ts.

type OpenInvoiceRow = Database["public"]["Tables"]["invoices"]["Row"];
type EffectiveRow = Database["public"]["Functions"]["invoice_effective_outstanding_v1"]["Returns"][number];

export type ContractDebtRow = OpenInvoiceRow & {
  total_amount: number;
  paid_amount: number;
  remaining_amount: number;
  effective_outstanding: number;
  amount_due: number;
};

/** Giữ từng hóa đơn trong lịch sử, chỉ cộng một lần khoản kéo qua nhiều kỳ. */
export const useUnpaidInvoices = (contractId?: string) => {
  return useQuery({
    queryKey: ["unpaid-invoices", contractId],
    queryFn: async () => {
      if (!contractId) return [];
      const user = await getSessionUser();
      if (!user) throw new Error("Not authenticated");

      const data = await fetchAllRows<OpenInvoiceRow>((from, to) => supabase
        .from("invoices")
        .select("*")
        .eq("contract_id", contractId)
        .in("status", ["APPROVED", "OVERDUE", "PARTIAL_PAID"])
        .is("deleted_at", null)
        .order("id", { ascending: true })
        .range(from, to), { label: "contracts.unpaid-invoices" });
      const invoices = financialReadRows(data).map(invoice => ({
        ...invoice,
        total_amount: financialReadNumber(invoice.total_amount),
        paid_amount: financialReadNumber(invoice.paid_amount),
        remaining_amount: financialReadNumber(invoice.remaining_amount),
      }));
      const open = invoices.filter(row => row.total_amount > row.paid_amount);
      for (const row of open) {
        const sources = row.previous_debt_sources ?? [];
        const total = Array.isArray(sources) ? previousDebtSourceTotal(sources) : null;
        if (total === null || Math.abs(total - financialReadNumber(row.previous_debt ?? 0)) >= 0.01) {
          throw new Error("Công nợ chuyển kỳ thiếu hoặc lệch nguồn. Hãy đối chiếu trước khi quyết toán.");
        }
      }
      const hasTransfer = open.some(row => Array.isArray(row.previous_debt_sources) &&
        row.previous_debt_sources.some(src => src && typeof src === "object" && !Array.isArray(src) && src.type === "invoice"));
      const owed = new Map<string, number>();
      if (hasTransfer) {
        // Gửi cả tập cho mỗi trang. Chia nhỏ đầu vào sẽ cắt liên kết nợ ở ranh giới trang.
        const ids = open.map(row => row.id);
        const rows = await fetchAllRows<EffectiveRow>((from, to) => supabase
          .rpc("invoice_effective_outstanding_v1", { p_invoice_ids: ids })
          .order("invoice_id").range(from, to), { label: "contracts.effective-debt" });
        const index = new Map(open.map(row => [row.id, row]));
        const mismatch = new Error("Công nợ đã thay đổi hoặc thiếu hóa đơn. Hãy tải lại trước khi quyết toán.");
        if (!rows || index.size !== ids.length || rows.length !== ids.length) throw mismatch;
        for (const row of rows) {
          const invoice = index.get(row.invoice_id);
          const amount = financialReadNumber(row.effective_outstanding);
          if (!invoice || owed.has(row.invoice_id) || amount < 0 ||
              financialReadNumber(row.remaining_amount) !== invoice.remaining_amount) throw mismatch;
          owed.set(row.invoice_id, amount);
        }
      }
      return invoices.map((invoice): ContractDebtRow => {
        const amount = owed.get(invoice.id) ?? Math.max(0, invoice.total_amount - invoice.paid_amount);
        return { ...invoice, effective_outstanding: amount, amount_due: amount };
      });
    },
    enabled: !!contractId,
  });
};

/** @deprecated */
export const useUploadContractFile = () => {
  return useMutation({
    mutationFn: async ({
      file,
      contractId,
    }: {
      file: File;
      contractId?: string;
    }) => {
      const user = await getSessionUser();
      if (!user) throw new Error("Not authenticated");

      const timestamp = Date.now();
      const fileName = `${contractId || timestamp}_${file.name}`;
      const filePath = `${user.id}/${fileName}`;

      const { data, error } = await supabase.storage
        .from("contract-files")
        .upload(filePath, file, { cacheControl: "3600", upsert: false });

      if (error) throw error;

      const {
        data: { publicUrl },
      } = supabase.storage.from("contract-files").getPublicUrl(data.path);

      return {
        path: data.path,
        url: publicUrl,
        fileName: file.name,
        fileSize: file.size,
        fileType: file.name.split(".").pop(),
      };
    },
    onError: (error: any) => {
      toast.error(error?.message || "Có lỗi xảy ra khi tải file lên");
    },
  });
};

/** @deprecated */
export interface TerminationWithRelations {
  id: string;
  user_id: string;
  contract_id: string;
  termination_type: string;
  termination_date: string;
  actual_move_out_date: string;
  status: string;
  outstanding_debt: number;
  prorated_rent: number;
  prorated_services: number;
  early_termination_fee: number;
  damage_fee: number;
  damage_description: string | null;
  cleaning_fee: number;
  other_fees: number;
  other_fees_description: string | null;
  total_deductions: number;
  refund_amount: number;
  total_deposit: number;
  notes: string | null;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
  contract?: LegacyContractWithRelations;
}

/** @deprecated */
export const usePendingTerminations = () => {
  return useQuery({
    queryKey: ["pending-terminations"],
    queryFn: async () => {
      const user = await getSessionUser();
      if (!user) throw new Error("Not authenticated");

      const { data, error } = await supabase
        .from("contract_terminations")
        .select(
          `
          *,
          contract:contracts(
            *,
            tenant:tenants(id, full_name, phone, email),
            room:rooms(id, name, code, building:buildings(id, name, code)),
          )
        `
        )
        .in("status", ["DRAFT", "PENDING_APPROVAL"])
        .order("created_at", { ascending: false });

      if (error) throw error;
      return (data || []) as unknown as TerminationWithRelations[];
    },
  });
};

/** @deprecated */
export const useApproveTermination = () => {
  const queryClient = useQueryClient();
  const { toast: legacyToast } = useToast();

  return useMutation({
    mutationFn: async (data: {
      termination_id: string;
      /** @deprecated Writer canonical tự suy từ termination — tham số bị BỎ QUA. */
      contract_id?: string;
      /** @deprecated Writer canonical đọc `refund_amount` GENERATED — bị BỎ QUA. */
      refund_amount?: number;
      /** @deprecated Sổ quỹ do kế toán chọn khi duyệt phiếu — bị BỎ QUA. */
      payment_method?: string;
      notes?: string;
    }) => {
      // CHỈ CÒN MỘT WRITER. Writer server-side làm atomic 5 bước (duyệt hồ sơ →
      // TERMINATED hợp đồng → COMPLETED → phiếu thu/chi NHÁP → trả phòng) trong
      // một transaction.
      //
      // ĐÃ XOÁ fallback client (Slice −1 · §−1.8): khi RPC trả "tín hiệu
      // fallback", hook này từng TỰ LÀM tiếp bằng REST — UPDATE
      // `contract_terminations` → APPROVED, UPDATE `contracts` → TERMINATED,
      // UPDATE → COMPLETED + `refund_date`, rồi INSERT vào `public.cash_book`.
      // `to_regclass('public.cash_book')` là NULL: **bảng đó không tồn tại**. Và
      // bốn lệnh REST đó KHÔNG nằm trong một transaction, nên bước cuối vỡ khi
      // ba bước đầu ĐÃ COMMIT ⇒ hợp đồng thành TERMINATED, hồ sơ thành COMPLETED
      // với `refund_date` (⇒ trang /deposits hiện tick xanh "Đã hoàn") mà KHÔNG
      // có một phiếu tiền nào ở đâu cả. Đó là writer thứ tư, nằm ngoài mọi mô
      // hình, và nó "tự chữa" bằng cách ghi bừa từ trình duyệt.
      //
      // Luật thay thế: RPC lỗi thì LỖI HIỆN RA cho người dùng. Trình duyệt tuyệt
      // đối không ghi thay tiền.
      const canonical = await supabase.rpc("approve_contract_termination_v1", {
        p_termination_id: data.termination_id,
        p_note: data.notes ?? undefined,
      });
      if (canonical.error) {
        const err = canonical.error as { code?: string | null; message?: string | null };
        if (isCanonicalFallbackSignal(err)) {
          // Writer chưa deploy / rollout OFF. Trước đây đây là cửa vào fallback;
          // nay là lỗi cứng — KHÔNG có đường ghi tiền nào khác được phép.
          throw new Error(
            "Chưa duyệt được thanh lý: hàm duyệt thanh lý trên server chưa sẵn sàng " +
              "(approve_contract_termination_v1). Vui lòng báo kỹ thuật — KHÔNG có " +
              "đường ghi tay nào thay thế, ghi tay sẽ làm mất phiếu tiền.",
          );
        }
        throw canonical.error;
      }
      return { success: true };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["contracts"] });
      queryClient.invalidateQueries({ queryKey: ["pending-terminations"] });
      queryClient.invalidateQueries({ queryKey: ["rooms"] });
      legacyToast({
        title: "Hợp đồng đã được thanh lý thành công",
      });
    },
    onError: (error: Error) => {
      legacyToast({
        variant: "destructive",
        title: "Có lỗi xảy ra khi duyệt thanh lý",
        description: error.message,
      });
    },
  });
};

/** @deprecated */
export const useRejectTermination = () => {
  const queryClient = useQueryClient();
  const { toast: legacyToast } = useToast();

  return useMutation({
    mutationFn: async (data: {
      termination_id: string;
      rejection_reason?: string;
    }) => {
      const user = await getSessionUser();
      if (!user) throw new Error("Not authenticated");

      // Canonical reject (mirror legacy: về DRAFT + prefix lý do), fallback cũ.
      const canonical = await supabase.rpc("reject_contract_termination_v1", {
        p_termination_id: data.termination_id,
        p_reason: data.rejection_reason ?? undefined,
      });
      if (!canonical.error) return { success: true };
      if (!isCanonicalFallbackSignal(canonical.error)) throw canonical.error;

      const { error } = await supabase
        .from("contract_terminations")
        .update({
          status: "DRAFT",
          notes: data.rejection_reason
            ? `[Từ chối] ${data.rejection_reason}`
            : undefined,
        })
        .eq("id", data.termination_id)
        ;

      if (error) throw error;
      return { success: true };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["contracts"] });
      queryClient.invalidateQueries({ queryKey: ["pending-terminations"] });
      legacyToast({
        title: "Yêu cầu thanh lý đã bị từ chối",
      });
    },
    onError: (error: Error) => {
      legacyToast({
        variant: "destructive",
        title: "Có lỗi xảy ra. Vui lòng thử lại",
        description: error.message,
      });
    },
  });
};

/** @deprecated */
export interface BulkContractImportRow {
  room_name: string;
  tenant_name: string;
  tenant_phone: string;
  signed_date: string;
  start_date: string;
  end_date: string;
  rent_price: number;
  payment_cycle?: string;
  start_billing_date?: string;
  total_deposit?: number;
  deposit_paid?: number;
  notes?: string;
}

/** @deprecated */
export const useBulkCreateContracts = () => {
  const queryClient = useQueryClient();
  const { selectedOrganizationId } = useOrganization();

  return useMutation({
    mutationFn: async ({
      building_id,
      contracts: rows,
    }: {
      building_id: string;
      contracts: BulkContractImportRow[];
    }) => {
      const user = await getSessionUser();
      if (!user) throw new Error("Not authenticated");

      const { data: rooms, error: roomsError } = await supabase
        .from("rooms")
        .select("id, name, code")
        .eq("building_id", building_id)
        .is("deleted_at", null);

      if (roomsError || !rooms) throw new Error("Không thể tải danh sách căn hộ");

      const { data: existingTenants, error: tenantsError } = await supabase
        .from("tenants")
        .select("id, full_name, phone")
        .is("deleted_at", null);
      if (tenantsError || !existingTenants) throw new Error("Không thể tải danh sách khách hàng");

      const results = {
        success: 0,
        failed: 0,
        errors: [] as Array<{ row: number; message: string }>,
        createdIds: [] as Array<{ row: number; id: string }>,
      };

      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const rowNum = i + 2;

        try {
          const room = rooms.find(
            (r) =>
              r.name?.toLowerCase() === row.room_name.toLowerCase() ||
              r.code?.toLowerCase() === row.room_name.toLowerCase()
          );
          if (!room) {
            results.errors.push({
              row: rowNum,
              message: `Không tìm thấy căn hộ "${row.room_name}"`,
            });
            results.failed++;
            continue;
          }

          let tenantId: string;
          const existingTenant = existingTenants?.find(
            (t) => t.phone === row.tenant_phone
          );

          if (existingTenant) {
            tenantId = existingTenant.id;
          } else {
            const { data: newTenant, error: tenantError } = await supabase
              .from("tenants")
              .insert(withOrgAll([
                {
                  user_id: user.id,
                  full_name: row.tenant_name,
                  phone: row.tenant_phone,
                },
              ], selectedOrganizationId))
              .select()
              .single();

            if (tenantError || !newTenant) {
              results.errors.push({
                row: rowNum,
                message: `Không thể tạo khách hàng: ${friendlyError(tenantError, 'Không thể tạo khách hàng').description}`,
              });
              results.failed++;
              continue;
            }
            tenantId = newTenant.id;
            existingTenants?.push({
              id: newTenant.id,
              full_name: row.tenant_name,
              phone: row.tenant_phone,
            });
          }

          const contractInsert: any = {
            user_id: user.id,
            tenant_id: tenantId,
            room_id: room.id,
            signed_date: row.signed_date,
            start_date: row.start_date,
            end_date: row.end_date,
            rent_price: row.rent_price,
            payment_cycle: row.payment_cycle || "MONTHLY",
            total_deposit: row.total_deposit || 0,
            deposit_paid: row.deposit_paid || 0,
            notes: row.notes,
            status: "ACTIVE",
          };

          const { data: contract, error: contractError } = await supabase
            .from("contracts")
            .insert(withOrgAll([contractInsert], selectedOrganizationId))
            .select()
            .single();

          if (contractError || !contract) {
            results.errors.push({
              row: rowNum,
              message: `Lỗi tạo hợp đồng: ${friendlyError(contractError, 'Không thể tạo hợp đồng').description}`,
            });
            results.failed++;
            continue;
          }

          results.createdIds.push({ row: rowNum, id: contract.id });
          const { error: relationError } = await supabase.from("contract_tenants").insert(withOrgAll([
            {
              contract_id: contract.id,
              tenant_id: tenantId,
              is_representative: true,
              move_in_date: row.start_date,
            },
          ], selectedOrganizationId));
          assertImportedContractRelations(contract.id, relationError, null);

          results.success++;
        } catch (e: any) {
          const createdId = results.createdIds.find(item => item.row === rowNum)?.id;
          results.errors.push({
            row: rowNum,
            message: createdId
              ? `Hợp đồng ${createdId} đã tạo nhưng các bước liên quan chưa hoàn tất. Kiểm tra bản ghi này trước khi nhập lại.`
              : friendlyError(e, 'Chưa hoàn tất dòng nhập hợp đồng').description,
          });
          results.failed++;
        }
      }

      return results;
    },
    onSuccess: (results) => {
      queryClient.invalidateQueries({ queryKey: ["contracts"] });
      queryClient.invalidateQueries({ queryKey: ["rooms"] });
      if (results.failed > 0) {
        toast.error(`Đã nhập ${results.success} hợp đồng; ${results.failed} dòng cần kiểm tra. Đối chiếu ID hợp đồng đã tạo trước khi nhập lại.`);
      } else if (results.success > 0) {
        toast.success(
          `Đã tạo ${results.success} hợp đồng.${results.failed > 0 ? ` ${results.failed} thất bại.` : ""}`
        );
      }
    },
    onError: (error: any) => {
      const feedback = friendlyError(error, 'Không thể nhập hợp đồng');
      toast.error(feedback.title, { description: feedback.description });
    },
  });
};

/** @deprecated */
export const useEstimateTerminationCosts = () => {
  return useMutation({
    mutationFn: async (data: {
      contract_id: string;
      move_out_date: string;
      damage_fee?: number;
      cleaning_fee?: number;
      early_termination_fee?: number;
      other_fees?: number;
    }) => {
      const user = await getSessionUser();
      if (!user) throw new Error("Not authenticated");

      const { data: contract, error: contractError } = await supabase
        .from("contracts")
        .select(
          `*, contract_services(*, service:services(*))`
        )
        .eq("id", data.contract_id)
        .single();

      if (contractError || !contract) throw new Error("Contract not found");

      const { data: unpaidInvoices } = await supabase
        .from("invoices")
        .select("*")
        .eq("contract_id", data.contract_id)
        .in("status", ["APPROVED", "OVERDUE", "PARTIAL_PAID"] as any)
        .is("deleted_at", null);

      const moveOutDate = new Date(data.move_out_date);
      const contractEndDate = new Date(contract.end_date);
      const isEarlyTermination = moveOutDate < contractEndDate;
      const daysEarly = isEarlyTermination
        ? Math.ceil(
            (contractEndDate.getTime() - moveOutDate.getTime()) /
              (1000 * 60 * 60 * 24)
          )
        : 0;

      const monthlyRent = contract.rent_price || 0;
      const daysInMonth = new Date(
        moveOutDate.getFullYear(),
        moveOutDate.getMonth() + 1,
        0
      ).getDate();
      const dailyRentRate = monthlyRent / daysInMonth;
      const dayOfMonth = moveOutDate.getDate();
      const proratedRent = Math.round(dailyRentRate * dayOfMonth);

      let outstandingDebt = 0;
      if (unpaidInvoices) {
        for (const inv of unpaidInvoices) {
          const remaining = inv.total_amount - (inv.paid_amount || 0);
          if (remaining > 0) outstandingDebt += remaining;
        }
      }

      const totalFees =
        (data.early_termination_fee || 0) +
        (data.damage_fee || 0) +
        (data.cleaning_fee || 0) +
        (data.other_fees || 0);

      const totalDeductions = outstandingDebt + proratedRent + totalFees;
      const totalDeposit = contract.total_deposit || 0;
      const refundAmount = totalDeposit - totalDeductions;

      return [
        {
          contract_id: contract.id,
          contract_number: contract.contract_number || "",
          total_deposit: totalDeposit,
          outstanding_debt: outstandingDebt,
          prorated_rent: proratedRent,
          prorated_days: dayOfMonth,
          daily_rent_rate: Math.round(dailyRentRate),
          prorated_services: 0,
          total_fees: totalFees,
          total_deductions: totalDeductions,
          refund_amount: refundAmount,
          is_early_termination: isEarlyTermination,
          days_early: daysEarly,
        },
      ];
    },
    onError: (error: any) => {
      toast.error(error?.message || "Có lỗi xảy ra khi tính toán");
    },
  });
};
