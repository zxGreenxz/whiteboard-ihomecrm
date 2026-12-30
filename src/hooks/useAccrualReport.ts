import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { allocateAmountByMonth } from "@/lib/accrualAllocation";
import { monthToStartDate, monthToEndDate } from "@/lib/monthPeriod";
import type { IncomeExpenseFilters } from "@/hooks/useIncomeExpenses";
import { parseAccrualMonthVouchers, type AccrualVoucher, type AccrualVoucherItem } from "@/lib/profitReportReads";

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
 * hạng mục") — theo kỳ đã ghi khi thu nợ, sau đó đến tháng hoá đơn hoặc tháng ngày phiếu.
 * KHỚP fa_accrual_allocations (a_noitem/b_noitem) để Phân bổ lợi nhuận == Phân
 * tích tài chính (Dồn tích); nếu bỏ qua sẽ thất thoát doanh thu phiếu trống item.
 */

export interface AccrualReportRow {
  itemId: string;
  voucherId: string;
  voucherName: string;
  /** Căn cứ của dòng gốc. Không thay bằng kỳ ghi nhận khi phiếu gắn hóa đơn. */
  organizationId?: string;
  originalAmount?: number;
  originalStart?: string | null;
  originalEnd?: string | null;
  /** Bổ sung riêng cho đối chiếu phí, sau khi kiểm tra quyền xem sổ và công tơ. */
  utilityAccountId?: string | null;
  utilityType?: 'ELECTRIC' | 'WATER' | null;
  cashState?: 'PAID' | 'UNPAID' | 'INTERNAL' | null;
  needsReview?: boolean;
  evidenceVersion?: string;
  debtInvoiceMonth?: number;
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
  /** UNAPPROVED = phiếu chi Chưa chi / phiếu thu chờ thu. Chỉ để ghi nhãn, KHÔNG dùng để tính lợi nhuận. */
  approvalStatus: "APPROVED" | "UNAPPROVED";
  /**
   * Dòng nằm trong lợi nhuận của tháng (máy chủ quyết). Từ kỳ 12/2026 phiếu chi Chưa chi đã tính vào tháng
   * phát sinh, bấm Chi lúc nào cũng không đổi số; kỳ trước và phiếu thu: chỉ khi đã duyệt.
   */
  countedInProfit: boolean;
}

export interface AccrualReportResult {
  totalIncome: number;
  totalExpense: number;
  difference: number;
  rows: AccrualReportRow[];
  /** Phần của tổng CHƯA nằm trong lợi nhuận (dòng countedInProfit = false): đếm riêng và trừ ra khi
   *  đối chiếu với engine chia cổ đông. */
  pendingIncome: number;
  pendingExpense: number;
  /** Số phiếu (distinct) có phần như vậy trong tháng. */
  pendingCount: number;
}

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

/** Phòng/toà gửi xuống máy chủ: danh sách và một id cùng có thì lấy phần chung (rỗng ⇒ id không khớp dòng nào). */
const scopeIdsOf = (many: string[] | null | undefined, one: string | null | undefined): string[] | undefined => {
  if (!one) return many?.length ? many : undefined;
  return !many?.length || many.includes(one) ? [one] : ["00000000-0000-0000-0000-000000000000"];
};

// Item giả cho phiếu trống hạng mục — khớp nhãn 'Không có hạng mục' của fa_accrual_allocations
// (a_noitem/b_noitem), category NULL.
const noItemRow = (voucherId: string) => ({
  id: voucherId, income_expense_type_id: null, type_name: "Không có hạng mục", category: null,
  is_deposit: false, accounting_class: null,
});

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

      // Một lệnh trả MỌI phiếu có thể thuộc tháng kèm đủ hạng mục, trong một snapshot và theo RLS của người
      // xem (profit_report_month_rows_v1). Trước 23/12/2026 là 9 lệnh nối đuôi. Thiếu phiếu / hạng mục ⇒ ném lỗi.
      const { data, error } = await supabase.rpc("profit_report_month_rows_v1", {
        p_month: month,
        p_building_ids: scopeIdsOf(filters.building_ids, filters.building_id),
        p_room_ids: filters.room_ids?.length ? filters.room_ids : scopeIdsOf(undefined, filters.room_id),
        p_type: filters.type || undefined,
        // hermes-parity:begin pnl-pending — Hermes chép vùng này, xem infra/hermes-broker/web-parity.json
        // ALL_ACTIVE = mọi phiếu chưa huỷ. businessResultOnly chỉ loại phiếu ÉP không-KQKD (override=false);
        // phiếu trộn (thu HĐ gộp cọc) vẫn vào, item cọc bị bỏ ở bước transform.
        p_approval: filters.approval_status || undefined,
        p_business_result_only: businessResultOnly,
        // hermes-parity:end pnl-pending
      });
      if (error) throw error;
      const vouchers = parseAccrualMonthVouchers(data, month);
      const nonInv = vouchers.filter((v) => v.branch === "PERIOD");
      const inv = vouchers.filter((v) => v.branch === "INVOICE");
      // DATED: ngày phiếu trong tháng nhưng không có hạng mục thuộc tháng — chỉ phiếu TRỐNG hạng mục mới cộng.
      const noItem = vouchers.filter((v) => v.branch === "DATED");

      // Transform: phân bổ từng item vào tháng YM (client-side).
      let totalIncome = 0;
      let totalExpense = 0;
      const rows: AccrualReportRow[] = [];

      const pushRow = (
        voucher: AccrualVoucher,
        it: AccrualVoucherItem | ReturnType<typeof noItemRow>,
        portion: number,
        startDate: string | null,
        endDate: string | null,
      ) => {
        const isIncome = voucher.type === "INCOME";
        if (isIncome) totalIncome += portion;
        else totalExpense += portion;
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
                : !it.is_deposit;
        rows.push({
          itemId: it.id,
          voucherId: voucher.id,
          voucherName: voucher.name,
          organizationId: voucher.organization_id,
          originalAmount: "amount" in it ? it.amount : voucher.total_amount,
          originalStart: "start_date" in it ? it.start_date : null,
          originalEnd: "end_date" in it ? it.end_date : null,
          debtInvoiceMonth: voucher.profit_recognition_month && voucher.invoice_month
            && voucher.invoice_month !== voucher.profit_recognition_month && /^\d{4}-(0[1-9]|1[0-2])$/.test(voucher.invoice_month)
            ? Number(voucher.invoice_month.slice(5))
            : undefined,
          voucherCode: voucher.code || null,
          buildingId: voucher.building_id,
          buildingName: voucher.building_name || null,
          voucherDate: voucher.voucher_date,
          roomName: voucher.room_name,
          roomId: voucher.room_id,
          typeName: it.type_name,
          category: it.category,
          typeId: it.income_expense_type_id,
          startDate,
          endDate,
          income: isIncome ? portion : 0,
          expense: isIncome ? 0 : portion,
          countsInBusinessResult: rowCounts,
          invoiceId: voucher.invoice_id,
          approvalStatus: voucher.approval_status === "UNAPPROVED" ? "UNAPPROVED" : "APPROVED",
          countedInProfit: voucher.counted_in_profit,
        });
      };

      // KQKD item-level: KHỚP fa_accrual_allocations — engine lọc theo
      // item.accounting_class='PNL' (trừ phiếu ép TRUE). Lọc bằng is_deposit là
      // SAI LỆCH đã đo được (V2-PRE-1): item CUSTOMER_CREDIT/INTERNAL — vd "Tiền
      // khách trả thừa" trong phiếu thu HĐ — không phải doanh thu nhưng
      // is_deposit=false nên lọt vào tổng (+1,2tr). Fallback: item cũ chưa có
      // accounting_class (null) coi như PNL, và vẫn loại cọc theo is_deposit.
      const skipDepositItem = (voucher: AccrualVoucher, it: AccrualVoucherItem) => {
        if (!businessResultOnly) return false;
        if (voucher.business_result_accounting === true) return false;
        if (it.accounting_class != null) return it.accounting_class !== "PNL";
        return it.is_deposit;
      };

      // (1) Phiếu KHÔNG gắn hoá đơn: phân bổ theo kỳ của item; null-period →
      // ghi nhận trọn vào tháng của voucher_date.
      for (const voucher of nonInv) {
        const vMonth = voucher.voucher_date.slice(0, 7);
        for (const it of voucher.items) {
          if (skipDepositItem(voucher, it)) continue;
          const itemAmount = it.amount;
          let portion = 0;
          if (it.start_date && it.end_date) {
            const alloc = allocateAmountByMonth(itemAmount, it.start_date, it.end_date);
            portion = alloc.find((p) => p.month === month)?.amount ?? 0;
          } else {
            portion = vMonth === month ? itemAmount : 0;
          }
          if (portion === 0) continue;
          pushRow(voucher, it, portion, it.start_date, it.end_date);
        }
      }

      // (2) RPC đã chọn tháng ghi nhận khi thu nợ kỳ đã chốt, còn lại là tháng hoá đơn.
      for (const voucher of inv) {
        for (const it of voucher.items) {
          if (skipDepositItem(voucher, it) || it.amount === 0) continue;
          pushRow(voucher, it, it.amount, firstOfMonth, lastOfMonth);
        }
        // Phiếu không có hạng mục tính trọn vào kỳ đã chọn.
        if (voucher.items.length === 0 && voucher.total_amount) {
          pushRow(voucher, noItemRow(voucher.id), voucher.total_amount, firstOfMonth, lastOfMonth);
        }
      }

      // (3) Phiếu KHÔNG gắn hoá đơn & trống item: total_amount trọn vào tháng
      // voucher_date (b_noitem). Bỏ phiếu có item — đã thuộc nhánh (1).
      for (const voucher of noItem) {
        if (voucher.items.length > 0 || !voucher.total_amount) continue;
        pushRow(voucher, noItemRow(voucher.id), voucher.total_amount, null, null);
      }

      // Phần đang chờ = phần của tổng mà lợi nhuận tháng chưa tính. Theo counted_in_profit của máy chủ,
      // không theo trạng thái phiếu: từ kỳ 12/2026 phiếu chi Chưa chi đã nằm trong lợi nhuận.
      // hermes-parity:begin pnl-pending
      let pendingIncome = 0;
      let pendingExpense = 0;
      const pendingVouchers = new Set<string>();
      for (const r of rows) {
        if (r.countedInProfit) continue;
        pendingIncome += r.income;
        pendingExpense += r.expense;
        pendingVouchers.add(r.voucherId);
      }
      // hermes-parity:end pnl-pending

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
