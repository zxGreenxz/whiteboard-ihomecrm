import {financialReadRows} from '@/lib/financialReadValidation';
// Điều kiện huỷ của PHIẾU THU (can_cancel_income_voucher_v1): huỷ được không, huỷ cả đợt thu hay cả cặp bỏ cọc, vướng gì.
// Việc huỷ đi cửa chung `thu_chi_huy_v1` như phiếu chi (src/hooks/thu-chi/useThuChiHuy, 25/12/2026); máy chủ tự mở lại
// nợ hoá đơn và huỷ các phiếu đi cùng.

import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { readsBetweenBatches } from "@/lib/moneyBatch";
import { useThuChiHuy } from "@/hooks/thu-chi/useThuChiHuy";

/** Cách server sẽ huỷ phiếu — quyết định câu hỏi xác nhận ở UI. */
export type IncomeCancelMode = "MANUAL" | "COLLECTION" | "FORFEIT_PAIR";

export type IncomeCancelBlockCode =
  | "NOT_INCOME"
  | "DELETED"
  | "ALREADY_CANCELLED"
  | "NOT_OWNER"
  | "CASHBOOK_CLOSED"
  | "HANDOVER_LOCKED"
  | "PROFIT_LOCKED"
  | "LIFO_ORDER"
  | "CREDIT_SPENT"
  | "IS_REVERSAL"
  | "COUNTER_ALIVE"
  | "INVOICE_NO_PAYMENT"
  | "UNKNOWN";

export interface IncomeCancelEligibility {
  id: string;
  eligible: boolean;
  mode: IncomeCancelMode | null;
  reason_code: IncomeCancelBlockCode | null;
  /** Mã phiếu phải huỷ trước — chỉ có nghĩa với LIFO_ORDER. */
  blocking_voucher_code: string | null;
}

const BLOCK_TEXT: Record<IncomeCancelBlockCode, string> = {
  NOT_INCOME: "Đây là phiếu chi — huỷ ở luồng phiếu chi",
  DELETED: "Phiếu đã bị xoá khỏi hệ thống",
  ALREADY_CANCELLED: "Phiếu đã huỷ trước đó",
  NOT_OWNER:
    "Chỉ người đã thu khoản này hoặc chủ tổ chức mới huỷ được",
  CASHBOOK_CLOSED: "Sổ quỹ của phiếu đã chốt & bàn giao — kỳ đó khoá vĩnh viễn",
  HANDOVER_LOCKED:
    "Phiếu nằm trong phiên bàn giao đã xác nhận — phải huỷ phiên đó trước",
  // Khoá tháng lợi nhuận là tuyệt đối (chủ chốt 25/09/2026): muốn huỷ phiếu của
  // tháng đã chốt thì chủ công ty phải mở khoá tháng (có ghi lý do).
  PROFIT_LOCKED:
    "Tháng của phiếu đã chốt lợi nhuận — mọi phiếu của tháng đó bị khoá. Muốn huỷ, nhờ chủ công ty mở khoá tháng",
  LIFO_ORDER: "Hoá đơn còn khoản thu mới hơn phải huỷ trước",
  CREDIT_SPENT:
    "Tiền thừa của lần thu này đã được cấn sang hoá đơn khác — gỡ khoản đã cấn trước",
  IS_REVERSAL: "Đây là bút toán đối ứng — huỷ phiếu gốc thay vì huỷ phiếu này",
  COUNTER_ALIVE:
    "Khoản thu này đã được hoàn tác bằng phiếu chi đối ứng — huỷ phiếu đối ứng đó",
  INVOICE_NO_PAYMENT:
    "Khoản thu gắn hoá đơn nhưng không có khoản thanh toán liên kết — huỷ ở màn hình hoá đơn/thanh lý",
  UNKNOWN: "Không huỷ được phiếu này",
};

export const incomeCancelBlockText = (
  row: IncomeCancelEligibility | null | undefined,
): string => {
  const code = row?.reason_code ?? "UNKNOWN";
  const base = BLOCK_TEXT[code] ?? BLOCK_TEXT.UNKNOWN;
  if (code === "LIFO_ORDER" && row?.blocking_voucher_code) {
    return `Phải huỷ phiếu ${row.blocking_voucher_code} trước — hệ thống gỡ khoản thu theo thứ tự ngược thời gian`;
  }
  if (code === "COUNTER_ALIVE" && row?.blocking_voucher_code) {
    return `Khoản thu này đã được hoàn tác bằng phiếu chi ${row.blocking_voucher_code} — huỷ phiếu đó thay vì huỷ lại ở đây`;
  }
  return base;
};

export interface IncomeCancelGate {
  canCancel: boolean;
  mode: IncomeCancelMode | null;
  /** Câu giải thích cho tooltip; null = không có gì phải nói. */
  reason: string | null;
}

/**
 * Dịch một dòng can_cancel_income_voucher_v1 thành trạng thái nút Huỷ.
 *
 * `undefined` = server không trả dòng nào (phiếu của tổ chức khác) hoặc query
 * còn chạy. Mặc định LẠC QUAN rồi để writer từ chối — khoá nhầm lúc mạng chậm
 * khó chịu hơn là bấm rồi thấy lỗi.
 */
export const incomeCancelGate = (
  row: IncomeCancelEligibility | null | undefined,
): IncomeCancelGate => {
  if (!row) return { canCancel: true, mode: null, reason: null };
  if (row.eligible) return { canCancel: true, mode: row.mode, reason: null };
  return { canCancel: false, mode: row.mode, reason: incomeCancelBlockText(row) };
};

/** Hỏi server phiếu thu nào huỷ được, để không bày nút rồi mới báo lỗi. */
export const useIncomeCancelEligibility = (ids: string[]) =>
  useQuery({
    queryKey: ["income-cancel-eligibility", [...ids].sort().join(",")],
    enabled: ids.length > 0 && readsBetweenBatches,
    staleTime: 30_000,
    queryFn: async (): Promise<Record<string, IncomeCancelEligibility>> => {
      const { data, error } = await supabase.rpc(
        "can_cancel_income_voucher_v1",
        { p_ids: ids },
      );
      if (error) throw error;
      const map: Record<string, IncomeCancelEligibility> = {};
      for (const row of financialReadRows(data)) {
        if(typeof row.id!=='string'||!row.id||typeof row.eligible!=='boolean'||(row.mode!==null&&!['MANUAL','COLLECTION','FORFEIT_PAIR'].includes(row.mode))||(row.reason_code!==null&&!Object.prototype.hasOwnProperty.call(BLOCK_TEXT,row.reason_code))||(row.blocking_voucher_code!==null&&typeof row.blocking_voucher_code!=='string'))throw new TypeError('Chưa đọc được điều kiện huỷ phiếu thu.');
        map[row.id]={...row,mode:row.mode as IncomeCancelMode|null,reason_code:row.reason_code as IncomeCancelBlockCode|null};
      }
      return map;
    },
  });

// ── Quyết định dùng cửa nào ──────────────────────────────────────────────
// Mọi màn hình hỏi CHUNG hàm này thay vì tự đoán theo type, để đường THU và
// đường CHI không bao giờ lệch nhau giữa nút bấm và writer thật sự chạy.

export interface VoucherCancelDecision {
  /** Nút Huỷ có bấm được không. */
  canCancel: boolean;
  /** Câu giải thích cho tooltip; null = không có gì phải nói. */
  reason: string | null;
  /** true = phiếu THU: hộp xác nhận nói thêm việc mở lại nợ hoá đơn. */
  useIncomeDoor: boolean;
  /** Chỉ có nghĩa khi !useIncomeDoor: gửi kèm hai phiên bản phiếu đang xem. */
  useFlexWriter: boolean;
  /** Chỉ có nghĩa khi useIncomeDoor: huỷ cả đợt thu / cả cặp bỏ cọc? */
  mode: IncomeCancelMode | null;
}

export const voucherCancelDecision = (args: {
  type?: string | null;
  income?: IncomeCancelEligibility;
  /** Kết quả flexCancelGate() cho phiếu CHI — truyền vào để khỏi import chéo. */
  flexGate?: { canCancel: boolean; useFlexWriter: boolean; reason: string | null };
}): VoucherCancelDecision => {
  if (args.type === "INCOME") {
    const gate = incomeCancelGate(args.income);
    return {
      canCancel: gate.canCancel,
      reason: gate.reason,
      useIncomeDoor: true,
      useFlexWriter: false,
      mode: gate.mode,
    };
  }
  const flex = args.flexGate ?? { canCancel: true, useFlexWriter: false, reason: null };
  return {
    canCancel: flex.canCancel,
    reason: flex.reason,
    useIncomeDoor: false,
    useFlexWriter: flex.useFlexWriter,
    mode: null,
  };
};

/** Tên cũ của cửa Huỷ chung, còn giữ vì còn nơi gọi. */
export const useCancelIncomeVoucher = () => useThuChiHuy();
