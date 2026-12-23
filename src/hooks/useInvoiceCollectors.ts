import {financialReadRows,financialReadNumber} from '@/lib/financialReadValidation';
// =============================================
// useInvoiceCollectors — AI đã thu BAO NHIÊU cho từng hoá đơn.
//
// payments không lưu người thu (user_id = owner hoá đơn để khớp RLS) —
// người thu thật nằm ở income_expenses.creator_name của phiếu thu link
// payment_id (xem docs/he-thong/15-kenh-cong-khai-sale-thu-tien.md §4.7). Hook gom các phiếu thu APPROVED
// theo invoice_id → map { invoice_id: [{creator_name, amount, date}] }
// theo thứ tự thu trước → sau, phục vụ:
//  - Ô phòng: "{tên} Thu đủ" / "Thu thêm 2731K(T+N)"
//  - Drawer chi tiết: danh sách ai thu bao nhiêu.
// =============================================

import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { fetchAllRows } from '@/lib/supabaseFetchAll';
import { useThuTienScope } from '@/hooks/useCollectionReport';

export interface CollectorEntry {
  payment_id: string | null;
  creator_name: string | null;
  amount: number;
  /** voucher_date (DATE) của phiếu thu. */
  date: string | null;
}

export type CollectorsMap = Record<string, CollectorEntry[]>;

/** Dòng phiếu thu đọc về; `invoice` chỉ để lọc theo kỳ và toà. */
interface CollectorRow {
  invoice_id: string;
  payment_id: string | null;
  creator_name: string | null;
  total_amount: number | string | null;
  voucher_date: string | null;
  created_at: string | null;
}

/**
 * Người thu của cả kỳ, đọc song song với useThuTienInvoices.
 *
 * Trước 23/12/2026 hook nhận danh sách mã hoá đơn, nên phải chờ hoá đơn về rồi mới hỏi
 * (thêm một vòng mạng, 3–4 lệnh theo lô 100 mã). Nay lọc phiếu thu theo kỳ + công ty +
 * toà của chính hoá đơn, một lệnh. Dòng của hoá đơn đã huỷ/nháp/đã xoá có thể lẫn vào:
 * vô hại, vì trang tra theo mã của hoá đơn đang hiện.
 */
export const useInvoiceCollectors = (billing_month: string) => {
  const { selectedOrganizationId, buildingIds, ready } = useThuTienScope();

  return useQuery({
    // Tiền tố 'invoice-collectors' GIỮ NGUYÊN: realtime và các thao tác thu/hoàn tác làm mới theo nó.
    queryKey: ['invoice-collectors', selectedOrganizationId, buildingIds, billing_month],
    enabled: ready,
    queryFn: async (): Promise<CollectorsMap> => {
      if (!selectedOrganizationId || !buildingIds) throw new Error('Chưa xác nhận phạm vi thu tiền.');
      if (buildingIds.length === 0) return {};
      // hermes-parity:begin thu-tien-collection — Hermes chép vùng này (cột collectors của public.thu_tien_collection_v1)
      const rows = await fetchAllRows<CollectorRow>(
        (from, to) =>
          supabase
            .from('income_expenses')
            .select('invoice_id, payment_id, creator_name, total_amount, voucher_date, created_at, invoice:invoices!income_expenses_invoice_id_fkey!inner(id)')
            .eq('invoice.organization_id', selectedOrganizationId)
            .eq('invoice.billing_month', billing_month)
            .in('invoice.building_id', buildingIds)
            .eq('type', 'INCOME')
            .eq('approval_status', 'APPROVED')
            .is('deleted_at', null)
            .not('payment_id', 'is', null)
            .order('created_at', { ascending: true }) // thu trước → sau
            .order('id', { ascending: true }) // tiebreaker cho .range() ổn định
            .range(from, to),
        { label: 'thu-tien.collectors', throwOnError: true },
      );
      // hermes-parity:end thu-tien-collection

      const map: CollectorsMap = {};
      for (const row of financialReadRows(rows) as CollectorRow[]) {
        (map[row.invoice_id] ??= []).push({
          payment_id: row.payment_id,
          creator_name: row.creator_name,
          amount: financialReadNumber(row.total_amount),
          date: row.voucher_date,
        });
      }
      return map;
    },
  });
};
