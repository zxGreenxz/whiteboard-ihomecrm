import { useEffect, useState } from 'react';

/**
 * Bảng chính mở một trang từ ô hoặc từ một dòng thì đặt sẵn khoá `flt:…` trong sessionStorage để trang hiện đúng thứ vừa
 * bấm, đóng khung là gỡ (framePlan.ts). Mở trang cách khác thì không có khoá: trả null, trang như thường.
 * Dùng cho bộ lọc chỉ nhận lúc mở, không tự nhớ lại; bộ lọc tự nhớ thì dùng `usePersistedState`.
 */
export function openedWith(key: string): string | null {
  let value: unknown = null;
  try {
    value = JSON.parse(sessionStorage.getItem(key) ?? 'null');
  } catch { /* Trình duyệt chặn kho lưu, hoặc giá trị hỏng: mở trang như thường, không đặt sẵn bộ lọc. */ }
  return typeof value === 'string' ? value : null;
}

/**
 * Như `openedWith`, dành cho hộp hoặc ngăn trang tự bật lên: đọc xong thì gỡ khoá, để đi sang trang khác trong khung rồi
 * quay lại không bật lên lần nữa.
 */
export function useOpenedOnce(key: string): string | null {
  const [value] = useState(() => openedWith(key));
  useEffect(() => forgetOpened(key), [key]);
  return value;
}

export function forgetOpened(key: string): void {
  try { sessionStorage.removeItem(key); } catch { /* Kho lưu bị chặn thì cũng không có gì để gỡ. */ }
}
