import { ChevronRight } from 'lucide-react';
import { formatISODateVN } from '@/lib/vnDate';
import { adjacentPeriod, periodLabel } from '@/lib/profitLedger/selfView';
import { flowTotal, type AdvanceFlow, type OverviewFlow } from '@/lib/profitLedger/overviewFlows';
import type { MyShareholderPosition } from '@/lib/profitLedger/positionReaders';
import { OverviewLines, overviewMoney, type OverviewLine } from './FinanceOverview';

export function AdvanceLines({ rows }: { rows: AdvanceFlow[] }) {
  return <OverviewLines empty="Chưa có phiếu ứng trong kỳ này." rows={rows.map(r => {
    const dates = [...new Set(r.date ? [r.date] : r.sources?.map(s => s.date))].sort();
    return {
      ...r, date: null,
      facts: [
        dates.length ? 'Ngày tạm ứng: ' + dates.map(formatISODateVN).join(', ')
          : 'Tháng chi: ' + periodLabel(adjacentPeriod(r.period, 1)) + ' (chưa có ngày cụ thể)',
        'Kỳ tạm ứng: ' + periodLabel(r.period),
      ],
      extra: !!r.sources?.length && <details className="w-full text-sm">
        <summary className="cursor-pointer text-muted-foreground">Phiếu gốc ({r.sources.length})</summary>
        <ul className="mt-1 space-y-1 pl-4">{r.sources.map(s => <li key={s.code + s.date}>
          {formatISODateVN(s.date)} · {overviewMoney(s.amount)} <small>{s.code}</small>
          {!s.live && ' · Bút toán nguồn đã thay đổi'}
        </li>)}</ul>
      </details>,
    };
  })} />;
}

export function ExpenseLines({ rows }: { rows: (OverviewLine & {categories?: string | null})[] }) {
  return <OverviewLines rows={rows.map(r => ({
    ...r, date: null, facts: ['Ngày chi: ' + formatISODateVN(r.date), 'Hạng mục: ' + (r.categories || 'Chưa có thông tin')],
  }))} />;
}

const reasons = { OPENING: 'Số dư đầu kỳ', IMPORT: 'Góp từ kỳ lịch sử', CLOSE: 'Góp khi chốt kỳ',
  RECLOSE: 'Điều chỉnh khi chốt lại', UNLOCK: 'Điều chỉnh khi mở khoá', RESET: 'Điều chỉnh khi đặt lại kỳ' };
export function FundContributions({ pool }: { pool: MyShareholderPosition['house_pool'] }) {
  return <details className="group rounded-lg border bg-background">
    <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 text-sm font-semibold">
      <ChevronRight aria-hidden className="size-4 shrink-0 group-open:rotate-90" />
      Đã góp vào quỹ chung <span className="ml-auto tabular-nums">{overviewMoney(pool?.contributed)}</span>
    </summary>
    <div className="px-3 pb-3">
      <OverviewLines empty={pool?.contributions ? 'Chưa có khoản góp vào quỹ.' : 'Chưa có dữ liệu chi tiết theo kỳ.'}
        rows={(pool?.contributions ?? []).map(r => ({
          key: r.id, title: r.reference, amount: r.amount,
          note: reasons[r.reason] + ' · ' + (r.reason === 'OPENING' ? formatISODateVN(r.period) : 'Kỳ ' + periodLabel(r.period)),
        }))} />
    </div>
  </details>;
}

export interface ClosingPeriod {
  period: string; profit: number; salary: number; balance: number | null; advances: AdvanceFlow[]; payouts: OverviewFlow[];
}
function PayableAmount({profit, advanced, paid}: {profit: number; advanced: number | null; paid: number | null}) {
  const due = advanced !== null && paid !== null ? profit - advanced - paid : null;
  const color = due === null || due === 0 ? undefined : due > 0
    ? 'text-green-700 dark:text-green-400' : 'text-red-700 dark:text-red-400';
  return <span className={color}>{overviewMoney(due)}</span>;
}

export function ClosingTotals({profit, advanced, paid}: {profit: number; advanced: number | null; paid: number | null}) {
  const rows = [
    ['Tổng Lợi Nhuận:', overviewMoney(profit)],
    ['Tổng Ứng:', overviewMoney(advanced)],
    ['Tổng Chi:', overviewMoney(paid)],
    ['Phải Chi:', <PayableAmount key="due" profit={profit} advanced={advanced} paid={paid} />],
  ] as const;
  return <dl aria-label="Tổng theo kỳ đã chọn" className="divide-y rounded-lg border bg-background">
    {rows.map(([label, value]) => <div key={label} className="flex items-baseline justify-between gap-3 px-4 py-2.5 text-sm font-semibold">
      <dt>{label}</dt><dd className="tabular-nums">{value}</dd>
    </div>)}
  </dl>;
}

export function ClosingPeriods({ rows }: {rows: ClosingPeriod[]}) {
  if (!rows.length) return <OverviewLines rows={[]} empty="Chưa có kỳ đối chiếu." />;
  return <div className="divide-y rounded-lg border bg-background">{rows.map(r => {
    const advanced = flowTotal(r.advances);
    const paid = flowTotal(r.payouts);
    return <details key={r.period} className="group">
    <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-5 gap-y-1 px-4 py-3 text-sm font-semibold tabular-nums">
      <span className="flex items-center gap-1"><ChevronRight aria-hidden className="size-4 group-open:rotate-90" />Cuối kỳ {periodLabel(r.period)}:</span>
      <span>Lợi nhuận: {overviewMoney(r.profit)}</span>
      <span>Ứng: {overviewMoney(advanced)}</span>
      <span>Đã Chi: {overviewMoney(paid)}</span>
      <span>Phải Chi: <PayableAmount profit={r.profit} advanced={advanced} paid={paid} /></span>
      {!!r.salary && <span>Qua lương: {overviewMoney(r.salary)}</span>}
      <span className="sm:ml-auto">Số dư: {overviewMoney(r.balance)}</span>
    </summary>
    <div className="grid gap-3 px-4 pb-4 md:grid-cols-2">
      <section className="min-w-0"><h4 className="mb-2 text-sm font-semibold">Phiếu ứng</h4><AdvanceLines rows={r.advances} /></section>
      <section className="min-w-0"><h4 className="mb-2 text-sm font-semibold">Phiếu chi lợi nhuận</h4>
        <OverviewLines rows={r.payouts} empty="Chưa có phiếu chi lợi nhuận trong kỳ này." /></section>
    </div>
  </details>;
  })}</div>;
}
