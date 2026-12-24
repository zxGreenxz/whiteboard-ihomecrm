import {z} from 'zod';
import {financialReadRows} from '@/lib/financialReadValidation';
// Điều kiện huỷ của phiếu CHI (can_flex_cancel_v1), mốc huỷ và nhật ký thay đổi của một phiếu. Việc huỷ đi cửa chung
// `thu_chi_huy_v1` (src/hooks/thu-chi/useThuChiHuy, 25/12/2026).

import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { readsBetweenBatches } from "@/lib/moneyBatch";
import { batBuoc } from "@/lib/queryGuard";
import { useThuChiHuy } from "@/hooks/thu-chi/useThuChiHuy";

// Đo trên prod 30/07/2026 (pg_get_functiondef public.can_flex_cancel_v1): reader
// trả đúng 11 mã dưới đây. Thứ tự kiểm của server cũng là thứ tự ưu tiên:
// DELETED → ALREADY_CANCELLED → STRICT_MODE → RESTRICTED → NO_ACTIVE_POSTING →
// NO_PERMISSION → NOT_CUSTODIAN → (NOT_MANUAL | CASHBOOK_CLOSED |
// HANDOVER_LOCKED | PROFIT_LOCKED | UNKNOWN).
export type FlexCancelBlockCode =
  | "STRICT_MODE"
  | "NOT_MANUAL"
  | "CASHBOOK_CLOSED"
  | "HANDOVER_LOCKED"
  | "PROFIT_LOCKED"
  | "DELETED"
  | "ALREADY_CANCELLED"
  | "RESTRICTED"
  | "NO_ACTIVE_POSTING"
  | "NO_PERMISSION"
  | "NOT_CUSTODIAN"
  | "UNKNOWN";

export interface FlexCancelEligibility {
  id: string;
  eligible: boolean;
  reason_code: FlexCancelBlockCode | null;
}

/** Vì sao nút Huỷ nhanh không dùng được cho phiếu này. */
export const FLEX_CANCEL_BLOCK_TEXT: Record<FlexCancelBlockCode, string> = {
  STRICT_MODE: "Tổ chức đang bật Chuẩn kế toán — dùng Hoàn tác rồi Huỷ",
  NOT_MANUAL: "Phiếu do luồng khác quản lý — huỷ ở màn hình nguồn",
  CASHBOOK_CLOSED: "Sổ quỹ đã chốt & bàn giao",
  HANDOVER_LOCKED: "Đang trong phiên bàn giao",
  PROFIT_LOCKED: "Tháng đã chốt lợi nhuận",
  DELETED: "Phiếu đã bị xoá khỏi hệ thống",
  ALREADY_CANCELLED: "Phiếu đã huỷ trước đó",
  RESTRICTED: "Phiếu có hạng mục hạn chế — bạn không được phép đụng vào",
  NO_ACTIVE_POSTING:
    "Phiếu ghi Đã chi nhưng không tìm thấy bút toán gốc — báo quản trị trước khi huỷ",
  NO_PERMISSION: "Bạn không có quyền huỷ phiếu thu chi ở toà này",
  NOT_CUSTODIAN: "Bạn không phải Người giữ sổ của sổ quỹ trên phiếu",
  UNKNOWN: "Không huỷ nhanh được",
};

// Hai mã này KHÔNG phải "cấm huỷ", chỉ là phép hỏi cũ không trả lời được cho phiếu loại đó: cửa Huỷ chung nhận mọi nguồn
// phiếu và tự quyết. Giữ nút bật — mờ nút ở đây là chặn oan.
export const FLEX_CANCEL_FALLBACK_CODES: ReadonlySet<FlexCancelBlockCode> =
  new Set<FlexCancelBlockCode>(["STRICT_MODE", "NOT_MANUAL"]);

export const flexCancelBlockText = (
  code: FlexCancelBlockCode | null | undefined,
): string => FLEX_CANCEL_BLOCK_TEXT[code ?? "UNKNOWN"] ?? FLEX_CANCEL_BLOCK_TEXT.UNKNOWN;

export interface FlexCancelGate {
  /** Nút Huỷ có bấm được không. */
  canCancel: boolean;
  /** true = gửi kèm hai phiên bản phiếu đang xem, để máy chủ từ chối khi người khác vừa đổi phiếu. */
  useFlexWriter: boolean;
  /** Câu giải thích cho tooltip / hộp thoại; null = không có gì phải nói. */
  reason: string | null;
}

/**
 * Dịch một dòng can_flex_cancel_v1 thành trạng thái nút Huỷ.
 *
 * `undefined` = server KHÔNG trả dòng nào cho id này (không thuộc tổ chức, phiếu
 * đã biến mất) hoặc query còn đang chạy. Trường hợp đó KHÔNG mờ nút: mặc định
 * lạc quan rồi để writer từ chối, còn hơn khoá nhầm lúc mạng chậm.
 */
export const flexCancelGate = (
  row: FlexCancelEligibility | null | undefined,
): FlexCancelGate => {
  if (!row) return { canCancel: true, useFlexWriter: false, reason: null };
  if (row.eligible) return { canCancel: true, useFlexWriter: true, reason: null };

  const code = row.reason_code ?? "UNKNOWN";
  if (FLEX_CANCEL_FALLBACK_CODES.has(code)) return { canCancel: true, useFlexWriter: false, reason: null };
  return { canCancel: false, useFlexWriter: false, reason: flexCancelBlockText(code) };
};

/** Hỏi server phiếu nào huỷ nhanh được, để không bày nút rồi mới báo lỗi. */
export const useFlexCancelEligibility = (ids: string[]) =>
  useQuery({
    queryKey: ["flex-cancel-eligibility", [...ids].sort().join(",")],
    enabled: ids.length > 0 && readsBetweenBatches,
    staleTime: 30_000,
    queryFn: async (): Promise<Record<string, FlexCancelEligibility>> => {
      const { data, error } = await supabase.rpc("can_flex_cancel_v1", {
        p_ids: ids,
      });
      if (error) throw error;
      const map: Record<string, FlexCancelEligibility> = {};
      for (const row of financialReadRows(data)) {
        if(typeof row.id!=='string'||!row.id||typeof row.eligible!=='boolean'||(row.reason_code!==null&&!Object.prototype.hasOwnProperty.call(FLEX_CANCEL_BLOCK_TEXT,row.reason_code)))throw new TypeError('Chưa đọc được điều kiện huỷ nhanh của phiếu.');
        map[row.id] = {...row,reason_code:row.reason_code as FlexCancelBlockCode|null};
      }
      return map;
    },
  });

/** Tên cũ của cửa Huỷ chung, còn giữ vì còn nơi gọi. */
export const useCancelVoucherFlex = () => useThuChiHuy();

export interface VoucherCancellation {
  cancelled_at: string | null;
  cancelled_by: string | null;
  cancelled_by_name: string | null;
  cancel_reason: string | null;
  cancellation_kind: string | null;
  created_at: string | null;
  approved_at: string | null;
  amount: number | null;
}

/** Mốc lập / duyệt / huỷ + lý do, để đối soát lại khi cần. */
export const useVoucherCancellation = (voucherId: string | null | undefined) =>
  useQuery({
    queryKey: ["voucher-cancellation", voucherId],
    enabled: !!voucherId,
    queryFn: async (): Promise<VoucherCancellation | null> => {
      const { data, error } = await supabase.rpc(
        "get_voucher_cancellation_v1",
        { p_voucher: batBuoc(voucherId, "voucherId") },
      );
      if (error) throw error;
      return (data ?? null) as unknown as VoucherCancellation | null;
    },
  });

// ── Nhật ký thay đổi (giá trị TRƯỚC / SAU) ──────────────────────────────────
// Nguồn: app_private.income_expense_change_log, trigger z99_ie_change_log
// (income_expenses: UPDATE + DELETE) và z99_ie_items_change_log
// (income_expense_items: INSERT + UPDATE + DELETE). Trigger đã lọc sẵn cột
// nhiễu (updated_at, *_version, hash…) nên dòng nào lên là dòng có nghĩa.

export type VoucherChangeScope = "VOUCHER" | "ITEM";
export type VoucherChangeOp = "INSERT" | "UPDATE" | "DELETE";

export interface VoucherChangeLogEntry {
  at: string;
  actor_id: string | null;
  actor_name: string | null;
  scope: VoucherChangeScope | string;
  op: VoucherChangeOp | string;
  /** Cột đã đổi; INSERT là ['*created*'], DELETE là ['*deleted*']. */
  cols: string[] | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

/** Nhật ký trước/sau của mọi lần sửa/huỷ phiếu (mới nhất trước). */
export const useVoucherChangeLog = (voucherId: string | null | undefined) =>
  useQuery({
    queryKey: ["voucher-change-log", voucherId],
    enabled: !!voucherId,
    queryFn: async (): Promise<VoucherChangeLogEntry[]> => {
      const { data, error } = await supabase.rpc(
        "get_voucher_change_log_v1",
        { p_voucher: batBuoc(voucherId, "voucherId") },
      );
      if (error) throw error;
      return z.array(z.object({
        at:z.string(),actor_id:z.string().nullable(),actor_name:z.string().nullable(),scope:z.string(),op:z.string(),cols:z.array(z.string()).nullable(),
        before:z.record(z.string(), z.unknown()).nullable(),after:z.record(z.string(), z.unknown()).nullable(),
      })).parse(data) as VoucherChangeLogEntry[];
    },
  });
