import { canRoundContract, contractTender, depositDue, totalDue, type ContractDebt } from '@/lib/contractCollection';
import {financialReadNumber} from '@/lib/financialReadValidation';
import {runDurableCollection,reconcilePendingCollection,PriorCollectionSettledError} from '@/lib/pendingCollection';
import {lookupPendingCollection} from '@/lib/collectionRecovery';
import { collectionFailureMessage, confirmedCollection } from '@/lib/collectionFeedback';
import { beforeWrite } from '@/lib/beforeWrite';
import { voucherOutcomeUnknown } from '@/lib/voucherFeedback';
// =============================================
// Bulk Record Payment Hook
// Each invoice is exactly one record_invoice_collection_v5 call containing
// every TM/TK/TT tender. There is no client-side write fallback.
//
// Sổ nhận theo hình thức (đợt 1 sửa phiếu, 25/09/2026): khi item có `accounts`
// thì mỗi hình thức CHỈ lấy sổ của chính nó trong bảng đó — thiếu là lỗi, không
// rơi về `account_id` (tiền chuyển khoản không được lặng lẽ vào sổ tiền mặt).
// Máy chủ vẫn chặn sổ ngoài danh sách sổ nhận tiền của toà / người thu.
// =============================================

import { useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { getSessionUser } from '@/lib/authSession';
import { rpcNullable } from '@/lib/rpcNullable';
import { useToast } from '@/hooks/use-toast';
import {
  deriveInvoiceDepositDue,
  planInvoiceCollection,
  recordInvoiceCollectionV5,
  type InvoiceCollectionPlanningInput,
  type InvoiceCollectionTenderInput,
} from '@/lib/paymentRecordRpc';
import { deriveOverpayPolicy, planCollect } from '@/lib/collectPlan';
import { reconcileAfterPayment, savedCollection, type SavedCollection } from '@/lib/bank-reconcile/collection';

export interface BulkPaymentItem {
  invoice_id: string;
  invoice_number?: string;
  room_name?: string;
  amount_tm: number;
  amount_tk: number;
  amount_tt: number;
  /** Actual cash change, or exact overpayment when keep_as_credit=true. */
  change_amount: number;
  account_id: string;
  accounts?: Partial<Record<'TM' | 'TK' | 'TT', string>>;
  change_account_id: string | null;
  keep_as_credit?: boolean;
  receipt_image_url?: string | null;
  notes?: string;
  rounding_amount?: number;
  rounding_account_id?: string | null;
  /** Caller-owned stable key. The hook also caches one when omitted. */
  idempotency_key?: string;
  contractDebts?: ContractDebt[];
  duplicateConfirmed?: boolean;
}

export interface BulkPaymentParams {
  payment_date: string;
  items: BulkPaymentItem[];
}

export interface BulkPaymentFailure {
  invoice_id: string;
  invoice_number?: string;
  room_name?: string;
  message: string;
  outcomeUnknown?: boolean;
}

export interface BulkPaymentResult {
  ok: string[];
  failures: BulkPaymentFailure[];
  voucherIds?: string[];
  transfers?: SavedCollection[];
}

interface PreparedAttempt {
  organizationId:string;
  fingerprint: string;
  request: InvoiceCollectionPlanningInput;
  idempotencyKey: string;
}

const itemFingerprint = (paymentDate: string, item: BulkPaymentItem): string => JSON.stringify({
  payment_date: paymentDate,
  invoice_id: item.invoice_id,
  debts: item.contractDebts,
  confirmed: item.duplicateConfirmed,
  amount_tm: item.amount_tm,
  amount_tk: item.amount_tk,
  amount_tt: item.amount_tt,
  change_amount: item.change_amount,
  account_id: item.account_id,
  accounts: item.accounts ?? null,
  change_account_id: item.change_account_id,
  keep_as_credit: !!item.keep_as_credit,
  notes: item.notes?.trim() || null,
  rounding_amount: item.rounding_amount ?? 0,
  rounding_account_id: item.rounding_account_id ?? null,
  explicit_key: item.idempotency_key ?? null,
});

const resultVoucherIds = (result: unknown): string[] => {
  if (!result || typeof result !== 'object') return [];
  const tenders = (result as { tenders?: unknown }).tenders;
  if (!Array.isArray(tenders)) return [];
  return tenders
    .map((tender) => (tender as { voucher_id?: unknown })?.voucher_id)
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
};

/** Sổ nhận của một hình thức: bảng `accounts` (nếu có) là nguồn duy nhất. */
const receivingAccountOf = (item: BulkPaymentItem, method: 'TM' | 'TK' | 'TT'): string | undefined =>
  item.accounts ? item.accounts[method] : item.account_id;

const rpcMessage = (error: unknown): string => {
  if (error && typeof error === 'object' && 'message' in error) {
    return String((error as { message?: unknown }).message || 'Lỗi ghi nhận collection');
  }
  return error instanceof Error ? error.message : 'Lỗi không xác định';
};

export const useBulkRecordPayment = (options?: {silentFeedback?:boolean}) => {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const attemptsRef = useRef<Map<string, PreparedAttempt>>(new Map());

  return useMutation({
    mutationFn: async (params: BulkPaymentParams): Promise<BulkPaymentResult> => {
      const user = await getSessionUser();
      if (!user) throw new Error('Not authenticated');

      const ok: string[] = [];
      const failures: BulkPaymentFailure[] = [];
      const voucherIds: string[] = [];
      const transfers: SavedCollection[] = [];

      for (const item of params.items) {
        try {
          const prior=await reconcilePendingCollection(user.id,item.invoice_id,lookupPendingCollection);
          const label = item.room_name || item.invoice_number || 'Hóa đơn';
          if (prior) {
            reconcileAfterPayment(() => { transfers.push(...savedCollection(prior, item.invoice_id, label, false)); });
            attemptsRef.current.delete(item.invoice_id);
            ok.push(item.invoice_id);
            continue;
          }
          const fingerprint = itemFingerprint(params.payment_date, item);
          const cached = attemptsRef.current.get(item.invoice_id);
          let attempt = cached?.fingerprint === fingerprint ? cached : null;

          if (!attempt) {
            // Hai lần đọc của phần chuẩn bị chạy qua `beforeWrite`: mất mạng ở đó là chưa thu gì, dòng này không bị khoá.
            const invoice = await beforeWrite('thu tiền', async () => {
              const { data, error } = await supabase
                .from('invoices')
                .select(
                  'id, organization_id, invoice_number, total_amount, paid_amount, contract_id, previous_debt_sources, invoice_items(type, description, amount, accounting_class)',
                )
                .eq('id', item.invoice_id)
                .single();
              if (error || !data) throw error ?? new Error('Không đọc được hóa đơn');
              return data;
            });

            const grossLines = [
              { payment_method: 'TM' as const, gross_amount: Number(item.amount_tm) || 0 },
              { payment_method: 'TK' as const, gross_amount: Number(item.amount_tk) || 0 },
              { payment_method: 'TT' as const, gross_amount: Number(item.amount_tt) || 0 },
            ].filter((line) => line.gross_amount > 0);
            if (grossLines.length === 0) throw new Error('Số tiền thanh toán bằng 0');

            const totalAmount = financialReadNumber(invoice.total_amount);
            const paidAmount = financialReadNumber(invoice.paid_amount);
            const remaining = item.contractDebts ? totalDue(item.contractDebts) : Math.max(totalAmount - paidAmount, 0);
            const grossTotal = grossLines.reduce((sum, line) => sum + line.gross_amount, 0);
            const overpay = Math.max(grossTotal - remaining, 0);
            const overpayPolicy = deriveOverpayPolicy({
              total: grossTotal,
              amountTm: Number(item.amount_tm) || 0,
              remaining,
              hasContract: !!invoice.contract_id,
            });
            const keepAsCredit = overpay > 0
              && (overpayPolicy.mustKeepAsCredit || !!item.keep_as_credit);
            if (keepAsCredit && item.change_amount !== overpay) {
              throw new Error('Tiền giữ nợ khách phải đúng bằng phần dư');
            }
            const actualChange = keepAsCredit ? 0 : item.change_amount;
            const checked = planCollect({ lines: grossLines.map(l => ({ method: l.payment_method, amount: l.gross_amount })),
              remaining, hasContract: !!invoice.contract_id, keepAsCredit,
              changeAmount: keepAsCredit ? undefined : actualChange });
            if (checked.ok === false) throw new Error(checked.error);
            if (keepAsCredit && !invoice.contract_id) {
              throw new Error('Hóa đơn không gắn hợp đồng nên không thể giữ credit');
            }
            if (actualChange > 0 && !item.change_account_id) {
              throw new Error('Thiếu sổ quỹ tiền thối');
            }

            const accountIds = new Set<string>();
            for (const line of grossLines) {
              const accountId = receivingAccountOf(item, line.payment_method);
              if (accountId) accountIds.add(accountId);
            }
            if (item.change_account_id) accountIds.add(item.change_account_id);
            if (item.rounding_account_id) accountIds.add(item.rounding_account_id);
            const accountRows = await beforeWrite('thu tiền', async () => {
              const { data, error } = await supabase
                .from('accounts')
                .select('id, is_virtual')
                .in('id', [...accountIds]);
              if (error) throw error;
              return data;
            });
            const accountVirtuality = new Map(
              ((accountRows ?? []) as Array<{ id: string; is_virtual: boolean | null }>).map(
                (account) => [account.id, account.is_virtual],
              ),
            );

            const allowRounding = (Number(item.rounding_amount) || 0) > 0
              && (item.contractDebts ? canRoundContract(item.contractDebts, grossTotal - actualChange) : deriveInvoiceDepositDue(invoice) === 0);
            if (
              actualChange > 0
              && !keepAsCredit
              && accountVirtuality.get(item.change_account_id ?? '') !== true
            ) {
              throw new Error('Sổ quỹ tiền thối phải là sổ ảo');
            }
            if (
              allowRounding
              && accountVirtuality.get(item.rounding_account_id ?? '') !== true
            ) {
              throw new Error('Sổ quỹ làm tròn phải là sổ ảo');
            }
            const lastLineIndex = grossLines.length - 1;
            const tenders: InvoiceCollectionTenderInput[] = grossLines.map((line, index) => {
              const accountId = receivingAccountOf(item, line.payment_method);
              if (!accountId) throw new Error(`Thiếu sổ quỹ nhận cho ${line.payment_method}`);
              const accountIsVirtual = accountVirtuality.get(accountId);
              if (accountIsVirtual !== false) {
                throw new Error(`Sổ nhận ${line.payment_method} phải là sổ quỹ thật`);
              }
              return {
                ...(index === 0 ? contractTender(item.contractDebts, item.duplicateConfirmed) : {}),
                payment_method: line.payment_method,
                gross_amount: line.gross_amount,
                account_id: accountId,
                account_is_virtual: accountIsVirtual,
                change_account_id:
                  actualChange > 0 && line.payment_method === 'TM'
                    ? item.change_account_id
                    : null,
                change_account_is_virtual:
                  actualChange > 0 && line.payment_method === 'TM'
                    ? accountVirtuality.get(item.change_account_id ?? '') ?? null
                    : null,
                rounding_account_id:
                  allowRounding && index === lastLineIndex
                    ? (item.rounding_account_id ?? null)
                    : null,
                rounding_account_is_virtual:
                  allowRounding && index === lastLineIndex
                    ? accountVirtuality.get(item.rounding_account_id ?? '') ?? null
                    : null,
              };
            });

            const request: InvoiceCollectionPlanningInput = {
              invoice_id: item.invoice_id,
              collection_date: params.payment_date,
              tenders,
              overpay_action: keepAsCredit ? 'CREDIT' : actualChange > 0 ? 'REFUND' : 'REJECT',
              actual_change_amount: actualChange > 0 && actualChange !== overpay ? actualChange : undefined,
              allow_rounding: allowRounding,
              notes: item.notes?.trim() || null,
              receipt_image_url: item.receipt_image_url ?? null,
              expected_paid_amount: paidAmount,
              invoice_total_amount: totalAmount,
              deposit_due: item.contractDebts ? depositDue(item.contractDebts) : deriveInvoiceDepositDue(invoice),
              has_contract: !!invoice.contract_id,
            };
            planInvoiceCollection(request);
            attempt = {
              organizationId:invoice.organization_id,
              fingerprint,
              request,
              idempotencyKey: item.idempotency_key ?? `collect-${crypto.randomUUID()}`,
            };
            attemptsRef.current.set(item.invoice_id, attempt);
          }

          // `key` là khoá thật sự được gửi: hoá đơn còn dấu của lần thu trước thì đó là khoá CŨ của dấu.
          const result = await runDurableCollection({userId:user.id,organizationId:attempt.organizationId,invoiceId:item.invoice_id},attempt.idempotencyKey,async key=>confirmedCollection(await recordInvoiceCollectionV5(
            // Xem chú thích cùng chỗ ở useInvoicePayments.ts: hai tham số này
            // bắt buộc nhưng nhận NULL, bộ sinh không diễn đạt được.
            (fn, args) => supabase.rpc(fn, {
              ...args,
              p_notes: rpcNullable(args.p_notes),
              p_receipt_image_url: rpcNullable(args.p_receipt_image_url),
            }),
            attempt.request,
            key,
          )),lookupPendingCollection);
          confirmedCollection(result);
          voucherIds.push(...resultVoucherIds(result));
          reconcileAfterPayment(() => { transfers.push(...savedCollection(result, item.invoice_id, label, item.amount_tk > 0 || item.amount_tt > 0)); });
          attemptsRef.current.delete(item.invoice_id);
          ok.push(item.invoice_id);
        } catch (error) {
          const prior = error instanceof PriorCollectionSettledError ? error : null;
          // Khoá của lượt đã có kết luận trên máy chủ: lượt sau phải chuẩn bị lại (đọc lại hoá đơn, khoá mới).
          if (prior) attemptsRef.current.delete(item.invoice_id);
          failures.push({
            invoice_id: item.invoice_id,
            invoice_number: item.invoice_number,
            room_name: item.room_name,
            message: collectionFailureMessage(error),
            // Lần thu trước còn hiệu lực thì dòng này đã được thu: nơi gọi khoá dòng như dòng chưa rõ kết quả để
            // không thu thêm lần nữa trong cùng hộp. Đã bị hoàn tác thì để người dùng thu lại.
            outcomeUnknown: voucherOutcomeUnknown(error) || (!!prior && !prior.reversed),
          });
        }
      }

      return { ok, failures, voucherIds, transfers };
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['invoices'] });
      queryClient.invalidateQueries({ queryKey: ['contract-collection-debts'] });
      queryClient.invalidateQueries({ queryKey: ['room-transfer-electric'] });
      queryClient.invalidateQueries({ queryKey: ['invoice-rounding-report'] });
      queryClient.invalidateQueries({ queryKey: ['invoice'] });
      queryClient.invalidateQueries({ queryKey: ['payments'] });
      queryClient.invalidateQueries({ queryKey: ['invoice-statistics'] });
      queryClient.invalidateQueries({ queryKey: ['excess-amount'] });
      queryClient.invalidateQueries({ queryKey: ['income-expenses'] });
      queryClient.invalidateQueries({ queryKey: ['accounts-with-balance'] });
      queryClient.invalidateQueries({ queryKey: ['invoice-collectors'] });
      queryClient.invalidateQueries({ queryKey: ['handover-vouchers'] });
      queryClient.invalidateQueries({ queryKey: ['first-invoice-details'] });
      queryClient.invalidateQueries({ queryKey: ['profit-report-invoices'] });
      queryClient.invalidateQueries({ queryKey: ['invoice-payments-summary'] });
      queryClient.invalidateQueries({ queryKey: ['contract-deposit-vouchers'] });
    },
    onSuccess: (result) => {
      if (options?.silentFeedback) return;
      const okCount = result.ok.length;
      const failCount = result.failures.length;
      if (failCount === 0) {
        toast({ title: okCount ? 'Đã ghi nhận thu tiền' : 'Chưa có khoản thu mới', description: `Đã xác nhận ${okCount} hoá đơn.` });
      } else if (okCount === 0) {
        toast({ variant: 'destructive', title: 'Chưa hoàn tất thu tiền', description: `${failCount} hoá đơn cần kiểm tra. Xem lý do từng dòng; không gửi lại dòng chưa rõ kết quả.` });
      } else {
        toast({ title: 'Đã ghi nhận một phần', description: `Đã xác nhận ${okCount} hoá đơn; ${failCount} hoá đơn cần kiểm tra. Không thu lại các dòng đã xác nhận.` });
      }
    },
    onError: (error: Error) => {
      if (options?.silentFeedback) return;
      toast({ variant: 'destructive', title: 'Chưa hoàn tất thu tiền', description: collectionFailureMessage(error) });
    },
  });
};
