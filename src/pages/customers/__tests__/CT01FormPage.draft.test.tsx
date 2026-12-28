// @vitest-environment jsdom
// 28/12/2026, thử trên trình duyệt thật: lưu tờ khai hỏng là ô vừa gõ bị xoá trắng, nên câu báo «giữ nguyên thông tin rồi
// bấm lưu lại» không làm được. react-hook-form chỉ theo dõi «đã sửa» khi có nơi đọc nó trong lượt vẽ; form chỉ đọc trong
// effect nên luôn thấy «chưa sửa» và điền lại từ hồ sơ khách. Trước đây việc khoá form che mất lỗi này.
import { cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FinancialWorkflowError, RepeatableWriteUnknownError } from '@/lib/financialWorkflowError';

const io = vi.hoisted(() => ({
  save: vi.fn(),
  customer: { id: 'c1', full_name: 'Khách An', date_of_birth: '1990-01-01', gender: 'Nam', id_number: '000000000001' },
}));
vi.mock('react-router-dom', () => ({ useParams: () => ({ id: 'c1' }), useNavigate: () => vi.fn() }));
vi.mock('@/hooks/useCustomers', () => ({ useCustomer: () => ({ data: io.customer, isLoading: false, isError: false, refetch: vi.fn() }) }));
// Cờ «đang lưu» phải bật rồi tắt thật: chính lúc nó tắt form mới điền lại.
vi.mock('@/hooks/useCT01Declarations', async () => {
  const { useState } = await import('react');
  return {
    useCreateCT01Declaration: () => {
      const [isPending, setPending] = useState(false);
      return { isPending, mutateAsync: async (input: unknown) => { setPending(true); try { return await io.save(input); } finally { setPending(false); } } };
    },
  };
});
vi.mock('@/components/customers/CT01PrintLayout', () => ({ default: () => null }));
import CT01FormPage from '../CT01FormPage';

// Tờ khai thật rất nhiều ô nên máy bận có thể quá 5 giây. Quá hạn thì phần còn lại vẫn chạy và bấm lẫn sang ca sau.
vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 10_000 });
const authority = () => screen.getByPlaceholderText('Nhập cơ quan đăng ký cư trú') as HTMLInputElement;
const saveButton = () => screen.getByText('Lưu phiếu CT01') as HTMLButtonElement;
const print = vi.fn();
vi.stubGlobal('print', print);
afterEach(() => { cleanup(); io.save.mockReset(); print.mockReset(); });

it.each([
  ['chưa rõ kết quả', () => new RepeatableWriteUnknownError('lưu tờ khai CT01', new TypeError('Load failed'), [{ id: 'ct01-1', label: 'Mã tờ khai' }])],
  ['máy chủ từ chối', () => new FinancialWorkflowError('Chưa lưu được tờ khai.', 'failure', [])],
])('%s: giữ chữ vừa gõ và bấm lưu lại gửi đúng nội dung đó', async (_case, failure) => {
  io.save.mockRejectedValueOnce(failure()).mockResolvedValueOnce({ id: 'ct01-1' });
  render(<CT01FormPage />);
  fireEvent.change(authority(), { target: { value: 'Công an phường A' } });
  fireEvent.click(saveButton());
  await waitFor(() => expect(document.querySelector('p[role="alert"]')?.textContent).toMatch(/^Chưa/));
  await waitFor(() => expect(saveButton().disabled).toBe(false));
  expect(authority().value).toBe('Công an phường A');
  fireEvent.click(saveButton());
  await waitFor(() => expect(io.save).toHaveBeenCalledTimes(2));
  expect(io.save.mock.calls[1]).toEqual(io.save.mock.calls[0]);
  // Lệnh in hẹn trễ 0,1 giây: đợi nó xong để không rơi sang ca sau.
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
});

it('lưu xong thì tờ khai trở về theo hồ sơ khách: lỡ bấm lưu lần nữa không tạo tờ thứ hai y hệt', async () => {
  io.save.mockResolvedValue({ id: 'ct01-1' });
  render(<CT01FormPage />);
  for (const text of ['Công an phường A', 'Công an phường B']) {
    fireEvent.change(authority(), { target: { value: text } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(authority().value).toBe(''));
    expect(screen.getByDisplayValue('Khách An')).toBeTruthy();
  }
  expect(io.save).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(print).toHaveBeenCalledTimes(2));
  expect(screen.getByText('Chỉ in')).toBeTruthy();
});

it('mở tờ khai của khách khác: bắt đầu từ hồ sơ khách đó, không mang chữ đang gõ của khách trước sang', () => {
  const an = io.customer;
  const { rerender } = render(<CT01FormPage />);
  fireEvent.change(authority(), { target: { value: 'Công an phường A' } });
  io.customer = { ...an, id: 'c2', full_name: 'Khách Bình' };
  rerender(<CT01FormPage />);
  io.customer = an;
  expect(authority().value).toBe('');
  expect(screen.getByDisplayValue('Khách Bình')).toBeTruthy();
});
