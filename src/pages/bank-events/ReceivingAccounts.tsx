import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { canUse } from '@/lib/permissionCheck';
import { ArrowLeftRight, ArrowRight, CheckCircle2, Landmark, LoaderCircle, ReceiptText, RefreshCw, Search, Wallet } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { CompanySwitches } from '@/components/bank-reconcile/CompanySwitches';
import { useOrganization } from '@/contexts/OrganizationContext';
import { useReconcile } from '@/lib/bank-reconcile/context';
import { errorMessage, messages, vnTime } from '@/lib/bank-reconcile/messages';
import { bindAccount, bindSource, cancelSource, catalog, changeBook, inspect, missingChannels, type Account, type Catalog, type Mapping } from '@/lib/bank-reconcile/sources';
import type { Scope } from '@/lib/bank-reconcile/queries';
import type { BankSource } from '@/lib/bank-events/service';
import { vnDay } from '@/lib/bank-events/view';

type Props = { sources: BankSource[]; actorId: string; today: string };
type Job = (signal: AbortSignal) => Promise<void>;
type Decision = { action: string; question: string; start: () => Job };
const channels = { app: 'Ứng dụng', sms: 'SMS', email: 'Email' };
const accountName = (r: Account | Mapping) => r.bankCode + (r.tail4 ? ' •••• ' + r.tail4 : ' · Không có đuôi số');
const dateText = (day: string) => day.split('-').reverse().join('/');
const awaitingNotice = (m: Mapping) => m.senderRule === '@manual' && !m.observationId;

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

function Step({ number, title, done, children }: {
  number: number; title: string; done?: boolean; children: ReactNode;
}) {
  return <section className="py-4">
    <h3 className="mb-2 flex items-center gap-2.5 text-[15px] font-semibold">
      <span className={'inline-grid h-6 w-6 shrink-0 place-items-center rounded-full text-xs ' +
        (done ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground')}>
        <span className="sr-only">Bước </span>{number}
      </span>
      {title}
      {done && <CheckCircle2 aria-label="Đã xong" className="h-4 w-4 shrink-0 text-primary" />}
    </h3>
    <div className="min-w-0 space-y-2 sm:ml-[34px]">{children}</div>
  </section>;
}

function NextSteps({ enabled, confirm, canView, mapped, waiting }: {
  enabled: boolean; confirm: boolean; canView: boolean; mapped: boolean; waiting: boolean;
}) {
  const ready = enabled && canView && mapped;
  const options = [
    { view: 'tien-vao', icon: Wallet, title: 'Chưa có phiếu thu', button: 'Xem tiền vào chưa có phiếu',
      text: 'Chọn sổ nhận và bấm Áp dụng. Kiểm tra phòng, kỳ và số tiền rồi chọn Mở Thu tiền nếu có gợi ý đúng.' },
    { view: 'phieu-thu', icon: ReceiptText, title: 'Đã có phiếu thu', button: 'Đối soát phiếu đã thu',
      text: 'Mở phiếu trong Thu chi, kiểm tra khoản tiền rồi chọn Ghép với khoản này. Không tạo thêm phiếu.' },
  ];
  return <Step number={4} title="Thu hóa đơn hoặc ghép phiếu">
    {!ready && <p className="text-muted-foreground">{!mapped && waiting ? 'Chờ xác định tài khoản nhận tiền ở bước 2 để đối soát.'
      : !mapped ? 'Gắn sổ ở bước 2 để đối soát tiền vào.'
      : !enabled ? 'Bật Dò tiền vào để mở mục Đối soát trong Thu chi.'
      : 'Bạn cần quyền xem Thu chi và đối soát để mở danh sách.'}</p>}
    {ready && !confirm && <p className="text-amber-800 dark:text-amber-300">
      Bạn xem được gợi ý. Để ghép phiếu, chủ công ty cần bật Cho xác nhận ghép.
    </p>}
    <div className="grid gap-2 md:grid-cols-2">
      {options.map(({ view, icon: Icon, title, text, button }) => <div key={view}
        className="flex min-w-0 flex-col items-start gap-1.5 rounded-lg bg-muted/50 px-3.5 py-3">
        <h4 className="flex items-center gap-2 font-semibold"><Icon aria-hidden className="h-4 w-4 text-primary" />{title}</h4>
        <p className="mb-auto text-[13px] leading-5 text-muted-foreground">{text}</p>
        {ready && <Link className="inline-flex min-h-11 items-center gap-1.5 rounded-md font-semibold text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          to={'/income-expense?doi-soat=' + view}>{button}<ArrowRight aria-hidden className="h-4 w-4 shrink-0" /></Link>}
      </div>)}
    </div>
    <details className="text-[13px] leading-5">
      <summary className="cursor-pointer py-2 font-medium">Không có gợi ý hoặc ghép nhầm thì làm gì?</summary>
      <div className="space-y-2 rounded-lg border p-3">
        <p><strong>Chưa thấy giao dịch</strong> · Kiểm tra nguồn, ngày và sổ nhận. Xem cả Tin đã ẩn nếu nội dung chưa đọc được.</p>
        <p><strong>Không có phòng phù hợp</strong> · Mở đúng hóa đơn, kiểm tra tiền thực nhận rồi chọn Ghi nhận thanh toán. Chỉ lưu nếu chưa thu.</p>
        <p><strong>Ghép nhầm</strong> · Vào Thu chi → Đối soát → Đã ghép. Mở phiếu, chọn Gỡ ghép, chọn lý do và xác nhận. Phiếu thu vẫn còn.</p>
      </div>
    </details>
  </Step>;
}

export default function ReceivingAccounts(props: Props) {
  const scope = useReconcile();
  const { organization } = useOrganization();
  if (!scope || !organization || organization.id !== scope.org || scope.actor !== props.actorId) return null;
  const canView = canUse(scope.rights, 'income_expenses', 'view') && canUse(scope.rights, 'bank_reconcile', 'view');
  return <Panel key={[scope.org, scope.actor, scope.permissions].join('/')} {...props}
    company={organization.name} scope={scope} canView={canView} />;
}

export function Panel({ sources, today, company, scope, canView = false }: Props & {
  company: string; scope: Scope; canView?: boolean;
}) {
  const [sourceId, choose] = useState<string | null>(null);
  const [decision, setDecision] = useState<Decision>();
  const [pending, setPending] = useState<Job>();
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);
  const work = useRef<AbortController | null>(null);
  useEffect(() => () => work.current?.abort(), []);
  const query = useQuery({
    queryKey: ['bank-events', scope.actor, 'accounts', scope.org, today, scope.permissions],
    queryFn: ({ signal }) => catalog(scope.org, today, signal),
    gcTime: 0, retry: false, meta: { errorDisplay: 'inline' },
    refetchInterval: q => !busy && !decision && !q.state.error && q.state.data?.inspecting ? 10000 : false,
    refetchIntervalInBackground: false,
  });
  const available = sources.filter(s => s.enabled && !s.revokedAt && (!s.organizationId || s.organizationId === scope.org));
  async function execute(start: () => Job) {
    if (busy || (work.current && !work.current.signal.aborted)) return;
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
        work.current = null;
        setBusy(false);
      }
    }
  }
  const data = query.isError ? undefined : query.data;
  const disabled = busy || !!pending || query.isFetching;
  const scanning = !!data?.inspecting;
  const connecting = sourceId !== null;
  const selected = available.find(s => s.id === sourceId);
  const unbound = data?.rows.filter(row => !data.mappings.some(m => m.mappingId === row.mappingId)) ?? [];
  const waiting = selected ? unbound.filter(row => row.sourceId === selected.id) : unbound;
  const provisional = data?.mappings.filter(awaitingNotice) ?? [];
  const mapped = new Set(data?.mappings.filter(m => !awaitingNotice(m)).map(item => item.receiverId)).size;
  const canPair = selected && data && !waiting.length && !data.mappings.some(m => m.sourceId === selected.id);
  const ready = !!data && (data.rows.length > 0 || mapped > 0);
  const status = !data ? query.isError ? 'Chưa tải được tài khoản. ' + errorMessage(query.error) : 'Đang kiểm tra nguồn…'
    : scanning ? 'Đang tìm tài khoản · còn ' + data.inspecting.toLocaleString('vi-VN') + ' tin'
    : !available.length ? 'Thêm hoặc bật một nguồn kết nối cho công ty này để tìm tài khoản.'
    : ready ? 'Đã tìm thấy tài khoản nhận tiền' : provisional.length ? 'Đã ghép tay, đang chờ xác định tài khoản.'
    : 'Chọn Tìm tài khoản để đọc các tin báo tiền vào.';
  return <section aria-label="Tài khoản nhận" className="mb-5 min-w-0 overflow-hidden rounded-xl border bg-card text-sm shadow-sm">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3 sm:px-5">
      <div className="flex min-w-0 items-center gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
          <Landmark aria-hidden className="h-5 w-5" />
        </span>
        <div className="min-w-0">
          <h2 className="text-base font-semibold">Tài khoản nhận và đối soát</h2>
          <p className="break-words text-[13px] text-muted-foreground">{company} · {mapped} tài khoản đã gắn sổ
            {provisional.length > 0 && <span> · {provisional.length} nguồn ghép tay đang chờ</span>}
            {unbound.length > 0 && <span className="font-semibold text-amber-800 dark:text-amber-300"> · {unbound.length} chờ chọn sổ</span>}</p>
        </div>
      </div>
      <Button variant="outline" className="min-h-11" disabled={busy || query.isFetching}
        onClick={() => void query.refetch()}><RefreshCw aria-hidden />Cập nhật trạng thái</Button>
    </header>
    <div className="divide-y px-4 sm:px-5">
      <Step number={1} title="Tìm tài khoản nhận tiền" done={ready && !scanning}>
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <div>
            <p role={query.isError ? 'alert' : 'status'} className={scanning ? 'font-medium text-primary' : ''}>
              {busy ? 'Đang xử lý yêu cầu…' : status}
            </p>
            <p className="mt-1 text-[13px] text-muted-foreground">
              {scanning ? 'Tự cập nhật mỗi 10 giây. Bạn có thể rời trang rồi quay lại.' :
                available.length + ' nguồn đang bật · Từ 09/10/2026 đến ' + dateText(today)}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button className="min-h-11" variant="outline"
              disabled={disabled || scanning || !available.length || !data}
              onClick={() => { choose(null); void execute(() => inspect(available.map(s => s.id), today)); }}>
              {scanning ? <LoaderCircle aria-hidden className="motion-safe:animate-spin" /> : <Search aria-hidden />}
              {scanning ? 'Đang tìm…' : ready ? 'Tìm lại tài khoản' : 'Tìm tài khoản'}
            </Button>
            <Button className="min-h-11" disabled={disabled || scanning || !available.length || !data}
              aria-expanded={connecting} aria-controls={connecting ? 'connect-bank-source' : undefined}
              onClick={() => choose(connecting ? null : available.length === 1 ? available[0].id : '')}>
              <Landmark aria-hidden />{connecting ? 'Xem tất cả nguồn' : 'Kết nối tài khoản'}
            </Button>
          </div>
        </div>
        {connecting && <div id="connect-bank-source" className="space-y-2 rounded-lg border bg-muted/30 p-3">
          <label className="block font-medium" htmlFor="connect-bank-picker">Chọn nguồn nhận tin</label>
          <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
            <select id="connect-bank-picker" className="h-11 min-w-0 rounded-md sm:flex-1 border bg-background px-2 text-sm"
              disabled={disabled || scanning} value={selected?.id ?? ''} onChange={event => choose(event.target.value)}>
              <option value="">Chọn nguồn</option>
              {available.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <Button className="min-h-11" disabled={!selected || disabled || scanning || !data}
              onClick={() => selected && void execute(() => inspect([selected.id], today))}>
              <Search aria-hidden />Dò nguồn này
            </Button>
          </div>
          <p className="text-[13px] leading-5 text-muted-foreground">
            Chọn sổ ở bước 2. Nếu chưa có tin tiền vào, bạn có thể ghép tay nguồn chỉ dùng cho một tài khoản.
          </p>
        </div>}
        {data && (data.remaining > data.inspecting || data.paused > 0 || data.errors > 0) && (
          <details className="text-[13px] text-muted-foreground">
            <summary className="cursor-pointer rounded-md py-2 font-medium text-foreground">
              {data.errors > 0 ? data.errors.toLocaleString('vi-VN') + ' tin cần kiểm tra' : 'Tình trạng xử lý tin'}
            </summary>
            {data.errors > 0 && <p>Một số tin chưa nhận diện được hoặc gặp lỗi xử lý. Kiểm tra tin gốc, kể cả mục Tin đã ẩn.</p>}
            {data.remaining > data.inspecting && <p>{data.remaining - data.inspecting} tin khác đang chờ xử lý. Kiểm tra sổ đã gắn và mục Dò tiền vào.</p>}
            {data.paused > 0 && <p>{data.paused} tin đang tạm dừng.</p>}
          </details>
        )}
      </Step>
      {issue && <div role="alert" className="space-y-2 rounded-md bg-amber-50 p-3 text-sm text-amber-950">
        <p>Chưa hoàn tất. {issue} Một số kênh có thể đã thay đổi. Kiểm tra danh sách trước khi tiếp tục.</p>
        <div className="flex flex-wrap gap-2">
          {pending && <Button className="min-h-11" onClick={() => void execute(() => pending)}>Tiếp tục</Button>}
          <Button className="min-h-11" variant="outline" onClick={() => { setPending(undefined); setIssue(''); void query.refetch(); }}>Xem lại</Button>
        </div>
      </div>}
      <Step number={2} title="Gắn tài khoản vào sổ quỹ" done={mapped > 0 && !unbound.length && !provisional.length && !canPair}>
        {!connecting && data && available.length > 0 && <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" className="min-h-11" disabled={disabled || scanning}
            onClick={() => choose(available.length === 1 ? available[0].id : '')}>
            <ArrowLeftRight aria-hidden />Ghép tay
          </Button>
          <span className="text-[13px] text-muted-foreground">Chọn nguồn và sổ quỹ ngay cả khi chưa có tin tiền vào.</span>
        </div>}
        {scanning && <p className="rounded-lg bg-primary/5 px-3 py-2 leading-5">
          Đợi tìm xong rồi chọn sổ. Gắn sổ chỉ cho biết tiền về đâu, chưa ghi thu hóa đơn.
        </p>}
        {connecting && !selected && !scanning && <p className="text-muted-foreground">Chọn nguồn nhận tin ở bước 1 để ghép với sổ quỹ.</p>}
        {selected && data && !scanning && !canPair && <p role="status" className="break-words">
          {selected.name} · {waiting.length ? waiting.length + ' tài khoản chờ chọn sổ'
            : 'Nguồn đã có sổ. Kiểm tra liên kết bên dưới hoặc dò thêm tài khoản.'}
        </p>}
        {canPair && !scanning && <ManualSource key={selected.id} source={selected} books={data.books}
          today={today} org={scope.org} disabled={disabled} decide={setDecision} />}
        {data && (!!waiting.length || data.mappings.length > 0) && <AccountList data={data} unbound={waiting} sources={sources} org={scope.org} disabled={disabled || scanning} decide={setDecision} />}
        {!data && <p className="text-muted-foreground">Chờ tải thông tin tài khoản ở bước 1.</p>}
      </Step>
      <CompanySwitches scope={scope} wrap={(controls, enabled) =>
        <Step number={3} title="Cài đặt đối soát cho công ty" done={enabled}>{controls}</Step>}
        nextStep={(enabled, confirm) => <NextSteps enabled={enabled} confirm={confirm} mapped={mapped > 0}
          waiting={provisional.length > 0} canView={canView} />} />
    </div>
    <Dialog open={!!decision} onOpenChange={open => { if (!open) setDecision(undefined); }}>
      <DialogContent hideClose className="max-w-[min(92vw,28rem)] rounded-xl">
        <DialogTitle>{decision?.action}</DialogTitle>
        <DialogDescription className="break-words text-foreground">{decision?.question}</DialogDescription>
        <div className="flex justify-end gap-2">
          <Button variant="outline" className="min-h-11" onClick={() => setDecision(undefined)}>Hủy</Button>
          <Button className="min-h-11" onClick={() => decision && void execute(decision.start)}>{decision?.action}</Button>
        </div>
      </DialogContent>
    </Dialog>
  </section>;
}

type ListProps = { data: Catalog; sources: BankSource[]; disabled: boolean; org: string; decide: (d: Decision) => void };
function AccountList({ data, sources, unbound, ...props }: ListProps & { unbound: Account[] }) {
  const groups = new Map<string, Mapping[]>();
  for (const m of data.mappings) groups.set(m.receiverId, [...(groups.get(m.receiverId) ?? []), m]);
  const books = data.books ?? [...new Map(data.rows.flatMap(row => row.books).map(b => [b.accountId, b])).values()];
  const reserved = new Set(data.mappings.filter(awaitingNotice).map(m => m.sourceId));
  const source = (id: string) => sources.find(s => s.id === id);
  return <div className="min-w-0 divide-y overflow-hidden rounded-lg border [overflow-wrap:anywhere]">
    {data.mappings.filter(awaitingNotice).map(m => <WaitingSource key={m.mappingId} mapping={m} source={source(m.sourceId)}
      needsReview={data.rows.some(row => row.sourceId === m.sourceId && !data.mappings.some(active => active.mappingId === row.mappingId))}
      {...props} />)}
    {unbound.map(row => <NewAccount key={row.accountKey} row={row} source={source(row.sourceId)} {...props}
      disabled={props.disabled || reserved.has(row.sourceId)} />)}
    {[...groups].map(([id, maps]) => {
      if (awaitingNotice(maps[0])) return null;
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

function ManualSource({ source, books, today, org, disabled, decide }: Controls & {
  source: BankSource; books: Catalog['books']; today: string;
}) {
  const [book, pick] = useState('');
  const [single, verify] = useState(false);
  const selected = books?.find(b => b.accountId === book);
  if (!books?.length) return <p className="text-amber-800 dark:text-amber-300">
    {books ? 'Chưa có sổ quỹ phù hợp. Kiểm tra sổ đang hoạt động và nhà được nhận tiền.'
      : 'Chưa tải được danh sách sổ để ghép tay. Hãy cập nhật trạng thái hoặc dò nguồn này.'}
  </p>;
  return <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
    <div className="grid min-w-0 grid-cols-1 items-center gap-3 lg:grid-cols-2">
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground">Nguồn ghép tay</p>
        <p className="break-words font-semibold">{source.name}</p>
      </div>
      <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
        <BookPicker books={books} label="ghép tay" value={book} pick={pick} />
        <Button className="min-h-11 shrink-0" disabled={disabled || !selected || !single}
          onClick={() => selected && decide({ action: 'Ghép tay',
            question: 'Ghép nguồn ' + source.name + ' với sổ ' + selected.label + ' từ ngày ' + dateText(today)
              + '? Khi nhận diện được một tài khoản duy nhất từ tin tiền vào, CRM sẽ dùng tài khoản đó để đối soát. Thao tác này không tạo phiếu thu.',
            start: () => bindSource(org, source.id, selected.accountId, today) })}>
          <ArrowLeftRight aria-hidden />Ghép tay
        </Button>
      </div>
    </div>
    <label className="flex min-h-11 cursor-pointer items-center gap-2">
      <input type="checkbox" className="h-4 w-4 shrink-0 accent-primary" checked={single}
        disabled={disabled} onChange={e => verify(e.target.checked)} />
      Tôi đã kiểm tra nguồn này chỉ nhận tin của một tài khoản.
    </label>
  </div>;
}

function WaitingSource({ mapping, source, needsReview, org, disabled, decide }: Controls & {
  mapping: Mapping; source?: BankSource; needsReview: boolean;
}) {
  return <article className="flex min-w-0 flex-wrap items-center justify-between gap-2 p-3">
    <div className="min-w-0">
      <p className="text-xs font-medium text-amber-800 dark:text-amber-300">
        {needsReview ? 'Cần kiểm tra tài khoản' : 'Chờ tin tiền vào'}
      </p>
      <h3 className="flex flex-wrap items-center gap-2 font-semibold">
        {source?.name}<ArrowLeftRight aria-hidden className="h-4 w-4" />{mapping.label}
      </h3>
      <p className="text-[13px] text-muted-foreground">
        {needsReview ? 'Chưa xác định được một tài khoản duy nhất. Kiểm tra tin của nguồn này trước khi ngừng gắn và chọn sổ theo từng tài khoản.'
          : 'Đã ghép tay từ ' + dateText(vnDay(mapping.from)) + '. Bật Dò tiền vào để tự nhận diện tài khoản. Khi có tin mới, bấm Cập nhật trạng thái.'}
      </p>
    </div>
    <Button variant="outline" className="min-h-11" disabled={disabled} onClick={() => decide({
      action: 'Ngừng gắn', question: 'Bỏ ghép tay nguồn ' + source?.name + ' với sổ ' + mapping.label + '?',
      start: () => cancelSource(org, mapping),
    })}>Ngừng gắn</Button>
  </article>;
}

function NewAccount({ row, source, org, disabled, decide }: Controls & { row: Account; source?: BankSource }) {
  const [book, pick] = useState('');
  const [single, verify] = useState(false);
  const label = accountName(row);
  const selected = row.books.find(b => b.accountId === book);
  const blocked = !row.active || row.status === 'ambiguous_account' || row.status === 'review_held';
  return <article className="grid min-w-0 grid-cols-1 items-center gap-3 p-3 text-sm lg:grid-cols-2">
    <div>
      <p className="text-xs font-medium text-amber-800 dark:text-amber-300">
        {blocked ? 'Cần kiểm tra' : 'Chờ chọn sổ'}
      </p>
      <h3 className="font-semibold">{label}</h3>
      <p className="break-words text-[13px] text-muted-foreground">{source?.name} · {row.channels.map(c => channels[c.channel]).join(', ')}</p>
      <p>{row.n} tin tiền vào · Từ {dateText(row.firstDay)}</p>
      {!row.books.length && <p className="mt-1 text-amber-800 dark:text-amber-300">Chưa có sổ quỹ phù hợp. Kiểm tra sổ đang hoạt động và nhà được nhận tiền.</p>}
      {row.books[0]?.k > 0 && <p className="mt-1 font-medium text-emerald-800 dark:text-emerald-300">
        Gợi ý {row.books[0].label} · {row.books[0].k}/{row.n} tin trùng ngày và số tiền với phiếu thu
      </p>}
      {blocked && <p>{!row.active ? messages.channel_off : messages[row.status]}</p>}
      {!row.tail4 && <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" checked={single} onChange={e => verify(e.target.checked)} />
        Tôi đã kiểm tra nguồn này chỉ nhận tin của một tài khoản.
      </label>}
    </div>
    <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
      <BookPicker books={row.books} count={row.n} label={label} value={book} pick={pick} />
      <Button className="min-h-11 shrink-0" disabled={disabled || blocked || !selected || (!row.tail4 && !single)}
        onClick={() => decide({ action: 'Gắn sổ', question: 'Gắn tất cả các kênh của ' + label + ' từ nguồn ' + source?.name
          + ' với sổ ' + selected?.label + ' từ ngày ' + dateText(row.firstDay) + '? Thao tác này chưa tạo phiếu thu.',
          start: () => bindAccount(org, row, book, single) })}>Gắn sổ</Button>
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
  return <article className="grid min-w-0 grid-cols-1 items-center gap-3 p-3 text-sm lg:grid-cols-2">
    <div>
      <h3 className="flex flex-wrap items-center gap-2 font-semibold"><span className="text-xs text-primary">Đã gắn</span>{label}<ArrowLeftRight className="h-4 w-4" />{current.label}</h3>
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
