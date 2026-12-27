import { debtNotice, totalDue, type DebtByMonth } from '@/lib/contractCollection';

export function DebtNotice({ rows, current, throughMonth }: { rows: readonly DebtByMonth[]; current: number; throughMonth?: string | null }) {
  if (!rows.length) return null;
  return (
    <div className="my-2 space-y-1 whitespace-normal text-left text-sm">
      <p>{debtNotice(rows)}</p>
      <p className="flex flex-wrap justify-between gap-x-3 font-semibold">
        <span>{throughMonth ? `Nợ đến hết tháng ${Number(throughMonth.slice(5, 7))}` : 'Tổng cần trả'}</span>{' '}
        <span className="ml-auto whitespace-nowrap tabular-nums">{(totalDue(rows) + current).toLocaleString('vi-VN')} đ</span>
      </p>
    </div>
  );
}

export function DepositNotices({ rows }: { rows?: readonly DebtByMonth[] }) {
  return <>{rows?.map((row, index) => (
    <p key={index} className="my-1 whitespace-normal text-left text-xs text-amber-800">
      Tháng {row.billing_month.slice(5)}/{row.billing_month.slice(0,4)} còn thiếu {row.deposit_remaining.toLocaleString('vi-VN')} đ tiền cọc.
      Thu ở hoá đơn tháng đó và gửi khách cả hoá đơn tháng đó.
    </p>
  ))}</>;
}
