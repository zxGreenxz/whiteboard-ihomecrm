import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { ChevronsDown, History } from 'lucide-react';
import { usePhoneViewport } from '@/hooks/use-mobile';
import { MessageMenu } from './MessageActions';
import { messageJobs, type MessageHandlers } from './messageJobs';
import MessageRow from './MessageRow';
import { buildThreadItems, messagesOf, type MessageItem, type ThreadItem } from './threadItems';
import type { ZaloConversation, ZaloMessage } from './types';
import Ic from './ui/Ic';
import type { MenuAt } from './ui/menuAt';
import { useChatPlates } from './ui/plates';
import { useLongPress } from './ui/useLongPress';
import ZaloLightbox from './ZaloLightbox';

/** Mỗi lượt vẽ thêm bấy nhiêu dòng. Vẽ ngay cả nghìn tin thì điện thoại yếu khựng lại khi mở cuộc chat. */
const BATCH = 120;
const FAR_FROM_END = 160;
const NEAR_TOP = 800;
const NOTHING: MessageHandlers = {};

interface Props {
  conv: ZaloConversation;
  /** Bỏ trống khi chỉ xem: menu của tin khi đó chỉ còn chép chữ và lưu về máy. */
  handlers?: MessageHandlers;
  /** Số tin chưa đọc chốt lúc mở cuộc chat, để vẽ vạch «N tin chưa đọc». */
  unreadAtOpen?: number;
  /** Chữ đang tìm và tin đang đứng. */
  term?: string;
  currentId?: string | null;
  /** Tên có thể được nhắc trong nhóm. */
  names?: readonly string[];
  /** Nút trên cùng: xem lịch sử đã lưu, hoặc tải thêm tin cũ của nhóm. */
  top?: { label: string; busy?: boolean; onClick: () => void };
  /** Đổi số này là nhảy xuống tin mới nhất, dùng khi vừa gửi. */
  jump?: number;
}

const keyOf = (message: ZaloMessage) => message.id ?? message.cliId ?? '';
const isMessage = (item: ThreadItem): item is MessageItem => item.kind === 'msg' || item.kind === 'album';
const rowOf = (box: HTMLElement | null, key: string) =>
  [...(box?.querySelectorAll<HTMLElement>('[data-tin]') ?? [])].find(row => row.dataset.tin === key);

/** Dòng tin của một cuộc chat. Nơi gọi đặt `key` theo cuộc chat để mở cuộc khác là đứng lại từ tin mới nhất. */
function MessageList({ conv, handlers = NOTHING, unreadAtOpen = 0, term, currentId, names, top, jump }: Props) {
  const phone = usePhoneViewport();
  const { name } = useChatPlates().plate(conv);
  const scroller = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [count, setCount] = useState(BATCH);
  const [away, setAway] = useState(false);
  const [menu, setMenu] = useState<{ key: string; at: MenuAt } | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);

  const items = useMemo(() => buildThreadItems(conv.messages, unreadAtOpen), [conv.messages, unreadAtOpen]);
  // Tin đang tìm nằm ngoài phần đã vẽ thì vẽ thêm tới đó, dư ra một ít để thấy các tin trước nó.
  const place = currentId ? items.findIndex(item => isMessage(item) && messagesOf(item).some(message => message.id === currentId)) : -1;
  const needed = place < 0 ? 0 : items.length - place + 20;
  if (needed > count) setCount(needed);
  const currentKey = items[place]?.key;
  const shown = useMemo(() => items.length > count ? items.slice(-count) : items, [items, count]);

  // Khung cuộn xếp ngược (đáy là 0, kéo lên là số âm) nên mở ra là đứng ở tin mới nhất và tin cũ thêm vào phía trên không
  // làm xê dịch. Đang đọc phía trên mà có tin mới thì phải tự bù phần vừa dài thêm ở đáy, nếu không chỗ đang đọc bị đẩy đi.
  const tail = useRef<{ key: string; gap: number } | null>(null);
  useLayoutEffect(() => {
    const view = scroller.current, box = inner.current, last = shown[shown.length - 1];
    if (!view || !box) return;
    const gapUnder = (key: string) => {
      const row = rowOf(box, key);
      return row ? box.getBoundingClientRect().bottom - row.getBoundingClientRect().bottom : null;
    };
    const before = tail.current;
    if (before && view.scrollTop < -FAR_FROM_END) {
      const gap = gapUnder(before.key);
      if (gap !== null) view.scrollTop -= gap - before.gap;
    }
    const gap = last ? gapUnder(last.key) : null;
    tail.current = last && gap !== null ? { key: last.key, gap } : null;
  }, [shown]);

  useEffect(() => { if (currentKey) rowOf(inner.current, currentKey)?.scrollIntoView?.({ block: 'center' }); }, [currentKey]);
  const toEnd = () => { if (scroller.current) scroller.current.scrollTop = 0; };
  useLayoutEffect(() => { if (jump) toEnd(); }, [jump]);

  const onScroll = () => {
    const view = scroller.current;
    if (!view) return;
    const up = -view.scrollTop;
    setAway(up > FAR_FROM_END);
    if (items.length > count && view.scrollHeight - view.clientHeight - up < NEAR_TOP) setCount(now => now + BATCH);
  };

  const openMenu = useCallback((item: MessageItem, at: MenuAt) => {
    if (messageJobs(messagesOf(item), handlers)) setMenu({ key: item.key, at });
  }, [handlers]);
  const hold = useLongPress((at, pressed) => {
    const key = pressed.closest<HTMLElement>('.tin')?.dataset.tin;
    const item = shown.find(one => one.key === key);
    if (item && isMessage(item)) openMenu(item, at);
  }, (event: MouseEvent) => {
    const pressed = event.target as Element;
    // Máy tính: bôi đen chữ hoặc bấm phải vào link thì để menu của trình duyệt, có chép chữ và mở link ở trang mới.
    return !pressed.closest('.tin') || (!phone && (!!pressed.closest('a, video') || window.getSelection()?.isCollapsed === false));
  });
  const opened = menu ? shown.find(item => item.key === menu.key) : undefined;
  const chosen = opened && isMessage(opened) ? messagesOf(opened) : undefined;
  const jobs = chosen && messageJobs(chosen, handlers);

  const photos = useMemo(() => conv.messages.filter(message => message.type === 'image' && (message.mediaUrl || message.localUrl)), [conv.messages]);
  const openPhoto = useCallback((message: ZaloMessage) => setPhoto(keyOf(message)), []);
  const at = photo === null ? -1 : photos.findIndex(message => keyOf(message) === photo);

  return (
    <div className="khung-tin">
      <div ref={scroller} className="dong-tin cuon" role="log" aria-label={`Tin nhắn với ${name}`} tabIndex={0} onScroll={onScroll} {...hold}>
        <div ref={inner}>
          {top && shown.length === items.length && (
            <button type="button" className="cu" onClick={top.onClick} disabled={top.busy}><Ic icon={History} size="sm" />{top.label}</button>
          )}
          {!items.length && <p className="chua-co">Chưa có tin nhắn nào</p>}
          {shown.map(item => {
            if (item.kind === 'day') return <div key={item.key} className="ngay">{item.label}</div>;
            if (item.kind === 'unread') return <div key={item.key} className="moc"><i />{unreadAtOpen} tin chưa đọc<i /></div>;
            return (
              <MessageRow
                key={item.key} item={item} isGroup={conv.isGroup} phone={phone} handlers={handlers} peerPhone={conv.isGroup ? undefined : conv.phone || undefined}
                peerInitials={conv.isGroup ? undefined : conv.initials}
                names={conv.isGroup ? names : undefined} term={term} current={item.key === currentKey} onMenu={openMenu} onOpenPhoto={openPhoto}
              />
            );
          })}
        </div>
      </div>
      {away && <button type="button" className="xuong-cuoi" aria-label="Xuống tin mới nhất" onClick={toEnd}><Ic icon={ChevronsDown} /></button>}
      {menu && chosen?.[0] && jobs && (
        <MessageMenu
          messages={chosen} jobs={jobs} at={menu.at} onClose={() => setMenu(null)}
          who={[chosen[0].dir === 'out' ? 'Bạn' : conv.isGroup ? chosen[0].sender?.name ?? 'Người gửi' : name, chosen[0].time].filter(Boolean).join(', ')}
        />
      )}
      {at >= 0 && (
        <ZaloLightbox photos={photos} index={at} name={name} handlers={handlers} onIndex={next => setPhoto(keyOf(photos[next]!))} onClose={() => setPhoto(null)} />
      )}
    </div>
  );
}

export default memo(MessageList);
