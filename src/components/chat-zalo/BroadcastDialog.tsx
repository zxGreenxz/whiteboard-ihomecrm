import { focusFirstError } from '@/lib/formErrors';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Search, Send, Loader2, Check } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { EMERALD } from './zaloTheme';
import LabelFilter, { labelColor } from './LabelFilter';
import ZaloAvatar from './ZaloAvatar';
import type { ZaloAccount, ZaloConversation, ZaloLabel } from './types';
import { conversationHasLabel, zaloLabelKey } from './conversationState';

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  conversations: ZaloConversation[];
  labels: ZaloLabel[];
  accounts?: ZaloAccount[];
  initialMessage?: string;
  sending?: boolean;
  onSend: (ids: string[], body: string) => Promise<number>;
}

const PAGE_SIZE = 400;
const placeholder = 'Nhập nội dung gửi tới các hội thoại đã chọn…';
type Batch = { code: string; body: string; recipients: { id: string; name: string }[]; queued?: number | null };

// Đặt kết quả ngoài form để đóng/mở hộp hoặc đổi tài khoản không làm mất cảnh báo gửi trùng.
export default function BroadcastDialog(props: Props) {
  const { open, onOpenChange, onSend, accounts, sending } = props;
  const [fresh, setFresh] = useState(false);
  useEffect(() => { if (!open) setFresh(false); }, [open]);
  const [batch, setBatch] = useState<Batch | null>(null);
  const submitting = useRef(false);
  const submit = async (request: Batch) => {
    if (submitting.current || batch || sending) return;
    submitting.current = true;
    setBatch(request);
    try {
      const queued = await onSend(request.recipients.map(c => c.id), request.body);
      if (queued === request.recipients.length) {
        onOpenChange(false);
        setBatch(null);
      } else {
        setBatch({ ...request, queued });
      }
    } catch {
      setBatch({ ...request, queued: null });
    } finally {
      submitting.current = false;
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-[580px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Send className="h-5 w-5" style={{ color: EMERALD }} /> Chia sẻ / Gửi hàng loạt</DialogTitle>
          <DialogDescription>{batch ? 'Đối chiếu đợt vừa gửi trước khi soạn tin mới.' : 'Chọn hội thoại rồi xem lại danh sách và nội dung trước khi gửi.'}</DialogDescription>
        </DialogHeader>
        {batch ? <BatchResult batch={batch} finish={() => { setFresh(true); setBatch(null); }} /> : sending ? (
          <p role="status">Đang xếp hàng đợt gửi trước của bạn. Vui lòng chờ kết quả trước khi soạn đợt mới.</p>
        ) : open && (
          <Composer key={accounts?.map(a => JSON.stringify([a.id, a.zaloUid ?? null])).sort().join(',')} {...props} initialMessage={fresh ? '' : props.initialMessage} submit={submit} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function BatchResult({ batch, finish }: { batch: Batch; finish: () => void }) {
  const { recipients, code, body, queued } = batch;

  if (queued === undefined) return <p role="status" className="flex gap-2"><Loader2 className="h-5 w-5 animate-spin" /> Đang xếp hàng {recipients.length} hội thoại…</p>;
  return <>
    <div role="alert" className="rounded border border-amber-500 p-3 text-sm space-y-1">
      <p>{queued === null ? 'Chưa xác nhận được kết quả xếp hàng gửi.' : `Đã xếp ${queued}/${recipients.length} hội thoại vào hàng đợi.`}</p>
      <p>{queued === 0 ? 'Chưa có hội thoại nào được xếp hàng. Kiểm tra quyền và trạng thái hội thoại trước khi tạo đợt mới.' : 'Đợt này đã khóa để tránh trùng tin. Hãy đối chiếu từng hội thoại với lịch sử gửi.'}</p>
      <p className="break-all">Mã đối chiếu trên máy này · {code}</p>
    </div>
    <textarea className="rounded-md border p-2 text-sm" disabled aria-label="Nội dung" value={body} placeholder={placeholder} />
    <details className="text-sm min-w-0">
      <summary className="cursor-pointer">{recipients.length} hội thoại · {queued === 0 ? 'chưa xếp hàng' : 'chưa có kết quả từng hội thoại'}</summary>
      <ul className="max-h-52 overflow-auto divide-y">{recipients.map(c => (
        <li key={c.id} className="break-words py-2">{c.name} · {queued === 0 ? 'Chưa xếp hàng' : 'Cần đối chiếu'}<small className="block break-all">{c.id}</small></li>
      ))}</ul>
    </details>
    {queued === 0 && <Button className="whitespace-normal h-auto" onClick={finish}>Kết thúc đợt và soạn tin mới</Button>}
  </>;
}

function Composer({ conversations, accounts, labels, sending, initialMessage, onOpenChange, submit }: Props & { submit: (batch: Batch) => void }) {
  const [selected, setSelected] = useState(new Map<string, ZaloConversation>());
  const [search, setSearch] = useState('');
  const [labelFilter, setLabelFilter] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [checked, setChecked] = useState(false);
  const [review, setReview] = useState(false);
  const [message, setMessage] = useState(initialMessage || '');
  const [errors, setErrors] = useState<Record<string,string>>({});
  const accountNames = useMemo(() => new Map(accounts?.map(a => [a.id, a.name])), [accounts]);
  const byId = useMemo(() => new Map(conversations.map(c => [c.id, c])), [conversations]);
  const stale = [...selected.values()].filter(c => !byId.has(c.id) || c.accountId !== byId.get(c.id)?.accountId);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...(review ? selected : byId).values()].filter(c =>
      (review || conversationHasLabel(c, labelFilter)) &&
      (!q || [c.name, c.phone, c.sub, c.id, accountNames.get(c.accountId ?? '')].some(s => s?.toLowerCase().includes(q)))
    );
  }, [byId, selected, review, labelFilter, search, accountNames]);
  const lastPage = Math.max(0, Math.ceil(filtered.length / PAGE_SIZE) - 1);
  const currentPage = Math.min(lastPage, page);
  const visible = filtered.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  const outside = selected.size - visible.filter(c => selected.has(c.id)).length;
  const toggle = (c: ZaloConversation) => {
    setChecked(false);
    setSelected(prev => {
      const next = new Map(prev);
      if (next.has(c.id)) next.delete(c.id);
      else next.set(c.id, c);
      return next;
    });
  };
  const select = (rows: ZaloConversation[]) => setSelected(prev => {
    const next = new Map(prev);
    rows.forEach(c => next.set(c.id, c));
    return next;
  });
  const changeStep = (next: boolean) => {
    setReview(next);
    setChecked(false);
    setSearch('');
    setPage(0);
    setLabelFilter(null);
  };
  const proceed = async () => {
    if (sending || stale.length) return;
    const invalid: Record<string,string> = {};
    if (!selected.size) invalid.conversations = 'Chọn ít nhất một hội thoại nhận tin.';
    if (!message.trim()) invalid.message = 'Nhập nội dung muốn gửi.';
    setErrors(invalid);
    if (Object.keys(invalid).length) { await focusFirstError(invalid, { order: ['conversations', 'message'] }); return; }
    if (!review) return changeStep(true);
    if (!checked || search.trim()) return;
    submit({
      code: crypto.randomUUID(),
      body: message.trim(),
      recipients: [...selected.values()].map(c => ({ id: c.id, name: [c.name, accountNames.get(c.accountId ?? '')].filter(Boolean).join(' · ') })),
    });
  };

  return <>
    <div className="flex flex-wrap items-center gap-2 min-w-0">
      {!review && <LabelFilter labels={labels} selectedLabel={labelFilter} onSelect={value => { setLabelFilter(value); setPage(0); }} modal />}
      <label className="flex flex-1 min-w-[140px] items-center gap-2 text-sm rounded-md bg-muted px-2 py-1.5">
        <Search size={14} />
        <input value={search} onChange={e => { setSearch(e.target.value); setPage(0); }} placeholder={review ? 'Tìm trong danh sách đã chọn…' : 'Tìm hội thoại…'} className="flex-1 min-w-0 bg-transparent" />
      </label>
    </div>
    {!review && <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="outline" disabled={!visible.length} onClick={() => select(visible)}>Chọn {visible.length} đang hiện</Button>
      {lastPage > 0 && <Button size="sm" variant="outline" onClick={() => select(filtered)}>Chọn toàn bộ {filtered.length} kết quả</Button>}
    </div>}
    <div data-field-name="conversations" tabIndex={0} aria-invalid={!!errors.conversations} key={JSON.stringify([currentPage, search, labelFilter, review])} className="wz-scroll h-60 overflow-y-auto rounded-lg border divide-y">
      {!visible.length && <p className="p-6 text-center text-muted-foreground text-sm">Không có hội thoại phù hợp</p>}
      {visible.map(c => {
        const on = selected.has(c.id);
        return (
          <button key={c.id} aria-pressed={on} onClick={() => toggle(c)} className="flex w-full gap-2 items-center px-3 py-2 text-left aria-pressed:bg-emerald-50">
            <span className="flex shrink-0 items-center justify-center w-5 h-5 rounded border" style={{ background: on ? EMERALD : undefined }}>{on && <Check size={13} color="#fff" strokeWidth={3} />}</span>
            <ZaloAvatar url={c.avatarUrl} initials={c.initials} tone={c.tone} size={30} fontSize={12} />
            <span className="flex-1 min-w-0">
              <span className="block truncate text-sm font-semibold">{c.name}</span>
              <span className="block truncate text-xs text-muted-foreground">{[accountNames.get(c.accountId ?? ''), c.sub || c.phone].filter(Boolean).join(' · ')}</span>
              {review && <small className="block break-all text-muted-foreground">{c.id}</small>}
            </span>
            {review ? <span className="text-xs text-destructive">Bỏ chọn</span> : (c.labelIds || []).slice(0, 3).map(id => {
              const l = labels.find(l => l.accountId === c.accountId && l.labelId === id);
              return l && <span key={zaloLabelKey(l)} title={l.name} className="size-2 rounded-sm" style={{ background: labelColor(l.color) }} />;
            })}
          </button>
        );
      })}
    </div>
    {lastPage > 0 && <div className="flex items-center justify-between text-xs">
      <Button size="sm" variant="outline" disabled={!currentPage} onClick={() => setPage(currentPage - 1)}>Trang trước</Button>
      {currentPage + 1} / {lastPage + 1}
      <Button size="sm" variant="outline" disabled={currentPage === lastPage} onClick={() => setPage(currentPage + 1)}>Trang sau</Button>
    </div>}
    <div className="text-sm" aria-live="polite">
      Đã chọn <b>{selected.size}</b> hội thoại{outside > 0 && <strong className="text-amber-800"> · {outside} ngoài danh sách đang hiện</strong>}
      {!review && selected.size > 0 && <button className="ml-2 text-destructive" onClick={() => setSelected(new Map())}>Bỏ chọn tất cả</button>}
    </div>
    {stale.length > 0 && <p role="alert" className="text-sm text-destructive">Danh sách đã thay đổi. <button className="underline" onClick={() => {
      const next = new Map(selected);
      setChecked(false);
      stale.forEach(c => next.delete(c.id));
      setSelected(next);
    }}>Bỏ {stale.length} hội thoại không còn khả dụng</button></p>}
    {errors.conversations && <p role="alert" className="text-sm text-destructive">{errors.conversations}</p>}
    <textarea readOnly={review} name="message" aria-label="Nội dung" aria-invalid={!!errors.message} value={message} onChange={e => setMessage(e.target.value)} rows={3} placeholder={placeholder} className="w-full rounded-lg border px-3 py-2 text-sm resize-none" />
    {errors.message && <p role="alert" className="text-sm text-destructive">{errors.message}</p>}
    {review && !search.trim() && <label className="flex gap-2 text-sm"><input type="checkbox" checked={checked} disabled={!selected.size || !!stale.length} onChange={e => setChecked(e.target.checked)} /> Tôi đã kiểm tra nội dung và {selected.size} hội thoại nhận tin</label>}
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="outline" onClick={() => review ? changeStep(false) : onOpenChange(false)}>{review ? 'Sửa danh sách' : 'Hủy'}</Button>
      <Button onClick={proceed} disabled={sending || !!stale.length || (review && (!checked || !selected.size || !!search.trim()))} style={{ background: EMERALD }}>
        {review ? `Gửi tới ${selected.size}` : `Xem lại ${selected.size} hội thoại`}
      </Button>
    </div>
    {review && search.trim() && <button className="text-sm underline" onClick={() => setSearch('')}>Xóa tìm kiếm để kiểm tra toàn bộ trước khi gửi</button>}
  </>;
}
