// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { SignatureEditor } from '../SignatureEditor';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('chỉ xuất ảnh từ bản nháp đang chọn, không gửi tệp ra ngoài', () => {
  const ctx = { clearRect: vi.fn(), fillText: vi.fn() };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  const snapshot = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AA==');
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const request = vi.spyOn(window, 'fetch');
  render(<SignatureEditor />);
  const tab = (name: string) => fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0 });
  const active = () => within(document.querySelector<HTMLElement>('[role="tabpanel"][data-state="active"]')!);
  const download = () => active().getByRole<HTMLButtonElement>('button', { name: 'Tải PNG' });
  expect(download().disabled).toBe(true);
  const input = screen.getByLabelText('Chọn ảnh chữ ký');
  fireEvent.change(input, { target: { files: [new File(['bad'], 'bad.pdf', { type: 'application/pdf' })] } });
  expect(screen.getByRole('alert').textContent).toContain('PNG');
  expect(download().disabled).toBe(true);
  tab('Nhập chữ');
  fireEvent.change(screen.getByLabelText('Nội dung chữ ký'), { target: { value: 'Mẫu' } });
  expect(ctx.fillText).toHaveBeenCalledWith('Mẫu', 600, 240, expect.any(Number));
  tab('Vẽ chữ ký');
  expect(download().disabled).toBe(true);
  tab('Nhập chữ');
  fireEvent.click(download());
  expect(snapshot).toHaveBeenCalledWith('image/png');
  expect(click).toHaveBeenCalledOnce();
  fireEvent.click(active().getByRole('button', { name: 'Làm lại' }));
  expect(download().disabled).toBe(true);
  expect(request).not.toHaveBeenCalled();
});
