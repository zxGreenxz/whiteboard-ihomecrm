// =============================================
// useSettlementReport — báo cáo bàn giao tiền & đối soát sổ (theo kỳ).
// Gọi RPC cashbook_settlement_report_v2(công ty đang chọn, from, to) — SECURITY DEFINER, tự xét quyền reports_finance.handover_report, trả JSON:
//   accounts[]        — theo TỪNG sổ: thu/chi thực kỳ · đã bàn giao · số dư (=còn phải nộp)
//   sessions[]        — phiên bàn giao CONFIRMED trong kỳ
//   reconciliations[] — lần chốt/đối soát trong kỳ
// =============================================

import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useOrganization } from '@/contexts/OrganizationContext';

export interface SettlementAccount {
  account_id: string;
  name: string;
  owner_name: string | null;
  is_bank: boolean;
  current_balance: number;
  period_collected: number;
  period_spent: number;
  period_handed_over: number;
  last_reconciliation: {
    as_of_date: string;
    system_balance: number;
    counted_balance: number;
    diff: number;
    status: string;
    confirmed_at: string | null;
  } | null;
}

export interface SettlementSession {
  code: string | null;
  giver_name: string | null;
  receiver_name: string | null;
  gross: number;
  expense: number;
  net: number;
  voucher_count: number;
  status: string;
  confirmed_at: string | null;
  created_at: string | null;
  from_account: string | null;
}

export interface SettlementReconciliation {
  account_name: string;
  as_of_date: string;
  system_balance: number;
  counted_balance: number;
  diff: number;
  status: string;
  note: string | null;
  confirmed_at: string | null;
}

export interface SettlementReport {
  from: string;
  to: string;
  accounts: SettlementAccount[];
  sessions: SettlementSession[];
  reconciliations: SettlementReconciliation[];
}

/** Báo cáo bàn giao theo kỳ [from, to] (ISO yyyy-mm-dd). */
export const useSettlementReport = (from: string, to: string) => {
  const { selectedOrganizationId } = useOrganization();
  return useQuery({
    meta:{feedback:"inline"},
    queryKey: ['settlement-report', selectedOrganizationId, from, to],
    enabled: !!selectedOrganizationId && !!from && !!to,
    queryFn: async (): Promise<SettlementReport> => {
      // types.ts sinh từ production nên chưa có hàm này (migration 20261225070946).
      const { data, error } = await supabase.rpc('cashbook_settlement_report_v2' as never, {
        p_organization_id: selectedOrganizationId,
        p_from: from,
        p_to: to,
      } as never);
      if (error) throw error;
      const value=data as unknown as Partial<SettlementReport>|null;
      if(!value || !Array.isArray(value.accounts) || !Array.isArray(value.sessions) || !Array.isArray(value.reconciliations)) throw new TypeError("Unconfirmed settlement report source");
      return value as SettlementReport;
    },
  });
};
