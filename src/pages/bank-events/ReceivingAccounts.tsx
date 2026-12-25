import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeftRight, Landmark, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { CompanySwitches } from '@/components/bank-reconcile/CompanySwitches';
import { useOrganization } from '@/contexts/OrganizationContext';
import { useReconcile } from '@/lib/bank-reconcile/context';
import { errorMessage, messages, vnTime } from '@/lib/bank-reconcile/messages';
import { bindAccount, catalog, changeBook, inspect, missingChannels, type Account, type Catalog, type Mapping } from '@/lib/bank-reconcile/sources';
import type { Scope } from '@/lib/bank-reconcile/queries';
import type { BankSource } from '@/lib/bank-events/service';
import { vnDay } from '@/lib/bank-events/view';

type Props = { sources: BankSource[]; actorId: string; today: string };
type Job = (signal: AbortSignal) => Promise<void>;
type Decision = { action: string; question: string; start: () => Job };
const channels = { app: 'Ứng dụng', sms: 'SMS', email: 'Email' };
const accountName = (r: Account | Mapping) => r.bankCode + (r.tail4 ? ' •••• ' + r.tail4 : ' · Không có đuôi số');
const dateText = (day: string) => day.split('-').reverse().join('/');

function health(m: Mapping, source?: BankSource) {
  if (!source?.enabled || source.revokedAt || m.gap === 'channel_off') return messages.channel_off;
  if (m.gap === 'schedule_lost') return messages.schedule_lost;
  const at = m.seenAt ?? source.heartbeat?.receivedAt;
  if (!at) return 'Chưa có tín hiệu';
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 60000));
  if (m.gap || minutes > (m.channel === 'email' ? 30 : 45)) {
    return 'Im từ ' + vnTime(at) + (minutes >= 1440 ? ' ngày ' + dateText(vnDay(at)) : '');
  }
  return minutes ? 'Báo về ' + minutes + ' phút trước' : 'Vừa báo về';
}

export default function ReceivingAccounts(props: Props) {
  const scope = useReconcile();
  const { organization } = useOrganization();
  if (!scope || !organization || organization.id !== scope.org || scope.actor !== props.actorId) return null;
  return <Panel key={scope.org + scope.actor} {...props} company={organization.name} scope={scope} />;
}

export function Panel({ sources, today, company, scope }: Props & { company: string; scope: Scope }) {
  const [decision, setDecision] = useState<Decision>();
  const [pending, setPending] = useState<Job>();
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);
  const work = useRef<AbortController | null>(null);
  useEffect(() => () => work.current?.abort(), []);
  const query = useQuery({
    queryKey: ['bank-events', scope.actor, 'accounts', scope.org, today],
    queryFn: ({ signal }) => catalog(scope.org, today, signal),
    gcTime: 0, retry: false, meta: { errorDisplay: 'inline' },
    refetchInterval: q => !busy && !decision && !q.state.error && q.state.data?.inspecting ? 10000 : false,
    refetchIntervalInBackground: false,
  });
  const available = sources.filter(s => s.enabled && !s.revokedAt && (!s.organizationId || s.organizationId === scope.org));
  async function execute(start: () => Job) {
    if (busy) return;
    setDecision(undefined);
    setIssue('');
    setBusy(true);
    const controller = new AbortController();
    work.current = controller;
    try {
      const job = start();
      setPending(() => job);
      await job(controller.signal);
      setPending(undefined);
    } catch (error) {
      setIssue(errorMessage(error));
    } finally {
      if (!controller.signal.aborted) {
        await query.refetch();
        setBusy(false);
      }
    }
  }
  const data = query.isError ? undefined : query.data;
  const disabled = busy || !!pending || query.isFetching;
  return <section aria-label="Tài khoản nhận" className="mb-4 space-y-4 rounded-xl border bg-card p-4 shadow-sm sm:p-5">
    <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
      <div>
        <h2 className="flex items-center gap-2 text-base font-semibold"><Landmark className="h-5 w-5" />Tài khoản nhận</h2>
        <p className="mt-1 text-sm">{company} · 09/10/2026 – {dateText(today)}</p>
      </div>
      <Button className="min-h-11 whitespace-normal" disabled={disabled || !available.length}
        onClick={() => void execute(() => inspect(available.map(s => s.id), today))}>
        <Search aria-hidden className="mr-2 h-4 w-4 shrink-0" />Tìm tài khoản trong tin đã nhận
      </Button>
    </div>
    <div role="status" className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <span>{busy ? 'Đang xử lý…' : !data ? (query.isError ? 'Chưa tải được tài khoản. ' + errorMessage(query.error) : 'Đang đọc tin…')
        : [data.remaining && 'Đang đọc, còn ' + data.remaining + ' tin', data.paused && 'Tạm dừng ' + data.paused,
          data.errors && data.errors + ' tin cần kiểm tra'].filter(Boolean).join(' · ')}</span>
      <Button className="min-h-11" variant="outline" disabled={busy || query.isFetching}
        onClick={() => void query.refetch()}>Tải lại</Button>
    </div>
    {issue && <div role="alert" className="space-y-2 rounded-md bg-amber-50 p-3 text-sm text-amber-950">
      <p>Chưa hoàn tất. {issue} Một số kênh có thể đã thay đổi. Kiểm tra danh sách trước khi tiếp tục.</p>
      <div className="flex flex-wrap gap-2">
        {pending && <Button className="min-h-11" onClick={() => void execute(() => pending)}>Tiếp tục</Button>}
        <Button className="min-h-11" variant="outline" onClick={() => { setPending(undefined); setIssue(''); void query.refetch(); }}>Xem lại</Button>
      </div>
    </div>}
    {data && <AccountList data={data} sources={sources} org={scope.org} disabled={disabled || !!data.inspecting}
      decide={setDecision} />}
    <CompanySwitches scope={scope} />
    <Dialog open={!!decision} onOpenChange={open => { if (!open) setDecision(undefined); }}>
      <DialogContent hideClose className="max-w-[min(92vw,28rem)] rounded-xl">
        <DialogTitle>{decision?.action}</DialogTitle>
        <DialogDescription className="text-foreground">{decision?.question}</DialogDescription>
        <div className="flex justify-end gap-2">
          <Button variant="outline" className="min-h-11" onClick={() => setDecision(undefined)}>Hủy</Button>
          <Button className="min-h-11" onClick={() => decision && void execute(decision.start)}>{decision?.action}</Button>
        </div>
      </DialogContent>
    </Dialog>
  </section>;
}

type ListProps = { data: Catalog; sources: BankSource[]; disabled: boolean; org: string; decide: (d: Decision) => void };
function AccountList({ data, sources, ...props }: ListProps) {
  const groups = new Map<string, Mapping[]>();
  for (const m of data.mappings) groups.set(m.receiverId, [...(groups.get(m.receiverId) ?? []), m]);
  const unbound = data.rows.filter(r => !data.mappings.some(m => m.mappingId === r.mappingId));
  const books = [...new Map(data.rows.flatMap(row => row.books).map(b => [b.accountId, b])).values()];
  const source = (id: string) => sources.find(s => s.id === id);
  return <div className="divide-y rounded-lg border">
    {!unbound.length && !groups.size && <p className="p-4 text-sm">Chưa có tài khoản. Tìm trong tin đã nhận để chọn sổ.</p>}
    {unbound.map(row => <NewAccount key={row.accountKey} row={row} source={source(row.sourceId)} {...props} />)}
    {[...groups].map(([id, maps]) => {
      const row = data.rows.find(r => r.receiverId === id || maps.some(m => r.channels.some(c => c.observationId === m.observationId)));
      return <BoundAccount key={id} maps={maps} row={row} books={row?.books ?? books} sources={sources} {...props} />;
    })}
  </div>;
}

type Controls = Pick<ListProps, 'org' | 'disabled' | 'decide'>;
function BookPicker({ books, count, value, pick, label }: {
  books: Account['books']; count?: number; value: string; pick: (v: string) => void; label: string;
}) {
  return <select aria-label={'Sổ quỹ ' + label} value={value} onChange={e => pick(e.target.value)}
    className="h-11 w-full min-w-0 rounded-md border bg-background px-2 text-sm focus-visible:ring-2 focus-visible:ring-ring">
    <option value="">Chọn sổ quỹ</option>
    {books.map(b => <option key={b.accountId} value={b.accountId}>
      {b.label}{count ? ' · khớp ' + b.k + ' trên ' + count + ' tin' : ''}
    </option>)}
  </select>;
}

function NewAccount({ row, source, org, disabled, decide }: Controls & { row: Account; source?: BankSource }) {
  const [book, pick] = useState('');
  const [single, verify] = useState(false);
  const label = accountName(row);
  const selected = row.books.find(b => b.accountId === book);
  const blocked = !row.active || row.status === 'ambiguous_account' || row.status === 'review_held';
  return <article className="grid items-center gap-3 p-3 text-sm lg:grid-cols-2">
    <div>
      <h3 className="font-semibold">{label}</h3>
      <p>{source?.name} · {row.channels.map(c => channels[c.channel]).join(', ')}</p>
      <p>{row.n} tin tiền vào · Từ {dateText(row.firstDay)}</p>
      {row.books[0]?.k > 0 && <p className="mt-1 font-medium text-emerald-800 dark:text-emerald-300">
        {row.books[0].label} khớp {row.books[0].k} trên {row.n} tin
      </p>}
      {blocked && <p>{!row.active ? messages.channel_off : messages[row.status]}</p>}
      {!row.tail4 && <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" checked={single} onChange={e => verify(e.target.checked)} />
        Tôi đã kiểm tra nguồn này chỉ nhận tin của một tài khoản.
      </label>}
    </div>
    <div className="flex min-w-0 gap-2">
      <BookPicker books={row.books} count={row.n} label={label} value={book} pick={pick} />
      <Button className="min-h-11" disabled={disabled || blocked || !selected || (!row.tail4 && !single)}
        onClick={() => decide({ action: 'Gắn', question: 'Gắn mọi kênh của ' + label + ' từ nguồn ' + source?.name
          + ' với sổ ' + selected?.label + ' từ ngày ' + dateText(row.firstDay) + '?',
          start: () => bindAccount(org, row, book, single) })}>Gắn</Button>
    </div>
  </article>;
}

function BoundAccount({ maps, row, books, sources, org, disabled, decide }: Controls & {
  maps: Mapping[]; row?: Account; books: Account['books']; sources: BankSource[];
}) {
  const [editing, edit] = useState(false);
  const [book, pick] = useState('');
  const current = maps[0];
  const label = accountName(current);
  const missing = row ? missingChannels(row, maps) : [];
  const names = missing.map(c => channels[c.channel]).join(', ');
  const others = books.filter(b => b.accountId !== current.accountId);
  const selected = others.find(b => b.accountId === book);
  function ask(change: boolean) {
    decide({ action: change ? 'Đổi sổ' : 'Ngừng gắn',
      question: (change ? 'Sửa sổ của ' + label + ' từ ' + current.label + ' sang ' + selected?.label + ' cho cả tin cũ?'
        : 'Ngừng gắn ' + label + ' với sổ ' + current.label + ' từ bây giờ?')
        + ' Các khoản đã xác nhận bị ảnh hưởng sẽ chuyển sang cần kiểm tra.',
      start: () => changeBook(org, maps, change ? book : undefined) });
  }
  return <article className="grid items-center gap-3 p-3 text-sm lg:grid-cols-2">
    <div>
      <h3 className="flex flex-wrap items-center gap-2 font-semibold">{label}<ArrowLeftRight className="h-4 w-4" />{current.label}</h3>
      {maps.map(m => {
        const s = sources.find(source => source.id === m.sourceId);
        return <p key={m.mappingId}>{s?.name} · {channels[m.channel]} · {health(m, s)}</p>;
      })}
      {row && <p>{row.n} tin tiền vào · Từ {dateText(row.firstDay)}</p>}
      {missing.length > 0 && <p className="font-medium">Chưa gắn kênh {names}</p>}
    </div>
    <div className="min-w-0 space-y-2">
      {editing && <BookPicker books={others} count={row?.n} value={book} label={label} pick={pick} />}
      <div className="flex flex-wrap gap-2 lg:justify-end">
        {row && missing.length > 0 && !editing && <Button className="min-h-11" disabled={disabled || !row.tail4 ||
          !row.active || row.status === 'ambiguous_account' || row.status === 'review_held' || maps.some(m => !!m.to)}
          onClick={() => decide({ action: 'Gắn tiếp',
            question: 'Gắn kênh ' + names + ' của ' + label + ' với sổ ' + current.label + ' từ ngày ' + dateText(row.firstDay) + '?',
            start: () => bindAccount(org, { ...row, channels: missing }, current.accountId, false, current.receiverId) })}>
          Gắn tiếp
        </Button>}
        <Button className="min-h-11" variant="outline" disabled={disabled || (editing && !selected) || !others.length ||
          maps.some(m => !m.observationId || m.to || !sources.some(s => s.id === m.sourceId && s.enabled && !s.revokedAt))}
          onClick={() => editing ? ask(true) : edit(true)}>Đổi sổ</Button>
        {editing ? <Button variant="outline" className="min-h-11" onClick={() => edit(false)}>Hủy</Button>
          : <Button variant="outline" className="min-h-11" disabled={disabled} onClick={() => ask(false)}>Ngừng gắn</Button>}
      </div>
    </div>
  </article>;
}
