import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MoreHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StorageImage } from '@/components/ui/storage-image';
import { isPdfAttachment } from '@/lib/postingEvidenceItems';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { importInBackground } from '@/lib/chunkReload';
import { useDenied } from '@/lib/bank-reconcile/queries';
import { ledgerKey, ledgerOptions, useLedgerAccess, type LedgerAccess } from '@/lib/bank-reconcile/useLedger';
import { ledger, type LinkAction, type Partition } from '@/lib/bank-reconcile/ledger';
import { bank, BankError, type Confirm, type DetailLine, type Match } from '@/lib/bank-reconcile/service';
import { methodText, dateText, errorMessage, messages, moneyText, matchText, paymentText, vnDay, vnTime } from '@/lib/bank-reconcile/messages';
import { BankBadge, type ComparisonProps } from './LedgerSlot';
import { ReconcileBoundary } from './ReconcileBoundary';
import { listenBills } from '@/lib/bank-reconcile/billProgress';
import type { BillState } from '@/lib/bank-reconcile/automatic';
import type { BillClock } from '@/lib/bank-reconcile/billTime';

const AIResult = lazy(() => importInBackground(() => import('./AIResult')));
const localNote: Record<BillState, string> = {
  reading: 'Đang đọc giờ giao dịch trên bill bằng thiết bị này…',
  unclear: 'Có bill chưa đủ thông tin để tự ghép. Hãy so lại ảnh và báo có.',
  different: 'Có bill chưa khớp ngày giờ hoặc số tiền với báo có. Hãy kiểm tra lại.',
  review: 'Chưa xác định được một cặp duy nhất. Hãy so lại người chuyển và tài khoản nhận.',
  error: 'Chưa tự đối chiếu được ảnh. Bạn vẫn có thể kiểm tra và ghép thủ công.',
  linked: 'Đã tự ghép theo giờ trên bill.',
};

type Candidate = Match['candidates'][number];
type Choice =
  | { kind: 'confirm'; row: Candidate; required: boolean }
  | { kind: 'unlink'; link: NonNullable<Match['link']> }
  | { kind: 'forget'; link: NonNullable<Match['link']> }
  | { kind: 'duplicates'; groups: Candidate[]; keep?: Candidate[] };
type WindowSize = Pick<Confirm, 'days' | 'delta'>;

export default function Comparison(props: ComparisonProps) {
  const access = useLedgerAccess(props.voucher.building_id);
  return access && <ReadComparison {...props} access={access} />;
}

function ReadComparison({ voucher: v, access, attachments, viewImage, open }: ComparisonProps & { access: LedgerAccess }) {
  const [range, setRange] = useState<Partial<WindowSize>>({});
  const [choice, setChoice] = useState<Choice>();
  const [notice, setNotice] = useState('');
  const client = useQueryClient();
  const query = useQuery({
    ...ledgerOptions, queryKey: [...ledgerKey(access), 'detail', v.id, v.updated_at, range],
    queryFn: ({ signal }) => bank.detail(access.org, { voucherId: v.id, ...range }, signal),
  });
  useDenied(access, query.error);
  const line = query.isError ? undefined : query.data?.lines.find(l => l.voucherId === v.id);
  const match = line?.match;
  const [local, setLocal] = useState<{ id: string; state: BillState; clock?: BillClock }>();
  const canRead = access.owner && access.confirm && access.aiEnabled && access.autoBill && attachments.length > 0 &&
    !match?.link && (match?.state === 'review' || match?.state === 'suggested');
  useEffect(() => {
    setLocal(undefined);
    if (!canRead) return;
    return listenBills({ org: access.org, actor: access.actor, permissions: access.permissions }, [v.id],
      (id, state, clock) => { if (id === v.id) setLocal({ id, state, clock }); });
  }, [canRead, v.id, v.updated_at, access.org, access.actor, access.permissions]);
  // Lần đầu bỏ trống cả hai ngưỡng để SQL dùng cấu hình công ty, kể cả khi khác 1 ngày.
  const defaults = line?.defaults ?? { days: 1, delta: 0 } as const;
  const shown = { days: range.days ?? defaults.days, delta: range.delta ?? defaults.delta };
  const heading = 'mb-2 font-semibold text-foreground';
  const control = 'ml-1 min-h-10 rounded-md border bg-background px-2 text-sm';
  const change = (values: Partial<WindowSize>) => {
    setChoice(undefined); setNotice(''); setRange({ ...range, ...values });
  };
  const refresh = (text: string) => {
    setChoice(undefined);
    setNotice(text);
    void client.invalidateQueries({ queryKey: ledgerKey(access) });
  };
  if (!query.isFetching && !query.isError && (match?.state === 'not_applicable' ||
    (match?.method && !['TK', 'TT'].includes(match.method)))) return null;
  return <section className="min-w-0 space-y-3 rounded-xl border bg-muted/30 p-3 text-sm" aria-label="Đối soát chuyển khoản">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">Đối soát chuyển khoản</h3>
      {!query.isFetching && !query.isError && <BankBadge state={match?.state} />}
    </div>
    {notice && <p role="status" className="rounded-md bg-muted p-2">{notice}</p>}
    {query.isError ? <div role="alert">{query.error instanceof BankError && query.error.code === '42501'
      ? 'Phiếu không còn hiệu lực hoặc bạn không đủ quyền xem.' : errorMessage(query.error)}
      <Button variant="link" onClick={() => void query.refetch()}>Đọc lại</Button></div>
      : !line || !match || query.isFetching ? <p role="status">{messages.searching}</p>
      : <>
        <div className="grid min-w-0 gap-3 break-words md:grid-cols-[1fr_0.9fr_1.55fr]">
          <div className="min-w-0">
            <h4 className={heading}>Phiếu thu</h4>
            <strong className="tabular-nums">{moneyText(String(v.total_amount))}</strong>
            <p>{v.code} · {dateText(v.voucher_date)}</p>
            <p>{[v.building_name, v.room_name].filter(Boolean).join(' · ')}</p>
            <p>{v.account_name} · {methodText(match.method)}</p>
          </div>
          <div className="min-w-0">
            <h4 className={heading}>Ảnh bill</h4>
            {!attachments.length && <p>Không có ảnh trong chi tiết phiếu.</p>}
            <div className="flex flex-wrap gap-1">
              {attachments.map((url, i) => <button type="button" key={i} className="max-w-full rounded-md border"
                onClick={() => viewImage(i)} aria-label={'Xem chứng từ ' + (i + 1)}>
                {isPdfAttachment(url) ? <span className="block p-3">Tệp PDF</span> :
                  <StorageImage value={url} alt="Ảnh bill" loading="lazy" className="h-32 w-full rounded-md object-contain" />}
              </button>)}
            </div>
          </div>
          <div className="min-w-0 space-y-2">
            <h4 className={heading}>Tiền vào ngân hàng</h4>
            {match.link && match.byBillTime && <div className="space-y-1 rounded-lg bg-muted p-2">
              <p className="font-medium">Tự ghép theo giờ trên bill</p>
              <p className="text-xs">{dateText(match.byBillTime.day)}</p>
              <dl className="grid grid-cols-[1fr_auto] gap-x-2 tabular-nums">
                <dt>Giờ trên bill</dt><dd>{match.byBillTime.slip}</dd>
                <dt>MB báo có</dt><dd>{match.byBillTime.bank}</dd>
              </dl>
            </div>}
            {match.link && <p className={match.byBillTime ? 'text-xs text-muted-foreground' : undefined}>Ghép lúc {vnTime(match.link.confirmedAt)} ngày {dateText(vnDay(match.link.confirmedAt))}.</p>}
            {['not_seen', 'unavailable', 'review_held', 'used'].includes(match.state) && <p>{matchText(match)}</p>}
            {match.candidates.map(row => <CandidateCard key={row.txId} row={row} line={line} access={access}
              open={open} choose={setChoice} />)}
            {match.reasons.concat(match.conflicts, match.missing).map(code => messages[code] &&
              <p className="text-xs leading-5" key={code}>{messages[code]}</p>)}
            {match.coverage && <p className="text-xs text-muted-foreground">
              Đã dò {dateText(match.coverage.from)} – {dateText(match.coverage.to)}.
            </p>}
          </div>
        </div>
        {canRead && local?.id === v.id && <p role="status" className="rounded-md bg-muted p-2 text-sm">
          {local.clock && local.state !== 'linked' && <strong className="block tabular-nums">
            Giờ đọc từ ảnh · {local.clock.time} ngày {dateText(local.clock.day)}
          </strong>}
          {localNote[local.state]}
        </p>}
        {access.aiEnabled && (attachments.length > 0 || match.state === 'review') &&
          <ReconcileBoundary><Suspense fallback={null}>
            <AIResult scope={access} target={{voucherId:v.id, ...range}} attachments={attachments}
              match={match} day={v.voucher_date} amount={String(v.total_amount)}/>
          </Suspense></ReconcileBoundary>}
        <details open={match.state === 'not_seen' || range.days !== undefined || range.delta !== undefined}>
          <summary className="min-h-11 cursor-pointer py-3 font-medium">Dò rộng hơn</summary>
          <div className="flex flex-wrap gap-2 text-xs">
            <label>Khoảng ngày<select className={control} value={range.days ?? ''}
              onChange={e => change({ days: e.target.value ? Number(e.target.value) as WindowSize['days'] : undefined })}>
              <option value="">Mặc định · {defaults.days ? '±' + defaults.days + ' ngày' : 'Trong ngày'}</option>
              {[1, 3].filter(n => n > defaults.days).map(n => <option key={n} value={n}>±{n} ngày</option>)}
            </select></label>
            <label>Lệch tối đa<select className={control} value={range.delta ?? ''}
              onChange={e => change({ delta: e.target.value ? Number(e.target.value) as WindowSize['delta'] : undefined })}>
              <option value="">Mặc định · {moneyText(String(defaults.delta))}</option>
              {[1000, 5000, 10000].filter(n => n > defaults.delta).map(n =>
                <option key={n} value={n}>±{moneyText(String(n))}</option>)}
            </select></label>
          </div>
        </details>
        {access.confirm && match.link && <div className="flex flex-wrap gap-2 border-t pt-2">
          {line.canUnlink && <Button variant="outline" className="min-h-11"
            onClick={() => setChoice({ kind: 'unlink', link: match.link! })}>Gỡ ghép</Button>}
          {line.canForget && !match.link.forgotten && <Button variant="ghost" className="min-h-11"
            onClick={() => setChoice({ kind: 'forget', link: match.link! })}>Quên người chuyển này</Button>}
        </div>}
        {choice && access.confirm && <Decision choice={choice} scope={access} voucherId={v.id}
          range={shown} close={() => setChoice(undefined)} refresh={refresh} />}
      </>}
  </section>;
}

function CandidateCard({ row, line, access, choose, open }: {
  row: Candidate; line: DetailLine; access: LedgerAccess; choose: (choice: Choice) => void; open: ComparisonProps['open'];
}) {
  const { match } = line;
  const diff = row.delta && /^-?\d+$/.test(row.delta) ? BigInt(row.delta) : null;
  const paired = match.link?.txId === row.txId && !!match.link;
  const canPair = access.confirm && line.canConfirm && row.selectable && !!row.txId && !!row.version &&
    !row.used && !match.link && ['review', 'suggested'].includes(match.state);
  const conflict = (c: Candidate) => c.members?.some(m => m.dupState === 'conflict');
  const manage = access.confirm && row.members?.length && row.groupId;
  const other = manage ? match.candidates.filter(c => c.groupId && c.groupId !== row.groupId && c.members?.length &&
    c.amount === row.amount && c.book === row.book) : [];
  return <div className="space-y-1 rounded-lg border bg-background p-2">
    <strong className="block tabular-nums">{paymentText(row)}</strong>
    {paired && match.state === 'linked' && <p>{messages.linked}</p>}
    {diff !== null && <p>Chênh lệch {diff > 0n ? '+' : ''}{moneyText(String(diff))}</p>}
    {diff !== null && diff !== 0n && !canPair && <p>Số tiền khác nhau. Chưa thể ghép.</p>}
    {!!row.reports && row.reports > 1 && <p>{row.reports} tin báo</p>}
    {row.used && !paired && !match.link && <p>Đã ghép với phiếu khác.</p>}
    {row.usedVoucherId && open && <Button variant="link" className="h-auto min-h-11 w-full whitespace-normal px-1"
      onClick={() => open(row.usedVoucherId!)}>Mở phiếu đã ghép</Button>}
    {canPair && <Button className="h-auto min-h-11 w-full whitespace-normal px-2"
      onClick={() => choose({ kind: 'confirm', row, required: match.state === 'review' || diff !== 0n })}>
      Ghép với khoản này</Button>}
    {manage && ((row.members!.length > 1 && !conflict(row)) || !!other.length) && <details>
      <summary className="cursor-pointer py-2 text-xs"><MoreHorizontal className="mr-1 inline h-4 w-4" />Xử lý tin trùng</summary>
      {row.members!.length > 1 && !conflict(row) && <Button className="min-h-11" variant="outline"
        onClick={() => choose({ kind: 'duplicates', groups: [row] })}>Tách tin</Button>}
      {other.map(c => <Button key={c.groupId} className="h-auto min-h-11 w-full whitespace-normal" variant="outline"
        onClick={() => choose({ kind: 'duplicates', groups: [row, c],
          keep: conflict(row) || conflict(c) ? other.filter(x => x !== c && (conflict(x) || [row, c].some(y =>
            Math.abs(Date.parse(x.at) - Date.parse(y.at)) <= (x.basis === 'bank' && y.basis === 'bank' ? 300000 : 86400000)))) : undefined })}>Gộp với {paymentText(c)}</Button>)}
    </details>}
  </div>;
}

const confirmations = ['receipt_checked', 'bank_reference', 'verified_independently'] as const;
const corrections = ['wrong_pair', 'duplicate', 'receipt_changed', 'correction'] as const;
const forget = ['wrong_payer', 'privacy', 'correction'] as const;
function splitOrMerge(groups: Candidate[], keep?: Candidate[]): Partition {
  const all = groups.concat(keep ?? []);
  const idsOf = (c: Candidate) => c.members!.map(m => m.txId);
  const ids = groups.flatMap(idsOf);
  const split = groups.length === 1;
  return { groupIds: all.map(c => c.groupId!),
    txRevs: Object.fromEntries(all.flatMap(c => c.members!.map(m => [m.txId, m.rev]))),
    partitions: split ? ids.map(id => [id]) : [ids, ...(keep ?? []).map(idsOf)],
    reason: keep ? 'correction' : split ? 'different_transactions' : 'same_transaction' };
}

function Decision({ choice, scope, voucherId, range, close, refresh }: {
  choice: Choice; scope: LedgerAccess; voucherId: string; range: WindowSize;
  close: () => void; refresh: (message: string) => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState('');
  const lock = useRef(false);
  const request = useRef<string>();
  const options = choice.kind === 'confirm' ? (choice.required ? confirmations : [])
    : choice.kind === 'unlink' ? corrections : choice.kind === 'forget' ? forget : [];
  const title = choice.kind === 'confirm' ? 'Ghép với khoản này' : choice.kind === 'forget' ? 'Quên người chuyển này'
    : choice.kind === 'unlink' ? 'Gỡ ghép' : choice.groups.length === 1 ? 'Tách tin' : 'Gộp tin';
  const denied = useDenied(scope);
  const ready = !options.length || options.some(code => code === reason);
  async function save() {
    if (!ready || lock.current || !scope.confirm) return;
    lock.current = true;
    setBusy(true);
    try {
      request.current ??= crypto.randomUUID();
      const q = request.current;
      if (choice.kind === 'confirm') {
        const result = await bank.confirm(scope.org, q, {
          voucherId, txId: choice.row.txId!, version: choice.row.version!, ...range,
          ...(reason && { reason: reason as Confirm['reason'] }),
        });
        if (result.state !== 'linked') throw new BankError('PT409');
      } else if (choice.kind === 'duplicates') {
        await ledger.duplicates(scope.org, q, splitOrMerge(choice.groups, choice.keep));
      } else {
        await ledger.link(scope.org, q, { action: choice.kind, linkId: choice.link.id,
          rev: choice.link.rev, reason: reason as LinkAction['reason'] });
      }
      refresh(choice.kind === 'confirm' ? messages.linked : 'Đã cập nhật đối soát.');
    } catch (error) {
      denied(error);
      if (error instanceof BankError && ['PT409', '42501', '22023'].includes(error.code)) {
        refresh(errorMessage(error));
      } else {
        setIssue('Chưa xác nhận được kết quả. ' + errorMessage(error));
        lock.current = false;
        setBusy(false);
      }
    }
  }
  return <Dialog open onOpenChange={value => { if (!value && !busy) close(); }}>
    <DialogContent className="max-h-[85dvh] w-[calc(100vw-2rem)] overflow-y-auto rounded-xl sm:max-w-md" hideClose>
      <DialogTitle>{title}</DialogTitle>
      <DialogDescription>
        {choice.kind === 'forget' && 'Lần sau sẽ không gợi ý theo người này từ lần ghép này nữa. Các lần xác nhận khác vẫn được giữ. '}
        {choice.kind === 'duplicates' && (choice.groups.length === 1
          ? 'Mỗi tin sẽ trở thành một khoản riêng. ' : 'Các tin này sẽ được tính là một khoản. ')}
        Thao tác này không đổi trạng thái phiếu, sổ quỹ hay công nợ.
      </DialogDescription>
      {choice.kind === 'confirm' && <strong>{paymentText(choice.row)}</strong>}
      {choice.kind === 'duplicates' && choice.groups.map(g => <p key={g.groupId}>{paymentText(g)} · {g.members?.length} tin báo</p>)}
      {choice.kind === 'duplicates' && choice.keep?.map(g =>
        <p key={g.groupId}>Giữ riêng khoản {paymentText(g)} · {g.members?.length} tin báo</p>)}
      {!!options.length && <label>Lý do
        <select aria-label="Lý do" className="mt-2 h-11 w-full rounded-md border bg-background px-2" value={reason}
          required disabled={busy || !!issue} onChange={e => setReason(e.target.value)}>
          <option value="">Chọn lý do</option>
          {options.map(code => <option value={code} key={code}>{messages[code]}</option>)}
        </select>
      </label>}
      {issue && <p role="alert">{issue}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button className="min-h-11" variant="ghost" disabled={busy} onClick={close}>Đóng</Button>
        <Button className="min-h-11" disabled={!ready || busy} onClick={save}>
          {busy ? 'Đang lưu…' : issue ? 'Thử lại' : 'Xác nhận'}</Button>
      </div>
    </DialogContent>
  </Dialog>;
}
