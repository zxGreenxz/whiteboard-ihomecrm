import { useState, type ReactNode } from 'react';
import { Search, MessageSquarePlus, Zap, Megaphone } from 'lucide-react';
import { cn } from '@/lib/utils';
import { LoadingState, SkeletonBar } from '@/components/loading/LoadingState';
import { EMERALD } from './zaloTheme';
import ConversationRow from './ConversationRow';
import type { GroupSaleAction } from './GroupSaleButton';
import LabelFilter from './LabelFilter';
import type { ZaloConversation, FilterKey, ZaloLabel } from './types';

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: 'all', label: 'Tất cả' },
  { key: 'saleGroups', label: 'Nhóm sale' },
  { key: 'unread', label: 'Chưa đọc' },
  { key: 'tenant', label: 'Khách trọ' },
  { key: 'lead', label: 'Lead' },
  { key: 'contacts', label: 'Danh bạ' },
];

interface Props {
  conversations: ZaloConversation[];
  totalCount: number;
  saleAction?: GroupSaleAction;
  activeId: string;
  filter: FilterKey;
  search: string;
  automationActive: number;
  automationRuns?: number;
  onFilter: (f: FilterKey) => void;
  onSearch: (s: string) => void;
  onSelect: (id: string) => void;
  className?: string;
  /** Thanh chọn/kết nối tài khoản Zalo render trên cùng. */
  topSlot?: ReactNode;
  labels?: ZaloLabel[];
  selectedLabel?: string | null;
  onSelectLabel?: (id: string | null) => void;
  onBroadcast?: () => void;
  onComposeNew?: () => void;
  onTogglePin?: (c: ZaloConversation) => void;
  onToggleMute?: (c: ZaloConversation) => void;
  onToggleUnread?: (c: ZaloConversation) => void;
  onLinkCrm?: (c: ZaloConversation) => void;
  /** banner lỗi tải danh sách (giữ data cũ nếu có) */
  errorBanner?: ReactNode;
  /** Đang tải lần đầu (chưa có dữ liệu): số đếm và danh sách là khối xám, không phải "0" /
   *  "Không có hội thoại phù hợp" — chủ chốt 02/10/2026. */
  loading?: boolean;
}

/** Cột 1: danh sách hội thoại + tìm + lọc + footer tự động hoá. */
export default function ConversationList({
  conversations, totalCount, saleAction, activeId, filter, search, automationActive, automationRuns,
  onFilter, onSearch, onSelect, className, topSlot,
  labels = [], selectedLabel = null, onSelectLabel, onBroadcast,
  onComposeNew, onTogglePin, onToggleMute, onToggleUnread, onLinkCrm, errorBanner, loading = false,
}: Props) {
  const choDuLieu = loading && conversations.length === 0;
  const scope = JSON.stringify([filter, selectedLabel, search]);
  const [page, setPage] = useState({ scope, size: 100 });
  const shown = scope === page.scope ? page.size : 100;
  const isFiltered = !!(selectedLabel || filter !== 'all' || search.trim());
  return (
    <section className={cn('flex-col flex-none bg-white border-r', className)}>
      {topSlot}
      {/* Header + search + chips */}
      <div style={{ padding: '16px 16px 12px', borderBottom: '1px solid hsl(210 20% 93%)' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
            <h2 style={{ margin: 0, fontSize: 17, fontWeight: 700, letterSpacing: '-.01em' }}>Hội thoại</h2>
            {choDuLieu ? (
              <span className="ld-appear" aria-hidden="true"><SkeletonBar className="h-4 rounded-lg" style={{ width: '1.75rem' }} /></span>
            ) : (
              <span style={{ background: 'hsl(152 30% 94%)', color: 'hsl(152 69% 28%)', fontSize: 11.5, fontWeight: 700, padding: '2px 8px', borderRadius: 8 }}>
                {isFiltered ? `${conversations.length}/${totalCount}` : totalCount}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            {onBroadcast && <button onClick={onBroadcast} title="Chia sẻ / Gửi hàng loạt" style={{ width: 32, height: 32, borderRadius: 8, border: '1px solid hsl(210 20% 88%)', background: '#fff', color: EMERALD, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}>
              <Megaphone size={17} />
            </button>}
            {onComposeNew && <button onClick={onComposeNew} title="Soạn tin mới theo SĐT" style={{ width: 32, height: 32, borderRadius: 8, border: '1px solid hsl(210 20% 88%)', background: '#fff', color: EMERALD, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}>
              <MessageSquarePlus size={17} />
            </button>}
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, height: 38, padding: '0 11px', background: 'hsl(210 20% 96%)', borderRadius: 8, color: 'hsl(210 10% 50%)', marginBottom: 11 }}>
          <Search size={15} />
          <input
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            placeholder="Tìm tên, SĐT, phòng, tòa…"
            aria-label="Tìm tên, SĐT, phòng, tòa"
            style={{ flex: 1, minWidth: 0, border: 'none', background: 'transparent', fontFamily: 'inherit', fontSize: 13, color: 'hsl(160 30% 14%)' }}
          />
        </div>
        <div className="wz-scroll" style={{ display: 'flex', gap: 7, flexWrap: 'wrap', paddingBottom: 2 }}>
          {FILTERS.map((f) => {
            const on = !selectedLabel && f.key === filter;
            return (
              <button
                key={f.key}
                aria-pressed={on}
                onClick={() => onFilter(f.key)}
                style={{
                  background: on ? EMERALD : '#fff',
                  border: on ? 'none' : '1px solid hsl(210 20% 88%)',
                  color: on ? '#fff' : 'hsl(160 20% 30%)',
                  fontSize: 12, fontWeight: on ? 600 : 500, padding: '5px 12px', borderRadius: 8,
                  whiteSpace: 'nowrap', cursor: 'pointer', fontFamily: 'inherit', flex: 'none',
                }}
              >{f.label}</button>
            );
          })}
          {onSelectLabel && <LabelFilter labels={labels} selectedLabel={selectedLabel} onSelect={onSelectLabel} />}
        </div>
      </div>

      {errorBanner}

      {/* Mở từng phần trong danh bạ dài, không cắt bỏ các liên hệ cuối danh sách. */}
      <div key={scope} className="wz-scroll" style={{ flex: 1, overflowY: 'auto' }}>
        {choDuLieu ? (
          <LoadingState label="hội thoại" variant="list" rows={6} className="px-3" />
        ) : conversations.length === 0 ? (
          errorBanner ? null : <div className="px-4 py-8 text-center text-sm text-muted-foreground">
            {!isFiltered && totalCount > 0 ? <>
              Chưa có tin nhắn. Danh bạ có {totalCount} liên hệ.
              <button type="button" onClick={() => onFilter('contacts')} className="mx-auto mt-2 block min-h-10 px-3 font-semibold text-emerald-700">Xem danh bạ</button>
            </> : selectedLabel && !search.trim()
              ? 'Phân loại này chưa có hội thoại trong danh bạ đã đồng bộ.'
              : 'Không có hội thoại phù hợp'}
            {isFiltered && <button type="button" onClick={() => onFilter('all')} className="mx-auto mt-2 block min-h-10 px-3 font-semibold text-emerald-700">Bỏ lọc</button>}
          </div>
        ) : (
          <>
            {conversations.slice(0, shown).map((c) => (
              <ConversationRow
                key={c.id} conv={c} saleAction={saleAction} active={c.id === activeId} onSelect={onSelect}
                onTogglePin={onTogglePin} onToggleMute={onToggleMute} onToggleUnread={onToggleUnread} onLinkCrm={onLinkCrm}
              />
            ))}
            {conversations.length > shown && (
              <button type="button" className="min-h-11 w-full px-3 py-2 text-sm font-semibold text-emerald-700"
                onClick={() => setPage({ scope, size: shown + 100 })}>
                Xem thêm · Đang hiện {shown}/{conversations.length}
              </button>
            )}
          </>
        )}
      </div>

      {/* Footer automation */}
      <div style={{ borderTop: '1px solid hsl(210 20% 93%)', padding: '11px 16px', display: 'flex', alignItems: 'center', gap: 10, background: 'hsl(152 35% 97%)' }}>
        <span style={{ width: 32, height: 32, borderRadius: 9, background: 'hsl(152 40% 92%)', color: 'hsl(152 69% 30%)', display: 'flex', alignItems: 'center', justifyContent: 'center', flex: 'none' }}>
          <Zap size={16} />
        </span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 12.5, fontWeight: 700, color: 'hsl(152 69% 28%)' }}>Tự động hoá: {automationActive} luồng bật</div>
          <div style={{ fontSize: 11, color: 'hsl(210 10% 45%)' }}>{automationRuns === undefined ? 'Xem nhật ký trong mục Tự động hoá' : `Đã chạy ${automationRuns} lượt hôm nay`}</div>
        </div>
      </div>
    </section>
  );
}
