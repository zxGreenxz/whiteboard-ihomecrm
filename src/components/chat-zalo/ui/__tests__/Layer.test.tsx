// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Pin } from 'lucide-react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatMenu, ChatScreen, ChatSheet, ConfirmSheet, MenuRow } from '../Layer';

const phoneScreen = (phone: boolean) => vi.stubGlobal('matchMedia', (query: string) => ({
  matches: phone && query.includes('767'), media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(),
}));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('lớp nổi của Chat Zalo', () => {
  it.each([[true, 'dt'], [false, 'mt']] as const)('mang lớp gốc nên không mất màu, điện thoại %s', (phone, name) => {
    phoneScreen(phone);
    render(<ChatSheet open onClose={vi.fn()} title="Nick Zalo">Nội dung</ChatSheet>);
    expect(screen.getByRole('dialog', { name: 'Nick Zalo' }).closest('.cz.lop')?.classList.contains(name)).toBe(true);
  });

  it('điện thoại là màn trọn có nút quay lại, máy tính là hộp có nút đóng', () => {
    const onClose = vi.fn();
    phoneScreen(true);
    const { unmount } = render(<ChatScreen open onClose={onClose} title="Mẫu tin" backLabel="Về danh sách">Thân</ChatScreen>);
    expect(screen.getByRole('dialog', { name: 'Mẫu tin' }).className).toBe('man');
    fireEvent.click(screen.getByRole('button', { name: 'Về danh sách' }));
    unmount();
    phoneScreen(false);
    render(<ChatScreen open onClose={onClose} title="Mẫu tin" box="tam hop-lon" bare>Thân</ChatScreen>);
    expect(screen.getByRole('dialog', { name: 'Mẫu tin' }).className).toBe('tam hop-lon');
    fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('bấm một việc thì đóng menu rồi mới làm, và nút vừa bấm lại được trỏ vào', async () => {
    const steps: string[] = [];
    const Host = () => {
      const [open, setOpen] = useState(false);
      return <>
        <button type="button" onClick={() => setOpen(true)}>Mở</button>
        <ChatMenu open={open} onClose={() => { steps.push('đóng'); setOpen(false); }} label="Việc với cuộc chat này" at={{ x: 10, y: 10 }}>
          <MenuRow icon={Pin} label="Ghim lên đầu" onSelect={() => steps.push('ghim')} />
        </ChatMenu>
      </>;
    };
    render(<Host />);
    const opener = screen.getByRole('button', { name: 'Mở' });
    opener.focus(); fireEvent.click(opener);
    fireEvent.click(screen.getByRole('button', { name: 'Ghim lên đầu' }));
    expect(steps).toEqual(['đóng', 'ghim']);
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('đóng hộp hỏi nằm trong một hộp khác thì con trỏ về đúng ô đang gõ dở', async () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const Host = () => {
      const [asking, setAsking] = useState(false);
      return (
        <ChatScreen open onClose={() => setAsking(true)} title="Sửa mẫu tin">
          <input aria-label="Tên mẫu" />
          <ConfirmSheet open={asking} title="Bỏ phần đang sửa?" body="Chữ vừa gõ sẽ mất." confirm="Bỏ" onConfirm={vi.fn()} onClose={() => setAsking(false)} />
        </ChatScreen>
      );
    };
    render(<Host />);
    const field = screen.getByLabelText('Tên mẫu');
    field.focus(); fireEvent.keyDown(field, { key: 'Escape' });
    fireEvent.click(await screen.findByRole('button', { name: 'Thôi, để vậy' }));
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('đang làm dở thì phím Esc không làm mất hộp', () => {
    const onClose = vi.fn();
    const { rerender } = render(<ConfirmSheet open busy title="Tháo hồ sơ?" body="Hồ sơ vẫn còn." confirm="Tháo hồ sơ" onConfirm={vi.fn()} onClose={onClose} />);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    rerender(<ConfirmSheet open title="Tháo hồ sơ?" body="Hồ sơ vẫn còn." confirm="Tháo hồ sơ" onConfirm={vi.fn()} onClose={onClose} />);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
