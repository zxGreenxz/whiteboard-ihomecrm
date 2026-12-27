import { useState } from 'react';
import { Archive, ArchiveRestore } from 'lucide-react';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { QueryRegion } from '@/components/errors/QueryRegion';
import { useCanManageReceivingCashbooks } from '@/hooks/useCanManageReceivingCashbooks';
import { useNgungSo, useXetNgungSo } from '@/hooks/thu-chi/useNgungSo';
import type { AccountWithBalance } from '@/hooks/useAccounts';

interface Props {
  book: Pick<AccountWithBalance, 'id' | 'name' | 'is_virtual' | 'stopped_at'>;
  onDone: () => void;
}

/** Nút «Ngưng dùng sổ» / «Mở lại sổ», chỉ chủ công ty thấy. Máy chủ xét lại quyền theo đúng công ty của sổ. */
export default function CashbookStopAction({ book, onDone }: Props) {
  const { allowed } = useCanManageReceivingCashbooks();
  const [open, setOpen] = useState(false);
  const ngung = !book.stopped_at;
  const xet = useXetNgungSo(book.id, open && ngung);
  const ghi = useNgungSo();
  if (!allowed || book.is_virtual) return null;

  const chan = xet.data?.blockers ?? [];
  const bao = xet.data?.warnings ?? [];
  const Icon = ngung ? Archive : ArchiveRestore;
  return (
    <>
      <Button variant="outline" className="mt-2 w-full" onClick={() => setOpen(true)}>
        <Icon className="mr-2 h-4 w-4" />{ngung ? 'Ngưng dùng sổ' : 'Mở lại sổ'}
      </Button>
      <AlertDialog open={open} onOpenChange={(o) => { if (!ghi.isPending) setOpen(o); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{ngung ? `Ngưng dùng sổ ${book.name}?` : `Mở lại sổ ${book.name}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {ngung ? 'Không thu chi vào sổ này nữa. Phiếu cũ vẫn xem được.' : 'Sổ dùng lại như trước.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {ngung && (
            <QueryRegion label="điều kiện ngưng sổ" queries={[xet]} skeleton="lines" rows={2}>
              {chan.length > 0 && (
                <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900">
                  <p className="font-medium">Chưa ngưng được</p>
                  <ul className="mt-1 list-disc space-y-1 pl-5">{chan.map((cau) => <li key={cau}>{cau}</li>)}</ul>
                </div>
              )}
              {bao.length > 0 && (
                <ul className="list-disc space-y-1 rounded-md border border-amber-300 bg-amber-50 p-3 pl-8 text-sm text-amber-900">
                  {bao.map((cau) => <li key={cau}>{cau}</li>)}
                </ul>
              )}
            </QueryRegion>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={ghi.isPending}>Đóng</AlertDialogCancel>
            <AlertDialogAction
              disabled={ghi.isPending || (ngung && (!xet.isSuccess || chan.length > 0))}
              onClick={(event) => {
                event.preventDefault();
                ghi.mutate({ soId: book.id, ngung }, { onSuccess: () => { setOpen(false); onDone(); } });
              }}
            >
              {ngung ? 'Ngưng dùng' : 'Mở lại'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
