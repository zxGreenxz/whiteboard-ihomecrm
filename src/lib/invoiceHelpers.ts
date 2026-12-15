/**
 * Invoice Helper Functions
 *
 * Provides utilities for invoice management including:
 * - Auto-generate invoice numbers based on settings
 * - Create auto-notifications for invoice events
 * - Calculate invoice amounts with services and late fees
 */

import { supabase } from '@/integrations/supabase/client';
import { generateInvoiceNumber } from './codeGenerator';
import { readInvoiceRentSupportPlan } from './invoiceRentSupport';
import { buildCustomerSupportMonths } from './rentSupport';
import { withOrg } from './orgPayload';

/**
 * Generate invoice number if auto-generation is enabled
 *
 * @param userId - User ID
 * @returns Generated invoice number or null if disabled
 */
export async function autoGenerateInvoiceNumber(
  userId: string
): Promise<string | null> {
  // Fetch invoice config settings
  const { data: settings } = await supabase
    .from('settings')
    .select('value')
    .eq('user_id', userId)
    .eq('key', 'invoice_config')
    .maybeSingle();

  if (!settings?.value) return null;

  const config = settings.value as any;

  // Check if auto-generation is enabled
  if (!config.auto_generate_invoice_number) return null;

  // Generate number using configured format
  const prefix = config.invoice_number_prefix || 'INV';
  const format = config.invoice_number_format || '{prefix}{year}{month}{seq:4}';

  try {
    const invoiceNumber = await generateInvoiceNumber(prefix, format, userId, 'YEARLY');
    return invoiceNumber;
  } catch (error) {
    console.error('Error generating invoice number:', error);
    return null;
  }
}

/**
 * Create notification for new invoice
 *
 * @param invoiceId - Invoice ID
 * @param userId - User ID
 * @param tenantName - Tenant name
 * @param invoiceNumber - Invoice number
 * @param amount - Invoice amount
 * @param dueDate - Due date
 */
export async function createInvoiceNotification(
  invoiceId: string,
  userId: string,
  tenantName: string,
  invoiceNumber: string,
  amount: number,
  dueDate: string
): Promise<void> {
  // Check notification settings
  const { data: settings } = await supabase
    .from('settings')
    .select('value')
    .eq('user_id', userId)
    .eq('key', 'notification_config')
    .maybeSingle();

  // Default: send notifications
  if (settings?.value && (settings.value as any).send_payment_confirmation === false) {
    return; // Don't send if disabled
  }

  // Create notification
  await supabase.from('notifications').insert({
    user_id: userId,
    type: 'NEW_INVOICE',
    channel: 'IN_APP',
    subject: 'Hóa đơn mới',
    content: `Hóa đơn ${invoiceNumber} đã được tạo cho ${tenantName}. Số tiền: ${amount.toLocaleString('vi-VN')}đ. Hạn thanh toán: ${new Date(dueDate).toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' })}.`,
    invoice_id: invoiceId,
    status: 'PENDING',
  });
}

// createPaymentReminderNotification / createOverdueNotification đã GỠ 21/10/2026
// cùng bộ nhắc trình duyệt (notificationScheduler.ts) — caller duy nhất của chúng.
// Nhắc hoá đơn giờ do máy chủ sinh (plan realtime + thông báo, mục B5), và guard
// notifications (B1) bỏ qua INSERT 4 loại nhắc legacy từ client.

/**
 * Create payment confirmation notification
 *
 * @param invoiceId - Invoice ID
 * @param userId - User ID
 * @param tenantName - Tenant name
 * @param invoiceNumber - Invoice number
 * @param amountPaid - Amount paid
 */
export async function createPaymentConfirmationNotification(
  invoiceId: string,
  userId: string,
  tenantName: string,
  invoiceNumber: string,
  amountPaid: number
): Promise<void> {
  // Check notification settings
  const { data: settings } = await supabase
    .from('settings')
    .select('value')
    .eq('user_id', userId)
    .eq('key', 'notification_config')
    .maybeSingle();

  if (settings?.value && (settings.value as any).send_payment_confirmation === false) {
    return; // Don't send if disabled
  }

  // Create payment confirmation
  await supabase.from('notifications').insert({
    user_id: userId,
    type: 'CUSTOM',
    channel: 'IN_APP',
    subject: 'Xác nhận thanh toán',
    content: `Đã nhận thanh toán ${amountPaid.toLocaleString('vi-VN')}đ cho hóa đơn ${invoiceNumber} của ${tenantName}.`,
    invoice_id: invoiceId,
    status: 'PENDING',
  });
}

/**
 * Calculate late payment fee based on settings
 *
 * @param userId - User ID
 * @param originalAmount - Original invoice amount
 * @param daysOverdue - Number of days overdue
 * @returns Late fee amount
 */
export async function calculateLateFee(
  userId: string,
  originalAmount: number,
  daysOverdue: number
): Promise<number> {
  if (daysOverdue <= 0) return 0;

  // Fetch invoice config
  const { data: settings } = await supabase
    .from('settings')
    .select('value')
    .eq('user_id', userId)
    .eq('key', 'invoice_config')
    .maybeSingle();

  if (!settings?.value) return 0;

  const config = settings.value as any;

  if (config.late_payment_fee_type === 'NONE') {
    return 0;
  }

  if (config.late_payment_fee_type === 'PERCENTAGE') {
    // Percentage per day
    const dailyRate = config.late_payment_fee_value || 0;
    return (originalAmount * dailyRate / 100) * daysOverdue;
  }

  if (config.late_payment_fee_type === 'FIXED') {
    // Fixed amount per day
    const dailyFee = config.late_payment_fee_value || 0;
    return dailyFee * daysOverdue;
  }

  return 0;
}

/**
 * Ngưỡng làm tròn: residual nhỏ hơn ngưỡng này thì coi như đã đủ, không tính
 * vào nợ cũ. Khớp với chức năng "Làm tròn tiền thiếu" trong useBulkRecordPayment.
 */
export const PREVIOUS_DEBT_ROUND_THRESHOLD = 10000;

/**
 * Phân bổ một lần thu hoá đơn (gộp cọc) thành phần DOANH THU và phần CỌC.
 * Quy ước: PHÒNG-TRƯỚC, CỌC-SAU — mỗi đồng thu phủ phần tiền phòng/dịch vụ
 * còn thiếu của hoá đơn trước, phần dư mới tính vào cọc. Thu đủ hoá đơn thì
 * kết quả đúng bằng phân bổ theo hạng mục hoá đơn (doanh thu = tổng − cọc).
 *
 * Bất biến (property): với mọi chuỗi thanh toán cộng dồn không vượt tổng HĐ,
 *  Σ revenuePortion = min(Σ thu, revenueTotal); Σ depositPortion = phần còn lại
 *  (revenueTotal = collectibleTotal − depositInInvoice).
 *
 * @param paymentAmount  số tiền của LẦN thu hiện tại (≥ 0)
 * @param depositInInvoice  tổng phần cọc gộp trong hoá đơn (≥ 0)
 * @param paidBefore  số đã thu của hoá đơn TRƯỚC lần này (= invoices.paid_amount, ≥ 0)
 * @param collectibleTotal  tổng phải thu của hoá đơn (= invoices.total_amount, ĐÃ gồm
 *   nợ cũ — KHÔNG cộng previous_debt lần nữa)
 * @param depositRecordedBefore  phần cọc ĐÃ ghi thành phiếu thu is_deposit cho HĐ này
 *   TRƯỚC lần thu hiện tại (mặc định 0). Cần để KHÔNG ghi cọc ĐÔI khi hoá đơn từng
 *   thu theo quy ước CŨ (cọc-trước): khi đó paidBefore đã gồm phần cọc này, phải trừ
 *   ra để suy đúng "doanh thu đã phủ". Bỏ trống (=0) → hành vi y hệt bản cũ.
 */
export function allocateDepositPortion(opts: {
  paymentAmount: number;
  depositInInvoice: number;
  paidBefore: number;
  collectibleTotal: number;
  depositRecordedBefore?: number;
}): { depositPortion: number; revenuePortion: number } {
  const paymentAmount = Math.max(0, opts.paymentAmount || 0);
  const depositInInvoice = Math.max(0, opts.depositInInvoice || 0);
  const paidBefore = Math.max(0, opts.paidBefore || 0);
  const collectibleTotal = Math.max(0, opts.collectibleTotal || 0);
  const revenueTotal = Math.max(0, collectibleTotal - depositInInvoice);
  // Cọc đã ghi trước đó (clamp [0, depositInInvoice]). paidBefore trừ phần cọc
  // này mới là "đã phủ doanh thu" — nếu không trừ, hoá đơn từng thu cọc-trước sẽ
  // bị tính lại cọc lần nữa (ghi đôi cọc, hụt doanh thu KQKD).
  const depositRecordedBefore = Math.min(
    Math.max(0, opts.depositRecordedBefore || 0),
    depositInInvoice,
  );
  const revenueCoveredBefore = Math.min(
    Math.max(0, paidBefore - depositRecordedBefore),
    revenueTotal,
  );
  const revenueRemaining = revenueTotal - revenueCoveredBefore;
  const revenuePortion = Math.min(paymentAmount, revenueRemaining);
  const depositPortion = paymentAmount - revenuePortion;
  return { depositPortion, revenuePortion };
}

// =============================================
// Contract Discount Slot — khuyến mãi tháng X/Y
// Tính slot còn lại cho HĐ kế tiếp dựa trên contracts.discounts + số HĐ đã có.
// =============================================

export interface ContractDiscountSlot {
  supportRevision?: number;
  billingMonth?: string;
  /** True nếu HĐ này còn được áp khuyến mãi (slotIndex <= totalMonths). */
  applicable: boolean;
  /** Slot thứ mấy (1-based) — VD slotIndex=2 nghĩa "tháng 2/Y". */
  slotIndex: number;
  totalMonths: number;
  amountPerMonth: number;
  /** Label ghi chú gợi ý, vd "Khuyến mãi HĐ — tháng 2/3 × 500.000đ". */
  label: string;
}

const EMPTY_DISCOUNT_SLOT: ContractDiscountSlot = {
  applicable: false,
  slotIndex: 0,
  totalMonths: 0,
  amountPerMonth: 0,
  label: '',
};

/**
 * Đếm slot khuyến mãi còn lại cho contract. Trả về slot KẾ TIẾP sẽ áp dụng
 * (đếm bao gồm HĐ vẫn còn hiệu lực: status ≠ CANCELLED, deleted_at IS NULL).
 *
 * - opts.excludeInvoiceId: khi edit HĐ hiện có, loại HĐ đó khỏi count để slot
 *   của chính nó được giữ nguyên.
 */
export async function getContractDiscountSlot(
  contractId: string,
  opts: { excludeInvoiceId?: string; billingMonth?: string } = {},
): Promise<ContractDiscountSlot> {
  if (!contractId) return EMPTY_DISCOUNT_SLOT;

  const { data: contract, error } = await supabase
    .from('contracts')
    .select('id, organization_id, discounts')
    .eq('id', contractId)
    .maybeSingle();

  if (error) throw error;
  if (!contract) throw new Error('Không tìm thấy hợp đồng để tính khuyến mãi.');
  const discounts = contract.discounts && typeof contract.discounts === 'object' && !Array.isArray(contract.discounts) ? contract.discounts : {};
  if (discounts.version === 2) {
    if (!contract?.organization_id || !opts.billingMonth) throw new Error('Chọn tháng hóa đơn để đọc lịch hỗ trợ.');
    const plan = await readInvoiceRentSupportPlan(contract.organization_id, contractId);
    if (!plan) throw new Error('Không tìm thấy lịch hỗ trợ v2.');
    const months = buildCustomerSupportMonths(plan.schedule);
    const month = months.find(value => value.billing_month === opts.billingMonth);
    const amount = Number(month?.agreed_amount ?? 0);
    return { applicable: amount > 0, slotIndex: 0, totalMonths: months.length, amountPerMonth: amount,
      label: amount > 0 ? `Hỗ trợ tiền thuê ${opts.billingMonth} — ${amount.toLocaleString('vi-VN')}đ` : '', supportRevision: plan.revision, billingMonth: opts.billingMonth };
  }
  const months = Number(discounts?.months) || 0;
  const amount = Number(discounts?.amount_per_month) || 0;
  if (months <= 0 || amount <= 0) return EMPTY_DISCOUNT_SLOT;

  // Đếm HĐ đã có cho contract (loại CANCELLED + soft-deleted).
  let countQuery = (supabase
    .from('invoices') as any)
    .select('id', { count: 'exact', head: true })
    .eq('contract_id', contractId)
    .is('deleted_at', null)
    .neq('status', 'CANCELLED');
  if (opts.excludeInvoiceId) {
    countQuery = countQuery.neq('id', opts.excludeInvoiceId);
  }
  const { count,error:countError } = await countQuery;
  if(countError) throw countError;
  if(count==null) throw new Error("Chưa xác nhận được số kỳ khuyến mãi đã dùng.");
  const usedSlots = Number(count) || 0;
  const slotIndex = usedSlots + 1;
  const applicable = slotIndex <= months;

  return {
    applicable,
    slotIndex,
    totalMonths: months,
    amountPerMonth: amount,
    label: applicable
      ? `Khuyến mãi HĐ — tháng ${slotIndex}/${months} × ${amount.toLocaleString('vi-VN')}đ`
      : '',
  };
}

// =============================================
// AUTO INVOICE GENERATION
// =============================================

import { format, startOfMonth, endOfMonth } from 'date-fns';

// Năm cột này NULLABLE trong DB (`invoice_generation_settings`, xem
// integrations/supabase/types.ts) — không cột nào có NOT NULL hay DEFAULT ở
// schema. Kiểu viết tay trước đây hẹp hơn DB nên nói dối chỗ gọi: hàng có cột
// NULL vẫn được trả về như thể luôn có giá trị. Nới kiểu cho khớp DB thay vì
// bịa giá trị mặc định tại chỗ đọc — nhánh "không có hàng" bên dưới vẫn trả bộ
// mặc định đầy đủ như cũ, nên hành vi không đổi.
export interface InvoiceGenerationSettings {
  auto_generate_enabled: boolean | null;
  generation_day: number | null; // 1-28
  due_days: number | null;
  include_previous_debt: boolean | null;
  auto_approve: boolean | null;
}

export interface GeneratedInvoiceItem {
  item_type: string;
  description: string;
  quantity: number;
  unit_price: number;
  amount: number;
}

export interface ContractForInvoice {
  id: string;
  contract_number: string;
  tenant_id: string;
  room_id: string | null;
  rent_price: number;
  start_date: string;
  end_date: string;
  start_billing_date: string | null;
  tenant?: {
    id: string;
    full_name: string;
    phone: string;
  };
  room?: {
    id: string;
    name: string;
    building_id: string;
    building?: {
      id: string;
      name: string;
    };
  };
  contract_services?: Array<{
    service_id: string;
    unit_price: number;
    initial_reading: number | null;
    service?: {
      id: string;
      name: string;
      type: string;
      unit: string;
    };
  }>;
}

/**
 * Get invoice generation settings for user
 */
export async function getInvoiceSettings(userId: string): Promise<InvoiceGenerationSettings | null> {
  const { data, error } = await supabase
    .from('invoice_generation_settings')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle();

  if (error || !data) {
    // Return default settings
    return {
      auto_generate_enabled: false,
      generation_day: 1,
      due_days: 5,
      include_previous_debt: true,
      auto_approve: false,
    };
  }

  return {
    auto_generate_enabled: data.auto_generate_enabled,
    generation_day: data.generation_day,
    due_days: data.due_days,
    include_previous_debt: data.include_previous_debt,
    auto_approve: data.auto_approve,
  };
}

/**
 * Save invoice generation settings
 */
export async function saveInvoiceSettings(
  userId: string,
  settings: Partial<InvoiceGenerationSettings>,
  organizationId: string | null | undefined
): Promise<void> {
  const { error } = await supabase
    .from('invoice_generation_settings')
    .upsert(withOrg({
      user_id: userId,
      ...settings,
      updated_at: new Date().toISOString(),
    }, organizationId));

  if (error) throw error;
}

// ĐÃ XOÁ 11/08/2026 — đường sinh hoá đơn PHÍA CLIENT.
//
// Năm hàm `getActiveContractsForInvoicing` · `getMeterReadingsForPeriod` ·
// `generateInvoiceItems` · `generateInvoiceForContract` · `bulkGenerateInvoices`
// nằm ở đây và KHÔNG file nào import. Chúng cũng không thể chạy được:
//   - insert vào `invoices` với `billing_period_from` / `billing_period_to` /
//     `issued_date` — ba cột KHÔNG TỒN TẠI trong schema;
//   - bỏ trống `billing_month` và `organization_id` — hai cột NOT NULL;
//   - insert vào `invoice_items` với `item_type`, trong khi cột tên `type` và
//     là enum bắt buộc;
//   - đọc `meter_readings.service_type`, cột cũng không tồn tại.
// Tức mọi lượt gọi chết ngay ở PGRST204, không phải sai lệch một trường.
//
// Hoá đơn thật sự được sinh PHÍA SERVER bằng SQL (`generate_invoices_for_building`
// và các RPC trong supabase/migrations); `src/` không có một câu insert nào vào
// bảng `invoices`.
//
// Nó nằm im được lâu vì `ts-baseline.json` miễn trừ file này. supabase-js
// 2.112 thêm `RejectExcessProperties` nên tên cột sai thành lỗi biên dịch —
// đó là thứ phơi khối mã này ra.


// NOTE (cũ, đã sai): "autoCreateInvoiceForContract đã hợp nhất vào contractHelpers.ts".
// File đó không còn tồn tại — xem khối giải thích phía trên.
