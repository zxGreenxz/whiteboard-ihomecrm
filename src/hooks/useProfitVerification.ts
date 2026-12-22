import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { financialReadNumber } from "@/lib/financialReadValidation";
import {
  calculateNonKqkdAmounts,
  requireProfitVerificationRpcData,
  type ProfitVerificationVoucherType,
} from "@/lib/profitVerification";
import { VOUCHER_SOURCES } from "@/lib/voucherSources";

/**
 * B5 (thống nhất tài chính 04/07): dữ liệu cho thanh KIỂM CHỨNG trang
 * Phân bổ lợi nhuận — trả lời "tổng này có đủ/thiếu gì không" bằng số liệu
 * server-side (RPC aggregate, không dính cap 1000 của PostgREST):
 *
 *  - nonKqkd:  phần tiền KHÔNG hạch toán KQKD (item cọc, phiếu override,
 *              bút toán nội bộ…) = tổng-mọi-khoản − tổng-KQKD. Chỉ có nghĩa
 *              khi trang đang bật "chỉ KQKD" (pnlOnly).
 *  - fa:       đối chiếu engine chia cổ đông fa_monthly_pnl_accrual (SQL)
 *              với engine accrual client — lệch ≠ 0 là báo động đỏ.
 *
 * Tiền ĐÃ THU của hoá đơn kỳ (get_invoice_statistics_v2) là thông tin chỉ hiện khi
 * mở chi tiết nên nằm ở useProfitInvoicePaid, không tải lúc mở báo cáo.
 */

const INTERNAL_SOURCES = Object.entries(VOUCHER_SOURCES)
  .filter(([, m]) => m.internal)
  .map(([k]) => k);

export interface ProfitVerificationData {
  /** Phần không-KQKD theo chiều thu/chi (0 khi tắt pnlOnly). */
  nonKqkdIncome: number;
  nonKqkdExpense: number;
  /** Phiếu APPROVED nhưng CHƯA CHỌN SỔ — không phân được lớp, nêu riêng. */
  noBookCount: number;
  noBookTotal: number;
  noBookIncome: number;
  noBookExpense: number;
  /** Tổng engine SQL fa_monthly_pnl_accrual (null = không chạy/không áp dụng). */
  fa: {
    income: number;
    expense: number;
    /** Khoá = building_id (F35: tên toà có thể trùng/đổi). */
    byBuilding: Map<string, { name: string; income: number; expense: number }>;
  } | null;
  /**
   * F36: phiếu ĐÃ HUỶ trong kỳ (theo ngày phiếu) — phần tính KQKD (kqkd_amount).
   * null = máy chủ không trả dòng này.
   */
  cancelled: { income: number; expense: number } | null;
}

export function useProfitVerification(opts: {
  ym: string; // 'YYYY-MM'
  buildingIds?: string[];
  pnlOnly: boolean;
  accrualMode: boolean;
  /** F48: lọc loại phiếu của trang — RPC thống kê chỉ lấy chiều đang xem. */
  voucherType?: ProfitVerificationVoucherType;
  enabled?: boolean;
}) {
  const { ym, buildingIds, pnlOnly, accrualMode, voucherType = "all", enabled = true } = opts;
  // `undefined` chứ không phải `null`: tham số có DEFAULT NULL nên bỏ khoá khỏi payload là đúng mặc định server.
  const bIds = buildingIds?.length ? buildingIds : undefined;

  return useQuery({
    meta:{label:"đối chiếu lợi nhuận",errorDisplay:"inline"},
    queryKey: ["profit-verification", ym, bIds, pnlOnly, accrualMode, voucherType],
    enabled: enabled && !!ym,
    staleTime: 60_000,
    queryFn: async (): Promise<ProfitVerificationData> => {
      // Bốn lượt thống kê gói trong một lệnh (profit_report_verification_v1 gọi đúng các hàm trước đây web gọi rời).
      const read = requireProfitVerificationRpcData(
        "số đối chiếu",
        await supabase.rpc("profit_report_verification_v1", {
          p_month: ym,
          p_internal_sources: INTERNAL_SOURCES,
          p_building_ids: bIds,
          // F48: chỉ lấy chiều đang xem; 'all' = bỏ khoá.
          p_type: voucherType === "all" ? undefined : voucherType,
          p_pnl_only: pnlOnly,
          p_accrual: accrualMode,
        }),
      ) as unknown as Record<string, any>;

      const one = (label: string, key: string) => {
        const row = read[key];
        if (row == null) {
          throw new Error(`UNAVAILABLE: ${label} không trả dòng tổng hợp`);
        }
        return row;
      };

      // Tổng mọi khoản APPROVED: luôn có để cảnh báo phiếu đã duyệt nhưng chưa chọn sổ ở cả hai chế độ KQKD.
      const all = one("thống kê phiếu đã duyệt", "approved");
      const kqkd = pnlOnly ? one("thống kê KQKD", "kqkd") : null;

      let nonKqkdIncome = 0;
      let nonKqkdExpense = 0;
      if (kqkd) {
        // Tổng mọi khoản gồm cả PENDING theo từng chiều. Phiếu APPROVED chưa chọn
        // sổ vẫn nằm trong báo cáo KQKD; chỉ lớp sổ quỹ của nó là chưa xác định.
        const nonKqkd = calculateNonKqkdAmounts(all, kqkd);
        nonKqkdIncome = nonKqkd.income;
        nonKqkdExpense = nonKqkd.expense;
      }

      let fa: ProfitVerificationData["fa"] = null;
      if (accrualMode && pnlOnly) {
        // Engine chia cổ đông (fa_* luôn accrual + KQKD item-level) — chỉ đối chiếu được ở DỒN TÍCH + chỉ-KQKD.
        const faRows = read.engine;
        if (!Array.isArray(faRows)) {
          throw new Error("UNAVAILABLE: RPC engine chia cổ đông trả sai định dạng");
        }
        const byBuilding = new Map<string, { name: string; income: number; expense: number }>();
        let income = 0;
        let expense = 0;
        for (const row of faRows) {
          // Số hỏng thì ném lỗi ("chưa tải được"), không thành 0 rồi báo LỆCH oan.
          const inc = financialReadNumber(row.revenue);
          const exp = financialReadNumber(row.expense);
          income += inc;
          expense += exp;
          // F35: khoá theo building_id, cộng dồn nếu engine trả nhiều dòng/toà.
          const key = String(row.building_id ?? row.building_name ?? "—");
          const prev = byBuilding.get(key);
          byBuilding.set(key, {
            name: row.building_name ?? prev?.name ?? "—",
            income: (prev?.income ?? 0) + inc,
            expense: (prev?.expense ?? 0) + exp,
          });
        }
        fa = { income, expense, byBuilding };
      }

      // F36: phiếu ĐÃ HUỶ trong kỳ, phần kqkd_amount theo chiều (cash_income/cash_expense của nhánh KQKD).
      const cancelledRow = read.cancelled;
      const cancelled = cancelledRow
        ? {
            income: Number(cancelledRow.cash_income) || 0,
            expense: Number(cancelledRow.cash_expense) || 0,
          }
        : null;

      return {
        nonKqkdIncome,
        nonKqkdExpense,
        noBookCount: Number(all?.pending_count) || 0,
        noBookTotal: Number(all?.pending_total) || 0,
        noBookIncome: Number(all?.pending_income) || 0,
        noBookExpense: Number(all?.pending_expense) || 0,
        fa,
        cancelled,
      };
    },
  });
}

/** Đã thu thực tế của hoá đơn kỳ (billing_month, mọi thời điểm thu) — chỉ tải khi người xem mở chi tiết. */
export function useProfitInvoicePaid(opts: { ym: string; buildingIds?: string[]; enabled: boolean }) {
  const { ym, buildingIds, enabled } = opts;
  const bIds = buildingIds?.length ? buildingIds : undefined;
  return useQuery({
    meta: { label: "tiền đã thu của hoá đơn kỳ", errorDisplay: "inline" },
    queryKey: ["profit-verification", "invoice-paid", ym, bIds],
    enabled: enabled && !!ym,
    staleTime: 60_000,
    queryFn: async (): Promise<number> => {
      const data = requireProfitVerificationRpcData<unknown>("thống kê hoá đơn",
        await supabase.rpc("get_invoice_statistics_v2", { p_billing_month: ym, p_building_ids: bIds }));
      const row: unknown = Array.isArray(data) ? data[0] : data;
      if (row == null || typeof row !== "object" || !("total_paid" in row)) {
        throw new Error("UNAVAILABLE: RPC thống kê hoá đơn không trả dòng tổng hợp");
      }
      return Number(row.total_paid) || 0;
    },
  });
}
