import {z} from 'zod';
// Mốc huỷ và nhật ký thay đổi của một phiếu (chỉ đọc). Việc huỷ đi cửa chung `thu_chi_huy_v1` (src/hooks/thu-chi/useThuChiHuy).

import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { batBuoc } from "@/lib/queryGuard";
import { NAMED_COLUMNS, type LogNames } from "@/components/income-expenses/voucherHistoryFormat";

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

/** Tên của hạng mục, sổ quỹ, toà, phòng có mã nằm trong nhật ký. Mã nào không đọc được thì vắng mặt trong kết quả. */
export const useVoucherLogNames = (entries: VoucherChangeLogEntry[] | undefined) => {
  const ids = new Map<string, Set<string>>();
  for (const { before, after } of entries ?? []) {
    for (const [column, table] of Object.entries(NAMED_COLUMNS)) {
      for (const id of [before?.[column], after?.[column]]) {
        if (typeof id === "string" && id) ids.set(table, (ids.get(table) ?? new Set()).add(id));
      }
    }
  }
  const canHoi = [...ids].map(([table, set]) => [table, [...set].sort()] as const);
  return useQuery({
    queryKey: ["voucher-log-names", canHoi],
    enabled: canHoi.length > 0,
    staleTime: 60_000,
    queryFn: async (): Promise<LogNames> => {
      const lan = await Promise.all(canHoi.map(async ([table, list]) => {
        const { data, error } = await supabase.from(table as (typeof NAMED_COLUMNS)[keyof typeof NAMED_COLUMNS]).select("id,name").in("id", list);
        if (error) throw error;
        return data.map((row) => [row.id, row.name] as const);
      }));
      return Object.fromEntries(lan.flat());
    },
  });
};
