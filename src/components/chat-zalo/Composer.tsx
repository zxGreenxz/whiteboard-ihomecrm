import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { ArrowUp, Camera, Image, Loader2, MessageSquareText, Mic, Paperclip, Smile, Sticker, TriangleAlert, type LucideIcon } from 'lucide-react';
import clsx from 'clsx';
import { toast } from 'sonner';
import { useBackLevel } from '@/hooks/chat-zalo/backLevels';
import { MAX_ALBUM, MAX_MEDIA_BYTES, useStickerSearch, ZaloMediaSendError, type StickerItem } from '@/hooks/chat-zalo/useZaloMedia';
import { usePhoneViewport } from '@/hooks/use-mobile';
import type { ZaloTemplateItem } from '@/hooks/useZaloChat';
import { actionErrorMessage } from '@/lib/actionFeedback';
import { isZaloSendRejected } from '@/lib/zaloActionFeedback';
import { useChatDraft, type ChatDraft, type ChatDrafts, type ReplyTarget } from './chatDrafts';
import AttachmentTray from './composer/AttachmentTray';
import EmojiPicker from './composer/EmojiPicker';
import MentionBar from './composer/MentionBar';
import ReplyBar from './composer/ReplyBar';
import StickerPicker from './composer/StickerPicker';
import VoiceRecorder from './composer/VoiceRecorder';
import { matchPeople, mentionTerm, readMentions, type Mention, type MentionPerson } from './mentions';
import { inSentence } from './roomTag';
import TemplatePicker from './TemplatePicker';
import { normalizeVn } from './threadItems';
import Ic from './ui/Ic';

export interface OutgoingText { body: string; mentions: Mention[]; reply: ReplyTarget | null }

interface Props {
  conversationId: string;
  /** Nick đang nhắn, để tìm sticker. */
  accountId: string;
  /** Tên trong chữ gợi ý của ô soạn. */
  name: string;
  /** Người nhắc tên được bằng dấu @; chỉ nhóm mới có. */
  people?: MentionPerson[];
  drafts: ChatDrafts;
  /** Bỏ trống khi chưa tải xong. */
  templates?: ZaloTemplateItem[];
  /** Mở phần sửa mẫu tin, chỉ có khi được phép. */
  onManageTemplates?: () => void;
  onSend: (message: OutgoingText) => Promise<unknown>;
  onSendFiles: (kind: 'image' | 'file', files: File[], caption: string) => Promise<unknown>;
  onSendVoice: (blob: Blob, durationMs: number, mime: string) => Promise<unknown>;
  onSendSticker: (sticker: StickerItem) => void;
  /** Tệp vừa kéo thả vào khung chat. */
  dropped: File[] | null;
  onDropped: () => void;
  onTyping?: () => void;
}

type Panel = 'templates' | 'emoji' | 'sticker';
const NOBODY: MentionPerson[] = [];
const MIN_HEIGHT = 44, MAX_HEIGHT = 112;

/** Ô soạn của một cuộc chat, kèm khay ảnh, khay trả lời, các bảng chọn và thanh ghi âm. Nơi gọi đặt `key` theo cuộc chat. */
export default function Composer({
  conversationId, accountId, name, people = NOBODY, drafts, templates, onManageTemplates, onSend, onSendFiles, onSendVoice, onSendSticker, dropped, onDropped, onTyping,
}: Props) {
  const phone = usePhoneViewport();
  const draft = useChatDraft(drafts, conversationId);
  const { text, reply, files, sending } = draft;
  const locked = !!draft.doubt;
  const update = useCallback((change: Parameters<ChatDrafts['update']>[1]) => drafts.update(conversationId, change), [drafts, conversationId]);
  const stickers = useStickerSearch();

  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [recording, setRecording] = useState(false);
  const [range, setRange] = useState({ start: text.length, end: text.length });

  // Chữ tự gõ thì con trỏ đã đúng chỗ. Chữ do nút chèn vào, hoặc được trả lại khi gửi hỏng, thì phải tự đặt lại con trỏ.
  const typed = useRef(text);
  const caretAfter = useRef<number | null>(null);
  const write = (value: string, caret = value.length) => { caretAfter.current = caret; update({ text: value }); };
  useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    field.style.height = 'auto';
    field.style.height = `${Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, field.scrollHeight + 2))}px`;
    if (typed.current === text) return;
    typed.current = text;
    const at = Math.min(caretAfter.current ?? text.length, text.length);
    caretAfter.current = null;
    setRange({ start: at, end: at });
    if (document.activeElement === field) field.setSelectionRange(at, at);
  }, [text, recording]);

  const replyId = reply?.messageId;
  const lastReply = useRef(replyId);
  useEffect(() => {
    if (lastReply.current === replyId) return;
    lastReply.current = replyId;
    if (replyId) input.current?.focus({ preventScroll: true });
  }, [replyId]);

  useEffect(() => {
    if (!panel) return;
    // Điện thoại chờ chạm xong mới đóng, để vuốt xem tin cũ không làm mất bảng đang chọn.
    const press = phone ? 'click' : 'pointerdown';
    const outside = (event: Event) => { if (event.target instanceof Node && !box.current?.contains(event.target)) setPanel(null); };
    document.addEventListener(press, outside);
    return () => document.removeEventListener(press, outside);
  }, [panel, phone]);
  // Câu báo nhỏ của web trên điện thoại đứng ngay trên ô soạn, dù ô soạn đang cao thấp thế nào.
  useEffect(() => {
    const node = box.current;
    if (!phone || !node || typeof ResizeObserver === 'undefined') return;
    const { style } = document.documentElement;
    const observer = new ResizeObserver(() => style.setProperty('--cz-soan', `${node.offsetHeight}px`));
    observer.observe(node);
    return () => { observer.disconnect(); style.removeProperty('--cz-soan'); };
  }, [phone]);
  // Nút quay lại của điện thoại đóng bảng chọn hoặc thanh ghi âm trước, chưa rời cuộc chat.
  useBackLevel(phone && (!!panel || (recording && !sending && !locked)), () => { setPanel(null); setRecording(false); });

  // Gõ «/» ở đầu là tìm mẫu tin, gõ «@» trong nhóm là nhắc tên.
  const slash = text.startsWith('/') ? normalizeVn(text.slice(1)).trim() : null;
  const shownTemplates = useMemo(() => slash ? templates?.filter(({ title, body }) => normalizeVn(`${title} ${body}`).includes(slash)) : templates, [templates, slash]);
  const [ignored, setIgnored] = useState('');
  const term = people.length && slash === null && ignored !== text ? mentionTerm(text.slice(0, range.end)) : null;
  const matches = useMemo(() => term === null ? NOBODY : matchPeople(people, term), [people, term]);
  const hint = slash !== null ? `/${slash}` : term === null ? '' : `@${term}`;
  const choices = slash !== null ? shownTemplates?.length ?? 0 : matches.length;
  const [moved, setMoved] = useState({ hint: '', index: 0 });
  // Mới gõ mỗi dấu @ thì chưa đứng ở ai, để phím Enter không vô tình nhắc cả nhóm.
  const current = moved.hint === hint ? moved.index : slash !== null || term ? 0 : -1;

  const pickTemplate = (body: string) => { write(body); setPanel(null); if (!phone) input.current?.focus(); };
  const mention = ({ name: person, uid }: MentionPerson) => {
    const start = range.end - (term ?? '').length;
    update(now => ({ picked: new Map(now.picked).set(person, uid) }));
    write(`${text.slice(0, start)}${person} ${text.slice(range.end)}`, start + person.length + 1);
    input.current?.focus({ preventScroll: true });
  };
  const insert = (emoji: string) => {
    const start = Math.min(range.start, text.length);
    write(text.slice(0, start) + emoji + text.slice(Math.min(range.end, text.length)), start + emoji.length);
  };

  const addFiles = (added: File[], as?: 'image' | 'file') => {
    const now = drafts.get(conversationId);
    if (!added.length || now.doubt) return;
    if (now.sending) { toast.error('Đang gửi tệp. Hãy chọn thêm khi gửi xong.'); return; }
    const photos = added.every(file => file.type.startsWith('image/'));
    const kind = as ?? (photos ? 'image' : 'file');
    // Lô mới không gửi được trọn thì không nhận gì, và giữ nguyên những gì đã chọn trước.
    const refusal = kind === 'image' && !photos ? 'Hãy chọn ảnh, hoặc bấm nút Tệp để gửi loại khác.'
      : kind === 'file' && added.length > 1 ? 'Chỉ gửi được một tệp hoặc một nhóm ảnh mỗi lần. Hãy chọn lại.'
      : now.files.length && (now.kind === 'file' || kind === 'file') ? 'Chưa thêm tệp mới. Hãy gửi hoặc bỏ tệp đang chọn trước.'
      : now.files.length + added.length > MAX_ALBUM ? `Tối đa ${MAX_ALBUM} ảnh mỗi lần gửi. Chưa thêm ${added.length} ảnh vừa chọn.`
      : added.some(file => !file.size || file.size > MAX_MEDIA_BYTES) ? 'Chưa thêm tệp. Hãy chọn tệp có nội dung và không quá 25 MB mỗi tệp.' : '';
    if (refusal) { update({ error: refusal }); return; }
    const pending = added.map(file => ({ file, previewUrl: kind === 'image' ? URL.createObjectURL(file) : undefined }));
    update({ kind, files: [...now.files, ...pending], error: '' });
  };
  useEffect(() => {
    if (!dropped?.length) return;
    addFiles(dropped);
    onDropped();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mỗi lượt thả chỉ nhận một lần
  }, [dropped]);
  const onPaste = (event: ClipboardEvent) => {
    const pasted = Array.from(event.clipboardData.files);
    if (!pasted.length) return;
    event.preventDefault();
    addFiles(pasted);
  };

  const mediaFailed = (error: unknown, fallback: string, left: (now: ChatDraft) => ChatDraft['doubt']) => {
    const known = error instanceof ZaloMediaSendError ? error : null;
    update(now => known?.outcomeUnknown ? { sending: false, doubt: left(now) } : { sending: false, error: known?.message ?? actionErrorMessage(error, fallback) });
  };

  // Chữ rời ô soạn ngay khi bấm gửi. Hỏng thì trả lại, đứng trước phần vừa gõ thêm trong lúc chờ.
  const sendText = async () => {
    const { text: raw, reply: quoted, picked } = drafts.get(conversationId);
    const body = raw.trim();
    if (!body) return;
    const lead = raw.length - raw.trimStart().length;
    update({ text: '', reply: null, picked: new Map(), error: '' });
    try {
      await onSend({ body, mentions: readMentions(body, people, picked), reply: quoted });
    } catch (error) {
      const together = (now: ChatDraft) => [raw.slice(lead), now.text].filter(part => part.trim()).join('\n');
      update(now => now.doubt ? { text: [now.text, body].filter(Boolean).join('\n') }
        : isZaloSendRejected(error) ? { text: together(now), reply: now.reply ?? quoted, picked, error: actionErrorMessage(error, 'Chưa gửi được tin nhắn') }
        : { text: body, reply: quoted, picked, doubt: { text: now.text, reply: now.reply, files: now.files } });
    }
  };
  const send = async () => {
    const now = drafts.get(conversationId);
    if (now.sending || now.doubt) return;
    setPanel(null);
    if (!now.files.length) { await sendText(); return; }
    // Zalo không trích được tin khác vào ảnh hay tệp: đang trả lời thì gửi tệp trước, chữ đi sau dưới dạng câu trả lời.
    const caption = now.reply ? '' : now.text.trim();
    update({ sending: true, error: '' });
    try {
      await onSendFiles(now.kind, now.files.map(({ file }) => file), caption);
    } catch (error) {
      mediaFailed(error, 'Chưa gửi được tệp', latest => ({ text: latest.reply ? latest.text : '', reply: latest.reply, files: [] }));
      return;
    }
    update({ sending: false, files: [], ...caption && { text: '' } });
    if (now.reply) await sendText();
  };
  const sendVoice = async (blob: Blob, durationMs: number, mime: string) => {
    if (drafts.get(conversationId).sending) return;
    update({ sending: true, error: '' });
    try {
      await onSendVoice(blob, durationMs, mime);
      update({ sending: false });
      setRecording(false);
    } catch (error) {
      mediaFailed(error, 'Chưa gửi được tin thoại', ({ text: words, reply: quoted, files: chosen }) => ({ text: words, reply: quoted, files: chosen }));
    }
  };
  const discard = () => { update(now => ({ ...now.doubt, doubt: null, error: '' })); setRecording(false); };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Bộ gõ tiếng Việt của máy đang ghép chữ: phím này là của bộ gõ.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const enter = event.key === 'Enter' && !event.shiftKey && !phone;
    if (choices && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      setMoved({ hint, index: (current + (event.key === 'ArrowDown' ? 1 : current < 0 ? 0 : -1) + choices) % choices });
    } else if (hint && current >= 0 && current < choices && (enter || (event.key === 'Tab' && !event.shiftKey))) {
      event.preventDefault();
      const template = slash === null ? undefined : shownTemplates?.[current], person = matches[current];
      if (template) pickTemplate(template.body);
      else if (person) mention(person);
    } else if (enter) {
      event.preventDefault();
      void send();
    }
  };
  const onEscape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    if (slash !== null) write('');
    else if (matches.length) setIgnored(text);
    else if (panel) { setPanel(null); input.current?.focus(); }
    else if (reply && !locked) update({ reply: null });
  };

  const shownPanel = slash !== null ? 'templates' : panel;
  const open = (next: Panel) => { setPanel(shownPanel === next ? null : next); if (phone) input.current?.blur(); };
  const tool = (icon: LucideIcon, label: string, act: () => void, { which, media }: { which?: Panel; media?: boolean } = {}) => (
    <button
      key={label} type="button" title={phone ? undefined : label} className={clsx(which && shownPanel === which && 'chon')} aria-pressed={which ? shownPanel === which : undefined}
      disabled={locked || (media && sending)} onMouseDown={event => event.preventDefault()} onClick={act}
    ><Ic icon={icon} />{label}</button>
  );
  const tools = [
    tool(MessageSquareText, 'Mẫu tin', () => open('templates'), { which: 'templates' }),
    tool(Smile, 'Emoji', () => open('emoji'), { which: 'emoji' }),
    tool(Sticker, 'Sticker', () => open('sticker'), { which: 'sticker' }),
    tool(Image, 'Ảnh', () => photoInput.current?.click(), { media: true }),
    phone && tool(Camera, 'Chụp', () => cameraInput.current?.click(), { media: true }),
    tool(Paperclip, 'Tệp', () => fileInput.current?.click(), { media: true }),
    tool(Mic, 'Ghi âm', () => { setPanel(null); setRecording(true); }, { media: true }),
  ];
  const choicePanel = shownPanel === 'templates' ? (
    <TemplatePicker templates={shownTemplates} filtered={!!slash} current={slash === null ? undefined : current} onPick={pickTemplate} onManage={onManageTemplates} />
  ) : shownPanel === 'emoji' ? <EmojiPicker onPick={insert} />
    : shownPanel === 'sticker' ? <StickerPicker accountId={accountId} search={stickers} onPick={sticker => { setPanel(null); onSendSticker(sticker); }} />
    : null;

  const ready = !sending && !locked && (files.length > 0 || !!text.trim());
  const field = (
    <textarea
      ref={input} className="cuon" rows={1} value={text} readOnly={sending || locked} aria-label="Nội dung tin nhắn"
      placeholder={files.length ? 'Viết thêm vài chữ' : people.length ? 'Nhắn cả nhóm, gõ @ để nhắc tên' : `Nhắn ${inSentence(name)}${phone ? '' : ', gõ / để chèn mẫu tin'}`}
      onChange={event => {
        const { value, selectionStart, selectionEnd } = event.target;
        typed.current = value;
        setRange({ start: selectionStart, end: selectionEnd });
        update({ text: value });
        setPanel(now => now === 'emoji' ? now : null);
        onTyping?.();
      }}
      onSelect={event => setRange({ start: event.currentTarget.selectionStart, end: event.currentTarget.selectionEnd })}
      onFocus={() => { if (phone) setPanel(null); }} onKeyDown={onKeyDown} onPaste={onPaste}
    />
  );
  // Bấm Gửi không làm ô soạn mất con trỏ, nên bàn phím điện thoại không đóng rồi mở lại.
  const sendButton = (
    <button type="button" className={phone ? 'tron' : 'nut'} aria-label="Gửi" disabled={!ready} onMouseDown={event => event.preventDefault()} onClick={() => void send()}>
      {!phone && 'Gửi'}<Ic icon={sending ? Loader2 : ArrowUp} bold={phone} size={phone ? 'md' : 'sm'} className={sending ? 'xoay' : undefined} />
    </button>
  );

  return (
    <div ref={box} className="soan" onKeyDown={onEscape}>
      {locked && (
        <div className="canh vang dai" role="alert">
          <Ic icon={TriangleAlert} />
          <span className="gi"><b>Chưa rõ tin này đã gửi chưa.</b> Mở Zalo xem lại, đừng gửi lần nữa kẻo khách nhận trùng.<br />
            <button type="button" className="link" onClick={discard}>Đã xem, bỏ bản nháp</button></span>
        </div>
      )}
      {draft.error && <p className="canh dai" role="alert">{draft.error}</p>}
      {reply && <ReplyBar reply={reply.quote} onCancel={() => update({ reply: null })} />}
      <AttachmentTray items={files} frozen={sending || locked} onAdd={() => photoInput.current?.click()} onRemove={index => update(now => ({ files: now.files.filter((_, at) => at !== index), error: '' }))} />
      {recording ? <VoiceRecorder sending={sending} locked={locked} onSend={(...clip) => void sendVoice(...clip)} onClose={() => setRecording(false)} /> : (
        <>
          {matches.length > 0 && <MentionBar people={matches} current={current} onPick={mention} />}
          {phone ? (
            <>
              <div className="o-nhap">{field}{sendButton}</div>
              <div className="congcu" role="group" aria-label="Gửi thêm">{tools}</div>
              {choicePanel}
            </>
          ) : (
            <>
              <div className="cc-bao">{choicePanel}<div className="cc" role="group" aria-label="Gửi thêm">{tools}</div></div>
              <div className="o-nhap">{field}{sendButton}</div>
              <p className="phu">Enter để gửi, Shift + Enter để xuống dòng</p>
            </>
          )}
        </>
      )}
      <input ref={photoInput} type="file" accept="image/*" multiple hidden onChange={event => { addFiles(Array.from(event.target.files ?? []), 'image'); event.target.value = ''; }} />
      <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={event => { addFiles(Array.from(event.target.files ?? []), 'image'); event.target.value = ''; }} />
      <input ref={fileInput} type="file" hidden onChange={event => { addFiles(Array.from(event.target.files ?? []), 'file'); event.target.value = ''; }} />
    </div>
  );
}
