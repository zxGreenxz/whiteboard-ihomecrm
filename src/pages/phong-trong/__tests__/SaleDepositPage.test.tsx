// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { compressImage } from '@/lib/imageCompress';
import { scanBankQR } from '../saleBankQRData';
import SaleLinkPage from '../sale-link/SaleLinkPage';
import SaleDepositPage from '../SaleDepositPage';

const api = vi.hoisted(() => ({ invoke: vi.fn(), rpc: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { functions: { invoke: api.invoke }, rpc: api.rpc } }));
vi.mock('../saleBankQRData', () => ({ scanBankQR: vi.fn() }));
vi.mock('@/lib/imageCompress', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/imageCompress')>()), compressImage: vi.fn(),
}));
vi.mock('@/hooks/useAuth', () => ({ useSession: () => ({ data: null }) }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: null }) }));
vi.mock('../QuickDepositModal', () => ({ QuickDepositModal: () => null }));
vi.mock('../LockRoomModal', () => ({ LockRoomModal: () => null }));
vi.mock('../useTracking', () => ({
  useTracking: () => ({ track: vi.fn(), trackError: vi.fn() }),
  useTrack: () => ({ track: vi.fn(), trackError: vi.fn() }),
  TrackingProvider: ({ children }: { children: React.ReactNode }) => children,
}));

const roomA = '00000000-0000-4000-8000-000000000101';
const roomB = '00000000-0000-4000-8000-000000000201';
const offers = [
  { name: 'Tòa Ánh', code: 'TA', tiers: [], rooms: [{ id: roomA, code: '101', status: 'free' }] },
  { name: 'Tòa Bình', code: 'TB', tiers: [
    { min_months: 6, max_months: 11, rate_percent: 40 },
    { min_months: 12, max_months: 12, rate_percent: 60 },
  ], rooms: [
    { id: roomB, code: '101', status: 'pass' },
    { id: '00000000-0000-4000-8000-000000000202', code: '202', status: 'soon' },
  ] },
];
const account = '0000123456';
const identity = '000000123456';
const amountLabel = 'Số tiền khách đã cọc';
const amount = '1500000';
const proof = new File(['proof'], 'giay-coc.jpg', { type: 'image/jpeg' });
const transfer = new File(['receipt'], 'chuyen-khoan.jpg', { type: 'image/jpeg' });
const qr = new File(['QR'], 'ngan-hang.jpg', { type: 'image/jpeg' });
const customer = 'Khách mẫu';
const receiver = { bank: 'Ngân hàng mẫu', holder: 'SALE MAU', account };
const readRooms = vi.fn();
const submit = vi.fn();
const ok = (data: unknown) => ({ data, error: null });
const fail = (status: number) => ({ data: null, error: { context: new Response(null, { status }) } });
const success = (body: FormData) => ok({ received: true, requestId: body.get('requestId') });
const share = vi.fn();
const copy = vi.fn();
const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
const change = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const click = (name: string) => fireEvent.click(button(name));
const send = 'Gửi giấy cọc';
const search = 'Tìm phòng hoặc tòa nhà';
const accountLabel = 'Số tài khoản nhận tiền';
const formAt = (n: number): FormData => submit.mock.calls[n][0];

function Location() {
  const { pathname, search, hash } = useLocation();
  const navigate = useNavigate();
  return <><div data-testid="path">{pathname + search + hash}</div>
    <button onClick={() => navigate(-1)}>Back</button></>;
}

function mount(page = <SaleDepositPage token="test" onClose={vi.fn()} initialRoomId={roomB} />) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(<QueryClientProvider client={client}>{page}</QueryClientProvider>);
}

function openLink() {
  mount(<MemoryRouter initialEntries={['/r/test', '/r/test?giay-coc=1']} initialIndex={1}>
    <Location /><SaleLinkPage token="test" />
  </MemoryRouter>);
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal('fetch', vi.fn());
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { share, clipboard: { writeText: copy } }));
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn(() => 'blob:test');
    static revokeObjectURL = vi.fn();
  });
  api.rpc.mockResolvedValue(ok({ buildings: [], rooms: [] }));
  readRooms.mockResolvedValue(ok(offers));
  submit.mockImplementation(success);
  api.invoke.mockImplementation((name: string, { body }: { body: FormData | { action: string; token: string } }) => {
    if (name !== 'sale-deposit-inbox') throw new Error('Sai dịch vụ');
    if (body instanceof FormData) return submit(body);
    if (body.action === 'rooms') return readRooms(body);
    throw new Error('Sai thao tác');
  });
  vi.mocked(scanBankQR).mockResolvedValue(receiver);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

async function attach(label: string, jpeg: File) {
  vi.mocked(compressImage).mockResolvedValueOnce(jpeg);
  fireEvent.change(field(label), { target: { files: [new File(['source'], 'anh.png', { type: 'image/png' })] } });
  if (jpeg === qr) await screen.findByRole('button', { name: 'Gỡ ảnh QR' });
  else await screen.findByText(jpeg.name);
}

async function fill(withQR = false) {
  await screen.findByRole('note', { name: 'Hoa hồng tham khảo' });
  change('Họ tên khách', customer);
  change('Điện thoại khách', '0900000000');
  change('CCCD khách', identity);
  change(amountLabel, amount);
  change('Ngày vào ở', '2030-01-20');
  if (withQR) await attach('Chọn ảnh QR nhận hoa hồng', qr);
  else {
    change('Ngân hàng', receiver.bank);
    change(accountLabel, account);
    change('Tên chủ tài khoản', receiver.holder);
  }
  await attach('Chọn tệp giấy cọc', proof);
}

describe('Sale gửi giấy cọc cho quản lý', () => {
  it('mở thẳng link giấy cọc, chọn đúng phòng trùng số, đọc QR và gửi đúng một lần, mở lại biểu mẫu trống', async () => {
    openLink();
    const list = await screen.findByRole('group', { name: 'Phòng có thể chọn' });
    expect(within(list).getAllByRole('button')).toHaveLength(3);
    for (const status of ['Trống', 'Sắp trống', 'Khách nhờ sale']) expect(within(list).getByText(status)).toBeTruthy();
    expect(button(send).disabled).toBe(true);
    change(search, 'binh 101');
    expect(within(list).getAllByRole('button')).toHaveLength(1);
    fireEvent.click(within(list).getByRole('button'));
    expect(screen.getByText('6–11 tháng · 40%')).toBeTruthy();
    expect(screen.getByText('12 tháng · 60%')).toBeTruthy();
    expect(screen.queryByLabelText(/Giá chốt|Thời hạn thuê|Ngày đặt cọc|Số tiền cọc/)).toBeNull();
    await fill(true);
    expect(scanBankQR).toHaveBeenCalledWith(qr, expect.any(AbortSignal), expect.any(Function));
    expect(field(accountLabel).value).toBe(account);
    expect(field(amountLabel).value).toBe('1.500.000');
    expect(field('Ngân hàng').value).toBe(receiver.bank);
    expect(field('Tên chủ tài khoản').value).toBe(receiver.holder);
    change('Ngày bổ sung cọc', '2030-01-15');
    change('Ghi chú', '  Chờ đối chiếu  ');
    await attach('Chọn tệp biên nhận', transfer);
    let finish!: () => void;
    submit.mockImplementationOnce((body: FormData) => new Promise(resolve => { finish = () => resolve(success(body)); }));
    click(send);
    await screen.findByRole('button', { name: 'Đang gửi…' });
    expect(button('Đang gửi…').disabled).toBe(true);
    click('Đang gửi…');
    expect(submit).toHaveBeenCalledTimes(1);
    expect(readRooms).toHaveBeenCalledWith({ action: 'rooms', token: 'test' });
    const body = formAt(0);
    expect(Object.fromEntries(body)).toEqual({
      action: 'submit', token: 'test', requestId: expect.stringMatching(/^[\da-f-]{36}$/), roomId: roomB,
      customer, customerPhone: '0900000000', identity, amount, ...receiver, moveIn: '2030-01-20', topup: '2030-01-15',
      note: 'Chờ đối chiếu',
      proofs: expect.objectContaining({ name: 'proof', type: proof.type, size: proof.size }),
      transfers: expect.objectContaining({ name: 'receipt', type: transfer.type, size: transfer.size }),
      qr: expect.objectContaining({ name: 'qr', type: qr.type, size: qr.size }),
    });
    finish();
    await screen.findByText('Đã gửi giấy cọc');
    expect(screen.getByText('Phòng 101 · Tòa Bình')).toBeTruthy();
    expect(screen.queryByLabelText('CCCD khách')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByTestId('path').textContent).toBe('/r/test?giay-coc=1');
    expect(api.rpc).not.toHaveBeenCalled();
    expect(share).not.toHaveBeenCalled();
    expect(copy).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    for (const store of [localStorage, sessionStorage]) {
      for (const text of [identity, account, customer, '0900000000']) expect(JSON.stringify(store)).not.toContain(text);
    }
    click('Về Phòng trống');
    await screen.findByRole('button', { name: 'Giấy cọc' });
    click('Giấy cọc');
    await screen.findByLabelText(search);
    expect(field('CCCD khách').value).toBe('');
    expect(field(amountLabel).value).toBe('');
    expect(field(accountLabel).value).toBe('');
    expect(screen.queryByText(proof.name)).toBeNull();
    expect(submit).toHaveBeenCalledTimes(1);
  }, 15_000);

  it('không tải RPC phòng công khai khi link đã đóng, cho tải lại qua cùng dịch vụ', async () => {
    readRooms.mockResolvedValueOnce(fail(403));
    openLink();
    await screen.findByRole('button', { name: 'Thử lại' });
    expect(screen.queryByLabelText(search)).toBeNull();
    expect(button(send).disabled).toBe(true);
    click('Thử lại');
    await screen.findByLabelText(search);
    expect(readRooms).toHaveBeenCalledTimes(2);
    expect(api.rpc).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  });

  it('mất kết nối giữ nguyên mã yêu cầu và tệp, chỉ đổi mã nếu sửa nội dung', async () => {
    submit.mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce(ok({ received: true, requestId: 'khac' }));
    mount();
    await fill();
    const failure = /Chưa xác nhận được CRM đã nhận hồ sơ/;
    click(send);
    await screen.findByText(failure);
    expect(field('CCCD khách').value).toBe(identity);
    expect(field(amountLabel).value).toBe('1.500.000');
    expect(screen.getByText(proof.name)).toBeTruthy();
    click(send);
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
    await screen.findByText(failure);
    expect(formAt(1).get('requestId')).toBe(formAt(0).get('requestId'));
    expect(formAt(1).get('proofs')).toMatchObject({ size: proof.size });
    expect(formAt(1).get('account')).toBe(account);
    expect(formAt(1).get('amount')).toBe(amount);
    expect(formAt(1).get('topup')).toBe('');
    expect(formAt(1).has('qr')).toBe(false);
    expect(formAt(1).has('transfers')).toBe(false);
    change('Ghi chú', 'Đổi nội dung');
    click(send);
    await screen.findByText('Đã gửi giấy cọc');
    expect(formAt(2).get('requestId')).not.toBe(formAt(0).get('requestId'));
    expect(formAt(2).get('note')).toBe('Đổi nội dung');
  });

  it('đối chiếu cùng mã nếu mất phản hồi rồi phòng ngừng sale, không hiện lại phòng ẩn', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    render(<QueryClientProvider client={client}><SaleDepositPage token="test" onClose={vi.fn()} initialRoomId={roomB} /></QueryClientProvider>);
    await fill();
    submit.mockRejectedValueOnce(new TypeError('offline'));
    click(send);
    await screen.findByText(/Chưa xác nhận được/);
    readRooms.mockResolvedValueOnce(ok([offers[0]]));
    await client.invalidateQueries({ queryKey: ['sale-deposit-offers', 'test'] });
    const checkPrevious = await screen.findByRole('button', { name: 'Kiểm tra lần gửi trước' });
    expect(within(screen.getByRole('group', { name: 'Phòng có thể chọn' })).getAllByRole('button')).toHaveLength(1);
    fireEvent.click(checkPrevious);
    await screen.findByText('Đã gửi giấy cọc');
    expect(formAt(1).get('requestId')).toBe(formAt(0).get('requestId'));
    expect(formAt(1).get('roomId')).toBe(roomB);
  });

  it('phòng ngừng sale sau khi mở, tải lại và giữ thông tin để chọn lại đúng phòng', async () => {
    mount();
    await fill();
    submit.mockResolvedValueOnce(fail(409));
    readRooms.mockResolvedValueOnce(ok([offers[0]]));
    click(send);
    await screen.findByText(/Phòng đã ngừng sale/);
    expect(button(send).disabled).toBe(true);
    expect(screen.queryByText(/40%|60%/)).toBeNull();
    expect(field(accountLabel).value).toBe(account);
    expect(screen.getByText(proof.name)).toBeTruthy();
    fireEvent.click(within(screen.getByRole('group', { name: 'Phòng có thể chọn' })).getByRole('button'));
    expect(screen.getByText('Hỏi quản lý')).toBeTruthy();
    click(send);
    await screen.findByText('Đã gửi giấy cọc');
    expect(formAt(0).get('roomId')).toBe(roomB);
    expect(formAt(1).get('roomId')).toBe(roomA);
    expect(formAt(1).get('requestId')).not.toBe(formAt(0).get('requestId'));
  });

  it('không tự đổi tiền dán sai nhóm hàng nghìn thành một số tiền khác', async () => {
    mount();
    await fill();
    expect(fireEvent.paste(field(amountLabel), { clipboardData: { getData: () => '10.25' } })).toBe(false);
    expect(field(amountLabel).value).toBe('');
    expect(screen.getByText(/Dán số tiền nguyên/)).toBeTruthy();
    click(send);
    await screen.findByText('Nhập số tiền cọc lớn hơn 0.');
    expect(submit).not.toHaveBeenCalled();
  });

  it.each(['', '0'])('không gửi khi số tiền khách đã cọc là "%s" dù đã đủ các mục khác', async invalid => {
    mount();
    await fill();
    change(amountLabel, invalid);
    click(send);
    await waitFor(() => expect(field(amountLabel).getAttribute('aria-invalid')).toBe('true'));
    expect(submit).not.toHaveBeenCalled();
    expect(screen.getByText(proof.name)).toBeTruthy();
  });

  it('chặn thiếu giấy cọc, sai CCCD và tổng dung lượng tính cả ảnh QR', async () => {
    mount();
    await screen.findByRole('note');
    change('CCCD khách', '00000012345A');
    click(send);
    await screen.findByText('CCCD gồm 12 chữ số.');
    expect(screen.getByText('Nhập tên khách.')).toBeTruthy();
    expect(screen.getByText('Kiểm tra lại số tài khoản.')).toBeTruthy();
    expect(screen.getByText(/Đính kèm giấy cọc để quản lý đối chiếu/)).toBeTruthy();
    await fill(true);
    const large = () => Object.defineProperty(new File(['z'], 'them.jpg', { type: 'image/jpeg' }), 'size', { value: 10 * 1024 * 1024 });
    await attach('Chọn tệp biên nhận', large());
    const second = Object.defineProperty(new File(['y'], 'them-2.jpg', { type: 'image/jpeg' }), 'size', { value: 10 * 1024 * 1024 - proof.size });
    await attach('Chọn tệp biên nhận', second);
    click(send);
    await screen.findByText(/Tổng tệp vượt 20 MB/);
    expect(submit).not.toHaveBeenCalled();
    click('Gỡ ảnh QR');
    click(send);
    await screen.findByText('Đã gửi giấy cọc');
    expect(formAt(0).has('qr')).toBe(false);
    expect(formAt(0).getAll('transfers')).toHaveLength(2);
  });

  it('hỏi trước khi quay lại, giữ nội dung nếu hủy và đóng khi đồng ý', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    openLink();
    await screen.findByLabelText(search);
    change('Họ tên khách', customer);
    click('Back');
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('path').textContent).toBe('/r/test?giay-coc=1'));
    expect(field('Họ tên khách').value).toBe(customer);
    confirm.mockReturnValue(true);
    click('Back');
    await waitFor(() => expect(screen.queryByLabelText('Họ tên khách')).toBeNull());
    expect(screen.getByTestId('path').textContent).toBe('/r/test');
    expect(submit).not.toHaveBeenCalled();
  });
});
