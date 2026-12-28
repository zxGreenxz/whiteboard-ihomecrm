import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useStableCallback } from '../useStableCallback';
import { backOneView, changeView, STUCK_MS } from './backLevels';

export type ChatView = 'list' | 'chat' | 'profile';
interface Place { id: string; profile: boolean }

/** Màn mới có thể hiện chậm trên máy yếu; trong chừng này mà bấm nữa thì vẫn là cú bấm thừa. Ngắn hơn lúc chờ trình duyệt lùi thì hai cú bấm lùi hai màn. */
const TWICE_MS = STUCK_MS;

function readPlace(state: unknown): Place | null {
  const place: unknown = typeof state === 'object' && state !== null && 'chatZalo' in state ? state.chatZalo : null;
  if (typeof place !== 'object' || place === null || !('id' in place) || typeof place.id !== 'string') return null;
  return { id: place.id, profile: 'profile' in place && place.profile === true };
}

/**
 * Đang ở màn nào của trang Chat Zalo.
 *
 * Điện thoại: danh sách, cuộc chat và hồ sơ là ba màn, mỗi màn một mục lịch sử, nên nút quay lại và vuốt mép màn về đúng màn
 * trước; tải lại trang hay đi xem hợp đồng rồi quay về vẫn đứng ở cuộc chat đang xem. Mã cuộc chat nằm trong state của
 * router, không lên thanh địa chỉ.
 *
 * Máy tính: ba cột cùng hiện, màn chỉ có nghĩa khi khung hẹp nên không ghi vào lịch sử.
 *
 * Xoay ngang điện thoại là sang khung máy tính. Lịch sử đang giữ cuộc chat nào thì vẫn đọc và ghi theo nó, xoay về không lạc.
 */
export function useChatView(phone: boolean) {
  const { pathname, search, hash, state, key } = useLocation();
  const navigate = useNavigate();
  const [wide, setWide] = useState<{ view: ChatView; id?: string }>({ view: 'list' });
  const place = useMemo(() => readPlace(state), [state]);
  const view: ChatView = place ? (place.profile ? 'profile' : 'chat') : phone ? 'list' : wide.view;
  /** Bấm hai lần liền trước khi kịp đổi màn thì chỉ tính một. */
  const movedAt = useRef(-TWICE_MS);
  useLayoutEffect(() => { movedAt.current = -TWICE_MS; }, [key]);
  const startMoving = useCallback(() => {
    const now = performance.now();
    if (now - movedAt.current < TWICE_MS) return false;
    movedAt.current = now;
    return true;
  }, []);
  const show = useCallback((next: Place, replace: boolean, dropViews = 0) => {
    if (!startMoving()) return false;
    changeView(() => navigate({ pathname, search, hash }, { replace, state: { ...state, chatZalo: next } }), dropViews);
    return true;
  }, [startMoving, navigate, pathname, search, hash, state]);

  const back = useCallback(() => {
    if (place) { if (startMoving()) backOneView(navigate); }
    else if (!phone) setWide(now => ({ ...now, view: now.view === 'profile' ? 'chat' : 'list' }));
  }, [place, phone, startMoving, navigate]);
  /** Trả false khi là cú bấm thừa, màn không đổi. */
  const openChat = useCallback((id: string): boolean => {
    // Đang trong một cuộc chat mà mở cuộc khác thì thay chỗ, để bấm quay lại là về danh sách. Đang ở hồ sơ thì bỏ cả nấc hồ sơ.
    if (phone || place) return show({ id, profile: false }, !!place, place?.profile ? 1 : 0);
    setWide({ view: 'chat', id });
    return true;
  }, [phone, place, show]);
  const openProfile = useCallback(() => {
    if (!place) { if (!phone) setWide(now => ({ ...now, view: now.view === 'profile' ? 'chat' : 'profile' })); }
    else if (place.profile) back(); // khung máy tính: nút «Hồ sơ» bật tắt
    else show({ id: place.id, profile: true }, false);
  }, [phone, place, show, back]);

  const intoHistory = useStableCallback(() => {
    if (!phone || wide.view === 'list') return;
    if (!place && wide.id) show({ id: wide.id, profile: false }, false);
    setWide({ view: 'list' });
  });
  useLayoutEffect(() => intoHistory(), [phone, intoHistory]);

  return { view, id: place?.id, openChat, openProfile, back };
}
