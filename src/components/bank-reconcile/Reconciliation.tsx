import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { onlineManager, useQuery, type QueryFunctionContext, type QueryStatus } from '@tanstack/react-query';
import { ArrowRight, ChevronLeft, ChevronRight, RefreshCw, Settings2 } from 'lucide-react';
import { useAccounts } from '@/hooks/useAccounts';
import { useBuildings } from '@/hooks/useBuildings';
import { Button } from '@/components/ui/button';
import { ledger, type Cursor, type Incoming, type VoucherFilter } from '@/lib/bank-reconcile/ledger';
import { BankError, type Match } from '@/lib/bank-reconcile/service';
import { methodText, dateText, errorMessage, messages, moneyText, vnDay, vnTime } from '@/lib/bank-reconcile/messages';
import { ledgerKey, ledgerOptions, type LedgerAccess } from '@/lib/bank-reconcile/useLedger';
import { useLedgerRoute } from '@/lib/bank-reconcile/useLedgerRoute';
import { useDenied } from '@/lib/bank-reconcile/queries';
import { prepareCollection } from '@/lib/bank-reconcile/transfer';
import { BankBadge } from './LedgerSlot';
import { CompanySwitches } from './CompanySwitches';

const check = ['review', 'review_held', 'used'] as const;
const todo = [...check, 'suggested'] as const;
const groups: { label: string; states: Match['state'][] }[] = [
  { label: 'Cần làm', states: [...todo] },
  { label: messages.check, states: [...check] },
  { label: messages.suggested, states: ['suggested'] },
  { label: messages.unseen, states: ['not_seen'] },
  { label: messages.unknown, states: ['unavailable'] },
  { label: messages.linked, states: ['linked'] },
  { label: 'Tất cả', states: [...todo, 'not_seen', 'unavailable', 'linked'] },
];
const field = 'mt-1 block h-11 w-full min-w-0 rounded-md border bg-background px-2 text-sm font-normal';
const connectionError = (error: unknown): error is BankError =>
  error instanceof BankError && (error.code === 'network' || error.code === 'timeout');
// TanStack vẫn giữ data sau lỗi 42501. Chỉ cho dùng lại nếu lần đọc trước của
// đúng khóa thành công hoặc chuỗi lỗi từ đó đến nay chỉ là lỗi kết nối.
class InterruptedPage extends BankError {}
async function readPage<T>({ client, queryKey }: Pick<QueryFunctionContext, 'client' | 'queryKey'>, read: () => Promise<T>) {
  const previous = client.getQueryState(queryKey);
  try {
    if (!onlineManager.isOnline()) throw new BankError('network');
    return await read();
  } catch (error) {
    if (connectionError(error) && (previous?.status === 'success' || previous?.error instanceof InterruptedPage)) {
      throw new InterruptedPage(error.code);
    }
    throw error;
  }
}
const reconnect = ({ state }: { state: { error: unknown } }) => connectionError(state.error);
// Bù khi mất kết nối chuông, chủ tắt chuông hoặc người có quyền xem không phải chủ.
// TanStack dời nhịp sau mỗi lần tải, kể cả do Realtime. Chỉ trang hiện tại có nhịp này.
const pageOptions = {
  ...ledgerOptions,
  // Chỉ một đồng hồ. Không để lần thử lại cũ chuyển trang sang paused sau khi đã tải tay.
  retry: false,
  refetchOnReconnect: reconnect,
  refetchOnWindowFocus: reconnect,
  refetchInterval: ({ state }: { state: { status: QueryStatus; error: unknown } }): number | false =>
    state.status === 'success' || connectionError(state.error) ? 30_000 : false,
  refetchIntervalInBackground: false,
};
function defaultFilters() {
  const now = Date.now();
  return { from: vnDay(new Date(now - 29 * 86400000).toISOString()), to: vnDay(new Date(now).toISOString()),
    accountId: '', building: '', amount: '', image: '' };
}

type Props = { access: LedgerAccess; open: (id: string) => void };
export default function Reconciliation({ access, open }: Props) {
  const { section, setSection } = useLedgerRoute();
  const incoming = section === 'tien-vao';
  const [settings, setSettings] = useState(false);
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState(0);
  const [draft, setDraft] = useState(defaultFilters);
  const [filters, setFilters] = useState(defaultFilters);
  // Khi một liên kết đổi nhánh ngay trên trang này, không gửi con trỏ của danh sách cũ.
  const [paging, setPaging] = useState<{ incoming: boolean; pages: (Cursor | null)[] }>({ incoming, pages: [null] });
  const pages = paging.incoming === incoming ? paging.pages : [null];
  const setPages = (pages: (Cursor | null)[]) => setPaging({ incoming, pages });
  const accounts = useAccounts({ history: true });
  const buildings = useBuildings({ includeVirtual: true });
  const books = (accounts.data ?? []).filter(b => b.organization_id === access.org && !b.is_virtual);
  const homes = (buildings.data ?? []).filter(b => b.organization_id === access.org);
  const book = (id: string) => books.find(b => b.id === id)?.name || 'Sổ nhận';
  const home = (id: string) => homes.find(b => b.id === id)?.name || 'Nhà';
  const cursor = pages[pages.length - 1];
  const { from, to, accountId, amount, building, image } = filters;
  const common = { from, to, ...(amount ? { amount } : {}) };
  const f: VoucherFilter = { ...common, states: groups[selected].states,
    ...(accountId ? { accountId } : {}), ...(building ? { buildingIds: [building] } : {}),
    ...(image ? { hasImage: image === 'yes' } : {}) };
  const needBook = incoming && !accountId;
  const vouchers = useQuery({
    ...pageOptions, enabled: !incoming, queryKey: [...ledgerKey(access), 'vouchers', incoming ? null : f, cursor],
    queryFn: ctx => readPage(ctx, () => ledger.vouchers(access.org, f, cursor, ctx.signal)),
  });
  const credits = useQuery({
    ...pageOptions, enabled: incoming && !!accountId,
    queryKey: [...ledgerKey(access), 'incoming', incoming ? common : null, accountId, cursor],
    queryFn: ctx => readPage(ctx, () => ledger.incoming(access.org, { ...common, accountId }, cursor, ctx.signal)),
  });
  const query = incoming ? credits : vouchers;
  const { error } = query;
  useDenied(access, error);
  const interrupted = connectionError(error);
  const data = query.isPlaceholderData || (query.isError && !(error instanceof InterruptedPage)) ? undefined : query.data;
  const first = data?.coverage.firstDay;
  const span = (Date.parse(draft.to) - Date.parse(draft.from)) / 86400000;
  const valid = span >= 0 && span < 90 && (!draft.amount || /^[1-9]\d{0,17}$/.test(draft.amount));
  const select = (key: keyof typeof draft) => ({
    value: draft[key], onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
      setDraft({ ...draft, [key]: e.target.value }),
  });
  return <section className="space-y-4 rounded-xl border bg-background p-3 text-sm text-foreground sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="sr-only text-lg font-semibold md:not-sr-only">Đối soát chuyển khoản</h2>
      <Button variant="outline" aria-expanded={editing || needBook} className="min-h-11 md:hidden"
        onClick={() => setEditing(!editing)}>Bộ lọc</Button>
      <div className="flex gap-1">
        <Button variant="ghost" className="min-h-11" disabled={needBook || query.isFetching}
          onClick={() => void query.refetch()}><RefreshCw className="mr-2 h-4 w-4" />Tải lại</Button>
        {access.owner && <Button variant="outline" className="min-h-11" aria-expanded={settings}
          onClick={() => setSettings(!settings)}><Settings2 className="mr-2 h-4 w-4" />Cài đặt</Button>}
      </div>
    </div>
    {access.owner && settings && <div className="space-y-2 rounded-lg bg-muted p-3">
      <CompanySwitches scope={access} />
    </div>}
    <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
      {['Phiếu thu chuyển khoản', 'Tiền vào chưa có phiếu'].map((title, i) => <button key={title}
        className="min-h-11 rounded-md px-2 py-1 font-medium aria-pressed:bg-background aria-pressed:shadow-sm"
        aria-pressed={incoming === !!i} onClick={() => {
          setSection(i ? 'tien-vao' : 'phieu-thu'); setPages([null]); setDraft(filters);
        }}>{title}</button>)}
    </div>
    <p className="text-sm leading-5 text-muted-foreground">
      {incoming ? <>
        <strong className="text-foreground">Mở Thu tiền chỉ điền trước thông tin.</strong>{' '}
        Kiểm tra người chuyển, phòng và kỳ hóa đơn trước khi thu. Nếu đã có phiếu, hãy chuyển sang Phiếu thu chuyển khoản để ghép, đừng thu lại.
      </> : <>
        <strong className="text-foreground">Mở phiếu để so với tiền vào.</strong>{' '}
        Kiểm tra sổ nhận, số tiền và ngày chuyển trước khi ghép. Ghép hoặc gỡ ghép không thay đổi khoản đã thu và công nợ.
      </>}
    </p>
    <form className={(editing || needBook ? 'grid' : 'hidden') + ' grid-cols-2 items-end gap-3 text-xs font-medium md:grid md:grid-cols-4 xl:grid-cols-7'}
      onSubmit={event => { event.preventDefault(); if (valid) { setFilters(draft); setEditing(false); setPages([null]); } }}>
      <label className="min-w-0">Từ ngày<input className={field} type="date" required {...select('from')} /></label>
      <label className="min-w-0">Đến ngày<input className={field} type="date" required {...select('to')} /></label>
      {!incoming && <label>Nhà<select className={field} {...select('building')}><option value="">Tất cả nhà</option>
        {homes.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>}
      <label>Sổ nhận<select aria-label="Sổ nhận" className={field} required={incoming} {...select('accountId')}>
        <option value="">{incoming ? 'Chọn sổ' : 'Tất cả sổ'}</option>
        {books.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
      <label>Số tiền (đ)<input className={field} placeholder="Tất cả" inputMode="numeric" maxLength={18} {...select('amount')} /></label>
      {!incoming && <label>Ảnh bill<select className={field} {...select('image')}><option value="">Tất cả</option>
        <option value="yes">Có ảnh</option><option value="no">Chưa có ảnh</option></select></label>}
      <Button className="min-h-11" type="submit" disabled={!valid}>Áp dụng</Button>
    </form>
    {!valid && <p role="alert">Chọn từ 1 đến 90 ngày và nhập số tiền nguyên dương hoặc để trống.</p>}
    {(accounts.isError || buildings.isError) && <p role="alert">Chưa đọc đủ danh sách nhà hoặc sổ.
      <Button variant="link" onClick={() => { void accounts.refetch(); void buildings.refetch(); }}>Thử lại</Button></p>}
    {!incoming && <div className="flex flex-wrap gap-1.5">
      {groups.map(({ label, states }, index) => <button key={label} aria-pressed={selected === index}
        className="min-h-11 rounded-full border px-3 text-xs font-medium aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground"
        onClick={() => { setSelected(index); setPages([null]); }}>
        {label} <span className="ml-1 tabular-nums">{data ? states.reduce((n, s) => n + (data.byState[s] ?? 0), 0) : '…'}</span>
      </button>)}
    </div>}
    <div className="space-y-1 rounded-lg bg-muted px-3 py-2 text-xs leading-5">
      <p className="font-medium">Kỳ đang xem {dateText(from)} – {dateText(to)} · {accountId ? book(accountId) : 'Tất cả sổ'}</p>
      <p>{!incoming && building && home(building) + ' · '}{amount && moneyText(amount) + ' · '}
        {!incoming && image && (image === 'yes' ? 'Có ảnh bill' : 'Chưa có ảnh')}</p>
      <p>{first && 'Sổ này bắt đầu từ ' + dateText(first) + '. '}
        {accountId && data && !data.coverage.covered && 'Nguồn chưa phủ đủ kỳ đã chọn. '}
        Thiếu tin không có nghĩa là khách chưa chuyển.</p>
    </div>
    {!needBook && interrupted && data && <p role="status" className="text-amber-800 dark:text-amber-200">
      Chưa cập nhật được. Đang hiển thị dữ liệu cũ và sẽ tự tải lại.
    </p>}
    {needBook ? <p className="py-5 text-center">Chọn sổ nhận rồi bấm Áp dụng để xem tiền vào.</p>
      : error && !interrupted ? <p className="py-5 text-center" role="alert">{incoming && error instanceof BankError && error.code === '42501'
        ? 'Chỉ xem được theo từng phiếu' : errorMessage(error)}</p>
      : !data ? <p role="status" className="py-5 text-center">
        {interrupted ? 'Đang chờ kết nối mạng để tự tải lại…' : 'Đang đọc đối soát…'}</p>
      : <><fieldset className="min-w-0 divide-y" disabled={interrupted}>
        {!data.rows.length && <p className="py-5 text-center">{incoming
          ? 'Không có khoản tiền vào chưa có phiếu trong dữ liệu đã nhận.' : 'Không có phiếu phù hợp bộ lọc.'}</p>}
        {incoming ? credits.data?.rows.map(item => <Credit key={item.txId} item={item} access={access}
          accountId={accountId} book={book(accountId)} home={home} />)
          : vouchers.data?.rows.map(v => <button key={v.voucherId} onClick={() => open(v.voucherId)}
            className="flex w-full flex-wrap items-center justify-between gap-3 py-3 text-left hover:bg-muted/60">
            <span className="min-w-0 flex-1 space-y-1">
              <strong className="block break-words">{v.code || 'Phiếu thu'} · {home(v.buildingId)}</strong>
              <span className="block text-xs text-muted-foreground">{dateText(v.day)} · {book(v.accountId)} · {methodText(v.method)}
                {v.hasImage ? ' · Có ảnh bill' : ' · Chưa có ảnh'}</span>
            </span>
            <span className="space-y-1 text-right"><strong className="block tabular-nums">{moneyText(v.amount)}</strong>
              <BankBadge state={v.state} /></span><ChevronRight className="h-4 w-4" />
          </button>)}
      </fieldset>
      {!!data.total && <div className="flex items-center justify-between gap-2 border-t pt-3">
        <Button variant="outline" disabled={!cursor} onClick={() => setPages(pages.slice(0, -1))}><ChevronLeft size={16} />Trước</Button>
        <span>Trang {pages.length} · {data.total} {incoming ? 'khoản' : 'phiếu'}</span>
        <Button variant="outline" disabled={!data.next} onClick={() => setPages([...pages, data.next])}>Sau<ChevronRight size={16} /></Button>
      </div>}</>}
  </section>;
}

function Credit({ item, access, accountId, book, home }: {
  item: Incoming; access: LedgerAccess; accountId: string; book: string; home: (id: string) => string;
}) {
  const navigate = useNavigate();
  const day = vnDay(item.at);
  return <article className="space-y-2 py-4">
    <div className="flex flex-wrap justify-between gap-1">
      <strong className="text-base text-emerald-800 dark:text-emerald-300">+{moneyText(item.amount)}</strong>
      <span>{item.basis === 'occurred' && 'Nhận tin lúc '}{vnTime(item.at)} · {dateText(day)} · {book}</span>
    </div>
    <p>{item.payerName || messages['bank:payer']}</p>
    {!item.roomHints.length && <p>{messages.room_unknown} {item.match.reasons.map(code => messages[code]).join(' ')}</p>}
    {item.roomHints.length > 1 && <p className="rounded-md bg-amber-50 px-3 py-2 font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-100">
      Có nhiều gợi ý cho cùng một khoản tiền. Xác minh đúng phòng và kỳ hóa đơn trước khi chọn.
    </p>}
    {item.roomHints.map((hint, i) => <div key={i} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted p-3">
      <div className="min-w-0 flex-auto break-words">
        <strong>{home(hint.buildingId)} · Phòng {hint.roomName}{hint.customerName && ' · Khách ' + hint.customerName}</strong>
        {hint.billingMonth && <p>Kỳ {hint.billingMonth.slice(0, 7).split('-').reverse().join('/')}</p>}
        <p className={hint.reason === 'crm:due_only' ? 'mt-1 font-medium text-amber-900 dark:text-amber-100' : 'mt-1 text-xs leading-5'}>{hint.reason === 'crm:confirmed_payer'
          ? (item.payerName || 'Người này') + ' đã chuyển cho phòng này ' + hint.count + ' lần trước.'
          : messages[hint.reason]}</p>
      </div>
      {hint.canOpen && hint.invoiceId && <Button className="min-h-11" variant="outline"
        onClick={() => navigate('/thu-tien', { state: { transfer: prepareCollection(access, accountId, item.txId, day, hint) } })}>
        Mở Thu tiền <ArrowRight className="ml-2 h-4 w-4" /></Button>}
    </div>)}
  </article>;
}
