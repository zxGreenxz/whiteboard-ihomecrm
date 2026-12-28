import type { ReactNode } from 'react';
import { Building2, ChevronLeft, Copy, History, Phone, Search } from 'lucide-react';
import clsx from 'clsx';
import { useZaloCrmSummary } from '@/hooks/chat-zalo/useZaloCrmProfile';
import { usePhoneViewport } from '@/hooks/use-mobile';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { copyTextWithFeedback } from '@/lib/clipboardFeedback';
import { canUse } from '@/lib/permissionCheck';
import { localPhone, spacedPhone } from '@/lib/vnPhone';
import BrokerInfo from './BrokerInfo';
import { conversationHasLabel, hasCustomerFile, zaloLabelKey } from './conversationState';
import CrmInfoCard from './CrmInfoCard';
import type { GroupSaleAction } from './GroupSaleButton';
import { InfoLine } from './infoCards';
import { describeConversation } from './roomTag';
import type { RightTab, ZaloConversation, ZaloLabel } from './types';
import { Knob, RoomTag } from './ui/bits';
import Ic from './ui/Ic';
import { useChatPlates } from './ui/plates';
import ZaloAvatar from './ZaloAvatar';
import ZaloContactInfo from './ZaloContactInfo';
import './hoSo.css';

interface Props {
  /** Máy tính chưa mở cuộc chat nào thì bỏ trống, cột chỉ còn mục «Tự động hoá». */
  conv?: ZaloConversation;
  /** Nick đang nhắn với người này. */
  accountName?: string;
  labels: ZaloLabel[];
  tab: RightTab;
  onTab: (tab: RightTab) => void;
  /** Nội dung mục «Tự động hoá», chỉ có trên máy tính. */
  automation?: ReactNode;
  /** Máy tính khung hẹp: cột đang mở đè lên cuộc chat. */
  open?: boolean;
  /** Điện thoại: về cuộc chat. */
  onBack: () => void;
  onSearch: () => void;
  onHistory?: () => void;
  onTogglePin?: () => void;
  onToggleMute?: () => void;
  /** Không có quyền thì bỏ trống, công tắc sale chỉ còn hiện trạng thái. */
  saleAction?: GroupSaleAction;
  onLinkCrm?: (conv: ZaloConversation) => void;
  onSendVacantRooms?: () => void;
}

const isSale = (conv: ZaloConversation) => conv.isSalePartner || conv.profile.kind === 'broker';
const titleOf = (conv: ZaloConversation) => conv.isGroup ? 'Thông tin nhóm' : isSale(conv) ? 'Hồ sơ môi giới' : 'Hồ sơ khách';

function roleOf(conv: ZaloConversation): string {
  if (!conv.isGroup) return describeConversation(conv);
  const { members } = conv.profile;
  return `${conv.isSalePartner ? 'Nhóm sale' : 'Nhóm'}${members ? `, ${members} người` : ''}`;
}

/** Hồ sơ của cuộc chat đang mở: màn trọn trên điện thoại, cột phải hai mục trên máy tính. */
export default function InfoPanel({ conv, tab, onTab, automation, open, onBack, ...rest }: Props) {
  const phone = usePhoneViewport();
  if (phone) {
    return conv ? (
      <section className="man" aria-label="Hồ sơ">
        <div className="tieude"><button type="button" className="nb" aria-label="Về cuộc chat" onClick={onBack}><Ic icon={ChevronLeft} /></button><h1>{titleOf(conv)}</h1></div>
        <div key={conv.id} className="than cuon"><Profile conv={conv} phone {...rest} /></div>
      </section>
    ) : null;
  }
  const showAutomation = !!automation && (!conv || tab === 'auto');
  return (
    <aside className={clsx('cot-tt', open && 'mo')} aria-label={conv ? titleOf(conv) : 'Tự động hoá'}>
      <div className="the-tt" role="tablist" aria-label="Hồ sơ và tự động hoá">
        {conv && <button type="button" role="tab" aria-selected={!showAutomation} className={showAutomation ? undefined : 'chon'} onClick={() => onTab('info')}>{titleOf(conv)}</button>}
        {automation && <button type="button" role="tab" aria-selected={showAutomation} className={showAutomation ? 'chon' : undefined} onClick={() => onTab('auto')}>Tự động hoá</button>}
      </div>
      {/* Đổi mục hay đổi cuộc chat thì xem lại từ đầu, không giữ chỗ cuộn của nội dung trước. */}
      <div key={showAutomation ? 'auto' : conv?.id} className="nd-tt cuon" role="tabpanel" aria-label={showAutomation || !conv ? 'Tự động hoá' : titleOf(conv)}>
        {showAutomation ? automation : conv ? <Profile conv={conv} phone={false} {...rest} /> : <p className="phu">Mở một cuộc chat để xem hồ sơ.</p>}
      </div>
    </aside>
  );
}

interface ProfileProps extends Omit<Props, 'conv' | 'tab' | 'onTab' | 'automation' | 'open' | 'onBack'> {
  conv: ZaloConversation;
  phone: boolean;
}

function Profile({
  conv, phone, accountName, labels, onSearch, onHistory, onTogglePin, onToggleMute, saleAction, onLinkCrm, onSendVacantRooms,
}: ProfileProps) {
  const { name, tag } = useChatPlates().plate(conv);
  const linked = hasCustomerFile(conv);
  const { data: crm } = useZaloCrmSummary(conv.id, linked);
  const { data: permissions } = useMyPermissions();
  const number = conv.phone || crm?.customer?.phone;
  const role = roleOf(conv);
  const sale = isSale(conv);
  const labelNames = labels.filter(label => conversationHasLabel(conv, zaloLabelKey(label))).map(label => label.name).join(', ');
  const small = phone ? 'md' : 'sm';
  return (
    <>
      <div className="ho-so">
        <ZaloAvatar url={conv.avatarUrl} initials={conv.initials} tone={conv.tone} size={phone ? 84 : 60} fontSize={phone ? 29 : 21} />
        <div style={{ minWidth: 0 }}>
          <h1 style={{ overflowWrap: 'anywhere' }}>{name}</h1>
          {tag && <div style={{ marginTop: phone ? 6 : 5 }}><RoomTag tag={tag} large={phone} /></div>}
          {number && <span className="so sdt" style={phone ? undefined : { fontSize: 14 }}>{spacedPhone(number)}</span>}
          {role && (phone || conv.isGroup) && <div className="phu" style={{ marginTop: phone ? 3 : 4, fontSize: 14 }}>{role}</div>}
        </div>
      </div>
      <div className="nhanh" style={{ marginBottom: 14 }}>
        {number && <a href={`tel:${localPhone(number)}`}><Ic icon={Phone} size={small} />Gọi</a>}
        {number && <button type="button" onClick={() => void copyTextWithFeedback(localPhone(number), 'số điện thoại')}><Ic icon={Copy} size={small} />Chép số</button>}
        <button type="button" onClick={onSearch}><Ic icon={Search} size={small} />Tìm tin</button>
        {onHistory && <button type="button" onClick={onHistory}><Ic icon={History} size={small} />Lịch sử</button>}
      </div>

      {(linked || (!conv.isGroup && !sale)) && (
        <div style={{ marginBottom: 14 }}>
          <CrmInfoCard conv={conv} onLinkCrm={onLinkCrm} canOpenContract={!permissions || canUse(permissions, 'contracts', 'view')} />
        </div>
      )}
      {sale && onSendVacantRooms && (
        <button type="button" className="nut day" style={{ marginBottom: 14 }} onClick={onSendVacantRooms}><Ic icon={Building2} size="sm" />Gửi phòng trống</button>
      )}
      <div className="khoi" style={{ overflow: 'hidden' }}>
        {onTogglePin && <Toggle on={conv.pinned} label="Ghim lên đầu" onToggle={onTogglePin} />}
        {onToggleMute && <Toggle on={conv.muted} label="Tắt thông báo" onToggle={onToggleMute} />}
        <Toggle
          on={conv.isSalePartner} label={conv.isGroup ? 'Nhóm sale' : 'Sale, môi giới'}
          sub={conv.isGroup ? 'Bật để gửi phòng trống vào nhóm này' : 'Bật để tự trả lời và gửi phòng trống'}
          disabled={!saleAction || saleAction.pending} onToggle={() => saleAction?.toggle(conv)}
        />
        {accountName && <InfoLine label="Nick đang nhắn">{accountName}</InfoLine>}
        {labelNames && <InfoLine label="Phân loại">{labelNames}</InfoLine>}
        <ZaloContactInfo conv={conv} shownName={name} />
        {conv.profile.kind === 'broker' && <BrokerInfo p={conv.profile} />}
      </div>
      {onLinkCrm && (linked || (!conv.isGroup && sale)) && (
        <button type="button" className="nut chu day" style={{ marginTop: 6 }} onClick={() => onLinkCrm(conv)}>{linked ? 'Đổi hoặc tháo hồ sơ' : 'Gắn hồ sơ khách'}</button>
      )}
    </>
  );
}

function Toggle({ on, label, sub, disabled, onToggle }: { on: boolean; label: string; sub?: string; disabled?: boolean; onToggle: () => void }) {
  return (
    <button type="button" className="dong" role="switch" aria-checked={on} disabled={disabled} onClick={onToggle}>
      <span className="gi">{label}{sub && <small>{sub}</small>}</span><Knob on={on} />
    </button>
  );
}
