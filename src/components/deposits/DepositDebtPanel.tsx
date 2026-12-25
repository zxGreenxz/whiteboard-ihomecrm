import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { QueryRegion } from '@/components/errors/QueryRegion';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { CurrencyInput } from '@/components/ui/currency-input';
import { DateInput } from '@/components/ui/date-input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useOrganization } from '@/contexts/OrganizationContext';
import {
  useDepositBaselineDetail, useDepositBaselines, useSetDepositBaseline,
  type DepositBaselineDetail, type DepositBaselineRow, type SetDepositBaselineInput,
} from '@/hooks/useDepositBaselines';
import { actionErrorMessage } from '@/lib/actionFeedback';
import { formatDate } from '@/lib/formatDate';
import { readableServerText } from '@/lib/profitLedger/errors';
import { validateInputDrafts } from '@/lib/inputDraftValidation';
import { formatCurrency } from '@/lib/utils';
import { formatISODateVN, vnTodayISO } from '@/lib/vnDate';

/** Số tiền không kèm ₫: bốn cột phải vừa máy 360px. */
const plain = (amount: number | null | undefined) => (amount ?? 0).toLocaleString('vi-VN');

/**
 * Nợ Tâm theo toà = mốc (tổng cọc ban đầu) − cọc đang giữ của khách. Chỉ chủ công ty mở được; dùng chung cho màn cọc
 * máy tính và điện thoại.
 */
export function DepositDebtPanel() {
  const { selectedOrganizationId } = useOrganization();
  const board = useDepositBaselines(selectedOrganizationId, true);
  const save = useSetDepositBaseline(selectedOrganizationId);
  const [openId, setOpenId] = useState<string | null>(null);

  const rows = board.data?.rows ?? [];
  const tracked = rows.filter(row => row.tracked);
  const missing = rows.filter(row => row.tracked === null);
  const excluded = rows.filter(row => row.tracked === false);
  const opened = rows.find(row => row.buildingId === openId);

  const takeHeld = (row: DepositBaselineRow) => save.mutate({ buildingId: row.buildingId, tracked: true }, {
    onSuccess: receipt => toast.success(`Mốc toà ${row.buildingName}: ${formatCurrency(receipt.baseline)}.`),
    onError: error => toast.error(saveErrorText(error)),
  });
  const name = (row: DepositBaselineRow) => (
    <button type="button" className="min-h-9 text-left font-medium text-primary hover:underline" onClick={() => setOpenId(row.buildingId)}>
      {row.buildingName}
    </button>
  );

  return (
    <QueryRegion label="nợ Tâm theo toà" queries={[board]} skeleton="table" rows={6}>
      <div className="space-y-4">
        {tracked.length > 0 && (
          <Card>
            <Table className="tabular-nums max-sm:text-xs [&_td]:py-1.5 max-sm:[&_td]:px-1.5 max-sm:[&_th]:px-1.5">
              <TableHeader><TableRow>
                <TableHead>Toà</TableHead><TableHead className="text-right">Mốc</TableHead>
                <TableHead className="text-right">Đang giữ</TableHead><TableHead className="text-right">Nợ Tâm</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {tracked.map(row => (
                  <TableRow key={row.buildingId}>
                    <TableCell>{name(row)}</TableCell>
                    <TableCell className="text-right">{plain(row.baseline)}</TableCell>
                    <TableCell className="text-right">{plain(row.held)}</TableCell>
                    <TableCell className="text-right font-medium">{plain(row.debt)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
              <TableFooter><TableRow>
                <TableCell>Tổng</TableCell>
                <TableCell className="text-right">{plain(board.data?.total.baseline)}</TableCell>
                <TableCell className="text-right">{plain(board.data?.total.held)}</TableCell>
                <TableCell className="text-right">{plain(board.data?.total.debt)}</TableCell>
              </TableRow></TableFooter>
            </Table>
            <p className="border-t px-4 py-2 text-xs text-muted-foreground">Nợ Tâm = mốc − đang giữ. Số âm: Tâm nợ lại công ty.</p>
          </Card>
        )}
        {missing.length > 0 && (
          <Card className="divide-y">
            <h3 className="px-4 py-3 text-sm font-semibold">Chưa có mốc</h3>
            {missing.map(row => (
              <div key={row.buildingId} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-sm">
                {name(row)}
                <span className="tabular-nums text-muted-foreground">đang giữ {formatCurrency(row.held)}</span>
                <Button variant="outline" size="sm" className="ml-auto max-sm:h-11 max-sm:w-full" disabled={save.isPending}
                  aria-label={`Lấy số đang giữ hôm nay làm mốc toà ${row.buildingName}`} onClick={() => takeHeld(row)}>
                  Lấy số đang giữ hôm nay làm mốc
                </Button>
              </div>
            ))}
          </Card>
        )}
        {excluded.length > 0 && (
          <Card className="flex flex-wrap items-center gap-x-4 px-4 py-2 text-sm">
            <span className="text-muted-foreground">Không tính:</span>
            {excluded.map(row => <span key={row.buildingId}>{name(row)}</span>)}
          </Card>
        )}
        {rows.length === 0 && <p className="text-sm text-muted-foreground">Chưa có toà nào đang giữ cọc.</p>}
      </div>
      <Dialog open={!!opened} onOpenChange={open => !open && setOpenId(null)}>
        {opened && <BuildingDialog key={opened.buildingId} row={opened} organizationId={selectedOrganizationId} save={save} onSaved={() => setOpenId(null)} />}
      </Dialog>
    </QueryRegion>
  );
}

/** Câu máy chủ viết cho người bấm (ví dụ ngày mốc sau hôm nay) thì hiện nguyên. */
const saveErrorText = (error: unknown) =>
  readableServerText(String((error as { message?: unknown } | null)?.message ?? '')) ?? actionErrorMessage(error, 'Chưa lưu được mốc cọc.');

const KIND_LABEL: Record<DepositBaselineDetail['items'][number]['kind'], string> = {
  HOP_DONG: 'Hợp đồng đang ở',
  HO_SO_TREO: 'Đã trả phòng, chưa quyết toán',
  GIU_CHO: 'Giữ chỗ',
  GIU_CHO_CHO_HOAN: 'Giữ chỗ chờ hoàn',
  HOAN_CHUA_CHI: 'Phiếu hoàn cọc chưa chi',
};

function BuildingDialog({ row, organizationId, save, onSaved }: {
  row: DepositBaselineRow; organizationId: string | null; save: ReturnType<typeof useSetDepositBaseline>; onSaved: () => void;
}) {
  const detail = useDepositBaselineDetail(organizationId, row.buildingId);
  const form = useRef<HTMLFormElement>(null);
  const [counted, setCounted] = useState(row.tracked !== false);
  const [amount, setAmount] = useState<number | null>(row.baseline);
  const [asOf, setAsOf] = useState(row.baselineDate ?? vnTodayISO());
  const [note, setNote] = useState(row.note ?? '');
  const [error, setError] = useState<string | null>(null);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!validateInputDrafts(form.current)) return;
    if (counted && (amount === null || !Number.isFinite(amount))) { setError('Nhập số mốc.'); return; }
    if (counted && !asOf) { setError('Nhập ngày lấy mốc.'); return; }
    setError(null);
    const input: SetDepositBaselineInput = {
      buildingId: row.buildingId, tracked: counted, note: note.trim() || undefined,
      ...(counted ? { amount: amount ?? undefined, asOf } : {}),
    };
    save.mutate(input, {
      onSuccess: () => { toast.success(`Đã lưu mốc cọc toà ${row.buildingName}.`); onSaved(); },
      onError: failure => setError(saveErrorText(failure)),
    });
  };

  const items = detail.data?.items ?? [];
  const history = detail.data?.history ?? [];
  const kinds = (Object.keys(KIND_LABEL) as (keyof typeof KIND_LABEL)[]).filter(kind => items.some(item => item.kind === kind));
  return (
    <DialogContent className="max-h-[88dvh] max-w-lg overflow-y-auto">
      <DialogHeader>
        <DialogTitle>Cọc toà {row.buildingName}</DialogTitle>
        <DialogDescription>
          Đang giữ {formatCurrency(row.held)}{row.debt !== null && ` · Nợ Tâm ${formatCurrency(row.debt)}`}
        </DialogDescription>
      </DialogHeader>

      <form ref={form} onSubmit={submit} className="space-y-3 rounded-lg border p-3">
        <div className="flex items-center justify-between gap-3">
          <Label htmlFor="moc-coc-tinh">Tính nợ Tâm cho toà này</Label>
          <Switch id="moc-coc-tinh" checked={counted} onCheckedChange={setCounted} />
        </div>
        {counted && (
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1"><Label htmlFor="moc-coc-tien">Mốc</Label>
              <CurrencyInput id="moc-coc-tien" value={amount} onChange={setAmount} onClear={() => setAmount(null)} showZero /></div>
            <div className="space-y-1"><Label htmlFor="moc-coc-ngay">Ngày lấy mốc</Label>
              <DateInput id="moc-coc-ngay" value={asOf} onChange={setAsOf} /></div>
          </div>
        )}
        <div className="space-y-1"><Label htmlFor="moc-coc-ghi-chu">Ghi chú</Label>
          <Input id="moc-coc-ghi-chu" value={note} maxLength={500} onChange={event => setNote(event.target.value)} /></div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <Button type="submit" className="w-full" disabled={save.isPending}>Lưu mốc</Button>
      </form>

      <QueryRegion label="danh sách cọc đang giữ" queries={[detail]} skeleton="list" rows={5}>
        <div className="space-y-3 text-sm">
          {kinds.map(kind => {
            const list = items.filter(item => item.kind === kind);
            return (
              <section key={kind} aria-label={KIND_LABEL[kind]}>
                <h4 className="flex justify-between gap-3 border-b pb-1 font-semibold">
                  <span>{KIND_LABEL[kind]} ({list.length})</span>
                  <span className="tabular-nums">{formatCurrency(list.reduce((sum, item) => sum + item.amount, 0))}</span>
                </h4>
                {list.map(item => (
                  <Link key={`${item.contractId}:${item.voucherId}`}
                    to={item.voucherId ? `/income-expense/voucher/${item.voucherId}` : `/contracts/${item.contractId}`}
                    className="flex min-h-9 items-center justify-between gap-3 py-1 hover:underline">
                    <span className="min-w-0 truncate">{[item.room, item.person, item.code].filter(Boolean).join(' · ')}</span>
                    <span className="shrink-0 tabular-nums">{formatCurrency(item.amount)}</span>
                  </Link>
                ))}
              </section>
            );
          })}
          {history.length > 0 && (
            <section aria-label="Các lần đặt mốc">
              <h4 className="border-b pb-1 font-semibold">Các lần đặt mốc</h4>
              {history.map(entry => (
                <p key={entry.id} className="py-1 text-muted-foreground">
                  {formatDate(entry.at)} · {entry.by ?? 'Không rõ'} ·{' '}
                  <span className="text-foreground">{entry.tracked ? `${formatCurrency(entry.baseline)}, ngày ${formatISODateVN(entry.baselineDate)}` : 'Không tính'}</span>
                  {entry.note && ` · ${entry.note}`}
                </p>
              ))}
            </section>
          )}
        </div>
      </QueryRegion>
    </DialogContent>
  );
}
