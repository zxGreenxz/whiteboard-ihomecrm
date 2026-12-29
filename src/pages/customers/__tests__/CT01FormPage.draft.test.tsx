// @vitest-environment jsdom
// 28/12/2026, thử trên trình duyệt thật: lưu tờ khai hỏng là ô vừa gõ bị xoá trắng, nên câu báo «giữ nguyên thông tin rồi
// bấm lưu lại» không làm được. react-hook-form chỉ theo dõi «đã sửa» khi có nơi đọc nó trong lượt vẽ; form chỉ đọc trong
// effect nên luôn thấy «chưa sửa» và điền lại từ hồ sơ khách. Trước đây việc khoá form che mất lỗi này.
import { act, cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FinancialWorkflowError, RepeatableWriteUnknownError } from '@/lib/financialWorkflowError';
import { toCT01FormData, type CT01FormValues } from '@/lib/ct01Validation';

const an = { id: 'c1', full_name: 'Khách An', date_of_birth: '1990-01-01', gender: 'Nam', id_number: '000000000001' };
const binh = { ...an, id: 'c2', full_name: 'Khách Bình' };
const io = vi.hoisted(() => ({
  save: vi.fn(), printed: [] as unknown[], refetch: vi.fn(),
  id: 'c1', query: {} as { data?: unknown; isError: boolean },
}));
vi.mock('react-router-dom', () => ({ useParams: () => ({ id: io.id }), useNavigate: () => vi.fn() }));
vi.mock('@/hooks/useCustomers', () => ({ useCustomer: () => ({ isLoading: false, refetch: io.refetch, ...io.query }) }));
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
// Bản in thật nhận đúng dữ liệu này: ghi lại để so với nội dung đã lưu.
vi.mock('@/components/customers/CT01PrintLayout', async () => {
  const { forwardRef } = await import('react');
  return { default: forwardRef<HTMLDivElement, { data: unknown }>((props, _ref) => { io.printed.push(props.data); return null; }) };
});
import CT01FormPage from '../CT01FormPage';

// Tờ khai thật rất nhiều ô nên máy bận có thể quá 5 giây. Quá hạn thì phần còn lại vẫn chạy và bấm lẫn sang ca sau.
vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 10_000 });
const authority = () => screen.getByPlaceholderText('Nhập cơ quan đăng ký cư trú') as HTMLInputElement;
const saveButton = () => screen.getByText('Lưu phiếu CT01') as HTMLButtonElement;
const type = (text: string) => fireEvent.change(authority(), { target: { value: text } });
const open = (customer: typeof an) => { io.id = customer.id; io.query = { data: customer, isError: false }; };
/** Lệnh lưu treo tới khi test cho trả lời, như mạng chậm thật. */
const slowSave = () => {
  let answer!: { ok: (value: unknown) => void; no: (reason: unknown) => void };
  io.save.mockImplementationOnce(() => new Promise((ok, no) => { answer = { ok, no }; }));
  return {
    succeed: () => act(async () => { answer.ok({ id: 'ct01-1' }); await Promise.resolve(); }),
    fail: (reason: unknown) => act(async () => { answer.no(reason); await Promise.resolve(); }),
  };
};
const afterPrintDelay = () => act(async () => { await new Promise(done => setTimeout(done, 200)); });
const print = vi.fn();
vi.stubGlobal('print', print);
open(an);
afterEach(() => { cleanup(); io.save.mockReset(); io.refetch.mockReset(); print.mockReset(); io.printed.length = 0; open(an); });

it.each([
  ['chưa rõ kết quả', () => new RepeatableWriteUnknownError('lưu tờ khai CT01', new TypeError('Load failed'), [{ id: 'ct01-1', label: 'Mã tờ khai' }])],
  ['máy chủ từ chối', () => new FinancialWorkflowError('Chưa lưu được tờ khai.', 'failure', [])],
])('%s: giữ chữ vừa gõ, bấm lưu lại gửi và in đúng nội dung đó', async (_case, failure) => {
  const first = slowSave();
  render(<CT01FormPage />);
  type('Công an phường A');
  fireEvent.click(saveButton());
  await screen.findByText('Đang xử lý...');
  await first.fail(failure());
  await waitFor(() => expect(document.querySelector('p[role="alert"]')?.textContent).toMatch(/^Chưa/));
  await waitFor(() => expect(saveButton().disabled).toBe(false));
  expect(authority().value).toBe('Công an phường A');
  io.save.mockResolvedValueOnce({ id: 'ct01-1' });
  fireEvent.click(saveButton());
  await waitFor(() => expect(io.save).toHaveBeenCalledTimes(2));
  expect(io.save.mock.calls[1]).toEqual(io.save.mock.calls[0]);
  // Lệnh in hẹn trễ 0,1 giây: đợi nó xong để không rơi sang ca sau.
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  expect(toCT01FormData(io.printed.at(-1) as CT01FormValues)).toEqual(io.save.mock.calls[1][0].data);
});

it('chưa rõ đã lưu tờ khai chưa: giữ chữ vừa gõ, kéo câu báo vào tầm mắt, khoá form mà không nói đang xử lý', async () => {
  const first = slowSave();
  const scroll = vi.fn();
  HTMLElement.prototype.scrollIntoView = scroll;
  const { rerender } = render(<CT01FormPage />);
  type('Công an phường A');
  fireEvent.click(saveButton());
  await screen.findByText('Đang xử lý...');
  await first.fail(new FinancialWorkflowError('Chưa xác nhận tờ khai.', 'unknown', [{ id: 'ct01-1', label: 'Tờ khai cần đối chiếu' }]));
  await waitFor(() => expect(saveButton().disabled).toBe(true));
  expect(scroll.mock.contexts).toEqual([document.querySelector('p[role="alert"]')]);
  expect(authority().matches(':disabled')).toBe(true);
  // Hồ sơ khách đọc lại xong cũng không điền đè lên tờ khai đang phải đối chiếu.
  io.query = { data: { ...an, phone: '0900000009' }, isError: false };
  rerender(<CT01FormPage />);
  expect(authority().value).toBe('Công an phường A');
  expect(io.save).toHaveBeenCalledTimes(1);
});

it('lưu xong thì tờ khai trở về theo hồ sơ khách: lỡ bấm lưu lần nữa không tạo tờ thứ hai y hệt', async () => {
  io.save.mockResolvedValue({ id: 'ct01-1' });
  render(<CT01FormPage />);
  for (const text of ['Công an phường A', 'Công an phường B']) {
    type(text);
    fireEvent.click(saveButton());
    await waitFor(() => expect(authority().value).toBe(''));
    expect(screen.getByDisplayValue('Khách An')).toBeTruthy();
  }
  expect(io.save).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(print).toHaveBeenCalledTimes(2));
  expect(screen.getByText('Chỉ in')).toBeTruthy();
  expect(io.printed.at(-1)).toMatchObject({ registration_authority: 'Công an phường B' });
});

it('mở tờ khai của khách khác: không mang chữ đang gõ, lời báo hay bản in của khách trước sang', async () => {
  io.save.mockResolvedValueOnce({ id: 'ct01-1' }).mockRejectedValueOnce(new FinancialWorkflowError('Chưa lưu được tờ khai.', 'failure', []));
  const { rerender } = render(<CT01FormPage />);
  type('Công an phường A');
  fireEvent.click(saveButton());
  await screen.findByText('Chỉ in');
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  type('Công an phường B');
  fireEvent.click(saveButton());
  await screen.findByRole('alert');
  open(binh);
  rerender(<CT01FormPage />);
  expect(authority().value).toBe('');
  expect(screen.getByDisplayValue('Khách Bình')).toBeTruthy();
  expect(screen.queryByText('Chỉ in')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('rời tờ khai khi máy chủ chưa trả lời: trả lời tới sau không in nhầm màn đang mở', async () => {
  const pending = slowSave();
  const { rerender } = render(<CT01FormPage />);
  type('Công an phường A');
  fireEvent.click(saveButton());
  await screen.findByText('Đang xử lý...');
  open(binh);
  rerender(<CT01FormPage />);
  await pending.succeed();
  await afterPrintDelay();
  expect(print).not.toHaveBeenCalled();
});

it('mạng hỏng lúc máy đọc lại hồ sơ khách: giữ chữ đang gõ, chưa cho lưu; đọc lại được thì lưu đúng chữ đó', async () => {
  io.save.mockResolvedValue({ id: 'ct01-1' });
  const { rerender } = render(<CT01FormPage />);
  type('Công an phường A');
  io.query = { data: an, isError: true };
  rerender(<CT01FormPage />);
  expect(authority().value).toBe('Công an phường A');
  expect(screen.getByRole('alert').textContent).toContain('Chưa tải lại được hồ sơ khách');
  expect(saveButton().disabled).toBe(true);
  expect(authority().matches(':disabled')).toBe(false);
  fireEvent.submit(document.querySelector('form')!);
  // Form kiểm các ô xong mới gọi lưu: chờ qua bước đó rồi mới kết luận là không lưu.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
  expect(io.save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Tải lại hồ sơ'));
  expect(io.refetch).toHaveBeenCalledTimes(1);
  // Đọc lại được, hồ sơ có thay đổi: chữ đang gõ vẫn giữ, nút lưu mở lại.
  io.query = { data: { ...an, phone: '0900000009' }, isError: false };
  rerender(<CT01FormPage />);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(authority().value).toBe('Công an phường A');
  expect(io.save).not.toHaveBeenCalled();
  fireEvent.click(saveButton());
  await waitFor(() => expect(io.save).toHaveBeenCalledTimes(1));
  expect(io.save.mock.calls[0][0].data.registration_authority).toBe('Công an phường A');
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
});

it('chưa từng tải được hồ sơ khách: báo lỗi, không mở tờ khai trống', () => {
  io.query = { data: undefined, isError: true };
  render(<CT01FormPage />);
  expect(screen.getByRole('alert').textContent).toContain('Chưa tải được thông tin khách hàng');
  expect(screen.queryByText('Lưu phiếu CT01')).toBeNull();
});
