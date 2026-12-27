// "Sổ phiếu" lương điều hành của một người nhận: mọi phiếu (chưa chi, đã chi, đã huỷ). Chi, Hoàn tác, Huỷ bằng đúng hộp của
// trang Thu chi; bấm được hay không do máy chủ trả lời.

import { useMemo } from 'react';
import { MoPhieu } from '@/components/thu-chi/MoPhieu';
import { NutPhieu } from '@/components/thu-chi/NutPhieu';
import { useHopPhieu } from '@/components/thu-chi/useHopPhieu';
import { Badge } from '@/components/ui/badge';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { useManagerLedgerPayouts } from '@/hooks/profit-ledger/useProfitLedgerQueries';
import { useThuChiNut } from '@/hooks/thu-chi/useThuChiNut';
import { voucherStateLabel } from '@/lib/profitLedger/ownerLedgerView';
import { suyTrangThai } from '@/lib/thuChi/hopDong';
import { cn, formatVND } from '@/lib/utils';
import { formatISODateVN } from '@/lib/vnDate';
import { ProfitLedgerReadError } from './ProfitLedgerRouteBanner';
import { NUT_DONG_PHIEU } from './shareholderUtils';

export interface ManagerPayoutsSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  organizationId: string | null;
  manager: { id: string; name: string } | null;
  compact?: boolean;
}

export function ManagerPayoutsSheet({
  open, onOpenChange, organizationId, manager, compact = false,
}: ManagerPayoutsSheetProps) {
  const query = useManagerLedgerPayouts(open ? organizationId : null, manager?.id ?? null);
  const payouts = query.data;
  const hoi = useThuChiNut(useMemo(() => (payouts ?? []).map((payout) => payout.id), [payouts]));
  const hop = useHopPhieu();

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          side={compact ? 'bottom' : 'right'}
          className={compact ? 'max-h-[88vh] overflow-y-auto rounded-t-2xl px-3 pb-6' : 'w-full overflow-y-auto sm:max-w-xl'}
        >
          <SheetHeader className="pr-6 text-left">
            <SheetTitle>Phiếu lương điều hành · {manager?.name ?? '—'}</SheetTitle>
            <SheetDescription>Mọi phiếu chi lương điều hành của người này, mới nhất trước.</SheetDescription>
          </SheetHeader>
          <div className="mt-3">
            {query.isError ? (
              <ProfitLedgerReadError error={query.error} onRetry={() => { void query.refetch(); }} />
            ) : !payouts ? (
              <Skeleton className="h-32 w-full" aria-label="Đang tải phiếu lương điều hành" />
            ) : payouts.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">Chưa có phiếu lương điều hành nào.</p>
            ) : (
              <ul className="divide-y rounded-md border" data-testid="manager-payouts">
                {payouts.map((payout) => {
                  const cancelled = payout.approval_status === 'CANCELLED';
                  return (
                    <li
                      key={payout.id}
                      data-testid={`manager-payout-${payout.id}`}
                      className={cn('flex items-start gap-2 px-3 py-2.5 text-sm', cancelled && 'opacity-60')}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold">
                          <MoPhieu voucherId={payout.id} className="underline-offset-2 hover:underline">{payout.code ?? 'Phiếu chưa có mã'}</MoPhieu>
                          {!payout.is_ledger_voucher && <Badge variant="outline" className="ml-1 px-1.5 py-0 text-[10px]">phiếu cũ</Badge>}
                        </div>
                        <p className="truncate text-xs text-muted-foreground">
                          {formatISODateVN(payout.voucher_date)}{payout.account_name ? ` · sổ ${payout.account_name}` : ''}
                        </p>
                        <p className="text-xs text-muted-foreground">{voucherStateLabel(payout.approval_status, payout.posting_status)}</p>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="font-mono font-semibold">{formatVND(payout.total_amount)}</p>
                        <div className="mt-1 max-w-[220px]">
                          <NutPhieu
                            voucherId={payout.id} organizationId={organizationId} hoi={hoi} hop={hop} {...NUT_DONG_PHIEU}
                            trangThai={suyTrangThai({ type: 'EXPENSE', approval_status: payout.approval_status, posting_status: payout.posting_status })}
                          />
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </SheetContent>
      </Sheet>
      {hop.hop}
    </>
  );
}

export default ManagerPayoutsSheet;
