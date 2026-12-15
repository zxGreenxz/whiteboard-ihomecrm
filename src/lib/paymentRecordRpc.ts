import type { Database, Json } from "@/integrations/supabase/types";
import { collectionSettlement } from './collectionSettlement';
import { measureCollectionRpc } from './collectionTiming';

export type PaymentMethod = Database["public"]["Enums"]["payment_method"];

const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,199}$/;

function normalizeIdempotencyKey(idempotencyKey: string): string {
  const normalized = idempotencyKey.trim();
  if (!IDEMPOTENCY_KEY_RE.test(normalized)) {
    throw new Error(
      "idempotency_key must be 8 to 200 ASCII characters using A-Z, a-z, 0-9, ., _, :, or -",
    );
  }
  return normalized;
}

function isMoney(value: number, allowZero = false): boolean {
  if (!Number.isFinite(value) || (allowZero ? value < 0 : value <= 0)) return false;
  return Math.abs(Math.round(value * 100) - value * 100) < 1e-6;
}

export interface PaymentRpcError {
  code?: string | null;
  message?: string | null;
  details?: string | null;
  hint?: string | null;
}

export type CollectionOverpayAction = "REJECT" | "REFUND" | "CREDIT";

export interface InvoiceCollectionTenderInput {
  payment_method: PaymentMethod;
  gross_amount: number;
  account_id: string;
  /** Optional client metadata for fail-fast account invariants; never sent to RPC. */
  account_is_virtual?: boolean | null;
  change_account_id?: string | null;
  change_account_is_virtual?: boolean | null;
  rounding_account_id?: string | null;
  rounding_account_is_virtual?: boolean | null;
  receipt_number?: string | null;
  requested_change_amount?: number;
}

export interface RecordInvoiceCollectionInput {
  invoice_id: string;
  collection_date: string;
  tenders: InvoiceCollectionTenderInput[];
  overpay_action: CollectionOverpayAction;
  allow_rounding: boolean;
  /** Client total, allocated to TM tenders when building the existing V5 payload. */
  actual_change_amount?: number;
  notes?: string | null;
  receipt_image_url?: string | null;
  expected_paid_amount: number;
  contract_plan?: [string, number, number][];
  bank_ref?: string;
  duplicate_confirmed?: boolean;
}

export interface RecordInvoiceCollectionRpcArgs {
  p_invoice_id: string;
  p_collection_date: string;
  p_tenders: Json;
  p_overpay_action: CollectionOverpayAction;
  p_allow_rounding: boolean;
  p_notes: string | null;
  p_receipt_image_url: string | null;
  p_expected_paid_amount: number;
  p_idempotency_key: string;
}

function normalizeTender(tender: InvoiceCollectionTenderInput): InvoiceCollectionTenderInput {
  if (!isMoney(tender.gross_amount)) {
    throw new Error("Mỗi dòng thanh toán phải lớn hơn 0 và tối đa 2 số lẻ");
  }
  if (!tender.account_id?.trim()) {
    throw new Error("Mỗi dòng thanh toán phải có sổ quỹ nhận");
  }
  if (tender.account_is_virtual === true) {
    throw new Error("Sổ quỹ nhận tiền phải là sổ thật, không phải sổ ảo");
  }
  if (tender.change_account_id && tender.change_account_is_virtual === false) {
    throw new Error("Sổ quỹ tiền thối phải là sổ ảo");
  }
  if (tender.rounding_account_id && tender.rounding_account_is_virtual === false) {
    throw new Error("Sổ quỹ làm tròn phải là sổ ảo");
  }
  if (!(["TM", "TK", "TT"] as string[]).includes(tender.payment_method)) {
    throw new Error("Phương thức thanh toán không hợp lệ");
  }
  return {
    payment_method: tender.payment_method,
    gross_amount: tender.gross_amount,
    account_id: tender.account_id.trim(),
    change_account_id: tender.change_account_id?.trim() || null,
    rounding_account_id: tender.rounding_account_id?.trim() || null,
    receipt_number: tender.receipt_number?.trim() || null,
    ...(tender.requested_change_amount === undefined ? {} : { requested_change_amount: tender.requested_change_amount }),
  };
}

function normalizeCollectionInput(
  input: RecordInvoiceCollectionInput,
): RecordInvoiceCollectionInput {
  if (!input.invoice_id?.trim() || !input.collection_date) {
    throw new Error("Hóa đơn hoặc ngày thu không hợp lệ");
  }
  if (!Array.isArray(input.tenders) || input.tenders.length === 0) {
    throw new Error("Phải có ít nhất một dòng thanh toán");
  }
  if (!isMoney(input.expected_paid_amount, true)) {
    throw new Error("expected_paid_amount không hợp lệ");
  }
  if (!(["REJECT", "REFUND", "CREDIT"] as string[]).includes(input.overpay_action)) {
    throw new Error("overpay_action không hợp lệ");
  }
  let tenders = input.tenders.map(normalizeTender);
  if (input.actual_change_amount !== undefined) {
    const change = input.actual_change_amount;
    const cash = tenders.filter(t => t.payment_method === 'TM').reduce((s,t) => s + t.gross_amount, 0);
    if (input.overpay_action !== 'REFUND' || !isMoney(change, true) || change > cash) {
      throw new Error('Tiền thối thực tế không hợp lệ hoặc vượt tiền mặt TM');
    }
    let left = change;
    tenders = tenders.map(t => ({ ...t }));
    for (const tender of [...tenders].reverse()) {
      if (tender.payment_method !== 'TM') continue;
      tender.requested_change_amount = Math.min(left, tender.gross_amount);
      left = Math.round((left - tender.requested_change_amount) * 100) / 100;
    }
  }
  if (tenders.some(t => t.requested_change_amount !== undefined)) {
    for (const t of tenders) {
      if (input.overpay_action !== 'REFUND'
        || (t.payment_method !== 'TM' && t.requested_change_amount !== undefined)
        || (t.payment_method === 'TM' && (!isMoney(t.requested_change_amount!, true) || t.requested_change_amount! > t.gross_amount))) {
        throw new Error('Tiền thối từng dòng TM không hợp lệ');
      }
    }
  }
  return {
    ...input,
    invoice_id: input.invoice_id.trim(),
    tenders,
    notes: input.notes?.trim() || null,
    receipt_image_url: input.receipt_image_url?.trim() || null,
  };
}

export function buildRecordInvoiceCollectionRpcArgs(
  input: RecordInvoiceCollectionInput,
  idempotencyKey: string,
): RecordInvoiceCollectionRpcArgs {
  const normalized = normalizeCollectionInput(input);
  return {
    p_invoice_id: normalized.invoice_id,
    p_collection_date: normalized.collection_date,
    p_tenders: normalized.tenders.map((row, index) => index === 0 ? {
      ...row,
      ...(input.contract_plan && { contract_plan: input.contract_plan }),
      ...(input.bank_ref?.trim() && { bank_ref: input.bank_ref.trim() }),
      ...(input.duplicate_confirmed && { duplicate_confirmed: true }),
    } : row) as unknown as Json,
    p_overpay_action: normalized.overpay_action,
    p_allow_rounding: normalized.allow_rounding,
    p_notes: normalized.notes ?? null,
    p_receipt_image_url: normalized.receipt_image_url ?? null,
    p_expected_paid_amount: normalized.expected_paid_amount,
    p_idempotency_key: normalizeIdempotencyKey(idempotencyKey),
  };
}

export type CollectionRpcInvoker = (
  fn: "record_invoice_collection_v5",
  args: RecordInvoiceCollectionRpcArgs,
) => PromiseLike<{ data: unknown; error: PaymentRpcError | null }>;

/** New clients are V5-only: every error fails closed after exactly one RPC. */
export async function recordInvoiceCollectionV5(
  rpc: CollectionRpcInvoker,
  input: RecordInvoiceCollectionInput,
  idempotencyKey: string,
): Promise<unknown> {
  const normalizedKey = normalizeIdempotencyKey(idempotencyKey);
  const args = buildRecordInvoiceCollectionRpcArgs(input, normalizedKey);
  const start = performance.now();
  try {
    const canonical = await rpc("record_invoice_collection_v5", args);
    if (canonical.error) throw canonical.error;
    if (canonical.data && typeof canonical.data === 'object' && 'pending_review_id' in canonical.data) {
      throw Object.assign(new Error('Hai kỳ chưa thể ghi sổ. Đã lưu hồ sơ tại Thu tiền để chủ kỳ đối chiếu. Chưa trừ nợ, không thu lại.'), { code: 'PT409' });
    }
    return canonical.data;
  } finally {
    measureCollectionRpc(start);
  }
}

export interface InvoiceCollectionPlanningInput extends RecordInvoiceCollectionInput {
  invoice_total_amount: number;
  deposit_due?: number;
  has_contract?: boolean;
}

export interface PlannedInvoiceCollectionTender extends InvoiceCollectionTenderInput {
  line_index: number;
  retained_amount: number;
  applied_amount: number;
  change_amount: number;
  credit_amount: number;
  rounding_amount: number;
  revenue_amount: number;
  deposit_amount: number;
}

export interface InvoiceCollectionPlan {
  gross_amount: number;
  retained_amount: number;
  applied_amount: number;
  change_amount: number;
  credit_amount: number;
  rounding_amount: number;
  remaining_before: number;
  tenders: PlannedInvoiceCollectionTender[];
}

/** Mirrors server allocation rules for fail-fast validation and UI previews. */
export function planInvoiceCollection(
  input: InvoiceCollectionPlanningInput,
): InvoiceCollectionPlan {
  const normalized = normalizeCollectionInput(input);
  if (!isMoney(input.invoice_total_amount, true)) {
    throw new Error("Tổng hóa đơn không hợp lệ");
  }
  const depositDue = input.deposit_due ?? 0;
  if (!isMoney(depositDue, true) || depositDue - input.invoice_total_amount >= 0.01) {
    throw new Error("Dữ liệu cọc của hóa đơn vượt tổng phải thu; cần review kế toán");
  }

  const remaining = Math.max(input.invoice_total_amount - normalized.expected_paid_amount, 0);
  const grossTotal = normalized.tenders.reduce((sum, tender) => sum + tender.gross_amount, 0);
  const tmTotal = normalized.tenders
    .filter((tender) => tender.payment_method === "TM")
    .reduce((sum, tender) => sum + tender.gross_amount, 0);
  if (normalized.overpay_action === 'CREDIT' && input.has_contract === false) {
    throw new Error('Không thể giữ credit cho hóa đơn không có hợp đồng');
  }
  const hasExplicitChange = normalized.tenders.some(t => t.requested_change_amount !== undefined);
  const settlement = collectionSettlement({ gross: grossTotal, cash: tmTotal, remaining,
    action: normalized.overpay_action, allowRounding: normalized.allow_rounding,
    actualChange: hasExplicitChange ? normalized.tenders.reduce((s,t) => s + (t.requested_change_amount ?? 0), 0) : undefined });
  const { applied: appliedTotal, change: changeTotal, credit: creditTotal, rounding: roundingTotal } = settlement;
  const revenueDue = Math.max(input.invoice_total_amount - depositDue, 0);
  const depositAfter = Math.max(
    Math.min(depositDue, normalized.expected_paid_amount + appliedTotal - revenueDue),
    0,
  );
  if (roundingTotal > 0 && depositDue - depositAfter >= 0.01) {
    throw new Error("Không được làm tròn bỏ qua phần tiền cọc còn thiếu");
  }

  let remainingApply = appliedTotal;
  let changeLeft = changeTotal;
  let creditLeft = creditTotal;
  let paidCursor = normalized.expected_paid_amount;
  const lastLineIndex = normalized.tenders.length - 1;

  const planned = normalized.tenders.map((tender, lineIndex) => {
    let lineChange = 0;
    let lineCredit = 0;
    if (tender.payment_method === "TM" && changeLeft > 0) {
      const laterTmTotal = normalized.tenders
        .slice(lineIndex + 1)
        .filter((later) => later.payment_method === "TM")
        .reduce((sum, later) => sum + later.gross_amount, 0);
      lineChange = tender.requested_change_amount ?? Math.min(tender.gross_amount, Math.max(changeTotal - laterTmTotal, 0));
      changeLeft -= lineChange;
    }
    if (creditLeft > 0) {
      const laterGrossTotal = normalized.tenders
        .slice(lineIndex + 1)
        .reduce((sum, later) => sum + later.gross_amount, 0);
      lineCredit = Math.min(
        tender.gross_amount - lineChange,
        Math.max(creditTotal - laterGrossTotal, 0),
      );
      creditLeft -= lineCredit;
    }

    if (lineChange > 0 && !tender.change_account_id) {
      throw new Error("Thiếu sổ quỹ tiền thối");
    }
    const retained = tender.gross_amount - lineChange;
    const applied = Math.min(retained - lineCredit, remainingApply);
    remainingApply -= applied;

    const depositBefore = Math.max(Math.min(depositDue, paidCursor - revenueDue), 0);
    const nextPaidCursor = paidCursor + applied;
    const depositAfterLine = Math.max(Math.min(depositDue, nextPaidCursor - revenueDue), 0);
    const depositAmount = depositAfterLine - depositBefore;
    const revenueAmount = applied - depositAmount;
    paidCursor = nextPaidCursor;

    return {
      ...tender,
      line_index: lineIndex,
      retained_amount: retained,
      applied_amount: applied,
      change_amount: lineChange,
      credit_amount: lineCredit,
      rounding_amount: 0,
      revenue_amount: revenueAmount,
      deposit_amount: depositAmount,
    };
  });

  if (roundingTotal > 0) {
    const roundingAccount = normalized.tenders[lastLineIndex]?.rounding_account_id;
    if (!roundingAccount) throw new Error('Thiếu sổ quỹ làm tròn tiền thiếu');
    // A fully refunded last TM has no payment row. Keep rounding on actual money.
    const target = [...planned].reverse().find(t => t.applied_amount > 0)!;
    target.rounding_amount = roundingTotal;
    target.rounding_account_id = roundingAccount;
  }

  if (
    Math.abs(remainingApply) >= 0.01
    || Math.abs(changeLeft) >= 0.01
    || Math.abs(creditLeft) >= 0.01
  ) {
    throw new Error("Phân bổ collection không cân bằng");
  }

  return {
    gross_amount: grossTotal,
    retained_amount: grossTotal - changeTotal,
    applied_amount: appliedTotal,
    change_amount: changeTotal,
    credit_amount: creditTotal,
    rounding_amount: roundingTotal,
    remaining_before: remaining,
    tenders: planned,
  };
}

export function deriveInvoiceDepositDue(invoice: {
  invoice_items?: unknown;
  previous_debt_sources?: unknown;
}): number {
  const items = Array.isArray(invoice.invoice_items) ? invoice.invoice_items : [];
  const itemDeposit = (items as Array<Record<string, unknown>>).reduce((sum, item) => {
    const isDeposit = item.accounting_class === "DEPOSIT"
      || (
        item.type === "OTHER"
        && typeof item.description === "string"
        && item.description.trim().toLowerCase() === "tiền cọc"
      );
    return isDeposit ? sum + (Number(item.amount) || 0) : sum;
  }, 0);
  const sources = Array.isArray(invoice.previous_debt_sources)
    ? invoice.previous_debt_sources
    : [];
  const previousDeposit = (sources as Array<Record<string, unknown>>).reduce(
    (sum, source) => source.type === "deposit" ? sum + (Number(source.amount) || 0) : sum,
    0,
  );
  return Math.max(itemDeposit + previousDeposit, 0);
}

export interface ReverseInvoicePaymentInput {
  payment_id?: string | null;
  collection_id?: string | null;
  reversal_date: string;
  reason: string;
  idempotency_key: string;
}

export type ReversePaymentRpcInvoker = (
  fn: "reverse_invoice_collection_v5" | "undo_invoice_payment_compat_v1",
  args: Record<string, unknown>,
) => PromiseLike<{ data: unknown; error: PaymentRpcError | null }>;

/**
 * Đường nào đã thật sự chạy (Đợt 5). Server tự quyết theo chế độ kế toán của
 * tổ chức, FE chỉ đọc lại để nói đúng chuyện đã xảy ra:
 *  - IN_PLACE_CANCEL: chính phiếu thu bị huỷ, KHÔNG có phiếu đối ứng nào.
 *  - COUNTER_VOUCHER: sinh phiếu chi đối ứng như trước (chế độ Chuẩn kế toán).
 * Đường legacy v3 không trả trường này nên đọc ra `undefined`.
 */
export type ReversalMode = "IN_PLACE_CANCEL" | "COUNTER_VOUCHER";

export function readReversalMode(result: unknown): ReversalMode | null {
  const mode = (result as { reversal_mode?: unknown } | null)?.reversal_mode;
  return mode === "IN_PLACE_CANCEL" || mode === "COUNTER_VOUCHER" ? mode : null;
}

export async function reverseInvoicePaymentBySource(
  rpc: ReversePaymentRpcInvoker,
  input: ReverseInvoicePaymentInput,
): Promise<{
  result: unknown;
  source: "COLLECTION" | "LEGACY_PAYMENT";
  reversalMode: ReversalMode | null;
}> {
  const key = normalizeIdempotencyKey(input.idempotency_key);
  const reason = input.reason.trim();
  if (!input.reversal_date || reason.length < 8 || reason.length > 1000) {
    throw new Error("Ngày hoàn tác hoặc lý do 8-1000 ký tự không hợp lệ");
  }

  const collectionId = input.collection_id?.trim() || null;
  const paymentId = input.payment_id?.trim() || null;
  if (!collectionId && !paymentId) {
    throw new Error("Nguồn hoàn tác không hợp lệ: cần collection_id hoặc payment_id legacy");
  }

  const source = collectionId ? "COLLECTION" : "LEGACY_PAYMENT";
  const response = collectionId
    ? await rpc("reverse_invoice_collection_v5", {
        p_collection_id: collectionId,
        p_reversal_date: input.reversal_date,
        p_reason: reason,
        p_idempotency_key: key,
      })
    : await rpc("undo_invoice_payment_compat_v1", {
        p_payment_id: paymentId,
        p_reason: reason,
        p_idempotency_key: key,
      });
  if (response.error) throw response.error;
  return { result: response.data, source, reversalMode: readReversalMode(response.data) };
}
