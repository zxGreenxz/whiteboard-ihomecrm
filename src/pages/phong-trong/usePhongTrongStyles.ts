import { useInsertionEffect } from 'react';
import css from './phongTrong.css?inline';

let users = 0;
let sheet: HTMLStyleElement | undefined;

/**
 * Gắn kiểu dáng của trang Phòng trống trong lúc màn đang mở, rời màn thì gỡ.
 *
 * phongTrong.css có luật cho cả `body` (phông, nền) và nhiều tên lớp chung (`.btn`, `.app`). Import thẳng tệp .css thì Vite
 * gắn nó ngay lúc TẢI mã: chỉ rê chuột qua «SALE PHÒNG» là màn đang xem đổi phông và nền, và ra khỏi Sale phòng rồi các màn
 * khác vẫn mang phông đó tới khi tải lại trang.
 */
export function usePhongTrongStyles(): void {
  useInsertionEffect(() => {
    if (users === 0) {
      sheet = document.createElement('style');
      sheet.textContent = css;
      document.head.append(sheet);
    }
    users += 1;
    return () => {
      users -= 1;
      if (users === 0) sheet?.remove();
    };
  }, []);
}
