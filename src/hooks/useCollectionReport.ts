// =============================================
// useCollectionReport / useThuTienInvoices — nguồn dữ liệu DUY NHẤT của /thu-tien
//
// Trước đây khung phone (useInvoices theo toà) và ManagePanel (useInvoices
// tất cả toà) bắn 2 query INVOICE_LIST_SELECT khổng lồ song song, đổi tab toà
// lại refetch nguyên bộ. Giờ: 1 query gọn cho CẢ KỲ (mọi toà, RLS tự giới hạn),
// mọi consumer (phone grid / ManagePanel / CollectionReport) lọc client-side
// → đổi toà / mở báo cáo = 0 request.
//
// THU_TIEN_SELECT chỉ chứa đúng cột trang này dùng (xem lib/collect.ts):
//   - KHÔNG kéo invoice_items (chỉ InvoiceDetailCard cần → useInvoiceItemsLite
//     lazy khi mở drawer đầy đủ)
//   - payments giữ (id, amount, payment_date, payment_method, created_at) cho
//     lọc theo ngày + phương thức (TM/TT/TK) + Hoàn tác + hiển thị giờ thu;
//     khoản đã hoàn tác (reversed_at) bị loại ngay sau khi tải
//   - KHÔNG tự đếm ở đây: fetchAllRows đã xin tổng số dòng ở trang đầu
// =============================================

import { financialReadNumber, financialReadRows } from '@/lib/financialReadValidation';
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { fetchAllRows } from '@/lib/supabaseFetchAll';
import type { InvoiceWithRelations } from '@/types/invoice';
import { useOrganization } from '@/contexts/OrganizationContext';
import { useThuTienBuildings } from '@/hooks/useThuTienBuildings';

// Cột/embeds ĐÚNG những gì /thu-tien dùng. name_sort giữ lại vì sort client
// của trang so theo name. organization_id: sổ nhận tiền (get_receiving_cashbooks_v1)
// đọc theo ĐÚNG tổ chức của hoá đơn — máy chủ từ chối toà của tổ chức khác.
// hermes-parity:begin thu-tien-collection
const THU_TIEN_SELECT = `
  id, organization_id, invoice_number, billing_month, kind, status, deleted_at, total_amount, paid_amount,
  remaining_amount, previous_debt, discount_amount, notes, building_id, room_id, contract_id,
  contract:contracts!invoices_contract_id_fkey (
    id, contract_number, status,
    contract_customers!contract_customers_contract_id_fkey (
      id, is_representative,
      customer:customers!contract_customers_customer_id_fkey (id, full_name, phone)
    )
  ),
  building:buildings!invoices_building_id_fkey (id, name, name_sort),
  room:rooms!invoices_room_id_fkey (id, name, name_sort),
  payments (id, amount, payment_date, payment_method, created_at, collection_id, reversed_at)
`;
// hermes-parity:end thu-tien-collection

/**
 * Phạm vi đọc của trang Thu tiền: công ty đang chọn + các toà được xem, xếp sẵn để làm khoá.
 * Hoá đơn và người thu (useInvoiceCollectors) PHẢI cùng dùng một phạm vi này.
 */
export const useThuTienScope = () => {
  const { selectedOrganizationId } = useOrganization();
  const scope = useThuTienBuildings();
  const buildingIds = scope.data?.map(building => building.id).sort();
  return { selectedOrganizationId, buildingIds, ready: !!selectedOrganizationId && buildingIds !== undefined && !scope.isError };
};

/** 1 query hoá đơn/kỳ (mọi toà) dùng chung cho cả trang Thu tiền. */
export const useThuTienInvoices = (billing_month: string) => {
  const { selectedOrganizationId, buildingIds, ready } = useThuTienScope();
  return useQuery({
    // Root 'invoices' GIỮ NGUYÊN → mọi invalidateQueries(['invoices']) hiện có
    // (useBulkRecordPayment/useDeletePayment/useUpdateInvoiceNote…) vẫn bắt được.
    queryKey: ['invoices', 'thu-tien', selectedOrganizationId, buildingIds, billing_month],
    enabled: ready,
    queryFn: async (): Promise<InvoiceWithRelations[]> => {
      if (!selectedOrganizationId || !buildingIds) throw new Error('Chưa xác nhận phạm vi thu tiền.');
      if (buildingIds.length === 0) return [];
      // Chỉ thu sau duyệt. Giữ cả hóa đơn đã thanh toán để xem lại theo ngày.
      // PAGED: nguồn DUY NHẤT của /thu-tien — vượt 1000 HĐ/kỳ mà không phân
      // trang là phòng biến mất khỏi grid + báo cáo cộng thiếu (bug cap-1000).
      // hermes-parity:begin thu-tien-collection — Hermes chép vùng này (public.thu_tien_collection_v1)
      const data = await fetchAllRows<InvoiceWithRelations>(
        (from, to) =>
          (supabase
            .from('invoices')
            .select(THU_TIEN_SELECT) as any)
            .is('deleted_at', null)
            .neq('status', 'CANCELLED')
            .neq('status', 'DRAFT')
            .eq('organization_id', selectedOrganizationId)
            .in('building_id', buildingIds)
            .eq('billing_month', billing_month)
            .order('created_at', { ascending: false })
            .order('id', { ascending: true }) // tiebreaker cho .range() ổn định
            .range(from, to),
        { label: 'thu-tien.invoices', throwOnError: true },
      );
      // hermes-parity:end thu-tien-collection
      // không nuốt lỗi (pattern perf round 06-30): null từ fetchAllRows = lỗi query
      if (data === null) throw new Error('Lỗi tải hoá đơn kỳ thu tiền');
      return data.map(invoice=>{
        if(!invoice || typeof invoice.id!=="string" || !invoice.id)throw new TypeError("Chưa tải đủ thông tin hóa đơn kỳ thu tiền.");
        return {...invoice,
          total_amount:financialReadNumber(invoice.total_amount),
          paid_amount:financialReadNumber(invoice.paid_amount),
          remaining_amount:financialReadNumber(invoice.remaining_amount),
          payments:financialReadRows(invoice.payments).map(payment=>{
            if(!payment || typeof payment.id!=="string" || !payment.id)throw new TypeError("Chưa tải đủ khoản thanh toán của hóa đơn.");
            return {...payment,amount:financialReadNumber(payment.amount)};
          })
            // Khoản đã hoàn tác (reversed_at) không còn là tiền đã thu — bỏ ngay ở
            // nguồn như useInvoices, nếu không "đã thu hôm nay"/theo ngày
            // (paymentsInRange, paidAsOf…) và báo cáo thu vẫn cộng nó.
            // hermes-parity:begin thu-tien-collection — Hermes chép bộ lọc này (thu_tien_collection_v1: payments reversed_at IS NULL)
            .filter(payment=>!(payment as typeof payment & { reversed_at?: string | null }).reversed_at),
            // hermes-parity:end thu-tien-collection
        };
      });
    },
    select: visibleInvoices,
  });
};

/** Lọc cả bản ghi cập nhật trong cache trước khi quy về ba trạng thái thu tiền. */
const visibleInvoices = (rows: InvoiceWithRelations[]) => rows.filter(
  (invoice) => !invoice.deleted_at && invoice.status !== 'CANCELLED' && invoice.status !== 'DRAFT',
);

interface CollectionReportParams {
  /** undefined = tất cả toà */
  building_id?: string;
  billing_month: string; // YYYY-MM
}

/** Wrapper giữ nguyên chữ ký cũ — building_id giờ lọc CLIENT-SIDE trên cache chung. */
export const useCollectionReport = ({
  building_id,
  billing_month,
}: CollectionReportParams) => {
  const query = useThuTienInvoices(billing_month);
  const invoices = useMemo(() => {
    const all = query.data ?? [];
    return building_id ? all.filter((i) => i.building_id === building_id) : all;
  }, [query.data, building_id]);
  return { ...query, invoices };
};

/** Chi tiết invoice_items cho drawer đầy đủ — chỉ fetch khi mở (lazy). */
export const useInvoiceItemsLite = (invoiceId?: string) =>
  useQuery({
    // Prefix ['invoice'] đã được các mutation hoá đơn invalidate sẵn.
    queryKey: ['invoice', invoiceId, 'items-lite'],
    enabled: !!invoiceId,
    queryFn: async () => {
      const { data, error } = await (supabase
        .from('invoice_items')
        .select('id, description, amount, sort_order, type, accounting_class') as any)
        .eq('invoice_id', invoiceId!)
        .order('sort_order', { ascending: true });
      if (error) throw error;
      if (!Array.isArray(data)) throw new Error('Chưa tải được các dòng hóa đơn. Tải lại hóa đơn trước khi tiếp tục.');
      return data.map(row=>({...row,amount:financialReadNumber(row.amount)})) as { id: string; description: string | null; amount: number; type: string; accounting_class: string | null }[];
    },
  });
