// Cột danh sách trò chuyện: đầu trang, ô tìm, nút lọc, các dòng. Điện thoại là một màn riêng, máy tính là cột bên trái.
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronLeft, Ellipsis, Megaphone, MessageSquareText, SquarePen, Zap } from 'lucide-react';
import clsx from 'clsx';
import { usePhoneViewport } from '@/hooks/use-mobile';
import ConversationMenu, { type ConversationActions } from './ConversationMenu';
import ConversationRow from './ConversationRow';
import LabelFilter from './LabelFilter';
import type { FilterKey, ZaloConversation, ZaloLabel } from './types';
import Ic from './ui/Ic';
import { ChatMenu, MenuRow, type MenuAt } from './ui/Layer';
import { Chip, SearchBox } from './ui/bits';
import { useChatPlates } from './ui/plates';

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: 'all', label: 'Tất cả' },
  { key: 'unread', label: 'Chưa đọc' },
  { key: 'tenant', label: 'Khách trọ' },
  { key: 'saleGroups', label: 'Nhóm sale' },
  { key: 'contacts', label: 'Danh bạ' },
];
const PAGE = 100;
const byName = new Intl.Collator('vi', { numeric: true, sensitivity: 'base' });

interface Props {
  /** Các cuộc chat sau khi lọc. */
  conversations: ZaloConversation[];
  /** Tổng số trước khi lọc. */
  totalCount: number;
  unreadCount?: number;
  /** Số khách đang hỏi phòng; bỏ trống khi chưa tải đủ danh sách. */
  leadCount?: number;
  activeId: string;
  filter: FilterKey;
  search: string;
  onFilter: (filter: FilterKey) => void;
  onSearch: (search: string) => void;
  onSelect: (id: string) => void;
  labels?: ZaloLabel[];
  selectedLabel?: string | null;
  onSelectLabel?: (key: string | null) => void;
  /** Dòng nick dưới chữ «Chat Zalo»; bỏ trống khi chưa đọc xong danh sách nick. */
  nicks?: { text: string; color: string };
  onOpenNicks: () => void;
  /** Điện thoại: rời trang về màn chính của app. */
  onLeave?: () => void;
  onComposeNew?: () => void;
  onBroadcast?: () => void;
  onOpenAutomation?: () => void;
  /** Số việc tự động đang bật. */
  automationActive: number;
  onManageTemplates?: () => void;
  templateCount?: number;
  actions: ConversationActions;
  /** Băng mất kết nối, băng lỗi tải. Lỗi tải vẫn giữ các dòng đã có. */
  notices?: ReactNode;
  failed?: boolean;
  /** Đang tải lần đầu: khối xám, không phải số 0 hay «không thấy trò chuyện nào» (chủ chốt 02/10/2026). */
  loading?: boolean;
  /** Đang mở cuộc chat: điện thoại giấu cả màn này, máy tính màn hẹp giấu cột này. */
  covered?: boolean;
}

export default function ConversationList({
  conversations, totalCount, unreadCount = 0, leadCount, activeId, filter, search, onFilter, onSearch, onSelect,
  labels = [], selectedLabel = null, onSelectLabel, nicks, onOpenNicks, onLeave, onComposeNew, onBroadcast, onOpenAutomation,
  automationActive, onManageTemplates, templateCount, actions, notices, failed = false, loading = false, covered = false,
}: Props) {
  const phone = usePhoneViewport();
  const { plate } = useChatPlates();
  const [menu, setMenu] = useState<{ id: string; at: MenuAt } | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const scope = JSON.stringify([filter, selectedLabel, search]);
  const [page, setPage] = useState({ scope, size: PAGE });
  const shown = scope === page.scope ? page.size : PAGE;
  const contacts = filter === 'contacts' && !selectedLabel;
  const narrowed = !!(selectedLabel || filter !== 'all' || search.trim());
  const waiting = loading && !conversations.length;

  // Danh bạ xếp theo tên như danh bạ điện thoại; các mục khác giữ thứ tự ghim rồi tới tin mới nhất.
  const rows = useMemo(() => contacts
    ? conversations.map(conv => ({ conv, name: plate(conv).name })).sort((a, b) => byName.compare(a.name, b.name)).map(row => row.conv)
    : conversations, [contacts, conversations, plate]);
  const menuConv = menu ? conversations.find(conv => conv.id === menu.id) : undefined;
  const hasActions = !!(actions.onTogglePin || actions.onToggleMute || actions.onToggleUnread || actions.onLinkCrm || actions.saleAction);
  const openMenu = useCallback((conv: ZaloConversation, at: MenuAt) => setMenu({ id: conv.id, at }), []);

  const nickLine = nicks
    ? <><i style={{ background: nicks.color }} /><span className="cat">{nicks.text}</span><Ic icon={ChevronDown} size="xs" /></>
    : <span className="xam" style={{ width: 96 }} />;
  const compose = onComposeNew && <button type="button" className="nb xanh" aria-label="Soạn tin mới" title={phone ? undefined : 'Soạn tin mới'} onClick={onComposeNew}><Ic icon={SquarePen} /></button>;

  return (
    <section
      className={clsx(phone ? 'man' : 'cot-ds', covered && (phone ? 'an' : 'an-hep'))} aria-label="Danh sách trò chuyện"
    >
      {phone ? (
        <div className="tieude dau-app">
          {onLeave && <button type="button" className="nb" aria-label="Về trang chủ" onClick={onLeave}><Ic icon={ChevronLeft} /></button>}
          <h1><button type="button" className="ten-app" onClick={onOpenNicks}><b>Chat Zalo</b><span>{nickLine}</span></button></h1>
          {compose}
          <button type="button" className="nb" aria-label="Thêm" onClick={() => setMoreOpen(true)}><Ic icon={Ellipsis} /></button>
        </div>
      ) : (
        <div className="dau-ds">
          <div className="gi"><h1>Chat Zalo</h1><button type="button" className="nick" onClick={onOpenNicks}>{nickLine}</button></div>
          {onBroadcast && <button type="button" className="nv" onClick={onBroadcast}><Ic icon={Megaphone} size="sm" />Gửi hàng loạt</button>}
          {compose}
        </div>
      )}

      <SearchBox
        value={search} onChange={onSearch} label="Tìm trò chuyện" placeholder="Tên, số phòng, số điện thoại"
        style={{ margin: phone ? '4px 16px 0' : '2px 14px 4px' }}
      />
      <div className="locs cuon" role="group" aria-label="Lọc trò chuyện">
        {FILTERS.map(({ key, label }) => (
          <Chip key={key} on={!selectedLabel && filter === key} count={key === 'unread' ? unreadCount : undefined} onClick={() => onFilter(key)}>{label}</Chip>
        ))}
        {onSelectLabel && (
          <LabelFilter
            labels={labels} selectedLabel={selectedLabel} onSelect={key => (key ? onSelectLabel(key) : onFilter('all'))}
            lead={{ on: !selectedLabel && filter === 'lead', count: leadCount, onSelect: () => onFilter('lead') }}
          />
        )}
      </div>
      {notices}

      <div key={scope} className="ds cuon">
        {!waiting && narrowed && <p className="chi-doc" role="status">{`${conversations.length} trong ${totalCount} cuộc chat`}</p>}
        {waiting ? <RowSkeleton />
          : rows.length ? <>
            {rows.slice(0, shown).map(conv => (
              <ConversationRow
                key={conv.id} conv={conv} phone={phone} active={conv.id === activeId} contact={contacts} menuOpen={menu?.id === conv.id}
                onSelect={onSelect} onMenu={hasActions ? openMenu : undefined}
              />
            ))}
            {rows.length > shown && (
              <button type="button" className="link xem-them" onClick={() => setPage({ scope, size: shown + PAGE })}>
                Xem thêm · Đang hiện {shown}/{rows.length}
              </button>
            )}
          </>
          : failed ? null
          : <Nothing
              narrowed={narrowed} byLabel={!!selectedLabel && !search.trim()} totalCount={totalCount}
              onClear={() => onFilter('all')} onContacts={() => onFilter('contacts')} onOpenNicks={onOpenNicks}
            />}
      </div>

      {menuConv && <ConversationMenu conv={menuConv} open at={menu?.at} onClose={() => setMenu(null)} actions={actions} />}
      {phone && (
        <ChatMenu open={moreOpen} onClose={() => setMoreOpen(false)} label="Thêm">
          {onBroadcast && <MenuRow icon={Megaphone} label="Gửi hàng loạt" onSelect={onBroadcast} />}
          {onOpenAutomation && <MenuRow icon={Zap} label="Tự động hoá" hint={automationActive ? `${automationActive} việc đang bật` : 'Đang tắt'} onSelect={onOpenAutomation} />}
          {onManageTemplates && <MenuRow icon={MessageSquareText} label="Quản lý mẫu tin" hint={templateCount === undefined ? undefined : `${templateCount} mẫu`} onSelect={onManageTemplates} />}
        </ChatMenu>
      )}
    </section>
  );
}

const RowSkeleton = () => (
  <div role="status" aria-label="Đang tải trò chuyện">
    {[72, 54, 88, 60, 76, 48, 66].map((width, index) => (
      <div key={index} className="hang" aria-hidden="true">
        <span className="xam tron-xam" />
        <span className="r"><span className="xam" style={{ width: `${width - 26}%` }} /><span className="xam" style={{ width: `${width}%`, marginTop: 6 }} /></span>
      </div>
    ))}
  </div>
);

interface NothingProps {
  narrowed: boolean;
  byLabel: boolean;
  totalCount: number;
  onClear: () => void;
  onContacts: () => void;
  onOpenNicks: () => void;
}

/** Vì sao không có dòng nào, và bấm gì tiếp theo. */
function Nothing({ narrowed, byLabel, totalCount, onClear, onContacts, onOpenNicks }: NothingProps) {
  if (narrowed) {
    return (
      <div className="trong-ds">
        <b>{byLabel ? 'Chưa có ai mang nhãn này' : 'Không thấy trò chuyện nào'}</b>
        <p>{byLabel ? 'Gắn nhãn trong Zalo, lần đồng bộ sau người đó sẽ hiện ở đây.' : 'Thử gõ số phòng, ví dụ 302, hoặc bỏ lọc.'}</p>
        <button type="button" className="nut" onClick={onClear}>Bỏ lọc</button>
      </div>
    );
  }
  if (totalCount > 0) {
    return (
      <div className="trong-ds">
        <b>Chưa có tin nhắn</b><p>Danh bạ có {totalCount} liên hệ.</p>
        <button type="button" className="nut" onClick={onContacts}>Xem danh bạ</button>
      </div>
    );
  }
  return (
    <div className="trong-ds">
      <b>Chưa có trò chuyện nào</b><p>Nối một nick Zalo để bắt đầu.</p>
      <button type="button" className="nut" onClick={onOpenNicks}>Xem nick</button>
    </div>
  );
}
