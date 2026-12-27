import { useEffect, useState } from 'react';
import type { ReceiptNotice } from '@/lib/bank-reconcile/collection';
import { limited } from '@/lib/bank-reconcile/queries';
import { readReceiptVouchers } from '@/lib/bank-reconcile/receiptVouchers';

type Vouchers = Awaited<ReturnType<typeof readReceiptVouchers>>;
const money = (amount: number) => amount.toLocaleString('vi-VN') + ' đ';
const monthText = (month?: string | null) => month ? ' · ' + month.split('-').reverse().join('/') : '';

export function ContractReceipt({ org, notice, recovered }: {
  org: string; notice: ReceiptNotice; recovered: boolean;
}) {
  const { parts, voucherIds } = notice;
  const [vouchers, setVouchers] = useState<Vouchers>();
  const canRead = parts.length > 0 && voucherIds.length > 0;
  useEffect(() => {
    if (!canRead) return;
    const controller = new AbortController();
    const { signal } = controller;
    void limited(signal, () => readReceiptVouchers(org, notice, signal))
      .then(rows => { if (!signal.aborted) setVouchers(rows); })
      .catch(() => { if (!signal.aborted) setVouchers([]); });
    return () => controller.abort();
  }, [org, canRead, notice]);

  return <section role="status" className="space-y-2 rounded-lg border p-3 text-sm">
    {recovered && <p>Đã xác nhận lần thu trước. Không tạo khoản thu mới.</p>}
    <h3 className="font-semibold">{voucherIds.length ? `Đã ghi ${voucherIds.length} phiếu cho một lần chuyển`
      : notice.total != null ? 'Đã ghi nhận ' + money(notice.total) : 'Đã ghi nhận khoản thu.'}</h3>
    {parts.length > 0 && <ul className="divide-y">
      {parts.map(part => {
        const rows = vouchers?.filter(row => row.collectionId === part.collectionId);
        return rows?.length ? rows.map(row => <li key={row.id} className="flex items-center justify-between gap-2 py-1">
          <div className="min-w-0 break-words">
            <b>{row.code}</b>
            <div>{row.invoice || 'Hoá đơn'}{monthText(row.month ?? part.month)}</div>
          </div>
          <span className="shrink-0 tabular-nums">{money(row.amount)}</span>
        </li>) : <li key={part.collectionId} className="flex justify-between gap-2 py-1">
          <span className="min-w-0 break-words">Hoá đơn {part.month ? monthText(part.month) : part.invoiceId}</span>
          <span className="shrink-0 tabular-nums">{money(part.amount)}</span>
        </li>;
      })}
    </ul>}
    {canRead && !vouchers ? <p>Đang đọc mã phiếu…</p>
      : (!canRead || vouchers?.length !== voucherIds.length) && <p>Chưa đọc đủ mã phiếu. Không thu lại.</p>}
    <p>Kiểm tra từng phiếu tại Thu chi → Đối soát → Đối soát phiếu đã thu.</p>
  </section>;
}
