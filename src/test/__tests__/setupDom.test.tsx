// @vitest-environment jsdom
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';

const returnFocus = vi.fn();

// Hàm mà `beforeAll` trả về chạy sau mọi `afterAll`, kể cả của src/test/setupDom.ts, và ngay trước khi vitest dọn
// jsdom. Chỉ ở đây mới thấy được tệp setup có chờ hẹn giờ 0 ms của Radix hay không.
beforeAll(() => () => {
  vi.useRealTimers();
  expect(returnFocus).toHaveBeenCalledTimes(1);
});

// Tệp kết thúc ngay sau cleanup và vẫn bật fake timers: phần chờ phải dùng hẹn giờ thật, không được treo.
afterAll(() => {
  cleanup();
  expect(returnFocus).not.toHaveBeenCalled();
  vi.useFakeTimers();
});

it('hộp thoại còn mở khi tệp test kết thúc', () => {
  render(
    <Dialog open>
      <DialogContent onCloseAutoFocus={returnFocus}>
        <DialogTitle>Hộp thoại</DialogTitle>
        <DialogDescription>Gỡ khỏi trang ở afterAll</DialogDescription>
      </DialogContent>
    </Dialog>,
  );
  expect(screen.getByRole('dialog')).toBeTruthy();
});
