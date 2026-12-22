import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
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
 *  - drafts:   phiếu NHÁP trong kỳ (bị loại vì trang chỉ tính APPROVED).
 *  - nonKqkd:  phần tiền KHÔNG hạch toán KQKD (item cọc, phiếu override,
 *              bút toán nội bộ…) = tổng-mọi-khoản − tổng-KQKD. Chỉ có nghĩa
 *              khi trang đang bật "chỉ KQKD" (pnlOnly).
 *  - fa:       đối chiếu engine chia cổ đông fa_monthly_pnl_accrual (SQL)
 *              với engine accrual client — lệch ≠ 0 là báo động đỏ.
 *  - invoice:  tiền ĐÃ THU của hoá đơn kỳ này (get_invoice_statistics_v2) —
 *              thông tin đối chiếu dòng tiền, lệch với doanh thu ghi nhận
 *              là BÌNH THƯỜNG (thu trước/sau kỳ, khoản ngoài hoá đơn).
 */

const INTERNAL_SOURCES = Object.entries(VOUCHER_SOURCES)
  .filter(([, m]) => m.internal)
  .map(([k]) => k);

export interface ProfitVerificationData {
  draftCount: number;
  draftTotal: number;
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
  /** Đã thu thực tế của hoá đơn kỳ (mọi thời điểm thu). */
  invoicePaid: number | null;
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
      // Sáu lượt thống kê gói trong một lệnh (profit_report_verification_v1 gọi đúng các hàm trước đây web gọi rời).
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

      const draft = one("thống kê phiếu nháp", "draft");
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
          const inc = Number(row.revenue) || 0;
          const exp = Number(row.expense) || 0;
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

      // Đã thu của hoá đơn KỲ NÀY (billing_month) — mọi thời điểm thu.
      const inv = one("thống kê hoá đơn", "invoice");

      // F36: phiếu ĐÃ HUỶ trong kỳ, phần kqkd_amount theo chiều (cash_income/cash_expense của nhánh KQKD).
      const cancelledRow = read.cancelled;
      const cancelled = cancelledRow
        ? {
            income: Number(cancelledRow.cash_income) || 0,
            expense: Number(cancelledRow.cash_expense) || 0,
          }
        : null;

      return {
        draftCount: Number(draft?.pending_count) || 0,
        draftTotal: Number(draft?.pending_total) || 0,
        nonKqkdIncome,
        nonKqkdExpense,
        noBookCount: Number(all?.pending_count) || 0,
        noBookTotal: Number(all?.pending_total) || 0,
        noBookIncome: Number(all?.pending_income) || 0,
        noBookExpense: Number(all?.pending_expense) || 0,
        fa,
        invoicePaid: inv ? Number(inv.total_paid) || 0 : null,
        cancelled,
      };
    },
  });
}
