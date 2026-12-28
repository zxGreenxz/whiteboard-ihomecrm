import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { backOneView } from './backLevels';

export type ChatView = 'list' | 'chat' | 'profile';
interface Place { id: string; profile: boolean }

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
 */
export function useChatView(phone: boolean) {
  const { pathname, search, hash, state, key } = useLocation();
  const navigate = useNavigate();
  const [wide, setWide] = useState<ChatView>('list');
  const place = phone ? readPlace(state) : null;
  const view: ChatView = !phone ? wide : !place ? 'list' : place.profile ? 'profile' : 'chat';
  // Bấm hai lần liền trước khi kịp đổi màn thì chỉ tính một.
  const leaving = useRef(false);
  useLayoutEffect(() => { leaving.current = false; }, [key]);

  const openChat = useCallback((id: string) => {
    setWide('chat');
    // Đang trong một cuộc chat mà mở cuộc khác thì thay chỗ, để bấm quay lại là về danh sách.
    if (phone) navigate({ pathname, search, hash }, { replace: view !== 'list', state: { ...state, chatZalo: { id, profile: false } } });
  }, [phone, navigate, pathname, search, hash, state, view]);
  const openProfile = useCallback(() => {
    if (!phone) setWide(now => (now === 'profile' ? 'chat' : 'profile'));
    else if (place) navigate({ pathname, search, hash }, { state: { ...state, chatZalo: { id: place.id, profile: true } } });
  }, [phone, navigate, pathname, search, hash, state, place]);
  const back = useCallback(() => {
    if (!phone) { setWide(now => (now === 'profile' ? 'chat' : 'list')); return; }
    if (view === 'list' || leaving.current) return;
    leaving.current = true;
    backOneView(navigate);
  }, [phone, navigate, view]);

  return { view, id: place?.id, openChat, openProfile, back };
}
