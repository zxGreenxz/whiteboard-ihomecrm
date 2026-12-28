// Gửi cho người khác: chọn nơi nhận cho ảnh, tệp hoặc chữ của một tin. Ảnh và tệp đi kèm mã yêu cầu nên mất trả lời thì hỏi
// lại đúng lượt đó được; chữ không có mã, máy chủ sẽ gửi thêm lần nữa, nên mỗi lượt chỉ gửi một lần.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Check, FileText, Image as ImageIcon, Loader2, Mic, Play, Reply, TriangleAlert, type LucideIcon } from 'lucide-react';
import { useMediaThuLai } from '@/hooks/chat-zalo/useMediaThuLai';
import { useSignedMediaUrl } from '@/hooks/chat-zalo/useSignedMediaUrl';
import type { ForwardMediaResult } from '@/lib/zaloForwardMedia';
import { contactMatches, conversationHasLabel } from './conversationState';
import { forwardMediaCaption, forwardMediaIssue, forwardMediaName, forwardMediaTitle, forwardSource } from './forwardMediaState';
import LabelFilter from './LabelFilter';
import RecipientList, { Pager } from './RecipientList';
import { pageOf, sentTo, type SentTo } from './recipients';
import SendResult, { SentRow } from './SendResult';
import type { ZaloConversation, ZaloLabel, ZaloMessage } from './types';
import Ic from './ui/Ic';
import { ChatSheet } from './ui/Layer';
import { SearchBox } from './ui/bits';
import { useChatPlates } from './ui/plates';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  messages: ZaloMessage[];
  conversations: ZaloConversation[];
  labels: ZaloLabel[];
  accountNames?: Record<string, string>;
  sending: boolean;
  onSend: (ids: string[], requestId: string) => Promise<ForwardMediaResult>;
  /** Chữ của tin cần gửi; khi đó `messages` để trống. */
  text?: string;
  /** Gửi chữ, trả số nơi đã xếp hàng, y như «Gửi hàng loạt». */
  onSendText?: (ids: string[], body: string) => Promise<number>;
  /** Tên người trong cuộc chat gốc; tin trong nhóm thì là tên người gửi. */
  from?: string;
  /** Mở một cuộc chat từ màn kết quả. Bỏ trống thì không có nút «Mở chat». */
  onOpenChat?: (id: string) => void;
}

interface Submission { requestId: string; recipients: SentTo[]; messages: ZaloMessage[] }
interface Session {
  selected: string[];
  submission?: Submission;
  phase: 'idle' | 'sending' | 'unknown' | 'confirmed';
  /** Ảnh, tệp: máy chủ trả lời riêng từng nơi. */
  result?: ForwardMediaResult;
  /** Chữ: chỉ biết xếp được mấy nơi, null khi không nhận được trả lời. */
  queued?: number | null;
}
const EMPTY_SESSION: Session = { selected: [], phase: 'idle' };
const MAX_RECIPIENTS = 100;

/** Keep mounted: an unknown request survives closing the dialog and switching source media. */
export default function ForwardMediaDialog({
  open, onOpenChange, messages, conversations, labels, accountNames, sending, onSend, text, onSendText, from, onOpenChat,
}: Props) {
  const { plate } = useChatPlates();
  const [sessions, setSessions] = useState<Record<string, Session>>({});
  const sessionsRef = useRef(sessions);
  const [search, setSearch] = useState('');
  const [labelFilter, setLabelFilter] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const body = messages.length ? '' : text?.trim() ?? '';
  const sourceKey = JSON.stringify(body ? { text: body } : messages.map(message => message.id ?? `${message.type}:${message.mediaUrl ?? ''}`));
  const shownKey = useRef(sourceKey);
  useEffect(() => { shownKey.current = sourceKey; }, [sourceKey]);
  useEffect(() => { if (open) { setSearch(''); setLabelFilter(null); setPage(0); } }, [open, sourceKey]);

  const session = sessions[sourceKey] ?? EMPTY_SESSION;
  const { submission, phase } = session;
  const shownMessages = submission?.messages ?? messages;
  const issue = body ? null : forwardMediaIssue(shownMessages);
  const busy = sending || phase === 'sending';
  const count = session.selected.length;
  const atCap = count >= MAX_RECIPIENTS;
  const close = () => onOpenChange(false);
  const openChat = onOpenChat && ((id: string) => { close(); onOpenChat(id); });
  const names = useMemo(() => {
    const result: Record<string, string> = {};
    for (const label of labels) if (label.accountName) result[label.accountId] = label.accountName;
    return { ...result, ...accountNames };
  }, [labels, accountNames]);
  const chosen = useMemo(() => new Set(session.selected), [session.selected]);
  const filtered = useMemo(() => {
    const matches = contactMatches(search);
    return conversations.filter(conversation => {
      if (!conversationHasLabel(conversation, labelFilter)) return false;
      if (!search.trim()) return true;
      const { name, tag } = plate(conversation);
      return matches(conversation, [names[conversation.accountId ?? ''], name, tag?.text].join(' '));
    });
  }, [conversations, search, labelFilter, names, plate]);
  const { last, current, visible } = useMemo(() => pageOf(filtered, page), [filtered, page]);
  const allOn = filtered.length > 0 && filtered.every(conversation => chosen.has(conversation.id));

  // Update the captured source, never whichever dialog happens to be open when a request resolves.
  const update = useCallback((key: string, change: (previous: Session) => Session) => {
    const next = { ...sessionsRef.current, [key]: change(sessionsRef.current[key] ?? EMPTY_SESSION) };
    sessionsRef.current = next;
    setSessions(next);
  }, []);
  const toggle = useCallback(({ id }: ZaloConversation) => update(sourceKey, previous => {
    if (previous.submission || sending) return previous;
    const selected = previous.selected.includes(id) ? previous.selected.filter(value => value !== id) : [...previous.selected, id].slice(0, MAX_RECIPIENTS);
    return { ...previous, selected };
  }), [update, sourceKey, sending]);
  const selectFiltered = () => update(sourceKey, previous => previous.submission || sending ? previous : {
    ...previous, selected: [...new Set([...previous.selected, ...filtered.map(conversation => conversation.id)])].slice(0, MAX_RECIPIENTS),
  });
  const startOver = () => update(sourceKey, () => EMPTY_SESSION);

  const freeze = (selected: string[]): Submission => ({
    requestId: crypto.randomUUID(),
    recipients: selected.map(id => {
      const conversation = conversations.find(value => value.id === id);
      return conversation ? sentTo(conversation, plate(conversation), names[conversation.accountId ?? ''])
        : { id, name: 'Cuộc chat đã chọn', tag: null, initials: '?', tone: 'slate' };
    }),
    messages: messages.map(message => ({ ...message })),
  });
  const submitMedia = async () => {
    const now = sessionsRef.current[sourceKey] ?? EMPTY_SESSION;
    if (sending || now.phase === 'sending' || now.phase === 'confirmed') return;
    if (!now.submission && (forwardMediaIssue(messages) || !now.selected.length)) return;
    const request = now.submission ?? freeze(now.selected);
    update(sourceKey, previous => ({ ...previous, submission: request, phase: 'sending' }));
    try {
      const result = await onSend(request.recipients.map(recipient => recipient.id), request.requestId);
      update(sourceKey, previous => ({ ...previous, phase: 'confirmed', result }));
    } catch {
      // The same idempotent request also reconciles a response lost in transport.
      update(sourceKey, previous => ({ ...previous, phase: 'unknown' }));
    }
  };
  const submitText = async () => {
    const now = sessionsRef.current[sourceKey] ?? EMPTY_SESSION;
    if (!onSendText || sending || now.submission || !now.selected.length) return;
    const request = freeze(now.selected);
    update(sourceKey, previous => ({ ...previous, submission: request, phase: 'sending' }));
    let queued: number | null;
    try {
      queued = await onSendText(request.recipients.map(recipient => recipient.id), body);
    } catch {
      queued = null; // không nhận được trả lời là chưa rõ, không phải chưa gửi
    }
    if (queued !== request.recipients.length) {
      update(sourceKey, previous => ({ ...previous, phase: 'unknown', queued }));
      return;
    }
    update(sourceKey, () => EMPTY_SESSION);
    if (shownKey.current === sourceKey) close();
  };
  const startAnother = () => {
    if (busy || sessionsRef.current[sourceKey]?.phase !== 'confirmed') return;
    startOver();
    setSearch('');
    setLabelFilter(null);
  };

  if (body && submission && phase === 'unknown') {
    return (
      <SendResult
        open={open} batch={{ code: submission.requestId, body, recipients: submission.recipients, queued: session.queued ?? null }} onClose={close}
        onDone={() => { startOver(); close(); }} onRestart={startOver} restart="Chọn lại nơi nhận" onOpenChat={openChat}
      />
    );
  }

  const spinner = <><Ic icon={Loader2} size="sm" className="xoay" />Đang xếp hàng</>;
  return (
    <ChatSheet
      open={open} onClose={close} title={!submission ? 'Gửi cho ai?' : phase === 'sending' ? 'Đang gửi' : 'Kết quả gửi'}
      top={<>
        <Preview messages={shownMessages} text={body} from={from} />
        {issue && <p id="forward-media-unavailable" role="alert" className="gui-loi" style={{ margin: '0 0 12px' }}>{issue}</p>}
        {!submission && <SearchBox value={search} onChange={value => { setSearch(value); setPage(0); }} label="Tìm nơi nhận" placeholder="Tên, số phòng, toà" />}
      </>}
      footer={phase === 'confirmed' ? (
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="nut v2" style={{ flex: 1 }} onClick={startAnother} disabled={busy}>Gửi cho nơi khác</button>
          <button type="button" className="nut" style={{ flex: 1 }} onClick={close}>Xong</button>
        </div>
      ) : (
        <button
          type="button" className="nut day" onClick={() => void (body ? submitText() : submitMedia())}
          aria-describedby={issue && !submission ? 'forward-media-unavailable' : undefined}
          disabled={busy || (!submission && (!!issue || !count || (!!body && !onSendText)))}
        >
          {busy ? spinner : phase === 'unknown' ? 'Kiểm tra lại' : count ? `Gửi tới ${count} nơi` : 'Chọn nơi nhận'}
        </button>
      )}
    >
      {submission ? <Outcome session={session} submission={submission} onOpenChat={openChat} /> : (
        <>
          <div className="gui-dau">
            <LabelFilter labels={labels} selectedLabel={labelFilter} onSelect={key => { setLabelFilter(key); setSearch(''); setPage(0); }} />
            <span className="phu" role="status">{atCap ? `Đã đủ ${MAX_RECIPIENTS} nơi cho một lần gửi.` : ''}</span>
            {count > 0 && <button type="button" className="link" disabled={busy} onClick={() => update(sourceKey, previous => ({ ...previous, selected: [] }))}>Bỏ chọn</button>}
            {filtered.length > 0 && !allOn && !atCap && (
              <button type="button" className="link" disabled={busy} onClick={selectFiltered}>{filtered.length > MAX_RECIPIENTS ? `Chọn ${MAX_RECIPIENTS} nơi đầu` : `Chọn cả ${filtered.length}`}</button>
            )}
          </div>
          <div role="group" aria-label="Nơi nhận">
            <RecipientList
              rows={visible} chosen={chosen} labels={labels} onToggle={toggle} avatar={40} disabled={busy}
              full={atCap ? `Mỗi lần gửi nhiều nhất ${MAX_RECIPIENTS} nơi` : undefined}
            />
          </div>
          {!filtered.length && <p className="phu gui-trong">Không thấy nơi nào khớp.</p>}
          <Pager page={current} last={last} onPage={setPage} />
        </>
      )}
    </ChatSheet>
  );
}

const KIND_ICON: Partial<Record<NonNullable<ZaloMessage['type']>, LucideIcon>> = { image: ImageIcon, video: Play, voice: Mic, file: FileText };

/** Thứ sắp gửi: đủ mọi ảnh trong album, chú thích đi kèm, và tin của ai. */
function Preview({ messages, text, from }: { messages: ZaloMessage[]; text: string; from?: string }) {
  const caption = forwardMediaCaption(messages);
  const source = forwardSource(messages, from);
  return (
    <section aria-label="Nội dung sẽ gửi" className="khay-tep gui-xem">
      {messages.length
        ? <span className="gui-anh cuon">{messages.map((message, index) => <Thumb key={`${message.id}:${index}`} message={message} />)}</span>
        : <span className="stt gui-hinh"><Ic icon={Reply} /></span>}
      <span className="gi">
        {text ? <b className="gui-chu cuon">{text}</b> : <b className="cat">{forwardMediaTitle(messages)}</b>}
        {caption && <small className="gui-chu cuon">{caption}</small>}
        {source && <small>{source}</small>}
      </span>
    </section>
  );
}

function Thumb({ message }: { message: ZaloMessage }) {
  const url = useSignedMediaUrl(message.type === 'image' ? message.localUrl || message.mediaUrl : message.type === 'video' ? message.videoThumb : undefined);
  const { src, loi, onError } = useMediaThuLai(url);
  const name = forwardMediaName(message);
  if (src && !loi) return <img className="gui-hinh" referrerPolicy="no-referrer" loading="lazy" src={src} alt={name} onError={onError} />;
  return <span className="stt gui-hinh" role="img" aria-label={name}><Ic icon={KIND_ICON[message.type ?? 'sys'] ?? Reply} /></span>;
}

/** Kết quả gửi ảnh, tệp: máy chủ nói rõ từng nơi, trừ khi mất trả lời giữa chừng. */
function Outcome({ session, submission, onOpenChat }: { session: Session; submission: Submission; onOpenChat?: (id: string) => void }) {
  const { phase, result } = session;
  const total = submission.recipients.length;
  const queued = result?.recipients.filter(recipient => recipient.status === 'queued').length ?? 0;
  const statusOf = ({ id, nick }: SentTo): ReactNode => {
    const via = nick ? ` qua ${nick}` : '';
    const reply = result?.recipients.find(value => value.conversation_id === id);
    if (reply?.status === 'rejected') return <span style={{ color: 'var(--do)' }}>Chưa gửi được{via}: {reply.error}</span>;
    return `${reply ? 'Đã xếp hàng' : phase === 'sending' ? 'Đang xếp hàng' : 'Chưa rõ'}${via && `,${via}`}`;
  };
  return (
    <section aria-label="Kết quả từng nơi">
      {phase === 'unknown' && (
        <div role="alert" className="canh vang dai">
          <Ic icon={TriangleAlert} size="sm" />
          <span className="gi"><b style={{ display: 'block' }}>Chưa rõ đã gửi được chưa</b>Bấm «Kiểm tra lại» để hỏi lại đúng lượt gửi này. Nơi nào đã nhận rồi sẽ không nhận thêm lần nữa.</span>
        </div>
      )}
      {phase === 'confirmed' && (
        <div role="status" className={queued === total ? 'khay-tep' : 'canh vang dai'} style={queued === total ? { margin: 0, padding: '10px 14px' } : undefined}>
          <Ic icon={queued === total ? Check : TriangleAlert} size="sm" />
          <span className="gi">
            <b style={{ display: 'block' }}>{queued === total ? `Đã xếp ${total} nơi vào hàng chờ gửi` : `Xếp được ${queued} trong ${total} nơi`}</b>
            <small style={{ display: 'block', fontSize: 13 }}>{queued ? 'Xếp hàng rồi nhưng chưa chắc đã tới Zalo. Mở cuộc chat để xem tin đi chưa.' : 'Lý do ghi ở từng nơi bên dưới.'}</small>
          </span>
        </div>
      )}
      <ul aria-live="polite" style={{ marginTop: phase === 'sending' ? 0 : 8 }}>
        {submission.recipients.map(to => <SentRow key={to.id} to={to} onOpenChat={phase === 'sending' ? undefined : onOpenChat}>{statusOf(to)}</SentRow>)}
      </ul>
      <p className="phu" style={{ margin: '8px 0 4px', fontSize: 12.5, overflowWrap: 'anywhere' }}>Mã lượt gửi: {submission.requestId}</p>
    </section>
  );
}
