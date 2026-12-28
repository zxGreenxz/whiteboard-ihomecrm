// Một cuộc chat: đầu khung, dòng tin, ô soạn. Điện thoại là một màn riêng, máy tính là cột giữa.
import { useCallback, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { ChevronRight, FileText, Image, Link2 } from 'lucide-react';
import clsx from 'clsx';
import type { RegionQuery } from '@/components/errors/QueryRegion';
import type { StickerItem } from '@/hooks/chat-zalo/useZaloMedia';
import { useZaloCrmSummary } from '@/hooks/chat-zalo/useZaloCrmProfile';
import { usePhoneViewport } from '@/hooks/use-mobile';
import type { ZaloTemplateItem } from '@/hooks/useZaloChat';
import { formatISODateVN } from '@/lib/vnDate';
import type { ChatDrafts, ReplyTarget } from './chatDrafts';
import Composer, { type OutgoingText } from './Composer';
import { hasCustomerFile } from './conversationState';
import ConversationMenu, { type ConversationActions } from './ConversationMenu';
import { contractStay } from './contractStay';
import { ReadError, TalkSkeleton, Waiting } from './infoCards';
import { mentionNames, mentionPeople } from './mentions';
import type { MessageHandlers } from './messageJobs';
import MessageList from './MessageList';
import { messageSummary } from './messageText';
import { inSentence } from './roomTag';
import ThreadHeader from './ThreadHeader';
import ThreadSearchBar, { type Found } from './ThreadSearchBar';
import type { ZaloConversation, ZaloGroupMembers, ZaloMessage } from './types';
import Ic from './ui/Ic';
import type { MenuAt } from './ui/menuAt';
import { useChatPlates } from './ui/plates';

/** Gửi vào đúng cuộc chat ghi trong lời gọi, kể cả khi người dùng đã mở cuộc chat khác lúc lượt gửi còn đang chạy. */
export interface ChatSender {
  text: (conv: ZaloConversation, message: OutgoingText) => Promise<unknown>;
  files: (conv: ZaloConversation, kind: 'image' | 'file', files: File[], caption: string) => Promise<unknown>;
  voice: (conv: ZaloConversation, blob: Blob, durationMs: number, mime: string) => Promise<unknown>;
  sticker: (conv: ZaloConversation, sticker: StickerItem) => void;
  typing: (conv: ZaloConversation) => void;
}

interface Props {
  /** Cuộc chat đang mở, đã kèm tin nhắn. */
  conv: ZaloConversation;
  messagesQuery: RegionQuery;
  /** Nick đang nhắn, để không tự nhắc tên chính mình trong nhóm. */
  selfUid?: string | null;
  members?: ZaloGroupMembers;
  /** Số tin chưa đọc chốt lúc mở cuộc chat. */
  unreadAtOpen: number;
  drafts: ChatDrafts;
  templates?: ZaloTemplateItem[];
  onManageTemplates?: () => void;
  /** Bỏ trống khi chỉ được xem cuộc chat. */
  sender?: ChatSender;
  /** Việc với từng tin, trừ «Trả lời» là việc của khung này. */
  handlers?: Omit<MessageHandlers, 'onReply'>;
  actions: ConversationActions;
  /** Băng mất kết nối, đặt ngay dưới đầu khung. */
  warning?: ReactNode;
  /** Đang ở màn khác: điện thoại giấu cả màn này, máy tính khung hẹp giấu cột này. */
  covered: boolean;
  onBack: () => void;
  onProfile: () => void;
  profileOpen?: boolean;
  onHistory?: () => void;
  /** Nhóm tải thêm tin cũ từ Zalo; người thì xem lịch sử đã lưu. */
  older?: { busy: boolean; onLoad: () => void };
  searching: boolean;
  onSearching: (open: boolean) => void;
}

const NOTHING: Found = { term: '', id: null };
const QUOTE_LENGTH = 120;

export default function ChatThread({
  conv, messagesQuery, selfUid, members, unreadAtOpen, drafts, templates, onManageTemplates, sender, handlers, actions, warning, covered,
  onBack, onProfile, profileOpen, onHistory, older, searching, onSearching,
}: Props) {
  const phone = usePhoneViewport();
  const { name, tag } = useChatPlates().plate(conv);
  const linked = hasCustomerFile(conv);
  const { data: crm } = useZaloCrmSummary(conv);
  const [menuAt, setMenuAt] = useState<MenuAt | null>(null);
  const [found, setFound] = useState<Found & { chat?: string }>(NOTHING);
  const [jump, setJump] = useState({ chat: '', times: 0 });
  const { dropped, over, clear, handlers: dropHandlers } = useFileDrop(conv.id, !!sender);

  const names = useMemo(() => conv.isGroup ? mentionNames(members) : undefined, [conv.isGroup, members]);
  const people = useMemo(() => conv.isGroup ? mentionPeople(members, selfUid) : undefined, [conv.isGroup, members, selfUid]);
  const canSend = !!sender;
  const messageHandlers = useMemo<MessageHandlers | undefined>(() => canSend ? {
    ...handlers,
    onReply: messages => { const reply = replyTo(messages, conv.isGroup, name); if (reply) drafts.update(conv.id, { reply }); },
  } : undefined, [canSend, handlers, conv.isGroup, conv.id, name, drafts]);
  const closeSearch = useCallback(() => { onSearching(false); setFound(NOTHING); }, [onSearching]);
  const onFind = useCallback((next: Found) => setFound({ ...next, chat: conv.id }), [conv.id]);
  // Chữ tìm của cuộc chat trước không tô sang cuộc này.
  const hit = searching && found.chat === conv.id ? found : NOTHING;
  const search = searching && <ThreadSearchBar key={`tim-${conv.id}`} messages={conv.messages} onFind={onFind} onClose={closeSearch} />;

  const header = (
    <ThreadHeader
      conv={conv} phoneNumber={conv.phone || crm?.customer?.phone} onBack={onBack} onProfile={onProfile} profileOpen={profileOpen}
      onSearch={() => searching ? closeSearch() : onSearching(true)} onHistory={onHistory} onMenu={setMenuAt}
    />
  );
  const retry = () => { void messagesQuery.refetch(); };
  const top = older ? { label: 'Tải thêm tin cũ', busy: older.busy, onClick: older.onLoad } : onHistory && { label: 'Xem lịch sử đã lưu', onClick: onHistory };
  const talk = (
    <div className="than-chat">
      {messagesQuery.isError && <ReadError what="tin nhắn" error={messagesQuery.error} stale={!!messagesQuery.data} onRetry={retry} />}
      {messagesQuery.data ? (
        <MessageList key={conv.id} conv={conv} handlers={messageHandlers} unreadAtOpen={unreadAtOpen} term={hit.term} currentId={hit.id} names={names} top={top || undefined} jump={jump.chat === conv.id ? jump.times : 0} />
      ) : !messagesQuery.isError && <Waiting label="tin nhắn" onRetry={retry}><TalkSkeleton /></Waiting>}
      {over && <div className="tha-vao"><Ic icon={Image} size="lg" /><b>Thả vào đây để gửi cho {inSentence(name)}</b><span>Ảnh, video hoặc tệp</span></div>}
    </div>
  );

  // Vừa gửi thì đưa dòng tin về tin mới nhất, dù đang đọc tin cũ phía trên. Lượt gửi xong muộn không kéo cuộc chat khác đang mở.
  const sent = <T,>(result: T) => { setJump(({ times }) => ({ chat: conv.id, times: times + 1 })); return result; };
  const composer = sender && conv.accountId ? (
    <Composer
      key={`soan-${conv.id}`} conversationId={conv.id} accountId={conv.accountId} name={name} people={people} drafts={drafts} templates={templates} onManageTemplates={onManageTemplates}
      onSend={message => sent(sender.text(conv, message))} onSendFiles={(...batch) => sent(sender.files(conv, ...batch))}
      onSendVoice={(...clip) => sent(sender.voice(conv, ...clip))} onSendSticker={sticker => sent(sender.sticker(conv, sticker))}
      dropped={dropped} onDropped={clear} onTyping={() => sender.typing(conv)}
    />
  ) : (
    <p className="soan chi-xem">{sender ? 'Cuộc chat này không còn nick Zalo nào để nhắn. Bạn vẫn xem lại được tin cũ.'
      : 'Bạn chỉ được xem cuộc chat này. Muốn nhắn, nhờ chủ công ty mở quyền gửi tin Zalo cho bạn.'}</p>
  );
  const menu = menuAt && (
    <ConversationMenu conv={conv} open at={menuAt} onClose={() => setMenuAt(null)} actions={actions} onSearch={() => onSearching(true)} onHistory={onHistory} />
  );

  if (!phone) {
    return (
      <section className={clsx('cot-chat', !covered && 'mo')} aria-label={name} {...dropHandlers}>
        {header}{search}{warning}{talk}{composer}{menu}
      </section>
    );
  }
  const stay = crm?.contract && contractStay(crm.contract);
  const until = stay?.live ? stay.moveIn ?? formatISODateVN(crm?.contract?.end_date ?? '') : '';
  const { onLinkCrm } = actions;
  const strip = searching || warning ? null
    : until ? (
      <button type="button" className="dong dai-hs" onClick={onProfile}>
        <Ic icon={FileText} size="sm" /><span className="gi">{stay?.moveIn ? 'Nhận phòng' : 'Hợp đồng đến'} <b>{until}</b></span><b className="xem-hs">Hồ sơ</b><Ic icon={ChevronRight} size="xs" />
      </button>
    ) : !linked && !conv.isGroup && !conv.isSalePartner && !tag && onLinkCrm ? (
      <button type="button" className="canh vang lien" onClick={() => onLinkCrm(conv)}>
        <Ic icon={Link2} size="sm" /><span className="gi">Chưa có hồ sơ khách</span><b>Gắn hồ sơ</b><Ic icon={ChevronRight} size="xs" />
      </button>
    ) : null;
  return (
    <section className={clsx('man', covered && 'an')} aria-label={name}>
      <div className="dau-man nen-trang">{header}{search}{strip}{warning}</div>
      {talk}{composer}{menu}
    </section>
  );
}

/** Phần trích của tin được trả lời. Trả lời một chùm ảnh là trả lời ảnh đầu tiên của chùm. */
function replyTo(messages: ZaloMessage[], isGroup: boolean, peer: string): ReplyTarget | null {
  const [first] = messages;
  if (!first?.id) return null;
  const image = first.type === 'image' ? first.mediaUrl : first.type === 'video' ? first.videoThumb : null;
  return {
    messageId: first.id,
    quote: {
      name: first.dir === 'out' ? 'Bạn' : isGroup ? first.sender?.name ?? 'Người gửi' : peer,
      text: messageSummary(first, messages).slice(0, QUOTE_LENGTH),
      ...image && { image },
    },
  };
}

const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files');

/** Kéo thả tệp vào khung chat. Đi qua từng phần tử con trình duyệt đều báo vào rồi ra, nên phải đếm mới biết còn ở trong. */
function useFileDrop(conversationId: string, enabled: boolean) {
  const depth = useRef(0);
  const [over, setOver] = useState(false);
  const [drop, setDrop] = useState<{ conversationId: string; files: File[] } | null>(null);
  return {
    over: over && enabled,
    dropped: drop?.conversationId === conversationId ? drop.files : null,
    clear: () => setDrop(null),
    handlers: {
      onDragEnter: (event: DragEvent) => { if (hasFiles(event)) { depth.current += 1; setOver(true); } },
      onDragLeave: () => { depth.current = Math.max(0, depth.current - 1); if (!depth.current) setOver(false); },
      onDragOver: (event: DragEvent) => { if (hasFiles(event)) event.preventDefault(); },
      onDrop: (event: DragEvent) => {
        depth.current = 0;
        setOver(false);
        const files = Array.from(event.dataTransfer.files);
        // Kéo chữ vào ô soạn thì để trình duyệt tự lo.
        if (!files.length) return;
        // Không chặn thì trình duyệt mở tệp đè lên trang, kể cả khi chỉ được xem.
        event.preventDefault();
        if (enabled) setDrop({ conversationId, files });
      },
    },
  };
}
