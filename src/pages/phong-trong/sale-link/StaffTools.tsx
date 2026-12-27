/** Việc của nhân viên đang đăng nhập ngay trên link sale. Tệp này nạp riêng; người ngoài mở link không tải và không gọi quyền. */
import { useEffect } from 'react';
import { Lock, Wallet } from 'lucide-react';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { canUse } from '@/lib/permissionPages';
import { LockRoomModal } from '../LockRoomModal';
import { QuickDepositModal } from '../QuickDepositModal';
import type { Room } from '../sampleData';
import { usePhongTrongStyles } from '../usePhongTrongStyles';
import { useTrack } from '../useTracking';
import type { Say } from './layer';
import { roomEvent } from './offers';

type Action = 'deposit' | 'lock';

/** Khớp quyền máy chủ kiểm lại: tạo cọc ở đúng toà; lock tạm chỉ cho phòng đang bán. */
function useStaffActions(room: Room): Record<Action | 'known', boolean> {
  const { data: permissions } = useMyPermissions();
  return {
    known: !!permissions,
    deposit: canUse(permissions, 'deposits', 'create', room.buildingId),
    lock: (room.status === 'free' || room.status === 'soon') && canUse(permissions, 'sale_phong', 'lock_room', room.buildingId),
  };
}

function StaffButtons({ room, onAction }: { room: Room; onAction: (action: Action) => void }) {
  const can = useStaffActions(room);
  const track = useTrack();
  if (!can.deposit && !can.lock) return null;
  return (
    <div className="sl-box">
      <h3>Dành cho nhân viên</h3>
      <div className="sl-box-buttons">
        {can.deposit && <button type="button" className="sl-btn sl-outline"
          onClick={() => { track.track('deposit_dialog', roomEvent(room)); onAction('deposit'); }}><Wallet />Tạo cọc</button>}
        {can.lock && <button type="button" className="sl-btn sl-outline" onClick={() => onAction('lock')}><Lock />Lock tạm</button>}
      </div>
    </div>
  );
}

function StaffDialog({ room, action, onClose, say }: { room: Room; action: Action; onClose: () => void; say: Say }) {
  usePhongTrongStyles();
  const can = useStaffActions(room);
  const denied = can.known && !can[action];
  // Quyền vừa bị thu hồi: đóng hẳn, nếu không trang bị một lớp vô hình che mất.
  useEffect(() => { if (denied) onClose(); }, [denied, onClose]);
  if (!can[action]) return null;
  return (
    <div className="sl-staff">
      {action === 'deposit'
        ? <QuickDepositModal room={room} onClose={onClose} onDone={(message) => say(message, true)} />
        : <LockRoomModal action={{ room, mode: 'lock' }} onClose={onClose} onDone={(message) => say(message, true)} />}
    </div>
  );
}

type Props = { room: Room } & (
  | { onAction: (action: Action) => void }
  | { action: Action; onClose: () => void; say: Say }
);

/** Có `onAction`: hàng nút trong màn xem phòng. Có `action`: hộp nhập của việc đó. */
export default function StaffTools(props: Props) {
  return 'onAction' in props ? <StaffButtons {...props} /> : <StaffDialog {...props} />;
}
