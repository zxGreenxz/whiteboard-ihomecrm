// =============================================================================
// invoiceReportRows — dựng số liệu của MỘT hoá đơn cho cột Thu báo cáo lợi nhuận và "Các lần thanh toán". Hàm THUẦN.
//
// Hai nguồn cho cùng hình dòng: đọc bảng theo id (useInvoiceTotalsByIds, useFirstInvoiceDetails) và gói một lệnh của Báo cáo
// Lợi Nhuận (useProfitReportInvoices). Số tiền thiếu / sai thì financialReadNumber ném lỗi, không thành 0.
// =============================================================================
import { financialReadNumber, financialReadRows } from '@/lib/financialReadValidation';
import { invoiceTitleFromParts, invoiceTitlePartsOf, isFirstMonthInvoice, type InvoiceTitleParts } from '@/lib/invoiceUtils';

export interface InvoiceItemRow {
  type: string | null;
  description?: string | null;
  from_date: string | null;
  to_date?: string | null;
  amount?: unknown;
}

export interface InvoiceTotalLite {
  id: string;
  total_amount: number;
  paid_amount: number;
  remaining_amount: number;
  // Tên hoá đơn KHÔNG kèm phòng/toà (getInvoiceTitle trên bản ghi thiếu quan hệ
  // room/building) — cột Thu bên BC Lợi Nhuận hiện đúng tên như trang /invoices
  // nhưng gọn (phòng đã có cột riêng). Vd "TIỀN PHÒNG THÁNG ĐẦU TIÊN - 05/2026".
  displayTitle: string;
  /** Các phần dựng tên — nơi không có cột phòng riêng chèn tên phòng (invoiceTitleFromParts). */
  titleParts: InvoiceTitleParts;
}

/** Hình dòng đọc về (số tiền để unknown: financialReadNumber kiểm lại, sai hình thì ném). */
export interface InvoiceLiteRow {
  id: string;
  total_amount: unknown;
  paid_amount: unknown;
  remaining_amount: unknown;
  kind: string | null;
  billing_month: string | null;
  notes: string | null;
  issue_date: string | null;
  contract: { start_billing_date: string | null } | null;
  invoice_items: InvoiceItemRow[] | null;
}

export function invoiceTotalLiteOf(row: InvoiceLiteRow): InvoiceTotalLite {
  const titleParts = invoiceTitlePartsOf(row);
  return {
    id: row.id,
    total_amount: financialReadNumber(row.total_amount),
    paid_amount: financialReadNumber(row.paid_amount),
    remaining_amount: financialReadNumber(row.remaining_amount),
    // Không select room/building → title tự rớt phần "<phòng>/<toà>".
    displayTitle: invoiceTitleFromParts(titleParts, null),
    titleParts,
  };
}

export interface FirstInvoiceDetail {
  invoiceId: string;
  contractId: string | null;
  rentFrom: string | null;
  rentTo: string | null;
  // Tiền phòng + dịch vụ = total hoá đơn TRỪ phần cọc gộp trong hoá đơn (item
  // OTHER "Tiền cọc" — thiết kế hiện hành GỘP cọc còn thiếu vào HĐ tháng đầu).
  // Quy ước PHÒNG-TRƯỚC (khớp allocateDepositPortion): tiền thu phủ phần
  // phòng/DV trước, cọc sau cùng.
  rentServicePaid: number;
  rentServiceTotal: number;
  invoicePaid: number;
  invoiceTotal: number;
  depositPaid: number;
  depositTotal: number;
  // Phần cọc nằm NGAY TRONG hoá đơn này (item OTHER "Tiền cọc"); 0 với HĐ mới.
  depositInInvoice: number;
}

/** Hoá đơn đọc cho "chi tiết hoá đơn tháng đầu". */
export interface FirstInvoiceRow {
  id: string;
  total_amount: unknown;
  paid_amount: unknown;
  notes: string | null;
  contract: { id: string; start_billing_date: string | null; total_deposit: unknown; deposit_paid: unknown } | null;
  invoice_items: InvoiceItemRow[] | null;
}

// Item cọc bị nhồi vào hoá đơn (HĐ cũ): luôn là type OTHER mô tả "Tiền cọc".
function depositAmountInInvoice(items: readonly InvoiceItemRow[]): number {
  return items.reduce((sum, it) => {
    if (it.type !== 'OTHER') return sum;
    const raw = String(it.description ?? '').toLowerCase();
    const norm = raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const isCoc = raw.includes('cọc') || raw.includes('cược') || norm.includes('coc');
    return isCoc ? sum + financialReadNumber(it.amount) : sum;
  }, 0);
}

/** null = không phải hoá đơn tháng đầu của hợp đồng. */
export function firstInvoiceDetailOf(inv: FirstInvoiceRow): FirstInvoiceDetail | null {
  const items = financialReadRows(inv.invoice_items);
  // Nhận diện dùng CHUNG với tên hoá đơn "TIỀN PHÒNG THÁNG ĐẦU TIÊN"
  // (isFirstMonthInvoice): notes "tháng đầu"/"đầu tiên" HOẶC kỳ RENT
  // bắt đầu đúng contracts.start_billing_date.
  if (!isFirstMonthInvoice(inv)) return null;
  // Item RENT có from_date sớm nhất là dòng tiền phòng tháng đầu.
  const rent =
    items
      .filter((it) => it.type === 'RENT' && it.from_date)
      .sort((a, b) => String(a.from_date).localeCompare(String(b.from_date)))[0] ??
    items.find((it) => it.type === 'RENT') ??
    null;
  const invoiceTotal = financialReadNumber(inv.total_amount);
  const invoicePaid = financialReadNumber(inv.paid_amount);
  // Bỏ phần cọc gộp trong HĐ → còn tiền phòng + dịch vụ (đã trừ giảm
  // trừ). Quy ước PHÒNG-TRƯỚC: tiền thu phủ phần phòng/dịch vụ TRƯỚC,
  // cọc sau — KHỚP với phân bổ hạng mục lúc thu (allocateDepositPortion).
  const depositInInvoice = depositAmountInInvoice(items);
  const rentServiceTotal = Math.max(0, invoiceTotal - depositInInvoice);
  return {
    invoiceId: inv.id,
    contractId: inv.contract?.id ?? null,
    rentFrom: rent?.from_date ?? null,
    rentTo: rent?.to_date ?? null,
    rentServicePaid: Math.max(0, Math.min(invoicePaid, rentServiceTotal)),
    rentServiceTotal,
    invoicePaid,
    invoiceTotal,
    depositPaid: inv.contract ? financialReadNumber(inv.contract.deposit_paid) : 0,
    depositTotal: inv.contract ? financialReadNumber(inv.contract.total_deposit) : 0,
    depositInInvoice,
  };
}

export interface InvoiceRentPeriod {
  invoiceId: string;
  rentFrom: string;
  rentTo: string;
}

/**
 * Kỳ tiền phòng (from→to) của hoá đơn KHÔNG đủ ngày: khách vào/rời giữa tháng. Hệ chỉ set from_date/to_date cho item khi
 * prorate. null = đủ tháng. Cột Thu tô màu + ghi chú kỳ cho MỌI hoá đơn, không chỉ hoá đơn tháng đầu.
 */
export function invoiceRentPeriodOf(inv: { id: string; billing_month: string | null; invoice_items: InvoiceItemRow[] | null }): InvoiceRentPeriod | null {
  const rent = financialReadRows(inv.invoice_items)
    .filter((it) => it.type === 'RENT' && it.from_date && it.to_date)
    .sort((a, b) => String(a.from_date).localeCompare(String(b.from_date)))[0];
  if (!rent?.from_date || !rent.to_date) return null;
  // Chỉ tính "không đủ ngày" khi kỳ tiền phòng KHÔNG phủ trọn tháng hoá đơn
  // (loại trường hợp HĐ đủ tháng vẫn lỡ set from/to = 1→cuối tháng).
  const bm = inv.billing_month;
  if (bm && /^\d{4}-\d{2}$/.test(bm)) {
    const y = Number(bm.slice(0, 4));
    const m = Number(bm.slice(5, 7));
    const monthEnd = `${bm}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
    if (rent.from_date.slice(0, 10) <= `${bm}-01` && rent.to_date.slice(0, 10) >= monthEnd) return null;
  }
  return { invoiceId: inv.id, rentFrom: rent.from_date, rentTo: rent.to_date };
}
