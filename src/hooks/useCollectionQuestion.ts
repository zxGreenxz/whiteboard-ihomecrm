import { useCallback, useState } from 'react';

/** Đóng khoá thao tác ngay nhưng giữ nguyên chữ cho tới khi hộp thu tiền khuất hẳn. */
export function useCollectionQuestion<T>() {
  const [state, setState] = useState<{ open: boolean; content: T | null }>({ open: false, content: null });
  const ask = useCallback((question: T | null) => {
    setState(previous => question === null
      ? { ...previous, open: false }
      : { content: question, open: true });
  }, []);
  return [state.content, ask, state.open] as const;
}
