import { MAX_ALBUM, MAX_MEDIA_BYTES, ZaloMediaSendError } from '@/hooks/chat-zalo/useZaloMedia';
import { actionErrorMessage } from '@/lib/actionFeedback';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Image as ImageIcon, Paperclip, Mic, Send, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { EMERALD } from './zaloTheme';
import TemplatePicker from './TemplatePicker';
import EmojiPicker from './composer/EmojiPicker';
import StickerPicker from './composer/StickerPicker';
import AttachmentTray, { type PendingFile } from './composer/AttachmentTray';
import VoiceRecorder from './composer/VoiceRecorder';
import ReplyBar from './composer/ReplyBar';
import SuggestDropdown, { type SuggestItem } from './composer/SuggestDropdown';
import type { ZaloTemplateItem } from '@/hooks/useZaloChat';
import type { StickerItem } from '@/hooks/chat-zalo/useZaloMedia';

interface Props {
  conversationId: string;
  draft: string;
  onDraft: (v: string) => void;
  onSend: () => void;
  /** đang gửi text (busy-lock chống double-Enter) */
  sending?: boolean;
  sendBlocked?: boolean;
  sendError?: string;
  onClearUnconfirmed?: () => void;
  templates: ZaloTemplateItem[];
  onPickTemplate: (body: string) => void;
  /** thanh trả lời (quote) */
  replyTo?: { name: string; text: string } | null;
  onCancelReply?: () => void;
  /** gửi media: ảnh (nhiều) / tệp (1) */
  onSendMedia?: (kind: 'image' | 'file', files: File[], caption: string) => Promise<unknown>;
  mediaSending?: boolean;
  /** gửi voice */
  onSendVoice?: (blob: Blob, durationMs: number, mime: string) => Promise<unknown>;
  voiceSending?: boolean;
  /** sticker */
  accountId?: string | null;
  onSendSticker?: (s: StickerItem) => void;
  /** tệp kéo-thả từ ChatThread */
  externalFiles?: File[] | null;
  onExternalConsumed?: () => void;
  /** best-effort "đang gõ" */
  onTyping?: () => void;
  /** mở dialog quản lý mẫu tin (chỉ truyền khi có quyền) */
  onManageTemplates?: () => void;
}

const iconBtn = {
  width: 32, height: 32, border: 'none', background: 'transparent', borderRadius: 7,
  color: 'hsl(210 10% 45%)', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
} as const;

interface MediaDraft {
  pending: PendingFile[];
  pendingKind: 'image' | 'file';
  caption: string;
  mediaError: string;
  mediaBlocked: boolean;
  sending: boolean;
}
const EMPTY_MEDIA_DRAFT: MediaDraft = { pending: [], pendingKind: 'image', caption: '', mediaError: '', mediaBlocked: false, sending: false };
type UpdateMediaDraft = (update: (previous: MediaDraft) => MediaDraft) => void;

/** Tệp và kết quả chưa xác nhận thuộc đúng hội thoại, kể cả khi một lần gửi hoàn tất ở nền. */
export default function Composer(props: Props) {
  const [drafts, setDrafts] = useState<Record<string, MediaDraft>>({});
  const urls = useRef(new Set<string>());
  useEffect(() => {
    const current = new Set(Object.values(drafts).flatMap(d => d.pending.flatMap(p => p.previewUrl ? [p.previewUrl] : [])));
    urls.current.forEach(url => { if (!current.has(url)) URL.revokeObjectURL(url); });
    urls.current = current;
  }, [drafts]);
  useEffect(() => () => { urls.current.forEach(url => URL.revokeObjectURL(url)); }, []);
  const id = props.conversationId;
  const update: UpdateMediaDraft = change => setDrafts(previous => ({ ...previous, [id]: change(previous[id] ?? EMPTY_MEDIA_DRAFT) }));
  return <ComposerSession key={id} {...props} mediaDraft={drafts[id] ?? EMPTY_MEDIA_DRAFT} updateMediaDraft={update} />;
}

/** Phiên ghi âm/ô soạn được ngắt khi đổi hội thoại; bản nháp tệp vẫn nằm trong kho theo hội thoại. */
function ComposerSession({
  draft, onDraft, onSend, sending, sendBlocked, sendError, onClearUnconfirmed, templates, onPickTemplate,
  replyTo, onCancelReply,
  onSendMedia, mediaSending: parentMediaSending, onSendVoice, voiceSending,
  accountId, onSendSticker,
  externalFiles, onExternalConsumed, onTyping, onManageTemplates,
  mediaDraft, updateMediaDraft,
}: Props & { mediaDraft: MediaDraft; updateMediaDraft: UpdateMediaDraft }) {
  const taRef = useRef<HTMLTextAreaElement>(null);
  const imgInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Busy-lock: khoá NGAY trong keydown, thả khi mutation xong — double-Enter
  // sinh 2 cli id khác nhau nên server không dedup được (bài học WEB2 §13.16).
  const sendLock = useRef(false);
  const { pending, pendingKind, caption, mediaError, mediaBlocked } = mediaDraft;
  const mediaSending = parentMediaSending || mediaDraft.sending;
  const setPending = (value: PendingFile[] | ((previous: PendingFile[]) => PendingFile[])) => updateMediaDraft(previous => ({ ...previous, pending: typeof value === 'function' ? value(previous.pending) : value }));
  const setCaption = (value: string) => updateMediaDraft(previous => ({ ...previous, caption: value }));
  const setMediaError = (value: string) => updateMediaDraft(previous => ({ ...previous, mediaError: value }));
  const setMediaBlocked = (value: boolean) => updateMediaDraft(previous => ({ ...previous, mediaBlocked: value }));
  const [recording, setRecording] = useState(false);
  const mediaLock = useRef(false);
  const [suggestIdx, setSuggestIdx] = useState(0);

  useEffect(() => { if (!sending) sendLock.current = false; }, [sending]);

  // textarea auto-grow (tối đa ~5 dòng)
  useEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, 110)}px`;
  }, [draft]);

  // Quick reply: draft bắt đầu bằng "/" → gợi ý mẫu tin
  const slashItems: SuggestItem[] = useMemo(() => {
    if (!draft.startsWith('/')) return [];
    const q = draft.slice(1).toLowerCase();
    return templates
      .filter((t) => !q || t.title.toLowerCase().includes(q) || t.body.toLowerCase().includes(q))
      .slice(0, 8)
      .map((t) => ({ key: t.id, label: t.title, sub: t.body.slice(0, 80) }));
  }, [draft, templates]);
  useEffect(() => { setSuggestIdx(0); }, [slashItems.length]);

  const addFiles = (files: File[], kind?: 'image' | 'file') => {
    if (!files.length || !onSendMedia || mediaBlocked) return;
    if (mediaSending || mediaLock.current) {
      toast.error('Đang gửi tệp. Hãy chọn thêm khi gửi xong.');
      return;
    }
    const allImages = files.every((f) => f.type.startsWith('image/'));
    const k = kind || (allImages ? 'image' : 'file');
    // Giữ nguyên cả bản soạn nếu lô mới không thể gửi đủ.
    if (k === 'image' && !allImages) {
      setMediaError('Hãy chọn ảnh hoặc dùng nút Đính kèm tệp để gửi loại tệp khác.');
      return;
    }
    if (k === 'file' && files.length > 1) {
      setMediaError('Chỉ gửi được một tệp hoặc một nhóm ảnh mỗi lần. Hãy chọn lại.');
      return;
    }
    if (pending.length && (pendingKind === 'file' || k === 'file')) {
      setMediaError('Chưa thêm tệp mới. Hãy gửi hoặc bỏ tệp đang chọn trước.');
      return;
    }
    if (pending.length + files.length > MAX_ALBUM) {
      setMediaError(`Tối đa ${MAX_ALBUM} ảnh mỗi lần gửi. Chưa thêm ${files.length} ảnh vừa chọn.`);
      return;
    }
    if (files.some(file => !file.size || file.size > MAX_MEDIA_BYTES)) {
      setMediaError('Chưa thêm tệp. Hãy chọn tệp có nội dung và không quá 25 MB mỗi tệp.');
      return;
    }
    const added = files.map(file => ({
      file, previewUrl: file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined,
    }));
    updateMediaDraft(previous => ({
      ...previous, pendingKind: k, pending: [...previous.pending, ...added], mediaError: '',
    }));
  };

  // tệp kéo-thả từ ChatThread
  useEffect(() => {
    if (externalFiles && externalFiles.length) {
      addFiles(externalFiles);
      onExternalConsumed?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalFiles]);

  const sendMedia = async () => {
    if (!pending.length || !onSendMedia || mediaSending || mediaBlocked || mediaLock.current) return;
    mediaLock.current = true;
    updateMediaDraft(previous => ({ ...previous, sending: true }));
    setMediaError('');
    try {
      await onSendMedia(pendingKind, pending.map((p) => p.file), caption);
      setPending([]);
      setCaption('');
    } catch (error) { setMediaError(error instanceof ZaloMediaSendError ? error.message : actionErrorMessage(error,'Chưa gửi được tệp Zalo')); if(error instanceof ZaloMediaSendError && error.outcomeUnknown) setMediaBlocked(true); }
    finally { mediaLock.current = false; updateMediaDraft(previous => ({ ...previous, sending: false })); }
  };

  const pickSuggest = (item: SuggestItem) => {
    const t = templates.find((x) => x.id === item.key);
    if (t) onDraft(t.body);
  };

  const trySend = () => {
    if (sendLock.current || sending || sendBlocked) return;
    if (!draft.trim()) return;
    sendLock.current = true;
    onSend();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (slashItems.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setSuggestIdx((i) => Math.min(i + 1, slashItems.length - 1)); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setSuggestIdx((i) => Math.max(i - 1, 0)); return; }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        const chosen = slashItems[suggestIdx];
        if (chosen) pickSuggest(chosen);
        return;
      }
      if (e.key === 'Escape') { onDraft(''); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      trySend();
    }
  };

  const insertAtCaret = (text: string) => {
    const ta = taRef.current;
    if (!ta) { onDraft(draft + text); return; }
    const s = ta.selectionStart ?? draft.length;
    const epos = ta.selectionEnd ?? draft.length;
    onDraft(draft.slice(0, s) + text + draft.slice(epos));
    requestAnimationFrame(() => { ta.focus(); ta.selectionStart = ta.selectionEnd = s + text.length; });
  };

  const onPaste = (e: React.ClipboardEvent) => {
    const files: File[] = [];
    for (const item of e.clipboardData.items) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length) {
      e.preventDefault();
      addFiles(files);
    }
  };

  return (
    <div style={{ flex: 'none', borderTop: '1px solid hsl(210 20% 90%)', background: '#fff', padding: '12px 16px 14px' }}>
      {replyTo && onCancelReply && <ReplyBar replyTo={replyTo} onCancel={onCancelReply} />}
      {sendError && <div role="alert" className="mb-2 rounded border border-destructive p-2 text-sm text-destructive"><p>{sendError}</p><button type="button" className="underline" onClick={onClearUnconfirmed}>Đã kiểm tra cuộc trò chuyện · bỏ bản soạn này</button></div>}
      {mediaError && <p role="alert" className="mb-2 break-words rounded border border-destructive p-2 text-sm text-destructive">{mediaError}</p>}
      {mediaBlocked && <button type="button" className="mb-2 text-sm underline" onClick={() => {setMediaBlocked(false);setMediaError('');setPending([]);setCaption('');setRecording(false);}}>Đã kiểm tra cuộc trò chuyện · bỏ bản soạn này</button>}
      <AttachmentTray
        items={pending}
        caption={caption}
        onCaption={setCaption}
        onRemove={(i) => updateMediaDraft(previous => ({
          ...previous, pending: previous.pending.filter((_, x) => x !== i),
          caption: previous.pending.length > 1 ? previous.caption : '', mediaError: '',
        }))}
        onSend={sendMedia}
        onCancel={() => { if(!mediaBlocked){setPending([]);setCaption('');setMediaError('');} }}
        uploading={!!mediaSending} blocked={mediaBlocked}
      />
      {recording && onSendVoice ? (
        <VoiceRecorder
          sending={voiceSending || mediaDraft.sending} blocked={mediaBlocked}
          onCancel={() => setRecording(false)}
          onDone={async (blob, dur, mime) => {
            if (mediaLock.current || mediaDraft.sending) return;
            mediaLock.current = true;
            updateMediaDraft(previous => ({ ...previous, sending: true }));
            try {
              await onSendVoice(blob, dur, mime);
              setRecording(false);
            } catch (error) { setMediaError(error instanceof ZaloMediaSendError ? error.message : actionErrorMessage(error,'Chưa gửi được bản ghi âm')); if(error instanceof ZaloMediaSendError && error.outcomeUnknown) setMediaBlocked(true); }
            finally { mediaLock.current = false; updateMediaDraft(previous => ({ ...previous, sending: false })); }
          }}
        />
      ) : (
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 10 }}>
          <div style={{ flex: 1, minWidth: 0, position: 'relative', border: '1.5px solid hsl(210 20% 88%)', borderRadius: 14, background: 'hsl(210 20% 98%)', padding: '7px 12px 9px' }}>
            {slashItems.length > 0 && (
              <SuggestDropdown title="Mẫu tin — Enter để chèn" items={slashItems} activeIndex={suggestIdx} onHover={setSuggestIdx} onPick={pickSuggest} />
            )}
            <textarea
              ref={taRef}
              value={draft}
              rows={1}
              onChange={(e) => { onDraft(e.target.value); onTyping?.(); }}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
              placeholder="Nhập tin nhắn… gõ / để chèn mẫu, Shift+Enter xuống dòng"
              style={{ width: '100%', border: 'none', background: 'transparent', fontFamily: 'inherit', fontSize: 13.5, color: 'hsl(160 30% 14%)', padding: '6px 0', outline: 'none', resize: 'none', lineHeight: 1.45 }}
            />
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 3, marginTop: 3 }}>
              <EmojiPicker onPick={insertAtCaret} />
              {onSendMedia && (
                <>
                  <button style={iconBtn} title="Gửi ảnh" disabled={mediaSending || mediaBlocked} onClick={() => imgInputRef.current?.click()}><ImageIcon size={18} /></button>
                  <button style={iconBtn} title="Đính kèm tệp" disabled={mediaSending || mediaBlocked} onClick={() => fileInputRef.current?.click()}><Paperclip size={18} /></button>
                </>
              )}
              {onSendVoice && (
                <button style={iconBtn} title="Ghi âm" disabled={mediaSending || mediaBlocked} onClick={() => setRecording(true)}><Mic size={18} /></button>
              )}
              {onSendSticker && <StickerPicker accountId={accountId} onPick={onSendSticker} />}
              <span style={{ width: 1, height: 18, background: 'hsl(210 20% 88%)', margin: '0 4px' }} />
              <TemplatePicker templates={templates} onPick={onPickTemplate} onManage={onManageTemplates} />
            </div>
          </div>
          <button
            onClick={trySend}
            disabled={sending || sendBlocked}
            title="Gửi"
            style={{ width: 46, height: 46, borderRadius: 13, border: 'none', background: EMERALD, color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: sending ? 'default' : 'pointer', opacity: sending ? 0.75 : 1, boxShadow: '0 6px 14px -5px hsl(152 69% 31% / .7)', flex: 'none' }}
          >
            {sending ? <Loader2 size={20} className="animate-spin" /> : <Send size={20} />}
          </button>
        </div>
      )}
      <input ref={imgInputRef} type="file" accept="image/*" multiple hidden onChange={(e) => { addFiles(Array.from(e.target.files || []), 'image'); e.target.value = ''; }} />
      <input ref={fileInputRef} type="file" hidden onChange={(e) => { addFiles(Array.from(e.target.files || []), 'file'); e.target.value = ''; }} />
    </div>
  );
}
