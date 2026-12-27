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
    fireEvent.change(screen.getByLabelText('Email đăng nhập'), { target: { value: 'qa@example.invalid' } });
    await follow('Quay lại đăng nhập', '/login');
    expect(screen.getByRole('heading', { name: 'Đăng nhập' })).toBeTruthy();
    expect(forgot).not.toHaveBeenCalled();
  });

  it('quay lại sau khi đã yêu cầu email, không gửi thêm', async () => {
    forgot.mockImplementationOnce((_, options) => options.onSuccess());
    mount('/forgot-password');
    fireEvent.change(screen.getByLabelText('Email đăng nhập'), { target: { value: 'qa@example.invalid' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi yêu cầu qua email' }));
    expect(screen.getByRole('button', { name: 'Sửa địa chỉ email' })).toBeTruthy();
    await follow('Quay lại đăng nhập', '/login');
    expect(forgot).toHaveBeenCalledTimes(1);
  });

  it.each(['nhanvien', '0900000000', 'nv@username.ihomecrm.local', '0900000000@PHONE.IHOMECRM.LOCAL'])(
    'hướng dẫn nhờ người có quyền đặt lại cho %s, không gửi email',
    (value) => {
      mount('/forgot-password');
      const field = screen.getByLabelText('Email đăng nhập');
      expect(screen.getByText(/chủ công ty hoặc quản trị hệ thống/)).toBeTruthy();
      fireEvent.change(field, { target: { value } });
      fireEvent.click(screen.getByRole('button', { name: 'Gửi yêu cầu qua email' }));
      expect(screen.getByRole('alert').textContent).toContain('số điện thoại');
      expect(field.getAttribute('aria-invalid')).toBe('true');
      expect(field.getAttribute('aria-describedby')).toContain('email-error');
      expect(forgot).not.toHaveBeenCalled();
    },
  );

  it.each(['', 'qa@example', 'qa@example..invalid'])('không gửi yêu cầu khi email thiếu hoặc sai định dạng (%s)', (value) => {
    mount('/forgot-password');
    const field = screen.getByLabelText('Email đăng nhập');
    fireEvent.change(field, { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi yêu cầu qua email' }));
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(forgot).not.toHaveBeenCalled();
  });

  it('xử lý lỗi tại chỗ, không tiết lộ phản hồi về tài khoản và cho sửa địa chỉ', () => {
    forgot.mockImplementationOnce((_, options) => options.onError(new Error('User not found')));
    mount('/forgot-password');
    const field = screen.getByLabelText('Email đăng nhập');
    fireEvent.change(field, { target: { value: 'qa@example.invalid' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi yêu cầu qua email' }));
    expect(screen.getByRole('alert').textContent).toContain('chủ công ty hoặc quản trị hệ thống');
    expect(screen.getByRole('alert').textContent).toContain('Nếu bạn là chủ công ty, hãy liên hệ quản trị hệ thống.');
    expect(screen.queryByText(/User not found/)).toBeNull();
    fireEvent.change(field, { target: { value: 'qa2@example.invalid' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(forgot).toHaveBeenCalledTimes(1);
  });

  it('xác nhận đã yêu cầu, chỉ kiểm tra thư và không tự gửi lại khi sửa email', () => {
    forgot.mockImplementationOnce((_, options) => options.onSuccess());
    mount('/forgot-password');
    fireEvent.change(screen.getByLabelText('Email đăng nhập'), { target: { value: ' qa@example.invalid ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi yêu cầu qua email' }));
    expect(forgot).toHaveBeenCalledWith({ email: 'qa@example.invalid' }, expect.anything());
    expect(screen.getByRole('status').textContent).toContain('thư rác');
    expect(screen.getByText(/chủ công ty hoặc quản trị hệ thống/)).toBeTruthy();
    expect(screen.queryByText(/bạn sẽ nhận được/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Sửa địa chỉ email' }));
    expect(screen.getByLabelText('Email đăng nhập')).toBeTruthy();
    expect(forgot).toHaveBeenCalledTimes(1);
  });

  it('liên kết hết hạn cho phép yêu cầu lại', async () => {
    auth.getSession.mockResolvedValueOnce({ data: { session: null } });
    mount('/reset-password');
    await follow('Yêu cầu link mới', '/forgot-password');
    expect(screen.getByLabelText('Email đăng nhập')).toBeTruthy();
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
