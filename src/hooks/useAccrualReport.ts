import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { allocateAmountByMonth } from "@/lib/accrualAllocation";
import { monthToStartDate, monthToEndDate } from "@/lib/monthPeriod";
import type { IncomeExpenseFilters } from "@/hooks/useIncomeExpenses";
import type { Database } from "@/integrations/supabase/types";
import { loadIncomeExpenseDetails } from "@/hooks/income-expenses/detailRead";
import { fetchAllRows } from "@/lib/supabaseFetchAll";

/** Đúng 4 cột `income_expense_types` mà truy vấn dưới đây select. */
type AccrualItemType = Pick<
  Database["public"]["Tables"]["income_expense_types"]["Row"],
  "id" | "name" | "category" | "is_deposit"
>;

/**
 * Báo cáo P&L của 1 tháng theo KỲ PHÂN BỔ (accrual):
 *  - Hạng mục có kỳ áp dụng [start, end] nhiều tháng → số tiền được CHIA ĐỀU ra
 *    các tháng; báo cáo tháng YM chỉ lấy phần thuộc tháng YM.
 *  - Hạng mục KHÔNG có kỳ (null) → ghi nhận TRỌN vào tháng của voucher_date.
 *
 * Khác với báo cáo theo voucher_date: một hạng mục lập phiếu tháng 3 nhưng kỳ
 * Jan–Mar vẫn đóng góp cho báo cáo tháng 1, tháng 2.
 *
 * Phân loại Thu/Chi lấy từ voucher.type (item không có cột type riêng) — nhất
 * quán với useIncomeExpenseStats. Tổng các phần qua mọi tháng của mọi item ==
 * tổng total_amount của voucher (vì Σ item.amount == voucher.total_amount).
 *
 * Phiếu KHÔNG có item: total_amount vẫn được ghi nhận (hạng mục NULL "Không có
 * hạng mục") — vào billing_month nếu gắn HĐ, ngược lại vào tháng voucher_date.
 * KHỚP fa_accrual_allocations (a_noitem/b_noitem) để Phân bổ lợi nhuận == Phân
 * tích tài chính (Dồn tích); nếu bỏ qua sẽ thất thoát doanh thu phiếu trống item.
 */

export interface AccrualReportRow {
  itemId: string;
  voucherId: string;
  voucherName: string;
  /** Mã phiếu (PC…/PT…) — ô tìm của Báo cáo LN tìm theo mã; null khi phiếu chưa có mã. */
  voucherCode?: string | null;
  /** building_id của phiếu — gộp/đối chiếu theo toà bằng id (tên toà có thể trùng). */
  buildingId: string | null;
  buildingName: string | null;
  /** Ngày lập phiếu ('YYYY-MM-DD') — khác tháng đang xem khi phiếu được xếp theo kỳ. */
  voucherDate: string | null;
  roomName: string | null;
  /** room_id của phiếu — khớp phòng chính xác (tránh trùng tên giữa các toà). */
  roomId: string | null;
  typeName: string;
  category: string | null;
  /** income_expense_type_id của item — khớp cờ "hạng mục đặc biệt" (hide_in_report). */
  typeId: string | null;
  /** Kỳ áp dụng (ngày DB), để hiển thị; null nếu item không gán kỳ. */
  startDate: string | null;
  endDate: string | null;
  /** Phần ghi nhận cho tháng đang xem. 1 trong 2 = số tiền, cái kia 0. */
  income: number;
  expense: number;
  countsInBusinessResult: boolean;
  /** Hoá đơn nguồn (phiếu thu sinh từ thanh toán HĐ) — gộp khoản thu cùng HĐ. */
  invoiceId: string | null;
  /** V2 §2.3: phiếu Chờ duyệt vẫn nằm trong tổng KQKD — đánh dấu để đếm riêng. */
  approvalStatus: "APPROVED" | "UNAPPROVED";
}

export interface AccrualReportResult {
  totalIncome: number;
  totalExpense: number;
  difference: number;
  rows: AccrualReportRow[];
  /** Phần thuộc phiếu CHỜ DUYỆT trong tổng (§2.3) — hiển thị counter riêng và
   *  trừ ra khi tie-out engine chia cổ đông (engine chỉ tính APPROVED). */
  pendingIncome: number;
  pendingExpense: number;
  /** Số phiếu (distinct) chờ duyệt đóng góp vào tháng này. */
  pendingCount: number;
}

type PartsReader = (name: 'profit_non_cash_parts_v1', args: {
  p_start: string; p_end: string; p_buildings: string[] | null;
}) => { order(column: string): { range(from: number, to: number): PromiseLike<unknown> } };

type AccrualFilters = Pick<
  IncomeExpenseFilters,
  | "building_id"
  | "building_ids"
  | "room_id"
  | "room_ids"
  | "type"
  | "approval_status"
  | "business_result_only"
>;

const EMPTY: AccrualReportResult = {
  totalIncome: 0,
  totalExpense: 0,
  difference: 0,
  rows: [],
  pendingIncome: 0,
  pendingExpense: 0,
  pendingCount: 0,
};

// Lọc kỳ ở CẤP ITEM qua embedded inner-join (income_expense_items!inner) thay vì
// gom voucher_id rồi `.in("id", [hàng trăm UUID])` — cách cũ làm URL GET chục KB
// → PostgREST 400 → báo cáo rỗng oan (xem useIncomeExpenses.ts:124-128). `!inner`
// loại phiếu không có item khớp & mảng items[] chỉ chứa item khớp kỳ. Embed luôn
// tên+nhóm loại để khỏi query income_expense_types riêng.
// LƯU Ý: `!inner` cũng loại phiếu KHÔNG có item nào → bù lại bằng truy vấn (3)
// (ACCRUAL_SELECT_NOITEM) để không thất thoát total_amount của phiếu trống item.
const ACCRUAL_SELECT = `
  id, organization_id, updated_at, name, type, voucher_date, has_profit_parts, approval_status, counts_in_business_result, business_result_accounting, building_id, room_id, invoice_id,
  building:buildings!income_expenses_building_id_fkey ( id, name ),
  room:rooms!income_expenses_room_id_fkey ( id, name ),
  items:income_expense_items!inner (
    id, income_expense_type_id, amount, quantity, unit_price, start_date, end_date, accounting_class,
    income_expense_type:income_expense_types!income_expense_items_income_expense_type_id_fkey ( id, name, category, is_deposit )
  )
`;

// Phiếu cũ theo tháng hoá đơn. Phiếu mới theo kỳ đã đóng dấu khi duyệt.
const ACCRUAL_SELECT_INV = `
  id, organization_id, updated_at, name, type, voucher_date, has_profit_parts, approval_status, counts_in_business_result, business_result_accounting, building_id, room_id, invoice_id, total_amount,
  building:buildings!income_expenses_building_id_fkey ( id, name ),
  room:rooms!income_expenses_room_id_fkey ( id, name ),
  invoice:invoices!income_expenses_invoice_id_fkey!inner ( billing_month ),
  items:income_expense_items (
    id, income_expense_type_id, amount, quantity, unit_price, start_date, end_date, accounting_class,
    income_expense_type:income_expense_types!income_expense_items_income_expense_type_id_fkey ( id, name, category, is_deposit )
  )
`;

// Phiếu KHÔNG gắn hoá đơn & KHÔNG có item: items!inner ở ACCRUAL_SELECT loại
// các phiếu này → cần truy vấn riêng theo voucher_date (KHÔNG `!inner`) rồi giữ
// đúng phiếu có items rỗng. total_amount ghi nhận trọn vào tháng voucher_date
// (khớp nhánh b_noitem của fa_accrual_allocations). Chỉ cần items(id) để biết
// rỗng hay không — phiếu có item đã được nhánh (1) xử lý.
const ACCRUAL_SELECT_NOITEM = `
  id, organization_id, updated_at, name, type, voucher_date, has_profit_parts, approval_status, counts_in_business_result, business_result_accounting, building_id, room_id, invoice_id, total_amount,
  building:buildings!income_expenses_building_id_fkey ( id, name ),
  room:rooms!income_expenses_room_id_fkey ( id, name ),
  items:income_expense_items ( id )
`;

/**
 * @param month 'YYYY-MM' tháng cần xem báo cáo accrual.
 */
export const useAccrualMonthReport = (
  month: string,
  filters: AccrualFilters,
  opts?: { businessResultOnly?: boolean }
) => {
  const businessResultOnly = opts?.businessResultOnly ?? false;
  return useQuery({
    queryKey: [
      "income-expenses",
      "accrual-month",
      month,
      filters.building_id,
      filters.building_ids,
      filters.room_id,
      filters.room_ids,
      filters.type,
      filters.approval_status,
      businessResultOnly,
    ],
    queryFn: async (): Promise<AccrualReportResult> => {
      if (!month) return EMPTY;
      const firstOfMonth = monthToStartDate(month); // 'YYYY-MM-01'
      const lastOfMonth = monthToEndDate(month); // ngày cuối tháng

      // Phiếu KHÔNG gắn hoá đơn: lọc theo KỲ của item — kỳ giao tháng YM HOẶC
      // item null-period (nhận lại theo voucher_date ở bước transform).
      const periodOr =
        `and(start_date.lte.${lastOfMonth},end_date.gte.${firstOfMonth}),` +
        `and(start_date.is.null,end_date.is.null)`;

      // Bộ lọc chung (toà/phòng/loại/duyệt/KQKD) áp cho cả 2 truy vấn.
      const applyFilters = (q: any) => {
        if (filters.building_ids?.length) {
          // building_ids: mảng toà từ BuildingMultiSelect — không round-trip.
          q = q.in("building_id", filters.building_ids);
        }
        if (filters.building_id) q = q.eq("building_id", filters.building_id);
        if (filters.room_ids?.length) {
          q = q.in("room_id", filters.room_ids);
        } else if (filters.room_id) {
          q = q.eq("room_id", filters.room_id);
        }
        if (filters.type) q = q.eq("type", filters.type);
        // hermes-parity:begin pnl-pending — Hermes chép vùng này, xem infra/hermes-broker/web-parity.json
        if (filters.approval_status === "ALL_ACTIVE") {
          q = q.in("approval_status", ["APPROVED", "UNAPPROVED"]);
        } else if (filters.approval_status) {
          q = q.eq("approval_status", filters.approval_status);
        }
        // KQKD item-level: chỉ loại phiếu ÉP không-KQKD (override=false); phiếu
        // trộn (thu HĐ gộp cọc) vẫn vào — item cọc bị bỏ ở bước transform.
        if (businessResultOnly) q = q.not("business_result_accounting", "is", false);
        // hermes-parity:end pnl-pending
        return q;
      };

      // Query builder là thenable DÙNG-MỘT-LẦN → dựng mới mỗi trang.
      // (1) Phiếu KHÔNG gắn hoá đơn: xếp tháng theo KỲ của item (hành vi cũ).
      const buildNonInvoice = (from: number, to: number) => {
        let q = supabase
          .from("income_expenses" as any)
          .select(ACCRUAL_SELECT)
          .is("deleted_at", null)
          .is("invoice_id", null)
          .or(periodOr, { referencedTable: "items" });
        q = applyFilters(q);
        // Tiebreaker `id` để phân trang không sót/trùng ở ranh giới trang.
        return q
          .order("voucher_date", { ascending: false })
          .order("id", { ascending: true })
          .range(from, to);
      };

      const buildInvoice = (assigned: boolean) => (from: number, to: number) => {
        let q = supabase
          .from("income_expenses" as any)
          .select(ACCRUAL_SELECT_INV)
          .is("deleted_at", null);
        q = assigned ? q.eq("profit_recognition_month", firstOfMonth)
          : q.is("profit_recognition_month", null).eq("invoice.billing_month", month);
        q = applyFilters(q);
        return q
          .order("voucher_date", { ascending: false })
          .order("id", { ascending: true })
          .range(from, to);
      };

      // (3) Phiếu KHÔNG gắn hoá đơn & KHÔNG có item: nhánh (1) (items!inner) đã
      // bỏ chúng. Lọc theo voucher_date trong tháng (cùng cách useIncomeExpenses
      // lọc gte/lte) → ghi nhận total_amount trọn vào tháng. Chỉ phiếu items rỗng
      // mới được dùng (phiếu có item đã thuộc nhánh (1)).
      const buildNonInvoiceNoItem = (from: number, to: number) => {
        let q = supabase
          .from("income_expenses" as any)
          .select(ACCRUAL_SELECT_NOITEM)
          .is("deleted_at", null)
          .is("invoice_id", null)
          .gte("voucher_date", firstOfMonth)
          .lte("voucher_date", lastOfMonth);
        q = applyFilters(q);
        return q
          .order("voucher_date", { ascending: false })
          .order("id", { ascending: true })
          .range(from, to);
      };

      // Tiến theo số dòng thực nhận, kể cả khi server hạ giới hạn dưới 1000.
      const fetchAll = async (
        build: (f: number, t: number) => any,
      ): Promise<any[]> => {
        const out = await fetchAllRows(build, { label: 'accrual-month' });
        if (out === null) throw new Error('Không tải đủ dữ liệu báo cáo. Vui lòng thử lại.');
        return out;
      };

      // Phần quyết toán thay thế dòng phiếu tổng. Tiền giữ hộ chỉ vào KQKD khi được dùng.
      const [plain, legacy, assigned, empty, split] = await Promise.all([
        fetchAll(buildNonInvoice), fetchAll(buildInvoice(false)), fetchAll(buildInvoice(true)),
        fetchAll(buildNonInvoiceNoItem),
        filters.type === 'EXPENSE' || filters.approval_status === 'UNAPPROVED' || filters.approval_status === 'CANCELLED'
          ? [] : fetchAll((from, to) => (supabase.rpc as unknown as PartsReader)('profit_non_cash_parts_v1', {
            p_start: firstOfMonth, p_end: firstOfMonth,
            p_buildings: filters.building_id ? [filters.building_id] : filters.building_ids?.length ? filters.building_ids : null,
          }).order('part_id').range(from, to)),
      ]);
      const candidates = [plain, [...legacy, ...assigned], empty].map(group =>
        group.filter(v => !v.has_profit_parts));
      if (new Set([...legacy, ...assigned].map(v => v.id)).size !== legacy.length + assigned.length) {
        throw new Error('Kỳ ghi nhận vừa đổi. Tải lại báo cáo.');
      }

      // Quan hệ nhúng chỉ chọn ứng viên trong phạm vi hiện tại. Dùng cùng
      // reader với màn phiếu để không hiểu item bị ẩn/cắt thành item không tồn tại.
      const idsByOrg = new Map<string, Set<string>>();
      for (const voucher of candidates.flat()) {
        if (!voucher.organization_id) throw new Error('Không xác định được tổ chức của phiếu.');
        const ids = idsByOrg.get(voucher.organization_id) ?? new Set<string>();
        ids.add(voucher.id);
        idsByOrg.set(voucher.organization_id, ids);
      }
      const snapshots = (await Promise.all([...idsByOrg].map(([org, ids]) =>
        loadIncomeExpenseDetails(org, [...ids]),
      ))).flat();
      const byId = new Map(snapshots.map(row => [row.id, row]));
      const [nonInv, inv, noItem] = candidates.map(group => group.map(voucher => {
        const snapshot = byId.get(voucher.id);
        if (!snapshot) throw new Error('Không tải đủ chi tiết phiếu cho báo cáo.');
        // Các truy vấn ứng viên và RPC là những request riêng: nếu phiếu đổi
        // trạng thái/phạm vi giữa hai lần đọc thì tải lại, không cộng nhầm bộ lọc.
        const scopeFields = ['organization_id', 'building_id', 'room_id', 'type',
          'approval_status', 'business_result_accounting', 'voucher_date', 'invoice_id', 'updated_at'] as const;
        if (scopeFields.some(key => (snapshot[key] ?? null) !== (voucher[key] ?? null))) {
          throw new Error('Phiếu đã thay đổi trong lúc tải báo cáo. Vui lòng thử lại.');
        }
        return {
          ...voucher,
          ...snapshot,
          room: snapshot.room_id === voucher.room?.id ? voucher.room : null,
          building: snapshot.building_name ? { id: snapshot.building_id, name: snapshot.building_name } : null,
          items: snapshot.items.map(item => ({ ...item, income_expense_type: {
            id: item.income_expense_type_id, name: item.type_name,
            category: item.category, is_deposit: item.is_deposit,
          } })),
        };
      }));

      // Transform: phân bổ từng item vào tháng YM (client-side).
      let totalIncome = 0;
      let totalExpense = 0;
      const rows: AccrualReportRow[] = [];

      // Item giả cho phiếu trống hạng mục — khớp nhãn 'Không có hạng mục' của
      // fa_accrual_allocations (a_noitem/b_noitem), category NULL.
      const NOITEM_TYPE: Pick<AccrualItemType, "name" | "category"> = {
        name: "Không có hạng mục",
        category: null,
      };

      const pushRow = (
        voucher: any,
        it: any,
        portion: number,
        startDate: string | null,
        endDate: string | null,
      ) => {
        const isIncome = voucher.type === "INCOME";
        if (isIncome) totalIncome += portion;
        else totalExpense += portion;
        const t = it.income_expense_type;
        // Cờ KQKD theo TỪNG DÒNG (item-level): dòng cọc không tính (trừ phiếu
        // ép TRUE); phiếu ép FALSE thì mọi dòng không tính. Phiếu trộn: dòng
        // doanh thu vẫn counts=true dù cờ cả-phiếu counts_in_business_result=false.
        const rowCounts =
          voucher.business_result_accounting === false
            ? false
            : voucher.business_result_accounting === true
              ? true
              : it.accounting_class != null
                ? it.accounting_class === "PNL"
                : !t?.is_deposit;
        rows.push({
          itemId: it.id,
          voucherId: voucher.id,
          voucherName: voucher.name ?? "",
          voucherCode: voucher.code || null,
          buildingId: voucher.building_id ?? voucher.building?.id ?? null,
          buildingName: voucher.building?.name ?? null,
          voucherDate: voucher.voucher_date ?? null,
          roomName: voucher.room?.name ?? null,
          roomId: voucher.room_id ?? voucher.room?.id ?? null,
          typeName: t?.name ?? "",
          category: t?.category ?? null,
          typeId: it.income_expense_type_id ?? t?.id ?? null,
          startDate,
          endDate,
          income: isIncome ? portion : 0,
          expense: isIncome ? 0 : portion,
          countsInBusinessResult: rowCounts,
          invoiceId: voucher.invoice_id ?? null,
          approvalStatus: voucher.approval_status === "UNAPPROVED" ? "UNAPPROVED" : "APPROVED",
        });
      };

      // KQKD item-level: KHỚP fa_accrual_allocations — engine lọc theo
      // item.accounting_class='PNL' (trừ phiếu ép TRUE). Lọc bằng is_deposit là
      // SAI LỆCH đã đo được (V2-PRE-1): item CUSTOMER_CREDIT/INTERNAL — vd "Tiền
      // khách trả thừa" trong phiếu thu HĐ — không phải doanh thu nhưng
      // is_deposit=false nên lọt vào tổng (+1,2tr). Fallback: item cũ chưa có
      // accounting_class (null) coi như PNL, và vẫn loại cọc theo is_deposit.
      const skipDepositItem = (voucher: any, it: any) => {
        if (!businessResultOnly) return false;
        if (voucher.business_result_accounting === true) return false;
        const cls = it?.accounting_class ?? null;
        if (cls != null) return cls !== "PNL";
        return !!it?.income_expense_type?.is_deposit;
      };

      // (1) Phiếu KHÔNG gắn hoá đơn: phân bổ theo kỳ của item; null-period →
      // ghi nhận trọn vào tháng của voucher_date.
      for (const voucher of nonInv) {
        const vMonth = (voucher.voucher_date ?? "").slice(0, 7);
        for (const it of (voucher.items ?? []) as any[]) {
          if (skipDepositItem(voucher, it)) continue;
          const amount = Number(it.amount);
          const itemAmount = Number.isFinite(amount)
            ? amount
            : Number(it.quantity) * Number(it.unit_price) || 0;

          let portion = 0;
          if (it.start_date && it.end_date) {
            const alloc = allocateAmountByMonth(itemAmount, it.start_date, it.end_date);
            portion = alloc.find((p) => p.month === month)?.amount ?? 0;
          } else {
            portion = vMonth === month ? itemAmount : 0;
          }
          if (portion === 0) continue;
          pushRow(voucher, it, portion, it.start_date ?? null, it.end_date ?? null);
        }
      }

      // Đã chọn theo kỳ được hưởng ở máy chủ.
      for (const voucher of inv) {
        const items = (voucher.items ?? []) as any[];
        for (const it of items) {
          if (skipDepositItem(voucher, it)) continue;
          const amount = Number(it.amount);
          const itemAmount = Number.isFinite(amount)
            ? amount
            : Number(it.quantity) * Number(it.unit_price) || 0;
          if (itemAmount === 0) continue;
          pushRow(voucher, it, itemAmount, firstOfMonth, lastOfMonth);
        }
        // Phiếu HĐ trống item → total_amount trọn vào billing_month (a_noitem).
        if (items.length === 0) {
          const amt = Number(voucher.total_amount);
          if (amt)
            pushRow(
              voucher,
              { id: voucher.id, income_expense_type: NOITEM_TYPE },
              amt,
              firstOfMonth,
              lastOfMonth,
            );
        }
      }

      // (3) Phiếu KHÔNG gắn hoá đơn & trống item: total_amount trọn vào tháng
      // voucher_date (b_noitem). Bỏ phiếu có item — đã thuộc nhánh (1).
      for (const voucher of noItem) {
        if (((voucher.items ?? []) as any[]).length > 0) continue;
        const amt = Number(voucher.total_amount);
        if (!amt) continue;
        pushRow(voucher, { id: voucher.id, income_expense_type: NOITEM_TYPE }, amt, null, null);
      }
      for (const x of split) {
        // Khi xem toàn bộ phiếu, tiền dư đã nằm ở lần nhận gốc. Cấn dư không sinh thêm tiền.
        if (!businessResultOnly && !x.replaces_voucher) continue;
        if (filters.room_ids?.length ? !filters.room_ids.includes(x.room_id)
          : filters.room_id && x.room_id !== filters.room_id) continue;
        if (filters.building_ids?.length && !filters.building_ids.includes(x.building_id)) continue;
        if (!x.part_id || !x.voucher_id || x.month !== firstOfMonth || !Number.isFinite(Number(x.amount)) || Number(x.amount) <= 0) {
          throw new Error('Dòng phân bổ không hợp lệ. Cần đối chiếu trước khi chốt.');
        }
        pushRow({id:x.voucher_id, name:x.label, code:x.code, type:'INCOME', invoice_id:x.invoice_id,
          room_id:x.room_id, room:{name:x.room_name}, building_id:x.building_id, building:{name:x.building_name},
          voucher_date:x.voucher_date, approval_status:'APPROVED'},
          { id:x.part_id, accounting_class:'PNL', income_expense_type:{name:x.label,category:null} },
          Number(x.amount), firstOfMonth, lastOfMonth);
      }

      // §2.3: tách phần thuộc phiếu Chờ duyệt (đã nằm TRONG tổng) để hiển thị
      // counter riêng + tie-out engine chia cổ đông (engine chỉ tính APPROVED).
      let pendingIncome = 0;
      let pendingExpense = 0;
      const pendingVouchers = new Set<string>();
      for (const r of rows) {
        if (r.approvalStatus !== "UNAPPROVED") continue;
        pendingIncome += r.income;
        pendingExpense += r.expense;
        pendingVouchers.add(r.voucherId);
      }

      return {
        totalIncome,
        totalExpense,
        difference: totalIncome - totalExpense,
        rows,
        pendingIncome,
        pendingExpense,
        pendingCount: pendingVouchers.size,
      };
    },
  });
};
