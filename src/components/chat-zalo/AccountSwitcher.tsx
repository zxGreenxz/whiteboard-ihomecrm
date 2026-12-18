import { Link } from 'react-router-dom';
import { useState } from 'react';
import { ChevronsUpDown, Plus, RefreshCw, Check } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { avatarStyle, EMERALD } from './zaloTheme';
import ZaloAvatar from './ZaloAvatar';
import type { ZaloAccount, AccountStatus } from './types';

const STATUS: Record<AccountStatus, { dot: string; label: string }> = {
  connected: { dot: 'hsl(142 71% 45%)', label: 'Đang kết nối' },
  connecting: { dot: 'hsl(38 92% 50%)', label: 'Đang đăng nhập…' },
  waiting_scan: { dot: 'hsl(38 92% 50%)', label: 'Chờ quét QR…' },
  disconnected: { dot: 'hsl(210 10% 60%)', label: 'Chưa kết nối' },
  error: { dot: 'hsl(0 84% 60%)', label: 'Lỗi kết nối' },
};

interface Props {
  accounts: ZaloAccount[];
  /** Tập tài khoản đang được CHỌN để xem (nhiều cùng lúc). */
  selectedIds: string[];
  onToggle: (id: string) => void;       // bật/tắt 1 tài khoản trong tập xem
  onOnly: (id: string) => void;         // chỉ xem RIÊNG 1 tài khoản
  onAll: () => void;                    // chọn tất cả
  onConnectNew: () => void;
  onReconnect: (id: string) => void;
  onDisconnect?: (id: string) => Promise<boolean>;
  showAssignment?: boolean;
  /** Worker không còn nhịp tim: tài khoản 'connected' thực ra không ai giữ phiên. */
  workerOffline?: boolean;
}

const MAT_KET_NOI = { dot: 'hsl(0 84% 60%)', label: 'Mất kết nối (worker dừng)' };

function Dot({ color }: { color: string }) {
  return <span style={{ width: 9, height: 9, borderRadius: '50%', background: color, flex: 'none' }} />;
}

function Box({ on }: { on: boolean }) {
  return (
    <span style={{ width: 18, height: 18, borderRadius: 5, flex: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', border: on ? 'none' : '1.5px solid hsl(210 20% 80%)', background: on ? EMERALD : '#fff' }}>
      {on && <Check size={13} color="#fff" strokeWidth={3} />}
    </span>
  );
}

/** Thanh chọn/kết nối tài khoản Zalo — CHỌN NHIỀU tài khoản cùng lúc. */
export default function AccountSwitcher({ accounts, selectedIds, onToggle, onOnly, onAll, onConnectNew, onReconnect, onDisconnect, showAssignment, workerOffline = false }: Props) {
  const [open, setOpen] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [archived, setArchived] = useState(false);
  const disconnected = accounts.filter(a => a.status === 'disconnected');
  const visible = accounts.filter(a => a.status !== 'disconnected');
  const changeOpen = (next: boolean) => {
    setConfirmId(null);
    setNotice('');
    setOpen(next);
  };
  const remove = async (a: ZaloAccount) => {
    if (!onDisconnect || busy || confirmId !== a.id || a.status === 'disconnected') return;
    setBusy(true);
    try {
      const ok = await onDisconnect(a.id);
      setNotice(ok ? 'Đã gỡ kết nối ' + a.name + ' · ' + a.id.slice(-6) + '. Lịch sử vẫn còn.' : 'Chưa xác nhận được kết quả. Tải lại danh sách để kiểm tra.');
    } catch {
      setNotice('Chưa xác nhận được kết quả. Tải lại danh sách để kiểm tra.');
    } finally {
      setConfirmId(null);
      setBusy(false);
    }
  };
  // Chỉ nick cá nhân đi qua worker; tài khoản OA không phụ thuộc nó.
  const hienThi = (a: ZaloAccount) =>
    workerOffline && a.kind === 'personal' && a.status === 'connected' ? MAT_KET_NOI : (STATUS[a.status] || STATUS.disconnected);
  const connectedCount = accounts.filter((a) => a.status === 'connected' && !(workerOffline && a.kind === 'personal')).length;
  const allSelected = accounts.length > 0 && selectedIds.length >= accounts.length;
  const single = selectedIds.length === 1 ? accounts.find((a) => a.id === selectedIds[0]) : null;

  const summaryTop = allSelected ? 'Tất cả tài khoản Zalo' : single ? single.name : `Đang xem ${selectedIds.length}/${accounts.length} tài khoản`;
  const summarySub = allSelected
    ? (workerOffline ? 'Zalo đang mất kết nối' : `${connectedCount} tài khoản kết nối`)
    : single ? hienThi(single).label : 'đã chọn';

  return (
    <div style={{ padding: '10px 12px', borderBottom: '1px solid hsl(210 20% 93%)', background: 'hsl(152 35% 98%)' }}>
      <Popover open={open} onOpenChange={changeOpen}>
        <PopoverTrigger asChild>
          <button style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%', padding: '6px 8px', border: '1px solid hsl(210 20% 88%)', background: '#fff', borderRadius: 10, cursor: 'pointer', textAlign: 'left' }}>
            <div style={avatarStyle('emerald', 34, 13)}>{single ? (single.name || 'Z').slice(0, 2) : 'Za'}</div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: 'hsl(160 30% 14%)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{summaryTop}</div>
              <div style={{ fontSize: 11, color: 'hsl(210 10% 45%)' }}>{summarySub}</div>
            </div>
            <ChevronsUpDown size={15} color="hsl(210 10% 50%)" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="max-h-[min(85dvh,var(--radix-popover-content-available-height))] w-[min(360px,calc(100vw-20px))] overflow-y-auto p-2">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '4px 6px 8px' }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: 'hsl(210 10% 45%)' }}>Tài khoản hiển thị</span>
            <button onClick={onAll} style={{ fontSize: 11.5, fontWeight: 600, color: EMERALD, background: 'none', border: 'none', cursor: 'pointer' }}>Chọn tất cả</button>
          </div>

          {showAssignment && <Link to="/my-day/ai?tab=settings" onClick={() => changeOpen(false)}
            className="mb-1 flex min-h-10 items-center rounded-lg bg-emerald-50 px-3 text-xs font-semibold text-emerald-800">
            Gán hoặc bỏ gán quản lý từng nick →
          </Link>}
          {notice && <p role="status" className="px-2 py-1 text-xs">{notice}</p>}
          {disconnected.length > 0 && <button type="button" className="min-h-10 px-2 text-xs font-semibold text-slate-600" aria-expanded={archived}
            onClick={() => setArchived(!archived)}>{archived ? 'Ẩn' : 'Xem'} nick đã ngắt ({disconnected.length})</button>}
          <div className="wz-scroll">
            {(archived ? [...visible, ...disconnected] : visible).map((a) => {
              const s = hienThi(a);
              const on = selectedIds.includes(a.id);
              return (
                <div key={a.id} className="border-b border-slate-100 last:border-0">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 8 }}>
                  <button onClick={() => onToggle(a.id)} title={on ? 'Bỏ hiển thị' : 'Hiển thị'} style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: 0, flex: 'none' }}>
                    <Box on={on} />
                  </button>
                  <ZaloAvatar url={a.avatarUrl} initials={(a.name || 'Z').slice(0, 2)} tone="emerald" size={30} fontSize={12} />
                  <button onClick={() => { onOnly(a.id); setOpen(false); }} title="Chỉ xem tài khoản này" style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, border: 'none', background: 'transparent', cursor: 'pointer', textAlign: 'left' }}>
                    <span style={{ fontSize: 12.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.name} <span className="text-[10px] font-normal text-slate-500">· {a.id.slice(-6)}</span></span>
                    <span style={{ fontSize: 11, color: 'hsl(210 10% 45%)', display: 'flex', alignItems: 'center', gap: 5 }}><Dot color={s.dot} />{s.label}</span>
                  </button>
                  {a.status !== 'connected' && <button type="button" title="Đăng nhập lại" aria-label={'Đăng nhập lại ' + a.name + ' ' + a.id.slice(-6)}
                    disabled={busy} onClick={() => { changeOpen(false); onReconnect(a.id); }}
                    className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-emerald-200 text-emerald-700">
                    <RefreshCw size={15} />
                  </button>}
                  {onDisconnect && a.status !== 'disconnected' && <button type="button"
                    aria-label={'Gỡ ' + a.name + ' ' + a.id.slice(-6)} disabled={busy}
                    onClick={() => { setNotice(''); setConfirmId(a.id); }}
                    className="min-h-9 shrink-0 rounded-lg border border-red-200 px-2 text-xs font-semibold text-red-700">Gỡ</button>}
                </div>
                {confirmId === a.id && a.status !== 'disconnected' &&
                  <div role="group" aria-label="Xác nhận gỡ kết nối" className="mb-2 rounded-lg bg-red-50 p-3 text-xs text-slate-800">
                    <p className="font-semibold">Gỡ kết nối {a.name} · {a.id.slice(-6)}?</p>
                    <p className="my-1 leading-relaxed">Dừng kết nối nick này với CRM cho cả công ty. Giữ lịch sử và phân công. Có thể đăng nhập lại trong mục nick đã ngắt.</p>
                    <div className="flex gap-2">
                      <button type="button" className="min-h-10 flex-1 rounded-md border bg-white" disabled={busy} onClick={() => setConfirmId(null)}>Huỷ</button>
                      <button type="button" className="min-h-10 flex-1 rounded-md bg-red-700 px-2 font-semibold text-white" disabled={busy} onClick={() => void remove(a)}>{busy ? 'Đang gỡ…' : 'Gỡ kết nối'}</button>
                    </div>
                  </div>}
                </div>
              );
            })}
          </div>

          <div style={{ height: 1, background: 'hsl(210 20% 92%)', margin: '6px 0' }} />
          <button onClick={() => { setOpen(false); onConnectNew(); }} className="w-full" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7, padding: '9px', borderRadius: 8, border: 'none', background: EMERALD, color: '#fff', fontWeight: 600, fontSize: 13, fontFamily: 'inherit', cursor: 'pointer' }}>
            <Plus size={16} /> Kết nối Zalo cá nhân
          </button>
        </PopoverContent>
      </Popover>
    </div>
  );
}
