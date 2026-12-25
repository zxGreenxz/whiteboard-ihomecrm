// Dữ liệu phụ cho tab "Tổng quan kỳ" của màn Lương & thu nhập.
// Chỉ ĐỌC — không ghi, không đổi công thức lương.
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { readsBetweenBatches } from "@/lib/moneyBatch";
import { useSpecialFeePrices } from "@/hooks/useSpecialFeePrices";
import { financialReadNumber, financialReadRows } from '@/lib/financialReadValidation';
import { suyTrangThai } from '@/lib/thuChi/hopDong';

export interface FeeFundRow {
  buildingId: string;
  buildingName: string;
  amount: number;
  effectiveFrom: string | null;
}

/**
 * Nguồn A — phí Quản lý từ các tòa (brief §2.2). Ở sổ tòa đây là hạng mục chi
 * "Quản lý" (`quan_ly`); lấy GIÁ CÔNG BỐ áp cho tháng, không lấy
 * `building_fee_accounts.default_amount` (bị đường chi ghi đè sau mỗi lần đóng).
 * Tòa chưa công bố giá thì không cộng — đếm riêng ở `unpublished`.
 *
 * `newer`: cùng nguồn của một tháng SAU. Máy chủ trả giá mới nhất có hiệu lực tới tháng đó kèm tháng bắt đầu, nên khi mọi
 * tòa đều chưa có giá hoặc giá đã có từ `periodMonth` trở về trước thì tháng này dùng lại đúng câu trả lời ấy; có tòa
 * đổi giá sau tháng này mới hỏi riêng.
 */
export const useSalaryFeeFund = (
  periodMonth: string,
  enabled = true,
  newer?: ReturnType<typeof useSpecialFeePrices>,
) => {
  const month = periodMonth.slice(0, 7);
  const sameAsNewer = newer?.data?.every((p) => p.feeCategory !== "quan_ly" || p.effectiveFrom === null || p.effectiveFrom <= month);
  const own = useSpecialFeePrices(undefined, month, { enabled: enabled && (!newer || sameAsNewer === false) });
  const q = newer && sameAsNewer !== false ? newer : own;
  const value = useMemo(() => {
    const cells = (q.data ?? []).filter((p) => p.feeCategory === "quan_ly");
    const rows: FeeFundRow[] = cells
      .filter((p) => p.amount != null && p.amount > 0)
      .map((p) => ({ buildingId: p.buildingId, buildingName: p.buildingName, amount: p.amount as number, effectiveFrom: p.effectiveFrom }))
      .sort((a, b) => a.buildingName.localeCompare(b.buildingName, "vi"));
    return {
      rows,
      total: rows.reduce((s, r) => s + r.amount, 0),
      unpublished: cells.filter((p) => p.amount == null).length,
    };
  }, [q.data]);
  return { ...q, ...value };
};

export interface PendingPayout {
  staffId: string;
  voucherId: string;
  organizationId: string | null;
  amount: number;
  voucherDate: string | null;
  /** Phiếu lập theo cách cũ, đã nằm trong cột «đã trả» của bảng lương dù sổ quỹ chưa chi: không trừ thêm lần nữa. */
  inPaid: boolean;
}

type SalaryPayoutLink = {
  staff_id: string | null;
  payout_voucher_id: string | null;
  voucher: {
    id: string;
    organization_id: string | null;
    type: string | null;
    total_amount: number | string | null;
    approval_status: string | null;
    posting_status: string | null;
    posting_mode: string | null;
    voucher_date: string | null;
    deleted_at: string | null;
    items: { description: string | null; quantity: number | string | null; unit_price: number | string | null }[] | null;
  } | null;
};

/** Phiếu lương chưa chi của những người đang hiện. Thiếu phiếu hay thiếu tiền thì ném, không coi như "không có phiếu". */
export function pendingPayoutsOf(rows: SalaryPayoutLink[], staffIds: readonly string[]): PendingPayout[] {
  const pending: PendingPayout[] = [];
  for (const { staff_id, voucher } of rows) {
    if (!staff_id) throw new TypeError('Invalid salary payout link');
    if (!staffIds.includes(staff_id)) continue;
    if (!voucher?.approval_status) throw new TypeError('Incomplete salary voucher source');
    if (voucher.deleted_at || suyTrangThai(voucher) !== 'CHUA_CHI') continue;
    // Cả hai đường chi (canonical + legacy) ghi dòng cấn trừ là "Tiền phòng (khấu trừ)…".
    // Trừ dòng đó ra để so được với thực nhận (take_home đã trừ tiền phòng).
    const rent = financialReadRows(voucher.items).reduce((sum, item) => /^Tiền phòng/i.test(item.description || "")
      ? sum + financialReadNumber(item.quantity) * financialReadNumber(item.unit_price) : sum, 0);
    pending.push({
      staffId: staff_id, voucherId: voucher.id, organizationId: voucher.organization_id ?? null, voucherDate: voucher.voucher_date ?? null,
      inPaid: voucher.approval_status === 'APPROVED',
      amount: Math.max(0, financialReadNumber(voucher.total_amount) - rent),
    });
  }
  return pending;
}

/**
 * Phiếu lương CHƯA CHI của kỳ. Trả lương nay chi ngay trong một lần bấm, nên chỉ còn phiếu lập theo cách cũ và phiếu
 * vừa được hoàn tác. Lấy theo salary_monthly.payout_voucher_id (phiếu mới nhất của người đó trong kỳ).
 * `amount` là phần thực nhận của phiếu (không gồm dòng cấn trừ tiền phòng).
 *
 * Một lệnh cho cả kỳ, chạy ngay khi biết người xem là quản trị (không chờ bảng lương); `staffIds` chỉ để lọc kết quả.
 */
export const useSalaryPendingPayouts = (periodMonth: string, staffIds: string[], enabled = true) =>
  useQuery({
    meta: {feedback:'inline'},
    queryKey: ["salary-pending-payouts", periodMonth],
    enabled: !!periodMonth && enabled && readsBetweenBatches,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("salary_monthly")
        .select("staff_id, payout_voucher_id, voucher:income_expenses!salary_monthly_payout_voucher_id_fkey(id, organization_id, type, total_amount, approval_status, posting_status, posting_mode, voucher_date, deleted_at, items:income_expense_items(description, quantity, unit_price))")
        .eq("period_month", periodMonth)
        .not("payout_voucher_id", "is", null);
      if (error) throw error;
      return financialReadRows(data) as SalaryPayoutLink[];
    },
    select: (rows) => pendingPayoutsOf(rows, staffIds),
  });
