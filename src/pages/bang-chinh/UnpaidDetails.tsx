import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useInvoiceItemsLite } from '@/hooks/useCollectionReport';
import { canUse, type PermsLike } from '@/lib/permissionCheck';
import { useUnpaidExits } from './boardQueries';
import { formatCount, fullMoney } from './format';
import { openablePath } from './framePlan';
import { roomLabel } from './metrics';
import type { InvoiceFact } from './types';
import { paymentLabel, unpaidGroups, type DebtItem } from './unpaidGroups';

type Props = {
  invoices: readonly InvoiceFact[];
  perms: PermsLike;
  onOpenPath: (path: string) => void;
};

function Charges({ id }: { id: string }) {
  const items = useInvoiceItemsLite(id);
  if (items.isError) return <small>Chưa tải được chi tiết phí</small>;
  const names = items.data?.filter((line) => line.amount > 0).map((line) => line.description?.trim()).filter(Boolean);
  return names?.length ? <small>Gồm {Array.from(new Set(names)).join(', ')}</small> : null;
}

function DebtRow({ item: { invoice, kind }, perms, onOpenPath }: Omit<Props, 'invoices'> & { item: DebtItem }) {
  const path = canUse(perms, 'invoices', 'view', invoice.buildingId)
    ? openablePath(`/invoices/${invoice.id}`, perms) : null;
  const number = invoice.invoiceNumber || `#${invoice.id.slice(0, 8)}`;
  return (
    <li>
      <button type="button" className="bc-debt-row" disabled={!path} onClick={() => path && onOpenPath(path)}>
        <span className="bc-debt-head">
          <b>{roomLabel(invoice.buildingName, invoice.roomName || 'Chưa rõ phòng')}</b>
          <strong>{fullMoney(invoice.remaining)}</strong>
          {path && <ChevronRight aria-hidden="true" />}
        </span>
        <span className="bc-debt-person">
          <span>{invoice.customer || 'Chưa rõ khách'}</span>
          <span data-partial={invoice.status === 'partial'}>{paymentLabel(invoice)}</span>
        </span>
        <small>{kind} {number}{invoice.contractNumber && ` · Hợp đồng ${invoice.contractNumber}`}</small>
        {path && invoice.invoiceKind === 'SETTLEMENT' && <Charges id={invoice.id} />}
      </button>
    </li>
  );
}

const FIRST = 3;
function DebtGroup({ group, perms, onOpenPath }: Omit<Props, 'invoices'> & { group: ReturnType<typeof unpaidGroups>[number] }) {
  const [limit, setLimit] = useState(FIRST);
  const [expanded, setExpanded] = useState(true);
  const more = group.items.length - limit;
  return (
    <section className="bc-debt-group" data-group={group.id}>
      <h3>
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <span>{group.title}</span>
          <small>{formatCount(group.rooms)} phòng · {formatCount(group.items.length)} hoá đơn</small>
          <strong>{fullMoney(group.amount)}</strong>
          <ChevronDown aria-hidden="true" />
        </button>
      </h3>
      {expanded && <>
        <ul>
          {group.items.slice(0, limit).map((item) =>
            <DebtRow key={item.invoice.id} item={item} perms={perms} onOpenPath={onOpenPath} />)}
        </ul>
        {more > 0 && <button type="button" className="bc-more" onClick={() => setLimit(limit + 30)}>
          Xem thêm {formatCount(Math.min(more, 30))} hoá đơn
        </button>}
      </>}
    </section>
  );
}

export function UnpaidDetails({ invoices, visibleIds, perms, onOpenPath }: Props & { visibleIds: ReadonlySet<string> }) {
  const { org, query } = useUnpaidExits(invoices, perms);
  const visible = invoices.filter((invoice) => visibleIds.has(invoice.id));
  const groups = unpaidGroups(visible, org, perms, query.isError ? [] : query.data ?? []);
  return (
    <div className="bc-debts">
      {query.isLoading && <p role="status">Đang đối chiếu hồ sơ trả phòng…</p>}
      {query.isError && <p role="alert">Chưa đối chiếu được hồ sơ trả phòng. <button type="button"
        className="underline" onClick={() => void query.refetch()}>Thử lại</button></p>}
      {groups.map((group) => <DebtGroup key={group.id} group={group} perms={perms} onOpenPath={onOpenPath} />)}
    </div>
  );
}
