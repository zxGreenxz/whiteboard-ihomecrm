import { useContext } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { OrganizationContext } from '@/contexts/OrganizationContext';
import { supabase } from '@/integrations/supabase/client';
import { getSessionUserId } from '@/lib/authSession';
import { runFinancialPending } from '@/lib/financialPendingAction';
import { useToast } from '@/hooks/use-toast';

const status = z.enum(['PENDING', 'APPROVED', 'REJECTED', 'STALE']);
const entry = z.object({
  id: z.string().uuid(), invoice_id: z.string().uuid(), number: z.string(), month: z.string(),
  building_id: z.string(), building: z.string(), room_id: z.string(), room: z.string(),
  status, amount: z.number().positive(), paid: z.number().nonnegative(),
  requested_by: z.string(), manager: z.string(), requested_at: z.string(), mine: z.boolean(),
  reviewer: z.string().nullable(), reviewed_at: z.string().nullable(),
  reason: z.string().nullable(), evidence: z.string().nullable(), note: z.string().nullable(),
});
const report = z.object({ owner: z.boolean(), rows: z.array(entry) });
const receipt = z.object({ id: z.string().uuid(), status });
export type InvoiceLoss = z.infer<typeof entry>;
export type LossAction = 'REQUEST' | 'APPROVE' | 'REJECT';
export interface LossInput {
  action: LossAction;
  requestId: string;
  invoiceId: string;
  amount: number;
  reason: string;
  evidence: string;
}

export function indexLosses(data: z.infer<typeof report>) {
  const latest = new Map<string, InvoiceLoss>();
  // Máy chủ sắp mới nhất trước. Ưu tiên đề nghị còn hiệu lực khi thời điểm trùng nhau.
  for (const row of data.rows) {
    if (!latest.has(row.invoice_id) || row.status === 'APPROVED' || row.status === 'PENDING') {
      latest.set(row.invoice_id, row);
    }
  }
  return { ...data, latest, rows: data.rows.filter(row => data.owner || row.mine) };
}

async function readReport(org: string) {
  const {data, error} = await supabase.rpc('invoice_loss_report_v1', {p_organization_id: org});
  if (error) throw new Error(error.message);
  return report.parse(data);
}

export function useInvoiceLosses() {
  const org = useContext(OrganizationContext)?.selectedOrganizationId;
  return useQuery({
    queryKey: ['invoice-losses', org],
    enabled: !!org,
    queryFn: async () => {
      if (!org) throw new Error('Chưa chọn công ty.');
      return readReport(org);
    },
    select: indexLosses,
    staleTime: 15_000,
    refetchInterval: 60_000,
    retry: 1,
  });
}

export function useInvoiceLossAction() {
  const {toast} = useToast();
  const org = useContext(OrganizationContext)?.selectedOrganizationId;
  const client = useQueryClient();
  return useMutation({
    retry: false,
    mutationFn: async (input: LossInput) => {
      if (!org) throw new Error('Chưa chọn công ty.');
      const userId = await getSessionUserId();
      if (!userId) throw new Error('Cần đăng nhập lại.');
      const expected = { REQUEST: 'PENDING', APPROVE: 'APPROVED', REJECT: 'REJECTED' }[input.action];
      const request = input.action === 'REQUEST';
      return runFinancialPending<z.infer<typeof receipt>>({
        namespace: 'invoice-loss', userId, organizationId: org,
        businessKey: request ? input.invoiceId : input.requestId,
      }, async ({requestKey}) => {
        const {data, error} = await supabase.rpc('invoice_loss_action_v1', {
          p_organization_id: org, p_invoice_id: input.invoiceId, p_request_id: requestKey,
          p_amount: input.amount, p_action: input.action, p_reason: input.reason.trim(), p_evidence: input.evidence.trim(),
        });
        if (error) throw error;
        const result = receipt.safeParse(data);
        if (!result.success || result.data.id !== requestKey || result.data.status !== expected) {
          throw new Error('Chưa xác nhận được kết quả. Tải lại danh sách trước khi thử lại.');
        }
        return result.data;
      }, undefined, {
        requestKey: input.requestId,
        operation: request ? 'đề nghị đóng nợ' : 'xét duyệt công nợ',
        reconcile: async prior => {
          const row = (await readReport(org)).rows.find(r => r.id === prior.requestKey && r.invoice_id === input.invoiceId);
          if (row && (request || row.status !== 'PENDING')) return {
            outcome:'already-written', message:'Đề nghị đã được ghi nhận. Hãy xem lịch sử xử lý.', recordIds:[row.id],
          };
          return {outcome:'not-written'};
        },
      });
    },
    onSuccess: (_result, input) => toast({title: {
      REQUEST: 'Đã gửi chủ duyệt', APPROVE: 'Đã đóng khoản nợ không thu hồi được', REJECT: 'Đã từ chối, giữ nguyên công nợ',
    }[input.action]}),
    onSettled: async (_result, _error, input) => {
      const keys = ['invoice-losses', 'invoice', 'invoices'];
      if (input.action === 'APPROVE') keys.push('invoices-legacy','invoice-statistics','invoice-history',
        'invoice-totals-by-ids','unpaid-invoices','room-detail-invoices','building-detail-invoices',
        'room-latest-invoice','collection-cycle','profit-report-invoices','contract-invoices');
      await Promise.all(keys.map(key => client.invalidateQueries({queryKey: [key]})));
    },
  });
}
