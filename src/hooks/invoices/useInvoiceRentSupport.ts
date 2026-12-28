import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { UseFormReturn } from 'react-hook-form';
import type { InvoiceEntryValues } from '@/lib/invoiceEntry';
import type { InvoiceFormData } from '@/types/invoice';
import {
  invoiceRentSupportContextSchema, previewInvoiceRentSupport, quoteInvoiceRentSupport,
  readInvoiceRentSupportPlan, readSavedInvoiceSupportRequest,
} from '@/lib/invoiceRentSupport';

const PREVIEW_REQUEST = '00000000-0000-4000-8000-000000000001';
const SUPPORT_CHECKING = 'Đang kiểm tra hỗ trợ của tháng và các khoản thu...';
/** Hết lượt đọc mà vẫn chưa sẵn sàng (vd. số máy chủ lệch số trên màn): không còn là "đang kiểm". */
const SUPPORT_UNCONFIRMED = 'Chưa xác nhận được hỗ trợ của tháng và các khoản thu; vui lòng tải lại trước khi lưu.';
interface Options {
  organizationId: string | null;
  contractId: string;
  enabled: boolean;
  items: InvoiceFormData['items'];
  credit: number;
  initialSupport?: number;
  initialCredit?: number;
  invoiceId?: string;
  kind?: 'MONTHLY' | 'SETTLEMENT';
  /** Lần lưu này là của việc nào (lập hoá đơn: hợp đồng và tháng). Mỗi việc giữ mã yêu cầu riêng; không truyền thì cả form là một việc. */
  target?: string;
}

/** Keep the saved/previous automatic parts out of the user's manual discount. */
export function useInvoiceRentSupport<T extends InvoiceEntryValues>(form: UseFormReturn<T>, options: Options) {
  const { organizationId, contractId, enabled, items, credit, invoiceId, kind = 'MONTHLY', target } = options;
  const values = form.watch();
  const subject = `${organizationId}|${contractId}|${invoiceId ?? ''}`;
  const parts = useRef({ subject, support: options.initialSupport ?? 0, credit: options.initialCredit ?? 0 });
  if (parts.current.subject !== subject) parts.current = { subject, support: options.initialSupport ?? 0, credit: options.initialCredit ?? 0 };
  const manual = (values.discount_amount || 0) - parts.current.support - parts.current.credit;
  const plan = useQuery({
    queryKey: ['invoice-support-plan', organizationId, contractId],
    enabled: enabled && !!organizationId && !!contractId,
    queryFn: async () => {
      const result = await readInvoiceRentSupportPlan(organizationId!, contractId);
      if (!result) throw new Error('Chưa có lịch hỗ trợ hợp lệ.');
      return result;
    },
    staleTime: 0,
  });
  const revenue = items.reduce((sum, item) => sum + (item.accounting_class === 'DEPOSIT' || item.accounting_class === 'NON_PNL' ? 0 : item.unit_price * item.quantity * item.coefficient), 0);
  const preview = plan.data ? previewInvoiceRentSupport(plan.data.schedule, values.billing_month, Math.max(0, revenue - Math.max(0, manual) - credit), kind) : undefined;
  useEffect(() => {
    if (!enabled || !preview || preview.state !== 'READY') return;
    const current = form.getValues();
    const manualAmount = (current.discount_amount || 0) - parts.current.support - parts.current.credit;
    if (manualAmount < 0) return;
    const total = manualAmount + preview.amount + credit;
    parts.current = { subject, support: preview.amount, credit };
    // RHF generics may contain extra fields; only invoice fields are written.
    const entry = form as unknown as UseFormReturn<InvoiceEntryValues>;
    if (current.discount_amount !== total) entry.setValue('discount_amount', total);
    if (current.applied_credit !== credit) entry.setValue('applied_credit', credit);
  }, [enabled, subject, preview?.amount, preview?.state, credit, values.discount_amount, form]);
  const context = plan.data && manual >= 0 ? invoiceRentSupportContextSchema.parse({ version: 1, expected_plan_revision: plan.data.revision, manual_discount_amount: String(manual), request_id: PREVIEW_REQUEST }) : undefined;
  const fingerprint = JSON.stringify([organizationId, contractId, plan.data?.revision, values.billing_month, items, manual, credit, kind]);
  const quote = useQuery({
    queryKey: ['invoice-support-quote', organizationId, contractId, plan.data?.revision, values.billing_month, items, manual, credit, kind],
    enabled: enabled && !!organizationId && !!context && preview?.state === 'READY',
    queryFn: async () => ({ fingerprint, value: await quoteInvoiceRentSupport(organizationId!, contractId, values.billing_month, items.map(item => ({ ...item })), credit, context!, kind) }),
    staleTime: 0,
  });
  const ready = !enabled || (!!quote.data && quote.data.fingerprint === fingerprint && quote.data.value.state === 'READY' && Number(quote.data.value.invoice_support) === preview?.amount && quote.data.value.plan_revision === plan.data?.revision && quote.data.value.billing_month === values.billing_month && !quote.isFetching && !plan.isFetching && !plan.isError && !quote.isError && preview?.state === 'READY');
  const error = !enabled ? null : plan.isError || quote.isError ? 'Không kiểm tra được hỗ trợ; vui lòng tải lại trước khi lưu.' : manual < 0 ? 'Giảm trừ phải đủ phần hỗ trợ và credit đã chọn.' : preview?.state === 'NEEDS_REVIEW' || quote.data?.value.state === 'NEEDS_REVIEW' ? 'Hỗ trợ vượt doanh thu đủ điều kiện; cần đối chiếu.' : !ready ? (plan.isFetching || quote.isFetching ? SUPPORT_CHECKING : SUPPORT_UNCONFIRMED) : null;
  /** Chỉ là đang chờ kiểm hỗ trợ (không phải lỗi): giao diện hiện vạch xám thay câu chữ
   *  (chủ chốt 02/10/2026). `error` giữ nguyên để chặn lưu và làm câu báo khi bấm lưu.
   *  Không còn lượt đọc nào chạy mà vẫn chưa sẵn sàng (vd. số máy chủ lệch số trên màn) thì
   *  KHÔNG phải đang chờ: `error` là SUPPORT_UNCONFIRMED và hiện thành câu chữ (review PR #116). */
  const checking = error === SUPPORT_CHECKING;
  // Các lần lưu chưa kết luận, theo việc; lần gửi gần nhất nằm cuối. Lưu việc khác không làm mất mã để đối chiếu việc này.
  const intents = useRef(new Map<string | undefined, { fingerprint: string; requestId: string; organizationId: string; contractId: string; invoiceId?: string }>());
  const [pending, setPending] = useState<(string | undefined)[]>([]);
  const prepare = async (payload: InvoiceFormData, { readbackOnly = false }: { readbackOnly?: boolean } = {}) => {
    // Resolve the previous attempt even when the user has changed month/form/org.
    const earlier = intents.current.has(target) ? target : [...intents.current.keys()].pop();
    const old = intents.current.get(earlier);
    if (old) {
      const saved = await readSavedInvoiceSupportRequest(old.organizationId, old.contractId, old.requestId, old.invoiceId);
      if (saved) return { context: undefined, saved, target: earlier };
    }
    // A blocked form may verify the durable attempt, never replace its identity
    // or prepare a new write just because the edited payload quotes as READY.
    if (readbackOnly) return { context: undefined, saved: null };
    if (!enabled) return { context: undefined, saved: null };
    if (!ready || !context || !organizationId) throw new Error(error ?? 'Chưa kiểm tra được hỗ trợ.');
    const nextFingerprint = JSON.stringify([organizationId, invoiceId, payload, context.expected_plan_revision, context.manual_discount_amount]);
    const own = intents.current.get(target);
    const intent = own?.fingerprint === nextFingerprint ? own : { fingerprint: nextFingerprint, requestId: globalThis.crypto.randomUUID(), organizationId, contractId, invoiceId };
    intents.current.delete(target);
    intents.current.set(target, intent);
    setPending([...intents.current.keys()]);
    return { context: { ...context, request_id: intent.requestId }, saved: null };
  };
  return { ready, error, checking, manual, support: preview?.amount ?? parts.current.support, credit, prepare, hasPending: pending.includes(target),
    resetParts: () => { parts.current = { subject, support: options.initialSupport ?? 0, credit: options.initialCredit ?? 0 }; },
    clear: (done = target) => { intents.current.delete(done); setPending([...intents.current.keys()]); }, refetch: async () => { await plan.refetch(); await quote.refetch(); } };
}
