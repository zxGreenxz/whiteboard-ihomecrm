import { useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useSavedHistory, type HistoryCursor } from '@/hooks/useZaloChat';
import MessageList from './MessageList';
import { withMessageSenders } from './messageSenders';
import type { ZaloAccount, ZaloConversation, ZaloGroupMembers } from './types';

const labels = {
  queued: 'Chờ đồng bộ', running: 'Đang đồng bộ lịch sử', confirm: 'Xác nhận trên điện thoại',
  retry: 'Bị gián đoạn, sẽ tự thử lại', paused: 'Tạm dừng đồng bộ',
  partial: 'Còn dữ liệu chưa nhập', done: 'Đã quét xong lịch sử',
};

export function HistoryStatus({ account }: { account: ZaloAccount }) {
  const h = account.history;
  if (!h) return null;
  const warning = ['paused', 'partial', 'confirm', 'retry'].includes(h.state);
  return <details className={warning ? 'mx-3 rounded-md bg-amber-50 p-2 text-xs text-amber-900' : 'mx-3 rounded-md bg-emerald-50 p-2 text-xs text-emerald-900'}>
    <summary className="cursor-pointer font-medium">{labels[h.state]}{h.total > 0 && ` · ${h.done}/${h.total}`}</summary>
    <div className="mt-1 space-y-1">
      <p>{h.messages.toLocaleString('vi-VN')} tin đã đối chiếu từ 01/01/2021.</p>
      <p>{h.blocked + h.unresolved} hội thoại gặp lỗi, {h.excluded} riêng tư, {h.skipped} tin bỏ qua.</p>
      <p>Cập nhật lúc {new Date(h.at).toLocaleString('vi-VN')}. Phạm vi phụ thuộc dữ liệu còn trên điện thoại.</p>
    </div>
  </details>;
}

export function SavedHistory({ conv, account, members, contacts, close }: {
  conv: ZaloConversation; account?: ZaloAccount; members?: ZaloGroupMembers;
  contacts: ZaloConversation[]; close: () => void;
}) {
  const [day, setDay] = useState('');
  const [stack, setStack] = useState<HistoryCursor[]>([]);
  const page = useSavedHistory(conv, day, stack.at(-1));
  const next = page.data?.next;
  const messages = withMessageSenders(page.data?.rows ?? [], conv, contacts, account, members);
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className="flex h-[85dvh] w-[96vw] max-w-2xl flex-col gap-3 overflow-hidden p-4">
      <DialogHeader className="min-w-0 pr-5 text-left">
        <DialogTitle className="truncate">Lịch sử đã lưu · {conv.name}</DialogTitle>
        <DialogDescription>Mỗi trang hiển thị tối đa 100 tin đến hết ngày đã chọn theo giờ Việt Nam.</DialogDescription>
      </DialogHeader>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label className="flex basis-full items-center gap-2 sm:basis-auto">Đến ngày
          <input type="date" className="rounded-md border bg-background p-1.5" value={day}
            onChange={e => { setDay(e.target.value); setStack([]); }} />
        </label>
        <button type="button" className="ml-auto rounded-md border px-3 py-2 disabled:opacity-40" disabled={!next}
          onClick={() => next && setStack([...stack, next])}>Cũ hơn</button>
        <button type="button" className="rounded-md border px-3 py-2 disabled:opacity-40" disabled={!stack.length}
          onClick={() => setStack(stack.slice(0, -1))}>Mới hơn</button>
      </div>
      {page.isError ? <button type="button" onClick={() => void page.refetch()}>Không tải được lịch sử. Thử lại</button>
        : page.isPending ? <p role="status">Đang tải lịch sử…</p>
        : !messages.length ? <p role="status">CRM chưa có tin trong khoảng này.</p>
        : <MessageList key={day + '/' + stack.length} conv={{ ...conv, messages }} />}
    </DialogContent>
  </Dialog>;
}
