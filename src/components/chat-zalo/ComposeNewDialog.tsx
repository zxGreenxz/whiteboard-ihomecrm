import { useEffect, useRef, useState } from 'react';
import { ChevronRight, TriangleAlert } from 'lucide-react';
import { focusFirstError } from '@/lib/formErrors';
import { isZaloActionUnconfirmed, zaloActionErrorMessage, ZaloActionUnknownError } from '@/lib/zaloActionFeedback';
import type { ZaloAccount, ZaloConversation } from './types';
import { Chip, PersonName } from './ui/bits';
import Ic from './ui/Ic';
import { ChatSheet } from './ui/Layer';
import { useChatPlates } from './ui/plates';
import ZaloAvatar from './ZaloAvatar';
import './hoSo.css';

interface Props {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  accounts: ZaloAccount[];
  conversations: ZaloConversation[];
  /** Số điền sẵn, khi bấm nhắn cho một danh thiếp trong cuộc chat. */
  initialPhone?: string;
  finding: boolean;
  error?: unknown;
  onReadPending?: () => void;
  /** Tìm người dùng số này trên Zalo bằng nick đã chọn rồi mở cuộc chat. */
  onStart: (accountId: string, phone: string) => void;
  /** Mở cuộc chat đã có sẵn. */
  onOpenExisting: (conversationId: string) => void;
}

const WRONG = 'Số cần đủ 10 số và bắt đầu bằng 0.';

const normPhone = (p: string) => {
  if (!/^\+?[\d\s().-]*$/.test(p)) return '';
  const d = p.replace(/\D/g, '');
  return d.startsWith('84') && d.length >= 10 ? '0' + d.slice(2) : d;
};

/** Gõ dở thì chưa báo sai. Chỉ báo khi chắc chắn không thành số đúng: có chữ, dư số, không mở đầu bằng 0 hay 84. */
const canBePhone = (p: string) => /^(0\d{0,9}|\+?8?|\+?84\d{0,9})$/.test(p.replace(/[\s().-]/g, ''));

/** Tách nhóm «0900 000 000» cho dễ dò. Có gì khác số thì để nguyên cho người gõ tự thấy. */
const grouped = (p: string) => /^0[\d ]*$/.test(p)
  ? p.replace(/ /g, '').replace(/^(\d{4})(\d{1,3})(\d*)$/, (_, a: string, b: string, c: string) => [a, b, c].filter(Boolean).join(' ')) : p;

/** Soạn tin mới: gõ số điện thoại, chọn nick để nhắn, mở cuộc chat có sẵn hoặc tìm trên Zalo. */
export default function ComposeNewDialog({
  open, onOpenChange, accounts, conversations, initialPhone, finding, error, onReadPending, onStart, onOpenExisting,
}: Props) {
  const { plate } = useChatPlates();
  const input = useRef<HTMLInputElement>(null);
  const [accountId, setAccountId] = useState('');
  const [phone, setPhone] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const connected = accounts.filter(account => account.status === 'connected');
  const sender = connected.find(account => account.id === accountId) ?? connected[0];
  const digits = normPhone(phone);
  const valid = /^0\d{9}$/.test(digits);
  const wrong = !valid && (submitted || !canBePhone(phone));
  // Nick đang chọn đã có cuộc chat với số này thì mở luôn, khỏi tìm trên Zalo.
  const existing = valid && sender ? conversations.find(c => !c.isGroup && c.accountId === sender.id && normPhone(c.phone) === digits) : undefined;
  const locked = finding || !sender || (!existing && isZaloActionUnconfirmed(error));

  // Mỗi lần mở là một ô trống. Lần trước còn đang tìm hoặc bị lỗi thì giữ số lại để đối chiếu.
  useEffect(() => { if (!open && !finding && error == null) { setPhone(''); setSubmitted(false); } }, [open, finding, error]);
  useEffect(() => { if (open && initialPhone) { setPhone(grouped(normPhone(initialPhone))); setSubmitted(false); } }, [open, initialPhone]);

  const submit = () => {
    setSubmitted(true);
    if (!valid) { void focusFirstError({ 'compose-phone': WRONG }); return; }
    if (locked || !sender) return;
    if (existing) onOpenExisting(existing.id); else onStart(sender.id, digits);
  };

  return (
    <ChatSheet open={open} onClose={() => onOpenChange(false)} title="Soạn tin mới" initialFocus={input}>
      {error != null && (
        <div role="alert" className="canh dai" style={{ marginBottom: 14 }}>
          <Ic icon={TriangleAlert} size="sm" />
          <span className="gi">
            {zaloActionErrorMessage(error, 'tìm hội thoại theo số điện thoại')}
            {error instanceof ZaloActionUnknownError && error.jobId && onReadPending && (
              <button type="button" className="link" style={{ display: 'flex', padding: 0 }} disabled={finding} onClick={onReadPending}>Đọc lại kết quả</button>
            )}
          </span>
        </div>
      )}
      {!sender ? <p className="phu" style={{ paddingBottom: 14 }}>Chưa có nick Zalo nào đang nối. Nối nick trước rồi quay lại đây.</p> : <>
        <label className="nhan" htmlFor="compose-phone">Số điện thoại</label>
        <input
          ref={input} id="compose-phone" name="compose-phone" className="truong so lon" type="tel" autoComplete="off" enterKeyHint="search" placeholder="0900 000 000"
          aria-invalid={wrong} aria-describedby={wrong ? 'compose-phone-error' : undefined} value={phone}
          // Chỉ tách nhóm khi đang gõ ở cuối; sửa giữa chừng mà đổi chữ thì con trỏ nhảy về cuối.
          onChange={({ target: { value, selectionStart } }) => setPhone(selectionStart === value.length ? grouped(value) : value)}
          onKeyDown={event => { if (event.key === 'Enter') submit(); }}
        />
        {wrong && <p id="compose-phone-error" role="alert" style={{ margin: '6px 0 0', fontSize: 14, color: 'var(--do)' }}>{WRONG}</p>}
        {connected.length > 1 && <>
          <div className="nhan" style={{ margin: '16px 0 2px' }}>Nhắn bằng nick</div>
          <div role="radiogroup" aria-label="Nhắn bằng nick" style={{ display: 'flex', flexWrap: 'wrap', columnGap: 8 }}>
            {connected.map(account => <Chip key={account.id} radio on={account.id === sender.id} onClick={() => setAccountId(account.id)}>{account.name}</Chip>)}
          </div>
        </>}
        {existing && (
          <button
            type="button" className="khoi" disabled={locked} onClick={() => onOpenExisting(existing.id)}
            style={{ display: 'flex', alignItems: 'center', gap: 12, width: '100%', marginTop: 14, padding: '12px 14px', borderColor: 'var(--xvien)', background: '#f3f9f5' }}
          >
            <ZaloAvatar url={existing.avatarUrl} initials={existing.initials} tone={existing.tone} size={48} fontSize={16} />
            <span style={{ flex: 1, minWidth: 0 }}>
              <PersonName {...plate(existing)} style={{ fontSize: 16, fontWeight: 700 }} />
              <span style={{ display: 'block', fontSize: 14, color: 'var(--vua)' }}>Đã có cuộc chat với số này</span>
            </span>
            <Ic icon={ChevronRight} size="sm" />
          </button>
        )}
        <button type="button" className="nut day" style={{ marginTop: 16 }} disabled={locked} aria-busy={finding} onClick={submit}>
          {finding ? 'Đang tìm trên Zalo' : existing ? 'Mở cuộc chat' : 'Tìm trên Zalo'}
        </button>
      </>}
    </ChatSheet>
  );
}
