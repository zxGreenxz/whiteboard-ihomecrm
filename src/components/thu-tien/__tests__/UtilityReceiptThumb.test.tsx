// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { UtilityReceiptThumb } from '../UtilityReceiptThumb';

vi.mock('@/components/ui/storage-image', () => ({
  StorageImage: ({ value, loading }: { value: string; loading: string }) =>
    <img alt="Đã xin ký" src={value} loading={loading as 'eager'} />,
}));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('chỉ xin ký ảnh gần màn hình, bấm xem vẫn mở đúng danh sách', () => {
  let enter!: (el: Element) => void;
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: (entries: Partial<IntersectionObserverEntry>[]) => void) {
      enter = target => callback([{ target, isIntersecting: true }]);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const open = vi.fn();
  const images = ['a.jpg', 'b.jpg'];
  const view = render(<UtilityReceiptThumb attachments={images} onView={open} />);
  expect(screen.queryByRole('img')).toBeNull();
  act(() => enter(view.container.querySelector('[data-receipt-placeholder]')!));
  expect(screen.getByRole('img').getAttribute('loading')).toBe('eager');
  fireEvent.click(screen.getByRole('button'));
  expect(open).toHaveBeenCalledWith(images);
  view.rerender(<UtilityReceiptThumb attachments={['c.jpg']} onView={open} />);
  expect(screen.queryByRole('img')).toBeNull();
});

it('trình duyệt không hỗ trợ theo dõi vùng nhìn vẫn xem được ảnh', () => {
  render(<UtilityReceiptThumb attachments={['a.jpg']} onView={vi.fn()} />);
  expect(screen.getByRole('img').getAttribute('src')).toBe('a.jpg');
});
