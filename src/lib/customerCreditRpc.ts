import type { Json } from "@/integrations/supabase/types";
import type { InvoiceFormData } from "@/types/invoice";

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,199}$/;

// Đường xoá mềm hoá đơn (invoice-delete / invoice-bulk-delete) đã gỡ khỏi FE
// 09/2026 — gôm về nút Huỷ. RPC soft_delete_* vẫn tồn tại trong DB (fail-closed,
// không call site) để lịch sử canonical_write_operations còn tra được.
export type CustomerCreditMutationKind =
  | "customer-refund"
  | "invoice-create"
  | "contract-forfeit"
  | "contract-move-out"
  | "invoice-cancel"
  | "invoice-force-cancel"
  | "invoice-restore";

export type CustomerCreditRpcName =
  | "create_invoice_with_credit_v1"
  | "terminate_contract_forfeit_with_credit_v1"
  | "terminate_contract_move_out_with_credit_v1"
  | "cancel_invoice_with_credit_v1"
  | "super_admin_force_cancel_invoice_with_credit_v1"
  | "restore_invoice_with_credit_v1";

export interface CustomerCreditRpcError {
  code?: string | null;
  message?: string | null;
  details?: string | null;
  hint?: string | null;
}

export interface PreparedCustomerCreditRequest {
  idempotencyKey: string;
}

// Generic theo kiểu THAM SỐ, không khai cứng `Record<string, unknown>`: kiểu đó
// làm mất hình dạng chính xác của args ngay tại biên, nên `supabase.rpc()` ở chỗ
// gọi không còn khớp được với chữ ký hàm Postgres và buộc phải ép `as any`.
// Để generic thì kiểu do builder dựng ra chảy thẳng tới `.rpc()` và được kiểm tra.
export type CustomerCreditRpcInvoker<Args = Record<string, unknown>> = (
  fn: CustomerCreditRpcName,
  args: Args,
) => PromiseLike<{ data: unknown; error: CustomerCreditRpcError | null }>;

const KEY_PREFIX: Record<CustomerCreditMutationKind, string> = {
  "customer-refund": "customer-credit-refund",
  "invoice-create": "invoice-credit-create",
  "contract-forfeit": "contract-credit-forfeit",
  "contract-move-out": "contract-credit-moveout",
  "invoice-cancel": "invoice-credit-cancel",
  "invoice-force-cancel": "invoice-credit-force-cancel",
  "invoice-restore": "invoice-credit-restore",
};

function normalizeIdempotencyKey(value: string): string {
  const key = value.trim();
  if (!IDEMPOTENCY_KEY_PATTERN.test(key)) {
    throw new Error(
      "idempotency_key must be 8 to 200 ASCII characters using A-Z, a-z, 0-9, ., _, :, or -",
    );
  }
  return key;
}

function requirePositiveMoney(value: number, field: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${field} must be positive`);
  }
  const rounded = Math.round(value * 100) / 100;
  if (rounded <= 0 || Math.abs(rounded - value) >= 1e-6) {
    throw new Error(`${field} must use at most two decimal places`);
  }
  return rounded;
}

const money = (value: number): number => Math.round((Number(value) || 0) * 100) / 100;

/** Ô giảm trừ gộp cả khuyến mãi và tiền dư. Khi hạ tổng, giữ khuyến mãi trước. */
export function invoiceCreditAfterPromotion(discount: number, credit: number, promotion = 0): number {
  const available = money(discount) - Math.max(0, money(promotion));
  return Math.max(0, Math.min(money(credit), money(available)));
}

/** Cùng trần với recognize_invoice_credit_v1. Nợ cũ nằm ngoài items.
 * Kiểm trước khi ghi chỉ số để còn sửa ô giảm trừ và gửi lại ngay. */
export function invoiceCreditLimitError({ items, applied_credit, discount_amount, previous_debt }:
  Pick<InvoiceFormData, 'items' | 'applied_credit' | 'discount_amount' | 'previous_debt'>): string | null {
  // So đúng số useCreateInvoice sẽ gửi. Tiền dư lớn hơn cả hoá đơn được giữ lại cho tháng sau.
  const { appliedCredit: credit, nonCreditDiscount } = capInvoiceCreditApplication({
    subtotal: items.reduce((sum, item) => sum + item.unit_price * item.quantity * item.coefficient, 0),
    previousDebt: previous_debt ?? 0,
    requestedDiscount: discount_amount ?? 0,
    requestedCredit: applied_credit ?? 0,
  });
  if (credit <= 0) return null;
  const charge = items.reduce((sum, item) =>
    item.accounting_class === 'DEPOSIT' || item.accounting_class === 'NON_PNL'
      ? sum : sum + money(item.unit_price * item.quantity * item.coefficient), 0);
  const limit = Math.max(0, money(charge - nonCreditDiscount));
  if (credit <= limit) return null;
  return `Tiền dư chỉ trừ được vào tiền phòng và dịch vụ tháng này, tối đa ${Math.round(limit).toLocaleString('vi-VN')}đ.`;
}

/** Chỉ cập nhật đoạn ghi chú tự điền, giữ nguyên chữ người lập nhập. */
export function invoiceCreditNotes(notes: string | undefined, applied: number): string {
  return (notes ?? '').split(' — ').flatMap(note => {
    if (!/^Nợ [\d.,]+ Tiền Thối$/.test(note)) return [note];
    return applied > 0 ? [`Nợ ${applied.toLocaleString('vi-VN')} Tiền Thối`] : [];
  }).join(' — ');
}

export interface InvoiceCreditApplicationInput {
  subtotal: number;
  previousDebt: number;
  requestedDiscount: number;
  requestedCredit: number;
}

export interface InvoiceCreditApplication {
  appliedCredit: number;
  discountAmount: number;
  nonCreditDiscount: number;
  remainingCredit: number;
}

/** Không tiêu thụ credit vượt số hóa đơn còn lại sau các giảm trừ khác. */
export function capInvoiceCreditApplication(
  input: InvoiceCreditApplicationInput,
): InvoiceCreditApplication {
  const requestedCredit = Math.max(0, money(input.requestedCredit));
  const requestedDiscount = Math.max(0, money(input.requestedDiscount));
  const nonCreditDiscount = Math.max(0, money(requestedDiscount - requestedCredit));
  const creditCapacity = Math.max(
    0,
    money(input.subtotal) + money(input.previousDebt) - nonCreditDiscount,
  );
  const appliedCredit = Math.min(invoiceCreditAfterPromotion(requestedDiscount, requestedCredit), creditCapacity);
  return {
    appliedCredit,
    discountAmount: money(nonCreditDiscount + appliedCredit),
    nonCreditDiscount,
    remainingCredit: money(requestedCredit - appliedCredit),
  };
}

/** Prepare once for a mutation submission so every retry reuses one key. */
export function prepareCustomerCreditRequest(
  kind: CustomerCreditMutationKind,
  idempotencyKey = `${KEY_PREFIX[kind]}-${globalThis.crypto.randomUUID()}`,
): PreparedCustomerCreditRequest {
  return { idempotencyKey: normalizeIdempotencyKey(idempotencyKey) };
}

export function selectInvoiceCreateRpc(appliedCredit: number):
  | "create_invoice_v1"
  | "create_invoice_with_credit_v1" {
  if (!Number.isFinite(appliedCredit) || appliedCredit < 0) {
    throw new Error("applied_credit cannot be negative");
  }
  return appliedCredit > 0
    ? "create_invoice_with_credit_v1"
    : "create_invoice_v1";
}

export function buildCustomerCreditRefundArgs(
  contractId: string,
  amount: number,
  request: PreparedCustomerCreditRequest,
) {
  return {
    p_contract_id: contractId,
    p_expected_amount: requirePositiveMoney(amount, "expected_amount"),
    p_idempotency_key: normalizeIdempotencyKey(request.idempotencyKey),
  };
}

export function readCustomerCreditRefund(result: unknown, expected: number) {
  if (typeof result === "object" && result !== null && "voucher_id" in result &&
      typeof result.voucher_id === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(result.voucher_id) &&
      "amount" in result && result.amount === expected && "code" in result &&
      typeof result.code === "string" && result.code.trim()) {
    return { voucherId: result.voucher_id, code: result.code };
  }
  throw new Error("Chưa xác nhận được phiếu chi. Kiểm tra ở Thu chi trước khi thử lại.");
}

export function buildCreditInvoiceCreateRpcArgs(
  baseArgs: Record<string, unknown>,
  appliedCredit: number,
  request: PreparedCustomerCreditRequest,
): Record<string, unknown> {
  const normalizedCredit = requirePositiveMoney(appliedCredit, "applied_credit");
  const totalDiscount = Number(baseArgs.p_discount_amount);
  if (!Number.isFinite(totalDiscount) || totalDiscount < normalizedCredit) {
    throw new Error("discount_amount must include the full applied_credit component");
  }
  const nonCreditDiscount = Math.round((totalDiscount - normalizedCredit) * 100) / 100;
  return {
    ...baseArgs,
    p_applied_credit: normalizedCredit,
    p_non_credit_discount_amount: nonCreditDiscount,
    p_idempotency_key: normalizeIdempotencyKey(request.idempotencyKey),
  };
}

// KHÔNG khai `: Record<string, unknown>` cho kiểu trả về. Annotation đó làm mất
// hình dạng chính xác của object, và khi đó `supabase.rpc()` không còn khớp được
// tham số với chữ ký hàm Postgres nữa — đó chính là lý do chỗ gọi phải ép `as any`.
// Để TypeScript tự suy ra thì tên và kiểu từng tham số được kiểm tra thật.
export function buildForfeitWithCreditRpcArgs(
  input: {
    contractId: string;
    forfeitDate: string;
    extraCharges?: Json[];
  },
  request: PreparedCustomerCreditRequest,
) {
  return {
    p_contract_id: input.contractId,
    p_forfeit_date: input.forfeitDate,
    p_extra_charges: input.extraCharges ?? [],
    p_idempotency_key: normalizeIdempotencyKey(request.idempotencyKey),
  };
}

export function buildMoveOutWithCreditRpcArgs(
  input: {
    contractId: string;
    moveOutDate: string;
    depositRefund: number;
    penaltyFee?: number;
    excessRent?: number;
    outstandingDebt?: number;
    notes?: string;
    extraCharges?: Json[];
    /** Khoản MÌNH trả lại khách (tiền phòng ngày không ở…) — thêm 22/08/2026. */
    refundItems?: Json[];
    shortfallMode?: "PAID" | "DEBT";
    receiptAccountId?: string | null;
  },
  request: PreparedCustomerCreditRequest,
) {
  return {
    p_contract_id: input.contractId,
    p_move_out_date: input.moveOutDate,
    p_deposit_refund: input.depositRefund,
    p_penalty_fee: input.penaltyFee ?? 0,
    p_excess_rent: input.excessRent ?? 0,
    p_outstanding_debt: input.outstandingDebt ?? 0,
    p_notes: input.notes ?? null,
    p_extra_charges: input.extraCharges ?? [],
    p_shortfall_mode: input.shortfallMode ?? "PAID",
    p_receipt_account_id: input.receiptAccountId ?? null,
    p_idempotency_key: normalizeIdempotencyKey(request.idempotencyKey),
    // Nằm trong payload_hash phía server: hai cú thanh lý khác khoản hoàn KHÔNG
    // được coi là replay của nhau.
    p_refund_items: input.refundItems ?? [],
  };
}

export function buildInvoiceCreditLifecycleRpcArgs(
  invoiceId: string,
  request: PreparedCustomerCreditRequest,
): { p_invoice_id: string; p_idempotency_key: string } {
  return {
    p_invoice_id: invoiceId,
    p_idempotency_key: normalizeIdempotencyKey(request.idempotencyKey),
  };
}

/** Credit lifecycle writes are canonical-only: every RPC error fails closed. */
export async function invokeCustomerCreditRpc<Args>(
  rpc: CustomerCreditRpcInvoker<Args>,
  fn: CustomerCreditRpcName,
  args: Args,
): Promise<unknown> {
  const result = await rpc(fn, args);
  if (result.error) throw result.error;
  return result.data;
}
