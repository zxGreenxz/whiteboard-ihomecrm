import { matchesIncoming } from '@/lib/contractCollection';
import { readContractDebts } from '@/lib/contractCollectionRpc';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { toast } from 'sonner';
import { useInvoice } from '@/hooks/useInvoices';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { useReceivingCashbooks } from '@/hooks/useReceivingCashbooks';
import { remainingOf } from '@/lib/collect';
import { canUse } from '@/lib/permissionCheck';
import { useReconcile } from '@/lib/bank-reconcile/context';
import { ledger } from '@/lib/bank-reconcile/ledger';
import { bank } from '@/lib/bank-reconcile/service';
import { clearCollection, collectionTarget, type TransferDraft } from '@/lib/bank-reconcile/transfer';

const failureText = 'Chưa thể điền khoản thu. Hãy kiểm tra lại quyền, sổ nhận, tiền vào và số còn nợ.';

type Target = NonNullable<ReturnType<typeof collectionTarget>>;

export default function IncomingDraft({ target, open }: {
  target: Target; open: (month: string, building: string, draft: TransferDraft) => void;
}) {
  const [failed, setFailed] = useState(false);
  const [choose, setChoose] = useState(false);
  const [selected, setSelected] = useState<TransferDraft['method']>();
  const scope = useReconcile();
  const { nonce, actor, org, invoiceId, buildingId, txId, accountId, day } = target;
  const valid = scope?.org === org && scope.actor === actor;
  const { refetch: permissions } = useMyPermissions();
  const { refetch: invoice } = useInvoice(valid ? invoiceId : undefined);
  const { refetch: books } = useReceivingCashbooks(valid ? org : null, buildingId);
  const callback = useRef(open);
  callback.current = open;
  useEffect(() => {
    if (!valid || failed) return;
    const timer = setTimeout(() => {
      if (!collectionTarget(nonce, true)) return;
      clearCollection(nonce);
      setFailed(true);
      toast.error(failureText);
    }, Math.max(0, target.expires - Date.now()));
    return () => clearTimeout(timer);
  }, [valid, failed, target, nonce]);
  useEffect(() => {
    if (!valid || failed) return;
    if (!collectionTarget(nonce)) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function check() {
      const rights = await permissions({ throwOnError: true });
      if (signal.aborted) return;
      if (!canUse(rights.data, 'thu_tien', 'collect', buildingId) ||
        !canUse(rights.data, 'bank_reconcile', 'view', buildingId)) throw new Error();
      const { rows } = await ledger.incoming(org, { accountId, txId, from: day, to: day }, null, signal);
      const credit = rows.find(row => row.txId === txId && row.match.state === 'no_voucher');
      if (!credit?.roomHints.some(h => h.canOpen && h.invoiceId === invoiceId && h.roomId === target.roomId &&
        h.contractId === target.contractId && h.buildingId === buildingId)) throw new Error();
      const { data: inv } = await invoice({ throwOnError: true });
      const amount = Number(credit.amount);
      if (!inv || inv.id !== invoiceId || inv.organization_id !== org || inv.building_id !== buildingId ||
        inv.room_id !== target.roomId || inv.contract_id !== target.contractId || !Number.isSafeInteger(amount) ||
        !['APPROVED', 'PARTIAL_PAID', 'OVERDUE'].includes(inv.status) || amount <= 0 || !inv.billing_month) throw new Error();
      const debts = await readContractDebts(org, [inv.contract_id]);
      if (!matchesIncoming(debts, inv.id, remainingOf(inv), amount) ||
          (!debts && inv.total_amount - (inv.paid_amount ?? 0) !== amount)) throw new Error();
      if (signal.aborted) return;
      const { data } = await books({ throwOnError: true });
      const methods = (['TK', 'TT'] as const).filter(m => data?.[m].some(b => b.id === accountId));
      if (signal.aborted) return;
      if (methods.length > 1 && !selected) { setChoose(true); return; }
      const method = selected ?? methods[0];
      if (!method || !methods.includes(method)) throw new Error();
      const paid = inv.paid_amount ?? 0;
      // C kiểm quyền thu trên đúng tòa, sổ, số đã trả và ngày trước khi điền.
      const { match } = await bank.preview(org, { accountId, invoiceId, amount: credit.amount, day,
        expectedPaid: String(paid), method, lineKey: 'incoming' }, signal);
      if (!match.candidates.some(c => c.txId === txId && !c.used && c.amount === credit.amount)) throw new Error();
      if (signal.aborted) return;
      if (!collectionTarget(nonce)) throw new Error();
      clearCollection(nonce);
      callback.current(inv.billing_month, buildingId, { invoiceId, actor, org, method, accountId, day, amount, paid });
    }
    void check().catch(() => {
      if (signal.aborted) return;
      clearCollection(nonce);
      setFailed(true);
      toast.error(failureText);
    });
    return () => controller.abort();
  }, [valid, failed, selected, target, nonce, org, actor, invoiceId, buildingId, txId, accountId, day, permissions, invoice, books]);
  if (failed) return null;
  if (choose && !selected) return <Dialog open onOpenChange={value => {
    if (!value) { clearCollection(nonce); setFailed(true); }
  }}>
    <DialogContent className="w-[calc(100vw-2rem)] rounded-xl sm:max-w-sm">
      <DialogTitle>Chọn hình thức thu</DialogTitle>
      <DialogDescription>Sổ này nhận được cả hai hình thức. Chọn một hình thức để kiểm tra lại và điền phiếu.</DialogDescription>
      <Button className="min-h-11" onClick={() => setSelected('TK')}>Chuyển khoản</Button>
      <Button className="min-h-11" variant="outline" onClick={() => setSelected('TT')}>Thanh toán</Button>
    </DialogContent>
  </Dialog>;
  return <p role="status" className="fixed left-1/2 top-2 z-40 -translate-x-1/2 rounded-lg bg-background p-3 text-sm shadow">Đang kiểm tra khoản thu…</p>;
}
