import { allocateContractDebt, totalDue, type ContractDebt } from '@/lib/contractCollection';

const money = (amount: number) => amount.toLocaleString('vi-VN') + ' đ';
export function ContractAllocation({ rows, amount, rounding = 0 }: {
  rows: readonly ContractDebt[]; amount: number; rounding?: number;
}) {
  const parts = allocateContractDebt(rows, amount);
  return (
    <div className="my-2 min-w-0 space-y-1 rounded-md border border-blue-200 bg-blue-50 p-2 text-left text-xs text-slate-800">
      <p className="font-medium">Trừ tháng cũ trước · Tổng mọi tháng {money(totalDue(rows))}</p>
      <table className="w-full text-right tabular-nums">
        <thead><tr><th className="text-left">Tháng</th><th>Trừ</th><th>Còn lại</th></tr></thead>
        <tbody>
          {parts.map(({ billing_month: month, applied, remaining, invoice_id }, index) => (
            <tr key={invoice_id}>
              <td className="text-left">{month.slice(5)}/{month.slice(0,4)}</td>
              <td>{money(applied)}</td>
              <td>{money(index === rows.length - 1 ? remaining - rounding : remaining)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rounding > 0 && <p>Làm tròn tháng cuối {money(rounding)}</p>}
    </div>
  );
}
