import { useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';

// Mỗi lần mở chỉ thêm một mục lịch sử để Back đóng tìm kiếm. Chỉ lưu chuỗi
// khi bấm kết quả, trong state của router để tên/SĐT không xuất hiện trên URL.
export function useHomeSearchState() {
  const { pathname, search, hash, state } = useLocation();
  const navigate = useNavigate();
  const saved = typeof state?.homeSearch === 'string' ? state.homeSearch : null;
  const isOpen = saved !== null;
  const [text, setText] = useState<string>(saved ?? '');
  const query = useDebouncedValue(text, 350);
  // Focus và nhập có thể đến trước khi router kịp render. Chặn đẩy/lùi hai lần.
  const requested = useRef(isOpen);
  useLayoutEffect(() => {
    requested.current = isOpen;
    if (!isOpen) setText('');
    else if (saved) setText(saved);
  }, [isOpen, saved]);

  const open = () => {
    if (requested.current) return;
    requested.current = true;
    navigate({ pathname, search, hash }, { state: { ...state, homeSearch: '' } });
  };

  const close = () => {
    if (!requested.current) return;
    requested.current = false;
    navigate(-1);
  };

  const saveBeforeLeaving = () => {
    if (text === saved) return;
    navigate({ pathname, search, hash }, { replace: true, state: { ...state, homeSearch: text } });
  };

  return { isOpen, text, query, setText, open, close, saveBeforeLeaving };
}
