// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLongPress } from '../useLongPress';

type RowProps = { onOpen?: (at: { x: number; y: number }, pressed: Element) => void; onClick?: () => void; leave?: () => boolean };
const Row = ({ onOpen, onClick, leave }: RowProps) => (
  <button type="button" onClick={onClick} {...useLongPress(onOpen, leave)}>Dòng</button>
);
const touch = { pointerType: 'touch', isPrimary: true, clientX: 20, clientY: 30 };
/** jsdom chưa có PointerEvent đủ trường, nên gắn tay các trường cần đọc. */
const pointer = (name: 'pointerdown' | 'pointermove' | 'pointerup', init: Record<string, unknown> = touch) => {
  const event = new MouseEvent(name, { bubbles: true, cancelable: true });
  for (const [key, value] of Object.entries(init)) Object.defineProperty(event, key, { value });
  fireEvent(screen.getByRole('button'), event);
};

describe('useLongPress', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { cleanup(); vi.runAllTimers(); vi.useRealTimers(); });

  it('giữ đủ lâu thì mở menu và cú chạm lúc nhấc tay không bấm trúng dòng', () => {
    const onOpen = vi.fn(), onClick = vi.fn();
    render(<Row onOpen={onOpen} onClick={onClick} />);
    pointer('pointerdown');
    vi.advanceTimersByTime(400);
    expect(onOpen).toHaveBeenCalledWith({ x: 20, y: 30 }, screen.getByRole('button'));
    pointer('pointerup');
    fireEvent.click(screen.getByRole('button'));
    expect(onClick).not.toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    fireEvent.click(screen.getByRole('button'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('nhấc tay rồi bấm ngay một việc thì vẫn ăn', () => {
    const onClick = vi.fn();
    render(<Row onOpen={vi.fn()} onClick={onClick} />);
    pointer('pointerdown'); vi.advanceTimersByTime(400); pointer('pointerup');
    vi.advanceTimersByTime(150);
    pointer('pointerdown'); pointer('pointerup');
    fireEvent.click(screen.getByRole('button'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('chạm nhanh, đang cuộn, hoặc giữ chuột trái thì không mở', () => {
    const onOpen = vi.fn(), onClick = vi.fn();
    render(<Row onOpen={onOpen} onClick={onClick} />);
    pointer('pointerdown'); vi.advanceTimersByTime(200); pointer('pointerup'); vi.advanceTimersByTime(400);
    pointer('pointerdown'); pointer('pointermove', { ...touch, clientY: 60 }); vi.advanceTimersByTime(400);
    pointer('pointerdown', { ...touch, pointerType: 'mouse' }); vi.advanceTimersByTime(400);
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('Android báo chuột phải ngay sau khi giữ thì menu chỉ mở một lần', () => {
    const onOpen = vi.fn();
    render(<Row onOpen={onOpen} onClick={vi.fn()} />);
    pointer('pointerdown'); vi.advanceTimersByTime(400);
    fireEvent.contextMenu(screen.getByRole('button'), { clientX: 21, clientY: 31 });
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('chuột phải mở tại chỗ bấm; không có menu thì để nguyên cho trình duyệt', () => {
    const onOpen = vi.fn();
    const { rerender } = render(<Row onOpen={onOpen} onClick={vi.fn()} />);
    expect(fireEvent.contextMenu(screen.getByRole('button'), { clientX: 5, clientY: 6 })).toBe(false);
    expect(onOpen).toHaveBeenCalledWith({ x: 5, y: 6 }, screen.getByRole('button'));
    rerender(<Row onClick={vi.fn()} />);
    expect(fireEvent.contextMenu(screen.getByRole('button'), { clientX: 5, clientY: 6 })).toBe(true);
  });

  it('nơi gọi nhường được menu của trình duyệt, ví dụ khi đang bôi đen chữ', () => {
    const onOpen = vi.fn();
    render(<Row onOpen={onOpen} leave={() => true} />);
    expect(fireEvent.contextMenu(screen.getByRole('button'), { clientX: 5, clientY: 6 })).toBe(true);
    expect(onOpen).not.toHaveBeenCalled();
  });
});
