import { useMemo, useState } from 'react';
import { Building2, ChevronDown, Tag } from 'lucide-react';
import { typedPhone } from '@/lib/vnPhone';
import LabelFilter from '../LabelFilter';
import ZaloAvatar from '../ZaloAvatar';
import { contactMatches, conversationHasLabel, zaloLabelKey } from '../conversationState';
import { describeConversation } from '../roomTag';
import type { GroupSaleAction, ZaloConversation, ZaloLabel } from '../types';
import Ic from '../ui/Ic';
import { PickRow, SearchBox } from '../ui/bits';
import { useChatPlates } from '../ui/plates';
import { Warning } from './uiChung';

interface Building { id: string; name: string; code: string | null; address: string | null }

interface Props {
  conversations: ZaloConversation[];
  /** Nhãn «Phân loại» đặt trong Zalo, kèm tên nick để hai nhãn trùng tên không bị lẫn. */
  labels?: ZaloLabel[];
  saleAction?: GroupSaleAction;
  buildings?: Building[];
  /** Nhóm nào chỉ nhận phòng của một toà: mã nhóm Zalo → mã toà. */
  groupBuildings?: Record<string, string>;
  onBuildingChange?: (thread: string, building: string) => void;
  /** Chưa có danh sách toà thì chưa cho đổi. */
  buildingDisabled?: boolean;
  /** Tên nick khác đang gửi tới đúng nơi này. Có rồi thì không chọn thêm ở đây, kẻo một nơi nhận hai lần. */
  takenBy?: (conversation: ZaloConversation) => string | undefined;
  value: string[];
  onChange: (ids: string[]) => void;
}

// Mảng rỗng cố định: tạo mới ở mỗi lần vẽ thì các useMemo bên dưới tính lại vô ích.
const NO_LABELS: ZaloLabel[] = [];
const NO_BUILDINGS: Building[] = [];

/** Mục «Người nhận»: chọn nhóm và môi giới nhận tin phòng trống, mỗi nhóm có thể chỉ nhận phòng của một toà. */
export default function RecipientPicker({
  conversations, labels = NO_LABELS, saleAction, buildings = NO_BUILDINGS, groupBuildings = {}, onBuildingChange, buildingDisabled, takenBy, value, onChange,
}: Props) {
  const { plate } = useChatPlates();
  const [search, setSearch] = useState('');
  const [label, setLabel] = useState<string | null>(null);

  // Hàng rào an toàn chứ không phải cách xếp danh sách: khách trọ không bao giờ nhận tin rao phòng, kể cả khi có nhãn.
  const candidates = useMemo(() => conversations.filter(conv => conv.isGroup || conv.isSalePartner), [conversations]);
  // Nhãn đang lọc mà mất sau khi đồng bộ thì coi như không lọc, đừng để danh sách trống không rõ vì sao.
  const activeLabel = labels.find(item => zaloLabelKey(item) === label);
  const labelKey = activeLabel ? zaloLabelKey(activeLabel) : null;
  const shown = useMemo(() => {
    const matches = contactMatches(typedPhone(search));
    return candidates.filter(conv => conversationHasLabel(conv, labelKey) && matches(conv, plate(conv).tag?.text));
  }, [candidates, labelKey, plate, search]);

  const chosen = useMemo(() => new Set(value), [value]);
  // Nơi đã chọn nhưng không còn đủ điều kiện: chương trình gửi bỏ qua trong im lặng nên phải nói ra, không tự gỡ thay người dùng.
  const lost = useMemo(() => {
    const known = new Set(candidates.map(conv => conv.id));
    return value.filter(id => !known.has(id));
  }, [candidates, value]);

  const free = shown.filter(conv => chosen.has(conv.id) || !takenBy?.(conv));
  const query = search.trim();
  const filtering = !!query || !!activeLabel;

  return (
    <div>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
        <SearchBox value={search} onChange={setSearch} label="Tìm nhóm hoặc môi giới" placeholder="Tìm nhóm hoặc môi giới" style={{ flex: '1 1 200px', minWidth: 0 }} />
        {labels.length > 0 && <LabelFilter labels={labels} selectedLabel={labelKey} onSelect={setLabel} />}
      </div>

      {lost.length > 0 && (
        <Warning
          style={{ marginTop: 12 }}
          action={<button type="button" className="link" onClick={() => onChange(value.filter(id => !lost.includes(id)))}>{lost.length > 1 ? 'Bỏ các nơi đó' : 'Bỏ nơi đó'}</button>}
        >
          {lost.length} nơi đã chọn không còn là nhóm hay môi giới nên không nhận được tin.
        </Warning>
      )}

      {candidates.length > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginTop: 8 }}>
          <b style={{ flex: 1 }} aria-live="polite">Đã chọn {chosen.size}</b>
          {/* Chọn hết là cộng thêm những dòng đang hiện, không đụng tới nơi đã chọn mà bộ lọc đang ẩn. */}
          <button type="button" className="link" disabled={!free.length} onClick={() => onChange([...new Set([...value, ...free.map(conv => conv.id)])])}>
            {filtering ? `Chọn cả ${free.length}` : 'Chọn hết'}
          </button>
          <button type="button" className="link" disabled={!chosen.size} onClick={() => onChange([])}>Bỏ hết</button>
        </div>
      )}

      <div className="khoi" style={{ marginTop: 6, padding: '0 14px' }}>
        {!candidates.length && (
          <div className="trong-ds">
            <b>Chưa có nơi nào nhận được tin</b>
            <p>Chỉ nhóm Zalo và môi giới mới nhận tin phòng trống. Mở cuộc trò chuyện của môi giới, vào phần hồ sơ rồi bật «Sale, môi giới».</p>
          </div>
        )}
        {candidates.length > 0 && !shown.length && (
          <div className="trong-ds">
            Không có nhóm hay môi giới nào{query && ` khớp «${query}»`}{activeLabel && ` trong phân loại «${[activeLabel.name, activeLabel.accountName].filter(Boolean).join(' · ')}»`}.
          </div>
        )}
        {shown.map(conv => {
          const { id, threadId, isGroup, isSalePartner } = conv, on = chosen.has(id), sender = takenBy?.(conv), { name, tag } = plate(conv);
          const markSale = isSalePartner ? 'Bỏ khỏi nhóm sale' : 'Đánh dấu là nhóm sale';
          return (
            <div key={id} className="ng-dong">
              <PickRow
                on={on} name={name} tag={tag} disabled={!on && !!sender}
                sub={!sender ? describeConversation(conv) : on ? `Nick ${sender} cũng đang gửi nơi này` : `Đã chọn qua nick ${sender}`}
                title={on || !sender ? undefined : 'Mỗi nơi chỉ nhận qua một nick. Muốn đổi thì bỏ chọn ở nick kia và lưu trước.'}
                onToggle={() => onChange(on ? value.filter(other => other !== id) : [...value, id])}
                avatar={<ZaloAvatar url={conv.avatarUrl} initials={conv.initials} tone={conv.tone} size={40} fontSize={14} />}
              />
              <div className="ng-viec">
                {on && isGroup && threadId && onBuildingChange && (
                  <BuildingScope
                    name={name} buildings={buildings} disabled={buildingDisabled} value={groupBuildings[threadId] ?? ''}
                    onChange={building => onBuildingChange(threadId, building)}
                  />
                )}
                {/* Nhóm đang nhận tin thì chưa cần bỏ dấu sale; bỏ chọn trước rồi nút này mới hiện, cho dòng khỏi dài. */}
                {isGroup && saleAction && !(isSalePartner && on) && (
                  <button
                    type="button" className="link" style={{ color: isSalePartner ? 'var(--vua)' : 'var(--cam)' }} disabled={saleAction.pending}
                    aria-label={`${markSale}: ${name}`} onClick={() => saleAction.toggle(conv)}
                  >
                    <Ic icon={Tag} size="sm" />{markSale}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface ScopeProps { name: string; buildings: Building[]; value: string; disabled?: boolean; onChange: (building: string) => void }

/** Nhóm này nhận phòng của toà nào. Ô chọn thật nằm trong suốt trên dòng chữ, để điện thoại mở bảng chọn của máy. */
function BuildingScope({ name, buildings, value, disabled, onChange }: ScopeProps) {
  const chosen = buildings.find(building => building.id === value);
  return (
    <>
      <label className="link chon-toa">
        <Ic icon={Building2} size="sm" />
        <span className="cat">{!value ? 'Gửi phòng của mọi toà' : chosen ? `Chỉ gửi phòng toà ${chosen.code || chosen.name || chosen.address}` : 'Chỉ gửi phòng của một toà'}</span>
        <Ic icon={ChevronDown} size="xs" />
        <select aria-label={`Phạm vi phòng của ${name}`} value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>
          <option value="">Mọi toà</option>
          {value && !chosen && <option value={value}>Toà đã chọn trước đó</option>}
          {buildings.map(({ id, code, name: title, address }) => <option key={id} value={id}>{[code, title || address].filter(Boolean).join(' · ')}</option>)}
        </select>
      </label>
      {value && <small>Luôn gửi từng phòng kèm ảnh, gửi đủ rồi mới gửi câu liên hệ có @all.</small>}
    </>
  );
}
