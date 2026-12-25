import {financialReadNumber,financialReadRows} from '@/lib/financialReadValidation';
import { enrichIncomeExpenseDetails } from "./detailRead";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { readsBetweenBatches } from "@/lib/moneyBatch";
import { NGUON_CHENH_LECH_CHOT_SO, NGUON_CHUYEN_SO, VOUCHER_SOURCES } from "@/lib/voucherSources";
import { phieuTongKhop, trangThaiDangLoc } from "@/lib/thuChi/boLoc";
import { batBuoc } from "@/lib/queryGuard";
import { monthToStartDate, monthToEndDate } from "@/lib/monthPeriod";
import { getAllIeTypesCached, type IeTypeLite } from "@/lib/ieTypesCache";
import { AMOUNT_SEARCH_TOLERANCE } from "@/lib/roomCodeSearch";
import { fetchAllRows } from "@/lib/supabaseFetchAll";
import { hydrateReservationCreators } from "./reservationCreators";
import { hydratePayeeNames } from "./payeeNames";
import { hydrateIncomeExpenseSupplements } from './supplements';
import type {
  IncomeExpenseFilters,
  IncomeExpenseWithRelations,
  IncomeExpenseAuditLog,
  IncomeExpenseBatchSummary,
} from "./types";

// --- Helpers ---

// Resolve filter hạng mục (income_type_id/expense_type_id) → tập type_id "sibling"
// cùng (name, type). Trả null nếu không có filter hạng mục; [] nếu có filter
// nhưng không type nào khớp (caller trả rỗng ngay).
//
// TRƯỚC ĐÂY hàm này còn join thêm income_expense_items để ra danh sách voucher_id
// rồi caller `.in("id", [...])`. Với hạng mục có hàng trăm phiếu (vd "Thu tiền
// hoá đơn") danh sách UUID làm URL GET dài chục KB → PostgREST trả 400 → list
// rỗng oan. Nay chỉ trả type_id (tập NHỎ) để caller lọc qua embedded inner-join
// `income_expense_items!inner` — xem ITEM_TYPE_INNER_JOIN / planItemFilters.
//
// Tương thích rollout: migration canonical đã chuyển mọi item sang một type_id
// theo tổ chức. Vẫn expand sibling trong thời gian các phiên/catalog cũ có thể
// tồn tại, nhưng DB unique mới là nguồn bảo đảm tính duy nhất lâu dài.
async function getItemTypeSiblingIds(
  filters: Pick<
    IncomeExpenseFilters,
    "income_type_id" | "expense_type_id" | "type_category"
  >
): Promise<string[] | null> {
  const selectedIds: string[] = [];
  if (filters.income_type_id) selectedIds.push(filters.income_type_id);
  if (filters.expense_type_id) selectedIds.push(filters.expense_type_id);
  const hasCategory = !!filters.type_category;
  if (selectedIds.length === 0 && !hasCategory) return null;

  // Bản cũ bắn 1+N query income_expense_types mỗi lần chạy (và chạy trong CẢ 3
  // queryFn list/stats/batches) → burst nghẽn pool. Giờ resolve thuần JS trên
  // cache 1-fetch (ieTypesCache, TTL 5', RLS áp như cũ) — giữ nguyên ngữ nghĩa
  // match exact của .eq().
  const allTypes: IeTypeLite[] = await getAllIeTypesCached();

  // --- Lọc theo NHÓM (Loại): mọi type_id có category khớp (mọi user, không cần
  // expand sibling vì đã match trực tiếp chuỗi category). ---
  let categoryIds: Set<string> | null = null;
  if (hasCategory) {
    categoryIds = new Set(
      allTypes
        .filter((t) => t.category === filters.type_category)
        .map((t) => t.id)
    );
    if (categoryIds.size === 0) return [];
  }

  // --- Lọc theo hạng mục cụ thể (income_type_id/expense_type_id) ---
  let siblingIds: Set<string> | null = null;
  if (selectedIds.length > 0) {
    // Bước 1: resolve selected ids → (name, type)
    const byId = new Map(allTypes.map((t) => [t.id, t]));
    const selRows = selectedIds
      .map((id) => byId.get(id))
      .filter((t): t is IeTypeLite => !!t);
    if (selRows.length === 0) return [];

    // Bước 2: expand sang tất cả type_id cùng (name, type)
    const expandedIds = new Set<string>(selectedIds);
    for (const row of selRows) {
      for (const t of allTypes) {
        if (t.type === row.type && t.name === row.name) expandedIds.add(t.id);
      }
    }
    siblingIds = expandedIds;
  }

  // --- Kết hợp: cả 2 = GIAO; chỉ 1 = tập đó; không có = null. ---
  if (siblingIds && categoryIds) {
    return Array.from(siblingIds).filter((id) => categoryIds!.has(id));
  }
  if (siblingIds) return Array.from(siblingIds);
  return Array.from(categoryIds!);
}

// Khoảng ngày của filter "kỳ áp dụng": [đầu-tháng-start, cuối-tháng-end].
// Nếu chỉ có 1 đầu, coi khoảng = đúng tháng đó (start=end).
// Trả null nếu không có filter kỳ.
function periodRangeFromFilters(
  periodStartMonth?: string | null,
  periodEndMonth?: string | null
): { start: string; end: string } | null {
  if (!periodStartMonth && !periodEndMonth) return null;
  const startM = periodStartMonth || periodEndMonth!;
  const endM = periodEndMonth || periodStartMonth!;
  return {
    start: monthToStartDate(startM), // 'YYYY-MM-01'
    end: monthToEndDate(endM), // ngày cuối tháng
  };
}

// Trả về danh sách voucher_id có ÍT NHẤT 1 item mà kỳ áp dụng [start_date,
// end_date] GIAO với khoảng [periodStartMonth, periodEndMonth] (theo tháng).
// Overlap: item.start_date <= cuối-tháng-periodEnd AND item.end_date >= đầu-tháng-periodStart.
// Chỉ xét item CÓ kỳ (item null-period bị loại — "lọc kỳ" ngụ ý item đã gán kỳ).
// Trả null nếu không có filter kỳ; [] nếu có filter nhưng không voucher nào match.
//
// CHỈ dùng cho stats RPC: p_voucher_ids đi qua POST body nên không dính giới
// hạn URL. List/batches lọc kỳ qua embedded inner-join (ITEM_PERIOD_INNER_JOIN)
// thay vì `.in("id", [...])` — cùng bài học URL-400 của ITEM_TYPE_INNER_JOIN.
// fetchAllRows vì bảng item vượt 1000 dòng là danh sách voucher bị cắt âm thầm;
// lỗi tải THROW để React Query hiện lỗi thật, không thành "rỗng" giả.
async function getVoucherIdsByItemPeriod(
  periodStartMonth?: string | null,
  periodEndMonth?: string | null
): Promise<string[] | null> {
  const range = periodRangeFromFilters(periodStartMonth, periodEndMonth);
  if (!range) return null;

  const rows = await fetchAllRows<{ income_expense_id: string }>(
    (from, to) =>
      supabase
        .from("income_expense_items")
        .select("income_expense_id")
        .not("start_date", "is", null)
        .not("end_date", "is", null)
        .lte("start_date", range.end)
        .gte("end_date", range.start)
        .order("id", { ascending: true }) // id PK = order ổn định cho phân trang
        .range(from, to),
    { label: "ie-period-voucher-ids" }
  );
  if (rows === null) {
    throw new Error("getVoucherIdsByItemPeriod: lỗi tải item theo kỳ áp dụng");
  }
  return Array.from(new Set(rows.map((r) => r.income_expense_id)));
}

// Fragment thêm vào select để lọc hạng mục qua embedded INNER join trên
// income_expense_items: phiếu chỉ lọt khi có ≥1 item thuộc type sibling đã chọn.
// Embed KHÔNG nhân đôi dòng cha (PostgREST trả nested) và KHÔNG nhồi UUID vào URL
// → tránh hẳn lỗi 400 "URL quá dài" của cách `.in("id", [hàng trăm id])` cũ.
const ITEM_TYPE_INNER_JOIN =
  ", _itemTypeFilter:income_expense_items!inner(income_expense_type_id)";

// Fragment lọc "kỳ áp dụng" — embed thứ hai với alias RIÊNG: mỗi embed !inner
// là một EXISTS độc lập, giữ đúng ngữ nghĩa GIAO của bản cũ ("có ≥1 item đúng
// hạng mục" VÀ "có ≥1 item giao kỳ" — không bắt buộc cùng 1 item). Trước đây
// nhánh kỳ resolve ra voucher_id rồi `.in("id", [...])` → vừa dính cap 1000 khi
// đếm item, vừa nhồi hàng nghìn UUID vào URL GET (nguồn lỗi 400 đã có án lệ).
const ITEM_PERIOD_INNER_JOIN =
  ", _periodFilter:income_expense_items!inner(start_date, end_date)";

// Kế hoạch lọc cấp item (hạng mục + kỳ áp dụng) cho query income_expenses.
type ItemFilterPlan = {
  // true = filter cấp item chắc chắn rỗng → caller trả kết quả rỗng ngay.
  empty: boolean;
  // null = không lọc hạng mục; ngược lại tập type_id sibling (NHỎ) áp qua
  // embedded inner-join (_itemTypeFilter.income_expense_type_id).
  typeSiblingIds: string[] | null;
  // null = không lọc kỳ; ngược lại khoảng ngày áp lên embed _periodFilter.
  periodRange: { start: string; end: string } | null;
};

// Gộp filter cấp item. Kết hợp hạng mục + kỳ (2 embed inner-join độc lập) trên
// cùng query = GIAO, giữ đúng ngữ nghĩa intersection của bản cũ.
async function planItemFilters(
  filters: IncomeExpenseFilters
): Promise<ItemFilterPlan> {
  const typeSiblingIds = await getItemTypeSiblingIds(filters);
  const periodRange = periodRangeFromFilters(
    filters.period_start_month,
    filters.period_end_month
  );
  const empty = typeSiblingIds !== null && typeSiblingIds.length === 0;
  return { empty, typeSiblingIds, periodRange };
}

// Phần nối thêm vào chuỗi select khi có lọc cấp item.
function itemFilterJoinSelect(plan: ItemFilterPlan): string {
  return (
    (plan.typeSiblingIds !== null ? ITEM_TYPE_INNER_JOIN : "") +
    (plan.periodRange !== null ? ITEM_PERIOD_INNER_JOIN : "")
  );
}

// Áp filter cấp item lên một query income_expenses đã khởi tạo.
function applyItemFilterToQuery<T>(query: T, plan: ItemFilterPlan): T {
  let q = query as any;
  if (plan.typeSiblingIds !== null) {
    q = q.in("_itemTypeFilter.income_expense_type_id", plan.typeSiblingIds);
  }
  if (plan.periodRange !== null) {
    // Item null-period bị loại ("lọc kỳ" ngụ ý item đã gán kỳ). lte/gte với
    // NULL vốn đã false — giữ .not is null cho tường minh ngữ nghĩa.
    q = q
      .not("_periodFilter.start_date", "is", null)
      .not("_periodFilter.end_date", "is", null)
      .lte("_periodFilter.start_date", plan.periodRange.end)
      .gte("_periodFilter.end_date", plan.periodRange.start);
  }
  return q as T;
}

// --- Query Hooks ---

// Options factory dùng chung cho hook + prefetch (src/lib/prefetchPages.ts)
// Nguồn bút toán nội bộ, chỉ còn gửi cho báo cáo không lọc theo trang Thu chi.
const INTERNAL_SOURCES = Object.entries(VOUCHER_SOURCES)
  .filter(([, m]) => m.internal)
  .map(([k]) => k);

/** Phần của câu đọc PostgREST mà các phép lọc dưới đây dùng. */
interface CauLoc {
  eq(column: string, value: unknown): CauLoc;
  neq(column: string, value: unknown): CauLoc;
  gte(column: string, value: unknown): CauLoc;
  lte(column: string, value: unknown): CauLoc;
  in(column: string, values: readonly unknown[]): CauLoc;
  is(column: string, value: boolean | null): CauLoc;
  not(column: string, operator: string, value: unknown): CauLoc;
  or(filters: string): CauLoc;
}
/** Áp một chuỗi phép lọc mà giữ nguyên kiểu của câu đọc. */
const loc = <T>(query: T, ap: (q: CauLoc) => CauLoc): T => ap(query as unknown as CauLoc) as unknown as T;

// Hai cột tính sẵn của bảng phiếu (hàm máy chủ, migration 20261225070946). types.ts sinh từ production nên chưa có hai tên này.
/** Phiếu gắn sổ ảo: bút toán nội bộ, không có tiền ra vào. Phiếu Chưa chi (sổ trống) KHÔNG phải nội bộ. */
const COT_NOI_BO = "phieu_noi_bo";
/** Ngày tiền vào sổ; phiếu chưa vào sổ thì là ngày ghi trên phiếu. */
const COT_NGAY_TIEN = "ngay_tien";
/** Trang Thu chi (luôn gửi `layer`) lọc và xếp theo ngày tiền; chỗ khác vẫn theo ngày ghi trên phiếu. */
const cotNgay = (filters: IncomeExpenseFilters): string => (filters.layer ? COT_NGAY_TIEN : "voucher_date");

/** Cột tính sẵn không nằm trong `*`, phải gọi tên. */
const cotThem = (filters: IncomeExpenseFilters): string => (filters.layer ? `, ${COT_NGAY_TIEN}` : "");

/** Các ô lọc theo dòng phiếu, chung cho danh sách phiếu lẻ, phiếu tổng và phần đếm phiếu chưa vào sổ. */
const locDong = <T>(query: T, filters: IncomeExpenseFilters): T => loc(query, (q) => {
  // Trang Thu chi chỉ nói về tiền thật. Phiếu nội bộ xem ở hồ sơ gốc (hợp đồng, thanh lý, lương) hoặc mở thẳng bằng đường dẫn.
  if (filters.layer) q = q.is(COT_NOI_BO, false);
  // building_ids: mảng toà từ BuildingMultiSelect (khu vực = phím tắt chọn
  // nhóm toà ở UI, đã bung sẵn thành building_ids)
  if (filters.building_ids?.length) q = q.in("building_id", filters.building_ids);
  if (filters.building_id) q = q.eq("building_id", filters.building_id);
  if (filters.room_ids?.length) q = q.in("room_id", filters.room_ids);
  else if (filters.room_id) q = q.eq("room_id", filters.room_id);
  if (filters.start_date) q = q.gte(cotNgay(filters), filters.start_date);
  if (filters.end_date) q = q.lte(cotNgay(filters), filters.end_date);
  if (filters.creator_id) q = q.eq("user_id", filters.creator_id);
  if (filters.amount_target != null) {
    q = q
      .gte("total_amount", filters.amount_target - AMOUNT_SEARCH_TOLERANCE)
      .lte("total_amount", filters.amount_target + AMOUNT_SEARCH_TOLERANCE);
  }
  if (filters.verified_status === "VERIFIED") q = q.not("verified_at", "is", null);
  else if (filters.verified_status === "UNVERIFIED") q = q.is("verified_at", null);
  return q;
});

/** Lọc theo sổ quỹ: account_id (phiếu thường) HOẶC change_account_id (sổ X Thối nhận metadata thối). */
const locSo = <T>(query: T, { account_id: so }: IncomeExpenseFilters): T =>
  loc(query, (q) => (so ? q.or(`account_id.eq.${so},change_account_id.eq.${so}`) : q));

/** Nhóm nguồn sinh phiếu; 'Nhập tay' = phiếu không có nguồn. */
const locNguon = <T>(query: T, { source_group: nhom }: IncomeExpenseFilters): T => loc(query, (q) => {
  if (!nhom) return q;
  if (nhom === "Nhập tay") return q.is("system_source", null);
  const nguon = Object.entries(VOUCHER_SOURCES).filter(([, m]) => m.group === nhom).map(([k]) => k);
  return nguon.length ? q.in("system_source", nguon) : q;
});

/** Phiếu tiền thật còn sống mà tiền chưa vào sổ quỹ: phiếu chi là Chưa chi, phiếu thu là Chờ thu. */
const chuaVaoSo = (q: CauLoc): CauLoc => q
  .neq("approval_status", "CANCELLED")
  .or("posting_mode.is.null,posting_mode.eq.CASHBOOK")
  .or("posting_status.is.null,posting_status.in.(UNPOSTED,REVERSED)");
/**
 * Cột tính của income_expenses (migration 20261225071527): lần chi đang còn trong sổ có cảnh báo. Máy chủ tự lọc và phân trang,
 * không phải gửi danh sách mã phiếu.
 */
const COT_CANH_BAO = "thu_chi_co_canh_bao_v1";
const daVaoSo = (q: CauLoc): CauLoc => q.neq("approval_status", "CANCELLED").eq("posting_status", "POSTED");

/** Lọc theo trạng thái người dùng thấy. CÙNG NGHĨA với suyTrangThai (src/lib/thuChi/hopDong.ts): sửa một nơi thì sửa cả hai. */
const locTrangThai = <T>(query: T, { approval_status: status }: IncomeExpenseFilters): T => loc(query, (q) => {
  if (status === "CHUA_CHI") return chuaVaoSo(q.eq("type", "EXPENSE"));
  if (status === "DA_CHI") return daVaoSo(q.eq("type", "EXPENSE"));
  if (status === "CANH_BAO") return daVaoSo(q.eq("type", "EXPENSE")).is(COT_CANH_BAO, true);
  if (status === "DA_THU") return daVaoSo(q.eq("type", "INCOME"));
  if (status === "DA_HUY") return q.eq("approval_status", "CANCELLED");
  return status === "ALL_ACTIVE" ? q.in("approval_status", ["APPROVED", "UNAPPROVED"]) : q;
});

/** Đọc thẳng dòng để cộng, cho tập phiếu nhỏ (chưa vào sổ, có cảnh báo); fetchAllRows giữ cho không bao giờ cộng thiếu. */
async function docDongTien(filters: IncomeExpenseFilters, label: string, themLoc: <T>(query: T) => T) {
  const itemPlan = await planItemFilters(filters);
  if (itemPlan.empty) return [];
  return fetchAllRows<{ type: string; total_amount: number | string }>((from, to) => {
    const query = supabase
      .from("income_expenses")
      .select(`id, type, total_amount${itemFilterJoinSelect(itemPlan)}`)
      .is("deleted_at", null);
    return themLoc(locDong(locNguon(applyItemFilterToQuery(query, itemPlan), filters), filters))
      .order("id", { ascending: true })
      .range(from, to);
  }, { label });
}

// Cả bốn nguồn chỉ cần đầu phiếu trên trang hiện tại. RPC chi tiết vẫn kiểm
// snapshot và quyền. Lỗi ở bất kỳ nguồn nào đều phải làm truy vấn thất bại.
async function hydrateVoucherPage(rows: IncomeExpenseWithRelations[]) {
  if (!rows.length) return [];
  const [details, creators, supplements, payees] = await Promise.all([
    enrichIncomeExpenseDetails(rows),
    hydrateReservationCreators(rows),
    hydrateIncomeExpenseSupplements(rows),
    hydratePayeeNames(rows),
  ]);
  // Cả bốn hàm đều map theo thứ tự đầu vào.
  return details.map((row, index) => ({
    ...row,
    // Giữ tên hợp lệ từ chi tiết. Phiếu cọc cũ có thể lưu tên rỗng hoặc toàn dấu cách.
    creator_name: row.creator_name?.trim() ? row.creator_name : creators[index]!.creator_name,
    supplements: supplements[index]!.supplements,
    payee_name: payees[index]!.payee_name ?? null,
  }));
}

// — queryKey/queryFn 1 nguồn duy nhất, prefetch lệch key là vô dụng.
export const incomeExpensesListQuery = (
  filters: IncomeExpenseFilters,
  pagination: { page: number; pageSize: number },
  searchQuery?: string,
  organizationId?: string,
) => ({
    queryKey: [
      "income-expenses",
      "list",
      ...(organizationId ? [organizationId] : []),
      filters.building_id,
      filters.building_ids,
      filters.room_id,
      filters.room_ids,
      filters.account_id,
      filters.type,
      filters.start_date,
      filters.end_date,
      filters.approval_status,
      filters.income_type_id,
      filters.expense_type_id,
      filters.type_category,
      filters.creator_id,
      filters.amount_target,
      filters.verified_status,
      filters.layer,
      filters.source_group,
      filters.business_result_only,
      filters.period_start_month,
      filters.period_end_month,
      pagination.page,
      pagination.pageSize,
      searchQuery,
    ],
    queryFn: async (): Promise<{
      data: IncomeExpenseWithRelations[];
      totalCount: number;
    }> => {
      const hasSearch = searchQuery && searchQuery.trim().length > 0;

      // Lọc theo hạng mục item + kỳ áp dụng (nếu có).
      const itemPlan = await planItemFilters(filters);
      if (itemPlan.empty) {
        return { data: [], totalCount: 0 };
      }

      // Build the main query with joins (kèm inner-join lọc hạng mục nếu có)
      let query = supabase
        .from("income_expenses")
        .select(
          `
          *,
          building:buildings!income_expenses_building_id_fkey ( id, name ),
          room:rooms!income_expenses_room_id_fkey ( id, name ),
          tenant:tenants!income_expenses_tenant_id_fkey ( id, full_name ),
          account:accounts!income_expenses_account_id_fkey ( id, name, is_virtual )${cotThem(filters)}${itemFilterJoinSelect(itemPlan)}
        `,
          { count: "exact" }
        )
        .is("deleted_at", null);

      if (organizationId) query = query.eq("organization_id", organizationId);
      query = applyItemFilterToQuery(query, itemPlan);
      query = locTrangThai(query, filters);
      query = locNguon(query, filters);
      query = locDong(query, filters);
      query = locSo(query, filters);
      if (filters.type) {
        query = query.eq("type", filters.type);
      }
      // hermes-parity:begin finance-top-expenses — Hermes chép vùng này, xem infra/hermes-broker/web-parity.json
      // Báo cáo Lợi nhuận: chỉ phiếu có PHẦN hạch toán KQKD > 0 (item-level —
      // phiếu trộn thu HĐ gộp cọc vẫn hiện với phần doanh thu; phiếu thuần cọc
      // và phiếu override không-KQKD bị loại).
      if (filters.business_result_only) {
        query = query.gt("kqkd_amount", 0);
      }
      // hermes-parity:end finance-top-expenses

      // Search SERVER-SIDE: name/code ilike trực tiếp; tenant_name nằm ở bảng
      // join nên resolve trước tenant_id khớp tên rồi OR vào. Trước đây khi
      // search là fetch TOÀN BỘ lịch sử về client (chậm dần theo tuổi dữ liệu
      // + đụng trần max-rows 1000 của PostgREST).
      if (hasSearch) {
        // Bỏ ký tự phá cú pháp or() của PostgREST (dấu phẩy / ngoặc).
        const q = searchQuery!.trim().replace(/[,()]/g, " ").replace(/\s+/g, " ").trim();
        if (q) {
          const { data: tenantRows, error: tenantError } = await supabase
            .from("tenants")
            .select("id")
            .ilike("full_name", `%${q}%`)
            .limit(200);
          if (tenantError) throw tenantError;
          const tenantIds = financialReadRows(tenantRows).map((t) => t.id);
          const ors = [`name.ilike.%${q}%`, `code.ilike.%${q}%`];
          if (tenantIds.length > 0) {
            ors.push(`tenant_id.in.(${tenantIds.join(",")})`);
          }
          query = query.or(ors.join(","));
        }
      }

      query = query.order(cotNgay(filters), { ascending: false })
        .order("id", { ascending: false });

      // Server-side pagination LUÔN áp dụng (kể cả khi search).
      {
        const from = (pagination.page - 1) * pagination.pageSize;
        const to = from + pagination.pageSize - 1;
        query = query.range(from, to);
      }

      const { data: vouchers, error, count } = await query;

      if (error) {
        throw error;
      }

      const selectedRows = financialReadRows(vouchers);
      if (selectedRows.length === 0) {
        return { data: [], totalCount: count || 0 };
      }

      // Map vouchers to IncomeExpenseWithRelations
      const mapped: IncomeExpenseWithRelations[] = selectedRows.map(
        (v: any) => {
          const row: IncomeExpenseWithRelations = {
          id: v.id,
          user_id: v.user_id,
          maker_user_id: v.maker_user_id ?? null,
          // Finance V2 (§12.1): 4 trục + version — thiếu các field này là toàn bộ
          // UI route-aware (dialog 2 nút, badge composite) âm thầm rơi về LEGACY.
          organization_id: v.organization_id ?? null,
          posting_mode: v.posting_mode ?? null,
          posting_status: v.posting_status ?? null,
          review_state: v.review_state ?? null,
          approval_version: Number(v.approval_version ?? 1),
          posting_version: Number(v.posting_version ?? 1),
          code: v.code,
          type: v.type,
          name: v.name,
          building_id: v.building_id,
          building_name: v.building?.name ?? "",
          room_id: v.room_id,
          room_name: v.room?.name ?? null,
          tenant_id: v.tenant_id,
          tenant_name: v.tenant?.full_name ?? null,
          voucher_date: v.voucher_date,
          ngay_tien: v.ngay_tien ?? null,
          total_amount: financialReadNumber(v.total_amount),
          approval_status: v.approval_status,
          approved_by: v.approved_by,
          approved_at: v.approved_at,
          notes: v.notes,
          payer_name: v.payer_name ?? null,
          account_id: v.account_id ?? null,
          account_name: v.account?.name ?? null,
          account_is_virtual: v.account?.is_virtual ?? null,
          system_source: v.system_source ?? null,
          cancellation_kind: v.cancellation_kind ?? null,
          salary_staff_id: v.salary_staff_id ?? null,
          handover_transfer_id: v.handover_transfer_id ?? null,
          commission_kind:
            v.commission_kind === "broker" || v.commission_kind === "sale"
              ? v.commission_kind
              : null,
          shareholder_id: v.shareholder_id ?? null,
          contract_id: v.contract_id ?? null,
          invoice_id: v.invoice_id ?? null,
          attachments: v.attachments ?? [],
          business_result_accounting: v.business_result_accounting ?? null,
          counts_in_business_result: v.counts_in_business_result ?? true,
          kqkd_amount: financialReadNumber(v.kqkd_amount ?? v.total_amount),
          receive_bank_name: v.receive_bank_name ?? null,
          receive_bank_account: v.receive_bank_account ?? null,
          creator_name: v.creator_name ?? null,
          repeat_cycle: v.repeat_cycle ?? 'NONE',
          repeat_infinity: !!v.repeat_infinity,
          repeat_count: Number(v.repeat_count ?? 0),
          repeat_remaining: Number(v.repeat_remaining ?? 0),
          repeat_next_date: v.repeat_next_date ?? null,
          repeat_parent_id: v.repeat_parent_id ?? null,
          verified_at: v.verified_at ?? null,
          verified_by: v.verified_by ?? null,
          verified_by_name: v.verified_by_name ?? null,
          verified_note: v.verified_note ?? null,
          items: [],
          created_at: v.created_at,
          updated_at: v.updated_at,
          };
          // Phiếu ĐỐI ỨNG di sản (Đợt 5): FK trỏ về phiếu gốc, dùng để gộp ẩn
          // hai dòng rời rạc thành một dòng "đã hoàn tác" (voucherReversalGrouping).
          // Gán SAU object literal thay vì khai trong IncomeExpenseWithRelations:
          // cột đã có sẵn trong `select("*")`, còn type dùng chung do file khác
          // sở hữu — tránh đụng độ. Đọc lại qua getReversalOf().
          (row as { reversal_of_income_expense_id?: string | null })
            .reversal_of_income_expense_id =
            v.reversal_of_income_expense_id ?? null;
          return row;
        }
      );

      // Search đã áp dụng server-side ở trên — count là tổng khớp thật.
      return {
        data: await hydrateVoucherPage(mapped),
        totalCount: count || 0,
      };
    },
  });

// options.enabled: trang Phân bổ LN gate list tiền-mặt khi đang ở chế độ DỒN
// TÍCH (mặc định) — list 1000 dòng + items chỉ được đọc ở nhánh !accrualMode.
//
// options.keepPreviousData: OPT-IN, MẶC ĐỊNH TẮT. Chỉ bật ở màn Thu chi (bảng
// phân trang, đổi trang/filter liên tục) để bảng không nhảy về skeleton. TUYỆT
// ĐỐI không bật cho consumer báo cáo tiền chỉ gate bằng isLoading (Phân bổ lợi
// nhuận): giữ-data-cũ ở đó = hiện SỐ KỲ CŨ dưới nhãn kỳ MỚI suốt
// thời gian fetch, không chỉ báo nào.
export const useIncomeExpenses = (
  filters: IncomeExpenseFilters,
  pagination: { page: number; pageSize: number },
  searchQuery?: string,
  options?: { enabled?: boolean; keepPreviousData?: boolean; inlineErrors?: boolean }
) => {
  return useQuery({
    ...incomeExpensesListQuery(filters, pagination, searchQuery),
    meta: options?.inlineErrors ? { errorDisplay: "inline", label: "phiếu thu chi" } : undefined,
    enabled: (options?.enabled ?? true) && readsBetweenBatches,
    placeholderData: options?.keepPreviousData ? keepPreviousData : undefined,
  });
};

export const incomeExpenseStatsQuery = (
  filters: IncomeExpenseFilters,
  businessResultOnly: boolean
) => ({
    queryKey: [
      "income-expenses",
      "stats",
      filters.building_id,
      filters.building_ids,
      filters.room_id,
      filters.room_ids,
      filters.account_id,
      filters.type,
      filters.start_date,
      filters.end_date,
      filters.approval_status,
      filters.income_type_id,
      filters.expense_type_id,
      filters.type_category,
      filters.creator_id,
      filters.amount_target,
      filters.verified_status,
      filters.layer,
      filters.source_group,
      filters.period_start_month,
      filters.period_end_month,
      businessResultOnly,
    ],
    queryFn: async (): Promise<{
      totalIncome: number;
      totalExpense: number;
      difference: number;
      // Tổng MỌI khoản (cash+internal+pending) — trang Phân bổ LN chế độ
      // "gồm cả khoản ngoài KQKD" dùng; trang Thu chi bỏ qua.
      allIncome?: number;
      allExpense?: number;
    }> => {
      const EMPTY_STATS = { totalIncome: 0, totalExpense: 0, difference: 0 };
      const status = filters.approval_status;
      // Phiếu chưa chi và phiếu đã huỷ: không có đồng nào ra vào sổ quỹ.
      if (status === 'CHUA_CHI' || status === 'DA_HUY') return EMPTY_STATS;
      if (status === 'CANH_BAO') {
        const rows = await docDongTien(filters, 'ie-canh-bao', (query) => locSo(locTrangThai(query, filters), filters));
        if (rows === null) throw new Error('Chưa cộng được phiếu có cảnh báo.');
        const totalExpense = rows.reduce((sum, row) => sum + financialReadNumber(row.total_amount), 0);
        return { totalIncome: 0, totalExpense, difference: -totalExpense };
      }
      // Kỳ áp dụng: RPC vẫn cần danh sách voucher_id (p_voucher_ids) — đi qua
      // POST body nên không dính giới hạn URL như `.in()` trên GET.
      const [itemPlan, periodVoucherIds] = await Promise.all([
        planItemFilters(filters),
        getVoucherIdsByItemPeriod(
          filters.period_start_month,
          filters.period_end_month
        ),
      ]);
      if (
        itemPlan.empty ||
        (periodVoucherIds !== null && periodVoucherIds.length === 0)
      ) {
        return EMPTY_STATS;
      }

      // B4: aggregate SERVER-SIDE qua RPC — bản cũ SELECT rồi cộng client-side
      // dính cap 1000 hàng của PostgREST → tenant thật (~1.356 phiếu) bị cộng
      // thiếu âm thầm. RPC SECURITY INVOKER nên RLS vẫn áp per-user như cũ.
      const groupSources =
        filters.source_group && filters.source_group !== 'Nhập tay'
          ? Object.entries(VOUCHER_SOURCES)
              .filter(([, m]) => m.group === filters.source_group)
              .map(([k]) => k)
          : null;
      const { data, error } = await supabase.rpc(
        'get_income_expense_layer_stats',
        {
          p_building_ids: filters.building_ids?.length
            ? filters.building_ids
            : filters.building_id
              ? [filters.building_id]
              : undefined,
          p_room_ids: filters.room_ids?.length
            ? filters.room_ids
            : filters.room_id
              ? [filters.room_id]
              : undefined,
          p_account_id: filters.account_id ?? undefined,
          p_type: status === 'DA_CHI' ? 'EXPENSE' : status === 'DA_THU' ? 'INCOME' : filters.type ?? undefined,
          p_start_date: filters.start_date ?? undefined,
          p_end_date: filters.end_date ?? undefined,
          p_approval: 'ALL_ACTIVE',
          // Trang Thu chi (luôn gửi `layer`) chỉ cộng tiền đã thật sự vào sổ quỹ, theo ngày tiền, không kể tiền chuyển giữa hai
          // sổ của mình: cùng số với báo cáo Dòng tiền. Báo cáo không gửi `layer` thì tính như cũ.
          p_posting: filters.layer || status === 'DA_CHI' || status === 'DA_THU' ? 'POSTED' : undefined,
          p_creator_id: filters.creator_id ?? undefined,
          p_amount: filters.amount_target ?? undefined,
          p_amount_tol: AMOUNT_SEARCH_TOLERANCE,
          p_verified: filters.verified_status ?? undefined,
          p_item_type_ids: itemPlan.typeSiblingIds ?? undefined,
          p_voucher_ids: periodVoucherIds ?? undefined,
          p_sources: groupSources ?? undefined,
          p_source_manual: filters.source_group === 'Nhập tay',
          // Trang Thu chi phân nội bộ theo SỔ ẢO (máy chủ tự xét); đoán theo nguồn phiếu từng giấu cả tiền thật trên sổ thật.
          // Riêng phiếu chênh lệch chốt sổ: vẫn hiện trong danh sách nhưng luôn ngoài tổng, kể cả khi lọc một sổ.
          // Tiền chuyển giữa hai sổ: trang Thu chi để máy chủ xét; nơi khác thì ngoài tổng, trừ khi xem riêng một sổ.
          p_internal_sources: filters.layer
            ? [NGUON_CHENH_LECH_CHOT_SO]
            : [...INTERNAL_SOURCES, ...(filters.account_id ? [] : [NGUON_CHUYEN_SO])],
          p_kqkd_only: businessResultOnly,
        }
      );

      if (error) {
        throw error;
      }
      const s = Array.isArray(data) ? data[0] : data;
      if (!s) throw new Error("Chưa tải đủ thống kê phiếu thu chi.");
      const totalIncome = financialReadNumber(s.cash_income);
      const totalExpense = financialReadNumber(s.cash_expense);
      const pendingIncome = financialReadNumber(s.pending_income);
      const pendingExpense = financialReadNumber(s.pending_expense);
      const allIncome = businessResultOnly
        ? totalIncome
        : totalIncome + (financialReadNumber(s.internal_income)) + pendingIncome;
      const allExpense = businessResultOnly
        ? totalExpense
        : totalExpense + (financialReadNumber(s.internal_expense)) + pendingExpense;
      return {
        totalIncome,
        totalExpense,
        difference: totalIncome - totalExpense,
        allIncome,
        allExpense,
      };
    },
  });

// opts.keepPreviousData: OPT-IN, MẶC ĐỊNH TẮT — cùng ràng buộc như
// useIncomeExpenses. Bật ở màn Thu chi để 3 thẻ tổng không nháy về 0; KHÔNG bật
// ở báo cáo Phân bổ lợi nhuận / tab Chi phí (đổi tháng/toà là số kỳ cũ đứng
// dưới nhãn kỳ mới).
export const useIncomeExpenseStats = (
  filters: IncomeExpenseFilters,
  opts?: { enabled?: boolean; businessResultOnly?: boolean; keepPreviousData?: boolean; inlineErrors?: boolean }
) => {
  const businessResultOnly = opts?.businessResultOnly ?? false;
  return useQuery({
    ...incomeExpenseStatsQuery(filters, businessResultOnly),
    enabled: (opts?.enabled ?? true) && readsBetweenBatches,
    meta: opts?.inlineErrors ? { errorDisplay: "inline", label: "thống kê thu chi" } : undefined,
    placeholderData: opts?.keepPreviousData ? keepPreviousData : undefined,
  });
};

export interface TienChuaVaoSo { count: number; total: number }

/**
 * Số phiếu và tổng tiền CHƯA vào sổ quỹ theo bộ lọc đang chọn, tách hai chiều: Chưa chi và Chờ thu. Bỏ qua ba ô trạng thái,
 * loại phiếu, sổ quỹ: con số đứng trên thẻ «Chưa chi», mà bấm thẻ đó là gỡ các ô ngược với nó (suaBoLoc).
 */
export const incomeExpenseUnpostedQuery = (filters: IncomeExpenseFilters) => ({
  queryKey: [
    "income-expenses",
    "unposted",
    filters.building_id,
    filters.building_ids,
    filters.room_id,
    filters.room_ids,
    filters.start_date,
    filters.end_date,
    filters.income_type_id,
    filters.expense_type_id,
    filters.type_category,
    filters.creator_id,
    filters.amount_target,
    filters.verified_status,
    filters.source_group,
    filters.period_start_month,
    filters.period_end_month,
  ],
  queryFn: async (): Promise<{ chuaChi: TienChuaVaoSo; choThu: TienChuaVaoSo }> => {
    const chuaChi: TienChuaVaoSo = { count: 0, total: 0 };
    const choThu: TienChuaVaoSo = { count: 0, total: 0 };
    const rows = await docDongTien(filters, "ie-unposted", (query) => loc(query, chuaVaoSo));
    if (rows === null) throw new Error("Chưa đếm được phiếu chưa chi.");
    for (const row of rows) {
      const nhom = row.type === "INCOME" ? choThu : chuaChi;
      nhom.count += 1;
      nhom.total += financialReadNumber(row.total_amount);
    }
    return { chuaChi, choThu };
  },
});

export const useIncomeExpenseUnposted = (filters: IncomeExpenseFilters) => useQuery({
  ...incomeExpenseUnpostedQuery(filters),
  enabled: readsBetweenBatches,
  meta: { errorDisplay: "inline", label: "số phiếu chưa chi" },
  placeholderData: keepPreviousData,
});

// Nhật ký thao tác (huỷ / khôi phục) của 1 phiếu — đọc qua RPC SECURITY DEFINER
// get_income_expense_history để không vướng RLS.
export const useIncomeExpenseHistory = (id: string | null, enabled = true) => {
  return useQuery({
    queryKey: ["ie-history", id],
    meta:{errorDisplay:"inline",label:"nhật ký phiếu thu chi"},
    enabled: enabled && !!id,
    queryFn: async (): Promise<IncomeExpenseAuditLog[]> => {
      const { data, error } = await supabase.rpc(
        "get_income_expense_history",
        // `enabled: enabled && !!id` đã chặn, nhưng TypeScript không đọc được nó.
        { p_id: batBuoc(id, 'id') }
      );
      if (error) throw error;
      return financialReadRows<IncomeExpenseAuditLog>(data);
    },
  });
};

// Danh sách phiếu tổng (group by batch_id)
// options.enabled: trang Thu chi gate theo viewMode — chỉ fetch khi user đang
// xem tab Phiếu tổng (batches KHÔNG được prefetch nên gate không phí request).
// keepPreviousData giữ ở MỨC HOOK (khác 2 hook trên): consumer duy nhất là màn
// Thu chi (IncomeExpensePage + IncomeExpenseMobilePage) — bảng phân trang, không
// có consumer báo cáo tiền nào đọc hook này.
export const useIncomeExpenseBatches = (
  filters: IncomeExpenseFilters,
  pagination: { page: number; pageSize: number },
  searchQuery?: string,
  options?: { enabled?: boolean; inlineErrors?: boolean }
) => {
  return useQuery({
    meta: options?.inlineErrors ? { errorDisplay: "inline", label: "đợt phiếu thu chi" } : undefined,
    enabled: (options?.enabled ?? true) && readsBetweenBatches,
    // Giữ trang cũ khi đổi filter/search/trang để bảng không nhảy về skeleton.
    placeholderData: keepPreviousData,
    queryKey: [
      "income-expense-batches",
      "list",
      filters.building_id,
      filters.building_ids,
      filters.room_id,
      filters.room_ids,
      filters.account_id,
      filters.type,
      filters.start_date,
      filters.end_date,
      filters.approval_status,
      filters.income_type_id,
      filters.expense_type_id,
      filters.type_category,
      filters.creator_id,
      filters.amount_target,
      filters.verified_status,
      filters.layer,
      filters.business_result_only,
      filters.period_start_month,
      filters.period_end_month,
      pagination.page,
      pagination.pageSize,
      searchQuery,
    ],
    queryFn: async (): Promise<{
      data: IncomeExpenseBatchSummary[];
      totalCount: number;
    }> => {
      const itemPlan = await planItemFilters(filters);
      if (itemPlan.empty) {
        return { data: [], totalCount: 0 };
      }

      // Cap 1000 dòng của PostgREST + `.in()` quá dài trả 400: batch/link/phiếu
      // con đều tích luỹ vô hạn (tenant thật đã ~1.356 phiếu) nên mọi tầng dưới
      // đây đều fetchAllRows và/hoặc chunk `.in()` (mẫu useInvoiceCollectors).
      // Lỗi tải ở bất kỳ tầng nào đều THROW — trả rỗng là màn "không có phiếu
      // tổng" GIẢ kèm tổng tiền sai.
      const CHUNK = 100;
      const chunkIds = (ids: string[]): string[][] => {
        const out: string[][] = [];
        for (let i = 0; i < ids.length; i += CHUNK) out.push(ids.slice(i, i + CHUNK));
        return out;
      };

      // 1. Lấy batches (kèm filter type nếu có)
      type BatchHeader = Pick<IncomeExpenseBatchSummary,
        "id" | "organization_id" | "user_id" | "name" | "type" | "payer_name" | "attachments" | "notes" | "created_at"
      >;
      const allBatches = await fetchAllRows<BatchHeader>(
        (from, to) => {
          let batchQuery = supabase
            .from("income_expense_batches")
            .select("*")
            .is("deleted_at", null)
            .order("created_at", { ascending: false })
            .order("id", { ascending: false }); // tiebreaker duy nhất cho phân trang ổn định
          if (filters.type) batchQuery = batchQuery.eq("type", filters.type);
          return batchQuery.range(from, to);
        },
        { label: "ie-batches" }
      );
      if (allBatches === null) {
        throw new Error("useIncomeExpenseBatches: lỗi tải danh sách phiếu tổng");
      }
      // Tìm theo tên/người nộp của phiếu tổng trước khi đọc liên kết phiếu con.
      const q = searchQuery?.trim().toLowerCase();
      const batches = q
        ? allBatches.filter((b) => b.name.toLowerCase().includes(q) || b.payer_name?.toLowerCase().includes(q))
        : allBatches;
      if (batches.length === 0) {
        return { data: [], totalCount: 0 };
      }

      const batchIds = batches.map((b) => b.id);

      // 2. Lấy junction rows — chunk theo batch_id, và fetchAllRows từng chunk
      //    vì 100 batch vẫn có thể chứa >1000 link.
      const linkChunks = await Promise.all(
        chunkIds(batchIds).map((ids) =>
          fetchAllRows<{ batch_id: string; income_expense_id: string }>(
            (from, to) =>
              supabase
                .from("income_expense_batch_items")
                .select("batch_id, income_expense_id")
                .in("batch_id", ids)
                // PK (batch_id, income_expense_id) = order ổn định duy nhất
                .order("batch_id", { ascending: true })
                .order("income_expense_id", { ascending: true })
                .range(from, to),
            { label: "ie-batch-links" }
          )
        )
      );
      const links: { batch_id: string; income_expense_id: string }[] = [];
      for (const chunk of linkChunks) {
        if (chunk === null) {
          throw new Error("useIncomeExpenseBatches: lỗi tải liên kết batch↔phiếu");
        }
        links.push(...chunk);
      }

      const voucherIds = [...new Set(links.map((l) => l.income_expense_id))];
      if (voucherIds.length === 0) {
        // Có batch nhưng không có voucher con → không hiển thị
        return { data: [], totalCount: 0 };
      }

      // 3. Lấy phiếu con (kèm joins) + filter — chunk `.in("id")`: mỗi chunk
      //    ≤100 id (id là PK) nên không thể chạm cap 1000.
      const buildVoucherChunkQuery = (ids: string[]) => {
        let voucherQuery = supabase
          .from("income_expenses")
          .select(
            `
          *,
          building:buildings!income_expenses_building_id_fkey ( id, name ),
          room:rooms!income_expenses_room_id_fkey ( id, name ),
          tenant:tenants!income_expenses_tenant_id_fkey ( id, full_name ),
          account:accounts!income_expenses_account_id_fkey ( id, name, is_virtual )${cotThem(filters)}${trangThaiDangLoc(filters) === "CANH_BAO" ? `, ${COT_CANH_BAO}` : ""}${itemFilterJoinSelect(itemPlan)}
        `
          )
          .is("deleted_at", null)
          .in("id", ids);

        voucherQuery = applyItemFilterToQuery(voucherQuery, itemPlan);
        return locSo(locDong(voucherQuery, filters), filters);
      };

      const voucherResults = await Promise.all(
        chunkIds(voucherIds).map((ids) => buildVoucherChunkQuery(ids))
      );
      const vouchers: any[] = [];
      for (const r of voucherResults) {
        if (r.error) {
          console.error("useIncomeExpenseBatches voucher error:", r.error);
          throw r.error;
        }
        vouchers.push(...financialReadRows<any>(r.data));
      }

      // 5. Map vouchers → IncomeExpenseWithRelations
      const voucherMap = new Map<string, IncomeExpenseWithRelations>();
      for (const v of vouchers) {
        voucherMap.set(v.id, {
          id: v.id,
          user_id: v.user_id,
          maker_user_id: v.maker_user_id ?? null,
          organization_id: v.organization_id ?? null,
          posting_mode: v.posting_mode ?? null,
          posting_status: v.posting_status ?? null,
          review_state: v.review_state ?? null,
          approval_version: Number(v.approval_version ?? 1),
          posting_version: Number(v.posting_version ?? 1),
          code: v.code,
          type: v.type,
          name: v.name,
          building_id: v.building_id,
          building_name: v.building?.name ?? "",
          room_id: v.room_id,
          room_name: v.room?.name ?? null,
          tenant_id: v.tenant_id,
          tenant_name: v.tenant?.full_name ?? null,
          voucher_date: v.voucher_date,
          ngay_tien: v.ngay_tien ?? null,
          total_amount: financialReadNumber(v.total_amount),
          approval_status: v.approval_status,
          approved_by: v.approved_by,
          approved_at: v.approved_at,
          notes: v.notes,
          payer_name: v.payer_name ?? null,
          account_id: v.account_id ?? null,
          account_name: v.account?.name ?? null,
          account_is_virtual: v.account?.is_virtual ?? null,
          system_source: v.system_source ?? null,
          cancellation_kind: v.cancellation_kind ?? null,
          salary_staff_id: v.salary_staff_id ?? null,
          handover_transfer_id: v.handover_transfer_id ?? null,
          commission_kind:
            v.commission_kind === "broker" || v.commission_kind === "sale"
              ? v.commission_kind
              : null,
          shareholder_id: v.shareholder_id ?? null,
          contract_id: v.contract_id ?? null,
          invoice_id: v.invoice_id ?? null,
          attachments: v.attachments ?? [],
          business_result_accounting: v.business_result_accounting ?? null,
          counts_in_business_result: v.counts_in_business_result ?? true,
          kqkd_amount: financialReadNumber(v.kqkd_amount ?? v.total_amount),
          receive_bank_name: v.receive_bank_name ?? null,
          receive_bank_account: v.receive_bank_account ?? null,
          creator_name: v.creator_name ?? null,
          repeat_cycle: v.repeat_cycle ?? "NONE",
          repeat_infinity: !!v.repeat_infinity,
          repeat_count: Number(v.repeat_count ?? 0),
          repeat_remaining: Number(v.repeat_remaining ?? 0),
          repeat_next_date: v.repeat_next_date ?? null,
          repeat_parent_id: v.repeat_parent_id ?? null,
          verified_at: v.verified_at ?? null,
          verified_by: v.verified_by ?? null,
          verified_by_name: v.verified_by_name ?? null,
          verified_note: v.verified_note ?? null,
          items: [],
          created_at: v.created_at,
          updated_at: v.updated_at,
        });
      }

      // 6. Group voucherIds theo batch
      const voucherIdsByBatch = new Map<string, string[]>();
      for (const link of links) {
        if (!voucherIdsByBatch.has(link.batch_id)) {
          voucherIdsByBatch.set(link.batch_id, []);
        }
        voucherIdsByBatch.get(link.batch_id)!.push(link.income_expense_id);
      }

      // 7. Lọc ở mức phiếu tổng bằng đầu phiếu. Đếm và phân trang SAU bước này.
      const canhBao = new Set<string>(vouchers.filter((v) => v[COT_CANH_BAO] === true).map((v) => v.id));
      const matched: {
        b: BatchHeader;
        vIds: string[];
        childVouchers: IncomeExpenseWithRelations[];
        allCancelled: boolean;
        hasApproved: boolean;
      }[] = [];
      for (const b of batches) {
        const vIds = voucherIdsByBatch.get(b.id) ?? [];
        const childVouchers = vIds
          .map((id) => voucherMap.get(id))
          .filter((v): v is IncomeExpenseWithRelations => !!v);

        if (childVouchers.length === 0) continue; // batch không có voucher hợp lệ sau filter → bỏ

        const allCancelled = childVouchers.every(
          (v) => v.approval_status === "CANCELLED"
        );
        const hasApproved = childVouchers.some(
          (v) => v.approval_status === "APPROVED"
        );

        if (!phieuTongKhop(childVouchers.map((v) => ({ ...v, co_canh_bao: canhBao.has(v.id) })), filters)) continue;
        matched.push({ b, vIds, childVouchers, allCancelled, hasApproved });
      }

      // 8. Chỉ tra tên, chi tiết và chứng từ bổ sung của trang đang xem.
      const from = (pagination.page - 1) * pagination.pageSize;
      const page = matched.slice(from, from + pagination.pageSize);
      const uniqueRows = new Set(page.flatMap((batch) => batch.childVouchers));
      const details = await hydrateVoucherPage([...uniqueRows]);
      const byId = new Map(details.map((row) => [row.id, row]));
      const summaries = page.map(({ b, vIds, childVouchers: headers, allCancelled, hasApproved }) => {
        const childVouchers = headers.map((row) => byId.get(row.id)!);
        const first = childVouchers[0]!;
        const total = childVouchers.reduce(
          (sum, v) => sum + (v.approval_status === "CANCELLED" ? 0 : v.total_amount),
          0
        );
        const buildings = Array.from(
          new Set(childVouchers.map((v) => v.building_name).filter(Boolean))
        );
        return {
          id: b.id,
          organization_id: b.organization_id ?? null,
          voucher_ids: vIds,
          user_id: b.user_id,
          name: b.name,
          type: b.type,
          payer_name: b.payer_name,
          attachments: b.attachments ?? [],
          notes: b.notes,
          created_at: b.created_at,
          voucher_date: first.voucher_date,
          ngay_tien: first.ngay_tien ?? null,
          account_id: first.account_id,
          account_name: first.account_name,
          business_result_accounting: first.business_result_accounting,
          creator_name: first.creator_name,
          vouchers: childVouchers,
          voucher_count: childVouchers.length,
          total_amount: total,
          building_names: buildings,
          has_approved: hasApproved,
          all_cancelled: allCancelled,
        };
      });

      return { data: summaries, totalCount: matched.length };
    },
  });
};
