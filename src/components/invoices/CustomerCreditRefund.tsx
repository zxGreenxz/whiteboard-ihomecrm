import { useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { MoPhieu } from '@/components/thu-chi/MoPhieu';
import { Button } from '@/components/ui/button';
import { useExcessAmount } from '@/hooks/useInvoices';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { supabase } from '@/integrations/supabase/client';
import { canUse } from '@/lib/permissionPages';
import { friendlyError } from '@/lib/friendlyError';
import { FinancialWorkflowError } from '@/lib/financialWorkflowError';
import { isConfirmedFinancialRejection } from '@/lib/financialWorkflow';
import { refundCustomerCredit } from '@/lib/customerCreditRefundApi';
import { notifyCreditRefund } from '@/lib/customerCreditRefund';
import type { ContractWithRelations } from '@/types/contract';
import {
  buildCustomerCreditRefundArgs, prepareCustomerCreditRequest,
} from '@/lib/customerCreditRpc';

interface Props {
  contractId?: string | null;
  buildingId?: string | null;
  contractStatus?: string;
  contractScope?: Pick<ContractWithRelations, 'id' | 'room_id' | 'organization_id' | 'deleted_at' | 'room'>;
}

export function CustomerCreditRefund({ contractId, buildingId, contractStatus, contractScope }: Props) {
  if (!contractId || !buildingId) return null;
  return <CreditPermission contractId={contractId} buildingId={buildingId} contractStatus={contractStatus} contractScope={contractScope} />;
}

// Hợp đồng lịch sử vẫn mở được khi phòng hoặc toà đã xoá. RPC tiền dư
// chỉ chấp nhận phòng và toà còn hoạt động thuộc chính tổ chức của hợp đồng.
function canReadDetailCredit(scope: NonNullable<Props['contractScope']>, contractId: string, buildingId: string) {
  const room = scope.room;
  const building = room?.building;
  return scope.id === contractId && scope.deleted_at === null && !!scope.organization_id &&
    room?.id === scope.room_id && room?.deleted_at === null && room.building_id === buildingId &&
    building?.id === buildingId && building.deleted_at === null && building.organization_id === scope.organization_id;
}

function CreditPermission({ contractId, buildingId, contractStatus, contractScope }: Props & { contractId: string; buildingId: string }) {
  const { data: permissions } = useMyPermissions();
  if (!canUse(permissions, 'excess_amounts', 'view', buildingId)) return null;
  if (contractScope && !canReadDetailCredit(contractScope, contractId, buildingId)) {
    return <p className="m-3 text-sm text-muted-foreground">Chưa xác định được tiền dư của hợp đồng này.</p>;
  }
  return <CreditBalance key={contractId} contractId={contractId}
    allowEdit={canUse(permissions, 'excess_amounts', 'edit', buildingId)} contractStatus={contractStatus} />;
}

type Args = ReturnType<typeof buildCustomerCreditRefundArgs>;

function CreditBalance({ contractId, allowEdit, contractStatus }: {
  contractId: string; allowEdit: boolean; contractStatus?: string;
}) {
  const cache = useQueryClient();
  const balance = useExcessAmount(contractId);
  const amount = balance.data ?? 0;
  // Trả phòng chờ quyết toán cũng đổi trạng thái hợp đồng thành TERMINATED ngay khi xác nhận.
  const status = useQuery({
    queryKey: ['contracts', 'credit-refund', contractId],
    enabled: allowEdit && amount > 0 && !contractStatus,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.from('contracts').select('status')
        .eq('id', contractId).is('deleted_at', null).single();
      if (error) throw error;
      return data.status;
    },
  });
  const request = useRef<Args | null>(null);
  const key = ['excess-amount', contractId];
  const refund = useMutation({
    mutationFn: refundCustomerCredit,
    retry: false,
    onSuccess: () => {
      request.current = null;
      cache.setQueryData(key, 0);
      notifyCreditRefund(contractId);
      void cache.invalidateQueries({ queryKey: ['income-expenses'] });
      void cache.invalidateQueries({ queryKey: ['income-expense-stats'] });
    },
    onError: (error) => {
      if (isConfirmedFinancialRejection(error)) {
        request.current = null;
        toast.error('Chưa lập được phiếu', { description: error instanceof FinancialWorkflowError
          ? error.message : friendlyError(error, 'Chưa lập được phiếu').description });
        return;
      }
      const feedback = friendlyError(error, 'Chưa xác nhận được phiếu trả lại khách');
      toast.error(feedback.title, { description: feedback.description });
    },
    onSettled: () => { void cache.invalidateQueries({ queryKey: key }); },
  });
  if (balance.isError) {
    return <div role="status" className="m-3 flex flex-wrap items-center gap-2 text-sm">
      Chưa tải được tiền dư của hợp đồng.
      <Button type="button" size="sm" variant="outline" disabled={balance.isFetching}
        onClick={() => { void balance.refetch(); }}>Thử lại</Button>
    </div>;
  }
  if (!balance.isSuccess) return null;
  if (refund.data && amount <= 0) {
    return <div role="status" className="m-3 flex flex-wrap items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-950">
      <span>Đã lập phiếu chi {refund.data.code}, chưa chi tiền.</span>
      <MoPhieu voucherId={refund.data.voucherId} className="font-semibold underline underline-offset-2">Mở phiếu</MoPhieu>
    </div>;
  }
  if (!(amount > 0)) return null;
  const money = amount.toLocaleString('vi-VN') + 'đ';
  const state = contractStatus ?? (status.isSuccess ? status.data : null);
  const submit = () => {
    if (refund.isPending || !window.confirm('Lập phiếu chi ' + money + ' trả lại khách? Bạn sẽ chọn sổ và chi tiền ở Thu chi.')) return;
    // Mất kết nối rồi bấm lại cùng số tiền vẫn dùng mã lệnh ban đầu.
    if (request.current?.p_expected_amount !== amount) {
      request.current = buildCustomerCreditRefundArgs(contractId, amount, prepareCustomerCreditRequest('customer-refund'));
    }
    refund.mutate(request.current);
  };
  return <div className="m-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
    <span>Đang giữ tiền dư của khách <strong className="whitespace-nowrap tabular-nums">{money}</strong></span>
    {allowEdit && state && state !== 'TERMINATED' &&
      <Button type="button" size="sm" variant="outline" disabled={refund.isPending || balance.isFetching} onClick={submit}>
        {refund.isPending ? 'Đang lập phiếu…' : 'Trả lại khách'}
      </Button>}
  </div>;
}
