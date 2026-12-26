// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ForgotPassword from './ForgotPassword';
import ResetPassword from './ResetPassword';

const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } }),
}));
const forgot = vi.hoisted(() => vi.fn());
const reset = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/supabase/client', () => ({ supabase: { auth } }));
vi.mock('@/hooks/useAuth', () => ({
  useForgotPassword: () => ({ mutate: forgot }),
  useResetPassword: () => ({ mutate: reset }),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function mount(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="/login" element={<h1>Đăng nhập</h1>} />
      </Routes>
    </MemoryRouter>,
  );
}

async function follow(name: string, href: string) {
  const link = await screen.findByRole('link', { name });
  expect(link.getAttribute('href')).toBe(href);
  expect(link.querySelector('button, a, [tabindex]')).toBeNull();
  fireEvent.click(link);
}

describe('Điều hướng khôi phục mật khẩu', () => {
  it('trở về đăng nhập mà không gửi biểu mẫu', async () => {
    mount('/forgot-password');
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'qa@example.invalid' } });
    await follow('Quay lại đăng nhập', '/login');
    expect(screen.getByRole('heading', { name: 'Đăng nhập' })).toBeTruthy();
    expect(forgot).not.toHaveBeenCalled();
  });

  it('quay lại sau khi đã yêu cầu email, không gửi thêm', async () => {
    forgot.mockImplementationOnce((_, options) => options.onSuccess());
    mount('/forgot-password');
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'qa@example.invalid' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi link đặt lại' }));
    expect(screen.getByRole('button', { name: 'Gửi lại email' })).toBeTruthy();
    await follow('Quay lại đăng nhập', '/login');
    expect(forgot).toHaveBeenCalledTimes(1);
  });

  it('liên kết hết hạn cho phép yêu cầu lại', async () => {
    auth.getSession.mockResolvedValueOnce({ data: { session: null } });
    mount('/reset-password');
    await follow('Yêu cầu link mới', '/forgot-password');
    expect(screen.getByLabelText('Email')).toBeTruthy();
    expect(forgot).not.toHaveBeenCalled();
  });

  it('đọc đúng tên và điều khiển riêng từng ô mật khẩu mà không gửi biểu mẫu', async () => {
    auth.getSession.mockResolvedValueOnce({ data: { session: {} } });
    mount('/reset-password');
    const password = await screen.findByLabelText<HTMLInputElement>('Mật khẩu mới');
    const confirm = screen.getByLabelText<HTMLInputElement>('Xác nhận mật khẩu');
    for (const field of [password, confirm]) fireEvent.change(field, { target: { value: 'DemoOnly123' } });
    for (const [name, field, other] of [
      ['mật khẩu mới', password, confirm],
      ['mật khẩu xác nhận', confirm, password],
    ] as const) {
      const button = screen.getByRole('button', { name: 'Hiện ' + name });
      expect(button.getAttribute('aria-controls')).toBe(field.id);
      expect(field.type).toBe('password');
      fireEvent.click(button);
      expect(field.type).toBe('text');
      expect(other.type).toBe('password');
      fireEvent.click(screen.getByRole('button', { name: 'Ẩn ' + name }));
      expect(field.type).toBe('password');
      expect(field.value).toBe('DemoOnly123');
    }
    expect(reset).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Đặt mật khẩu mới' }));
    expect(reset).toHaveBeenCalledTimes(1);
    expect(reset.mock.calls[0][0]).toEqual({ password: 'DemoOnly123' });
  });

  it.each([false, true])('về đăng nhập, không đổi mật khẩu khi có phiên = %s', async (valid) => {
    auth.getSession.mockResolvedValueOnce({ data: { session: valid ? {} : null } });
    mount('/reset-password');
    await follow('Quay lại đăng nhập', '/login');
    expect(screen.getByRole('heading', { name: 'Đăng nhập' })).toBeTruthy();
    expect(reset).not.toHaveBeenCalled();
  });
});
