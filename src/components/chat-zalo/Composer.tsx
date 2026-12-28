import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { ArrowUp, Camera, Image, Loader2, MessageSquareText, Mic, Paperclip, Smile, Sticker, TriangleAlert, type LucideIcon } from 'lucide-react';
import clsx from 'clsx';
import { toast } from 'sonner';
import { useBackLevel } from '@/hooks/chat-zalo/backLevels';
import { MAX_ALBUM, MAX_MEDIA_BYTES, useStickerSearch, ZaloMediaSendError, type StickerItem } from '@/hooks/chat-zalo/useZaloMedia';
import { usePhoneViewport } from '@/hooks/use-mobile';
import type { ZaloTemplateItem } from '@/hooks/useZaloChat';
import { actionErrorMessage } from '@/lib/actionFeedback';
import { friendlyError } from '@/lib/friendlyError';
import { isZaloSendRejected } from '@/lib/zaloActionFeedback';
import { giveBack, inDoubt, useChatDraft, withoutSent, type ChatDraft, type ChatDrafts, type Outgoing, type ReplyTarget } from './chatDrafts';
import AttachmentTray from './composer/AttachmentTray';
import EmojiPicker from './composer/EmojiPicker';
import MentionBar from './composer/MentionBar';
import ReplyBar from './composer/ReplyBar';
import StickerPicker from './composer/StickerPicker';
import VoiceRecorder from './composer/VoiceRecorder';
import { matchPeople, mentionTerm, pickAgain, pickPerson, readMentions, type Mention, type MentionPerson } from './mentions';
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
/** Đếm số tin chữ đã bấm gửi, để tin bị từ chối về đúng thứ tự. */
let turns = 0;
/** Vài chữ đầu của tin, để câu báo lỗi nói rõ đang nói tin nào. */
const brief = (body: string) => { const letters = [...body]; return letters.length > 40 ? `${letters.slice(0, 40).join('').trimEnd()}…` : body; };
/** Tin mà ảnh, sticker, tin thoại sắp gửi đang trả lời. Ô soạn có chữ thì chữ mới là câu trả lời, phần kia chỉ đi kèm. */
const answeredBy = ({ text, reply }: ChatDraft) => text.trim() ? null : reply;

/** Ô soạn của một cuộc chat, kèm khay ảnh, khay trả lời, các bảng chọn và thanh ghi âm. Nơi gọi đặt `key` theo cuộc chat. */
export default function Composer({
  conversationId, accountId, name, people = NOBODY, drafts, templates, onManageTemplates, onSend, onSendFiles, onSendVoice, onSendSticker, dropped, onDropped, onTyping,
}: Props) {
  const phone = usePhoneViewport();
  const draft = useChatDraft(drafts, conversationId);
  const { sending, doubt } = draft;
  const { text, reply, files } = doubt ?? draft;
  const locked = !!doubt;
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
  /** Chữ đang hiện mà không gợi ý nhắc tên: vừa bấm Esc, hoặc không phải chữ vừa gõ. Nhờ vậy Enter gửi luôn, không chọn nhầm người. */
  const [ignored, setIgnored] = useState(text);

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
    setIgnored(text);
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
  useBackLevel(phone && !locked && (!!panel || (recording && !sending)), () => { setPanel(null); setRecording(false); });

  // Gõ «/» ở đầu là tìm mẫu tin, gõ «@» trong nhóm là nhắc tên. Ô soạn chỉ đọc thì không gợi ý gì.
  const frozen = sending || locked;
  const slash = !frozen && text.startsWith('/') ? normalizeVn(text.slice(1)).trim() : null;
  const shownTemplates = useMemo(() => slash ? templates?.filter(({ title, body }) => normalizeVn(`${title} ${body}`).includes(slash)) : templates, [templates, slash]);
  const term = people.length && !frozen && slash === null && ignored !== text ? mentionTerm(text.slice(0, range.end)) : null;
  const matches = useMemo(() => term === null ? NOBODY : matchPeople(people, term), [people, term]);
  const hint = slash !== null ? `/${slash}` : term === null ? '' : `@${term}`;
  const choices = slash !== null ? shownTemplates?.length ?? 0 : matches.length;
  const [moved, setMoved] = useState({ hint: '', index: 0 });
  // Mới gõ mỗi dấu @ thì chưa đứng ở ai, để phím Enter không vô tình nhắc cả nhóm.
  const current = moved.hint === hint ? moved.index : slash !== null || term ? 0 : -1;

  const pickTemplate = (body: string) => { write(body); setPanel(null); if (!phone) input.current?.focus(); };
  const mention = (person: MentionPerson) => {
    const start = range.end - (term ?? '').length;
    update(now => ({ picked: pickPerson(now.picked, person, text.slice(0, start - 1), people) }));
    write(`${text.slice(0, start)}${person.name} ${text.slice(range.end)}`, start + person.name.length + 1);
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

  // Tệp và tin thoại ở lại ô soạn tới khi gửi xong. Bị từ chối thì còn nguyên để gửi lại; không rõ kết quả thì để riêng phần đó ra.
  const sendMedia = async (run: () => Promise<unknown>, sent: Partial<Outgoing>, fallback: string) => {
    const { text: typed, reply: chosen } = drafts.get(conversationId);
    // Chữ bấm gửi cùng ảnh thì vẫn trả lời tin đã chọn lúc bấm Gửi. Không có chữ, hoặc gửi tin thoại lúc chữ còn viết dở, thì để
    // nguyên tin vừa chọn thêm.
    const answer = typed.trim() && !sent.voice ? { reply: chosen } : {};
    update({ sending: true, error: '' });
    try {
      await run();
    } catch (error) {
      const known = error instanceof ZaloMediaSendError ? error : null;
      update(now => known?.outcomeUnknown ? { ...withoutSent(now, sent), ...!sent.text && answer, sending: false, doubt: inDoubt(now.doubt, sent) }
        : { ...answer, sending: false, error: known?.message ?? actionErrorMessage(error, fallback) });
      return false;
    }
    update(now => ({ ...withoutSent(now, sent), sending: false }));
    return true;
  };

  // Chữ rời ô soạn ngay khi bấm gửi. Bị từ chối thì trả lại, đứng trước phần có thêm trong lúc chờ, kèm những người đã nhắc và
  // tin nó trả lời. Đang viết dở câu khác để trả lời tin khác thì giữ tin của câu đang viết.
  const sendText = async (body: string, mentions: Mention[], quoted: ReplyTarget | null) => {
    const turn = ++turns;
    update(now => withoutSent(now, { text: body, reply: quoted }));
    try {
      await onSend({ body, mentions, reply: quoted });
    } catch (error) {
      update(now => {
        if (!isZaloSendRejected(error)) return { doubt: inDoubt(now.doubt, { text: body, reply: quoted }) };
        const { above, ...back } = giveBack(now, { turn, text: body });
        return {
          ...back, picked: pickAgain(now.picked, body, mentions, above, people), reply: now.text.trim() ? now.reply ?? quoted : quoted,
          error: `Chưa gửi được «${brief(body)}». ${friendlyError(error).description}`,
        };
      });
    }
  };
  const send = async () => {
    const now = drafts.get(conversationId);
    if (now.sending || now.doubt) return;
    setPanel(null);
    const body = now.text.trim();
    if (!body && !now.files.length) return;
    // Từ đây cả ô soạn là một tin mới: chữ bị từ chối sau đó đứng trên nó, không chen vào giữa.
    update({ text: body, error: '', refused: [] });
    const mentions = readMentions(body, people, now.picked);
    if (now.files.length) {
      // Chú thích của ảnh, tệp không trích được tin khác, cũng không nhắc được tên ai: khi đó chữ đi sau tệp, thành một tin riêng.
      const sent = { text: now.reply || mentions.length ? '' : body, files: now.files, reply: answeredBy(now) };
      const done = await sendMedia(() => onSendFiles(now.kind, sent.files.map(({ file }) => file), sent.text), sent, 'Chưa gửi được tệp');
      if (!done || sent.text) return;
    }
    // Chữ đi sau tệp vẫn trả lời tin đã chọn lúc bấm Gửi. Tin chọn thêm trong lúc chờ tệp là để dành cho tin sau.
    if (body) await sendText(body, mentions, now.reply);
  };
  const sendVoice = async (blob: Blob, durationMs: number, mime: string) => {
    const now = drafts.get(conversationId);
    if (now.sending) return;
    if (await sendMedia(() => onSendVoice(blob, durationMs, mime), { voice: true, reply: answeredBy(now) }, 'Chưa gửi được tin thoại')) setRecording(false);
  };
  const sendSticker = (sticker: StickerItem) => {
    setPanel(null);
    update(now => withoutSent(now, { reply: answeredBy(now) }));
    onSendSticker(sticker);
  };
  // Câu báo lỗi ở lại: phần chưa gửi được vừa hiện ra lại.
  const discard = () => { update({ doubt: null }); if (doubt?.voice) setRecording(false); };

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
    else if (reply && !frozen) update({ reply: null });
  };

  const shownPanel = locked ? null : slash !== null ? 'templates' : panel;
  const open = (next: Panel) => { setPanel(shownPanel === next ? null : next); if (phone) input.current?.blur(); };
  const tool = (icon: LucideIcon, label: string, act: () => void, which?: Panel) => (
    <button
      key={label} type="button" title={phone ? undefined : label} className={clsx(which && shownPanel === which && 'chon')} aria-pressed={which ? shownPanel === which : undefined}
      disabled={locked || (sending && which !== 'sticker')} onMouseDown={event => event.preventDefault()} onClick={act}
    ><Ic icon={icon} />{label}</button>
  );
  const tools = [
    tool(MessageSquareText, 'Mẫu tin', () => open('templates'), 'templates'),
    tool(Smile, 'Emoji', () => open('emoji'), 'emoji'),
    tool(Sticker, 'Sticker', () => open('sticker'), 'sticker'),
    tool(Image, 'Ảnh', () => photoInput.current?.click()),
    phone && tool(Camera, 'Chụp', () => cameraInput.current?.click()),
    tool(Paperclip, 'Tệp', () => fileInput.current?.click()),
    tool(Mic, 'Ghi âm', () => { setPanel(null); setRecording(true); }),
  ];
  const choicePanel = shownPanel === 'templates' ? (
    <TemplatePicker templates={shownTemplates} filtered={!!slash} current={slash === null ? undefined : current} onPick={pickTemplate} onManage={onManageTemplates} />
  ) : shownPanel === 'emoji' ? <EmojiPicker onPick={insert} />
    : shownPanel === 'sticker' ? <StickerPicker accountId={accountId} search={stickers} onPick={sendSticker} />
    : null;

  const ready = !frozen && (files.length > 0 || !!text.trim());
  const field = (
    <textarea
      ref={input} className="cuon" rows={1} value={text} readOnly={frozen} aria-label="Nội dung tin nhắn"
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
      {reply && <ReplyBar reply={reply.quote} onCancel={frozen ? undefined : () => update({ reply: null })} />}
      <AttachmentTray items={files} frozen={frozen} onAdd={() => photoInput.current?.click()} onRemove={index => update(now => ({ files: now.files.filter((_, at) => at !== index), error: '' }))} />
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
