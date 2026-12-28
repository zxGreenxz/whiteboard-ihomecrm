import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown, ChevronLeft, Ellipsis, Eye, Plus, Trash2, Unplug, UserRound } from 'lucide-react';
import clsx from 'clsx';
import { ReadError, Waiting } from './infoCards';
import SyncGroupsButton from './SyncGroupsButton';
import type { AccountStatus, ZaloAccount } from './types';
import { Tick } from './ui/bits';
import Ic from './ui/Ic';
import { ChatSheet, ConfirmSheet, MenuRow } from './ui/Layer';
import ZaloAvatar from './ZaloAvatar';
import './hoSo.css';

interface Props {
  open: boolean;
  onClose: () => void;
  accounts: ZaloAccount[];
  /** Những nick đang chọn để xem, nhiều cùng lúc. */
  selectedIds: string[];
  onToggle: (id: string) => void;
  /** Chỉ xem riêng một nick. */
  onOnly: (id: string) => void;
  onAll: () => void;
  onConnectNew: () => void;
  onReconnect: (id: string) => void;
  /** Trả false khi chưa đọc lại được trạng thái. Không có quyền thì bỏ trống. */
  onDisconnect?: (id: string) => Promise<boolean>;
  showAssignment?: boolean;
  /** Được đồng bộ nhóm và nhãn. */
  canSync?: boolean;
  /** Chương trình giữ phiên Zalo đang dừng: nick cá nhân ghi «đang nối» thật ra không nhận được tin. */
  workerOffline?: boolean;
  /** Danh sách nick chưa đọc xong hoặc đọc lỗi, để bảng không ghi nhầm là chưa có nick nào. */
  loading?: boolean;
  error?: unknown;
  onRetry?: () => void;
}

/** Không có màu riêng thì chữ xám. */
type Look = { text: string; tone?: 'xanh' | 'cam' | 'do' };
const STATUS: Record<AccountStatus, Look> = {
  connected: { text: 'Đang kết nối', tone: 'xanh' },
  connecting: { text: 'Đang đăng nhập', tone: 'cam' },
  waiting_scan: { text: 'Đang chờ quét QR', tone: 'cam' },
  error: { text: 'Cần quét QR lại', tone: 'cam' },
  disconnected: { text: 'Đã ngắt' },
};
const LOST: Look = { text: 'Mất kết nối', tone: 'do' };
const UNSURE = 'Chưa xác nhận được kết quả gỡ nick. Tải lại trang để kiểm tra.';

/** Bảng «Nick Zalo»: chọn nick để xem, và việc của từng nick. Mỗi lần mở là một bảng mới. */
export default function AccountSwitcher({ open, ...props }: Props) {
  return open ? <NickSheet {...props} /> : null;
}

function NickSheet({
  onClose, accounts, selectedIds, onToggle, onOnly, onAll, onConnectNew, onReconnect, onDisconnect, showAssignment, canSync,
  workerOffline = false, loading, error, onRetry,
}: Omit<Props, 'open'>) {
  const [oneId, setOneId] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [showDropped, setShowDropped] = useState(false);
  const one = accounts.find(account => account.id === oneId);
  const active = accounts.filter(account => account.status !== 'disconnected');
  const dropped = accounts.filter(account => account.status === 'disconnected');

  // Chỉ nick cá nhân đi qua chương trình giữ phiên; tài khoản OA không phụ thuộc nó.
  const lookOf = (account: ZaloAccount) => workerOffline && account.kind === 'personal' && account.status === 'connected' ? LOST : STATUS[account.status];
  /** Hai nick trùng tên thì thêm sáu ký tự cuối của mã để không bấm nhầm. */
  const codeOf = (account: ZaloAccount) => accounts.some(other => other.id !== account.id && other.name === account.name) ? account.id.slice(-6) : '';
  const nameOf = (account: ZaloAccount) => [account.name, codeOf(account)].filter(Boolean).join(' ');
  const back = () => { setAsking(false); setOneId(null); };
  const reconnect = (id: string) => { onClose(); onReconnect(id); };
  const remove = async (account: ZaloAccount) => {
    if (!onDisconnect || busy) return;
    setBusy(true);
    let done = false;
    try { done = await onDisconnect(account.id); }
    catch { /* Mất phản hồi cũng là chưa rõ kết quả, báo như dưới. */ }
    setNotice(done ? `Đã gỡ nick ${nameOf(account)}. Tin cũ vẫn còn.` : UNSURE);
    setBusy(false);
    back();
  };

  const row = (account: ZaloAccount) => {
    const code = codeOf(account);
    return (
      <div key={account.id} style={{ display: 'flex', alignItems: 'center', gap: 4, borderTop: '1px solid var(--ke2)' }}>
        <button type="button" className="chon-dong" style={{ border: 0, minWidth: 0 }} role="checkbox" aria-checked={selectedIds.includes(account.id)} onClick={() => onToggle(account.id)}>
          <Tick on={selectedIds.includes(account.id)} /><NickAvatar account={account} size={40} />
          <span className="gi">
            <span className="ten-the"><span className="cat">{account.name}</span>{code && <span className="phu" style={{ flex: 'none', fontSize: 12.5, fontWeight: 500 }}>{code}</span>}</span>
            <NickStatus {...lookOf(account)} />
          </span>
        </button>
        {account.status !== 'connected' && <button type="button" className="nut gon" aria-label={`Quét QR để nối lại ${nameOf(account)}`} onClick={() => reconnect(account.id)}>Quét QR</button>}
        <button type="button" className="nb" aria-label={`Việc với nick ${nameOf(account)}`} onClick={() => { setNotice(''); setOneId(account.id); }}><Ic icon={Ellipsis} /></button>
      </div>
    );
  };

  if (one) {
    return (
      <ChatSheet
        open onClose={onClose} title={nameOf(one)} width={420} locked={busy}
        heading={<>
          <button type="button" className="nb" style={{ marginLeft: -12 }} aria-label="Về danh sách nick" onClick={back}><Ic icon={ChevronLeft} /></button>
          <b className="t gi cat" style={{ marginLeft: -8 }}>{nameOf(one)}</b>
        </>}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 13, padding: '2px 0 14px' }}><NickAvatar account={one} size={48} /><NickStatus {...lookOf(one)} /></div>
        {one.history && <OldMessages history={one.history} />}
        {canSync && <SyncGroupsButton account={one} row />}
        {showAssignment && <Link to="/my-day/ai?tab=settings" className="viec" onClick={onClose}><Ic icon={UserRound} /><span className="gi">Giao cho quản lý</span></Link>}
        <MenuRow icon={Eye} label="Chỉ xem nick này" onSelect={() => { onClose(); onOnly(one.id); }} />
        {one.status !== 'connected' && <MenuRow icon={Unplug} label="Quét QR để nối lại" onSelect={() => reconnect(one.id)} />}
        {onDisconnect && one.status !== 'disconnected' && <MenuRow icon={Trash2} label="Gỡ nick này" danger onSelect={() => setAsking(true)} />}
        <ConfirmSheet
          open={asking} title={`Gỡ nick ${nameOf(one)}?`} body="Cả công ty sẽ không nhắn bằng nick này nữa. Tin cũ vẫn còn, lúc nào cũng nối lại được."
          note="Người quản lý đã giao cho nick này vẫn giữ nguyên." confirm={busy ? 'Đang gỡ' : 'Gỡ nick'} busy={busy}
          onConfirm={() => void remove(one)} onClose={() => setAsking(false)}
        />
      </ChatSheet>
    );
  }

  return (
    <ChatSheet open onClose={onClose} title="Nick Zalo">
      {notice && <div role="status" className="canh vang" style={{ marginBottom: 10, padding: '10px 14px' }}><span className="gi">{notice}</span></div>}
      {accounts.length ? <p className="phu" style={{ margin: '0 0 8px' }}>Bỏ chọn nick nào thì tin của nick đó tạm ẩn khỏi danh sách.</p>
        : error && onRetry ? <ReadError what="danh sách nick" error={error} onRetry={onRetry} style={{ marginBottom: 14 }} />
        : loading && onRetry ? <Waiting label="danh sách nick" onRetry={onRetry}><NickSkeleton /></Waiting>
        : <p className="phu" style={{ margin: '0 0 14px' }}>Chưa nối nick nào. Thêm nick Zalo để nhắn tin ngay trong CRM.</p>}
      {active.map(row)}
      {(dropped.length > 0 || active.some(account => !selectedIds.includes(account.id))) && (
        <div style={{ display: 'flex', alignItems: 'center', borderTop: '1px solid var(--ke2)' }}>
          {dropped.length > 0 && (
            <button type="button" className="link" style={{ justifyContent: 'flex-start', fontWeight: 600, color: 'var(--vua)' }} aria-expanded={showDropped} onClick={() => setShowDropped(!showDropped)}>
              {showDropped ? `Ẩn ${dropped.length} nick đã ngắt` : `${dropped.length} nick đã ngắt`}
            </button>
          )}
          {active.some(account => !selectedIds.includes(account.id)) && <button type="button" className="link" style={{ marginLeft: 'auto' }} onClick={onAll}>Xem cả {active.length} nick</button>}
        </div>
      )}
      {showDropped && dropped.map(row)}
      <button type="button" className="nut v2 day" style={{ marginTop: 6 }} onClick={() => { onClose(); onConnectNew(); }}><Ic icon={Plus} size="sm" />Thêm nick Zalo</button>
    </ChatSheet>
  );
}

const NickAvatar = ({ account, size }: { account: ZaloAccount; size: number }) => (
  <ZaloAvatar url={account.avatarUrl} initials={(account.name || 'Z').slice(0, 2)} tone="emerald" size={size} fontSize={Math.round(size * .34)} />
);

const NickStatus = ({ text, tone }: Look) => <span className={clsx('tt', tone)} style={tone ? undefined : { color: 'var(--nhat)' }}>{text}</span>;

const NickSkeleton = () => <>{[52, 40, 60].map(width => (
  <div key={width} className="chon-dong"><span className="xam tron-xam" /><span className="gi"><span className="xam" style={{ width: `${width}%` }} /><span className="xam" style={{ width: '34%', marginTop: 8 }} /></span></div>
))}</>;

type History = NonNullable<ZaloAccount['history']>;
const OLD_MESSAGES: Record<History['state'], string> = {
  queued: 'Chờ kéo tin cũ về', running: 'Đang kéo tin cũ về', confirm: 'Cần xác nhận trên điện thoại',
  retry: 'Bị gián đoạn, sẽ tự thử lại', paused: 'Tạm dừng kéo tin cũ', partial: 'Còn tin cũ chưa kéo về được', done: 'Đã kéo xong tin cũ',
};
const NEEDS_LOOK = new Set<History['state']>(['paused', 'partial', 'confirm', 'retry']);

/** Tiến độ kéo tin cũ từ điện thoại về CRM, đếm theo số cuộc chat đã quét. */
function OldMessages({ history }: { history: History }) {
  const { state, done, total, messages, blocked, unresolved, excluded, skipped, at } = history;
  const percent = total > 0 ? Math.min(100, Math.round(done / total * 100)) : null;
  const warn = NEEDS_LOOK.has(state);
  return (
    <div className="khoi hd" style={{ marginBottom: 14, ...(warn ? { borderColor: 'var(--camvien)', background: 'var(--camnhat)', color: 'var(--camdam)' } : { background: 'var(--nen2)' }) }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 14, fontWeight: 600 }}><span>{OLD_MESSAGES[state]}</span>{percent !== null && <span className="so">{percent}%</span>}</div>
      {percent !== null && state !== 'done' && <div className="thanh-hd" aria-hidden="true"><i style={{ width: `${percent}%` }} /></div>}
      <details style={{ marginTop: 4, fontSize: 13.5 }}>
        <summary style={{ display: 'flex', alignItems: 'center', gap: 6, minHeight: 44, margin: '0 0 -12px', fontWeight: 600, cursor: 'pointer' }}>Xem chi tiết<Ic icon={ChevronDown} size="xs" /></summary>
        <p style={{ marginTop: 6 }}>Đã quét {done}/{total} cuộc chat, đối chiếu {messages.toLocaleString('vi-VN')} tin từ 01/01/2021.</p>
        <p style={{ marginTop: 4 }}>{blocked + unresolved} cuộc chat gặp lỗi, {excluded} riêng tư, {skipped} tin bỏ qua.</p>
        <p style={{ marginTop: 4 }}>Cập nhật lúc {new Date(at).toLocaleString('vi-VN')}. Tin nào không còn trên điện thoại thì không kéo về được.</p>
      </details>
    </div>
  );
}
