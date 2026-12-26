// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import type { Building } from '../sampleData';
import { commissionSummaryImage } from '../commissionSummaryImage';
import { compressImage } from '@/lib/imageCompress';
import PhongTrongPage from '../PhongTrongPage';
import SaleDepositPage from '../SaleDepositPage';

vi.mock('../commissionSummaryImage', () => ({ commissionSummaryImage: vi.fn() }));
vi.mock('@/lib/imageCompress', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/imageCompress')>()),
  compressImage: vi.fn(),
}));
vi.mock('../usePhongTrong', () => ({ usePhongTrong: () => ({ data: buildings, isLoading: false, isError: false }) }));
vi.mock('@/hooks/useAuth', () => ({ useSession: () => ({ data: null }) }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: null }), can: () => false }));
vi.mock('../useTracking', () => ({
  useTracking: () => ({ track: vi.fn(), trackError: vi.fn() }),
  useTrack: () => ({ track: vi.fn(), trackError: vi.fn() }),
  TrackingProvider: ({ children }: { children: React.ReactNode }) => children,
}));

const buildings: Building[] = ['A', 'B'].map(id => ({
  id, code: id, name: 'Tòa ' + id, area: '', district: '', address: '', manager: '', phone: '',
  lift: false, policy: '', floors: [], freeCount: 1, total: 1,
  imageTerms: { elevator: false, water: null, service: null, tiers: [
    { min_months: 6, max_months: 6, rate_percent: 40 },
    { min_months: 12, max_months: 12, rate_percent: 60 },
  ] },
  rooms: [{
    id: id + '101', no: 101, code: '101', buildingId: id, buildingName: 'Tòa ' + id, buildingArea: '',
    buildingAddr: '', floor: 1, type: '', price: 3.5, area: 25, status: 'free', amenities: [],
    availDate: null, imgCount: 0, phClass: '', x: 0, y: 0, w: 1, h: 1,
  }],
}));

const proof = new File(['proof'], 'giay-coc.jpg', { type: 'image/jpeg' });
const receipt = new File(['receipt'], 'bien-nhan.jpg', { type: 'image/jpeg' });
const cover = new File(['summary'], 'tom-tat.png', { type: 'image/png' });
const sharedProof = expect.objectContaining({ name: 'Giay-coc-1.jpg', type: proof.type, size: proof.size });
const sharedReceipt = expect.objectContaining({ name: 'Bien-nhan-1.jpg', type: receipt.type, size: receipt.size });
const share = vi.fn();
const canShare = vi.fn();
const writeText = vi.fn();
const account = '0000123456';
const customerId = '000000123456';
const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
const change = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByText(name, { selector: 'button' }));
const view = (items = buildings, roomId?: string) =>
  <SaleDepositPage buildings={items} initialBuildingId="A" initialRoomId={roomId} onClose={vi.fn()} />;

function CurrentPath() {
  const location = useLocation();
  const navigate = useNavigate();
  return <><div data-testid="path">{location.pathname + location.search + location.hash}</div>
    <button onClick={() => navigate(-1)}>Back</button></>;
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal('fetch', vi.fn());
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { share, canShare, clipboard: { writeText } }));
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn(() => 'blob:test');
    static revokeObjectURL = vi.fn();
  });
  canShare.mockReturnValue(true);
  vi.mocked(compressImage).mockResolvedValue(proof);
  vi.mocked(commissionSummaryImage).mockResolvedValue(cover);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

async function fillDetails() {
  change('Họ tên khách', 'Khách mẫu');
  change('Điện thoại khách', '0900000000');
  change('CCCD khách', customerId);
  change('Ngày vào ở', '2030-01-20');
  change('Ngân hàng', 'Ngân hàng mẫu');
  change('Số tài khoản nhận tiền', account);
  change('Tên chủ tài khoản', 'Sale mẫu');
  fireEvent.change(field('Chọn tệp giấy cọc'), {
    target: { files: [new File(['source'], 'anh.png', { type: 'image/png' })] },
  });
  await screen.findByText(proof.name);
}

describe('sale nộp giấy cọc để đối chiếu hoa hồng', () => {
  it('mở từ liên kết công khai, chỉ hiện tỷ lệ cho sale, quay lại sau chia sẻ vẫn giữ tệp và số 0', { timeout: 15_000 }, async () => {
    render(<MemoryRouter initialEntries={['/r/test']}>
      <CurrentPath /><PhongTrongPage token="test" />
    </MemoryRouter>);
    click('Giấy cọc');
    await screen.findByLabelText('Tòa nhà');
    change('Tòa nhà', 'A');
    change('Phòng', 'A101');
    expect(screen.getByText(/40%/)).toBeTruthy();
    expect(screen.getByText(/60%/)).toBeTruthy();
    expect(screen.queryByLabelText(/Giá chốt|Thời hạn thuê|Ngày đặt cọc|Số tiền cọc|Họ tên sale|Điện thoại sale/)).toBeNull();
    expect(screen.queryByText(/3\.500\.000|1\.400\.000|2\.100\.000/)).toBeNull();
    change(/^Ghi chú/, 'Đối chiếu trước khi chi');
    await fillDetails();
    click('Xem lại hồ sơ');
    await screen.findByText('Kiểm tra hồ sơ');
    expect(screen.getByText(account)).toBeTruthy();
    expect(screen.getByText(customerId)).toBeTruthy();
    expect(screen.getByText('0900000000')).toBeTruthy();
    expect(screen.getByText('20/01/2030')).toBeTruthy();
    expect(screen.getByText('Đối chiếu trước khi chi')).toBeTruthy();
    expect(screen.queryByText(/%/)).toBeNull();
    const summary = vi.mocked(commissionSummaryImage).mock.calls[0][0];
    expect(summary).toMatchObject({ building: 'Tòa A', room: '101' });
    expect(JSON.stringify(summary)).toContain(customerId);
    expect(JSON.stringify(summary)).not.toMatch(/%|rate_percent|estimate|Giá thuê|Tiền cọc/);
    click('Sao chép nội dung');
    await screen.findByText(/Đã sao chép nội dung/);
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining(account));
    expect(writeText.mock.calls[0][0]).not.toMatch(/%|Giá thuê|Tiền cọc/);
    expect(screen.getByTestId('path').textContent).toBe('/r/test?giay-coc=1');
    expect(share).not.toHaveBeenCalled();
    share.mockRejectedValueOnce(new DOMException('Hủy', 'AbortError'));
    click('Chia sẻ 2 tệp');
    await screen.findByText('Đã hủy chia sẻ.');
    expect(share).toHaveBeenCalledWith({ files: [cover, sharedProof] });
    click('Chia sẻ 2 tệp');
    await screen.findByText(/Kiểm tra trong cuộc trò chuyện/);
    expect(share).toHaveBeenCalledTimes(2);
    click('Back');
    await screen.findByLabelText('Số tài khoản nhận tiền');
    expect(field('Số tài khoản nhận tiền').value).toBe(account);
    expect(field('CCCD khách').value).toBe(customerId);
    expect(field('Tên chủ tài khoản').value).toBe('Sale mẫu');
    expect(screen.getByText(proof.name)).toBeTruthy();
    expect(screen.getByTestId('path').textContent).toBe('/r/test?giay-coc=1');
    expect(fetch).not.toHaveBeenCalled();
    for (const storage of [localStorage, sessionStorage]) {
      expect(JSON.stringify(storage)).not.toContain(account);
      expect(JSON.stringify(storage)).not.toContain(customerId);
    }
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    try {
      click('Back');
      await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.getByTestId('path').textContent).toBe('/r/test?giay-coc=1'));
      expect(field('Số tài khoản nhận tiền').value).toBe(account);
      confirm.mockReturnValue(true);
      click('Back');
      await waitFor(() => expect(screen.queryByLabelText('Số tài khoản nhận tiền')).toBeNull());
    } finally {
      confirm.mockRestore();
    }
  });

  it('gửi đúng hai loại chứng từ kèm ảnh tóm tắt có ngày bổ sung cọc và ngày vào ở', async () => {
    render(view(buildings, 'A101'));
    await fillDetails();
    change(/^Ngày bổ sung cọc/, '2030-01-15');
    vi.mocked(compressImage).mockResolvedValueOnce(receipt);
    fireEvent.change(field('Chọn tệp biên nhận'), {
      target: { files: [new File(['transfer'], 'bien-nhan.png', { type: 'image/png' })] },
    });
    await screen.findByText(receipt.name);
    click('Xem lại hồ sơ');
    await screen.findByText('Kiểm tra hồ sơ');
    const summary = JSON.stringify(vi.mocked(commissionSummaryImage).mock.calls[0][0]);
    expect(summary).toContain('15/01/2030');
    expect(summary).toContain('20/01/2030');
    click('Chia sẻ 3 tệp');
    await screen.findByText(/Kiểm tra trong cuộc trò chuyện/);
    expect(share).toHaveBeenCalledWith({ files: [cover, sharedProof, sharedReceipt] });
  });

  it('điền đúng tòa và phòng khi mở giấy cọc từ phòng đang xem, ẩn tỷ lệ nếu tải lại lỗi', () => {
    const mounted = render(view(buildings, 'A101'));
    expect(field('Tòa nhà').value).toBe('A');
    expect(field('Phòng').value).toBe('A101');
    expect(screen.getByText(/40%/)).toBeTruthy();
    mounted.rerender(<SaleDepositPage buildings={buildings} initialBuildingId="A" initialRoomId="A101" onClose={vi.fn()} refreshFailed />);
    expect(screen.queryByText(/40%|60%/)).toBeNull();
    expect(field('Phòng').value).toBe('A101');
  });

  it('bỏ ảnh tóm tắt cũ khi phòng biến mất trong lúc xem lại, giữ thông tin và giấy cọc để sửa', async () => {
    const mounted = render(view(buildings, 'A101'));
    await fillDetails();
    click('Xem lại hồ sơ');
    await screen.findByText('Kiểm tra hồ sơ');
    mounted.rerender(view([{ ...buildings[0], rooms: [] }], 'A101'));
    expect(screen.queryByText('Chia sẻ 2 tệp')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByRole('button', { name: 'Xem lại hồ sơ' }).hasAttribute('disabled')).toBe(true);
    expect(field('Số tài khoản nhận tiền').value).toBe(account);
    expect(screen.getByText(proof.name)).toBeTruthy();
  });

  it('nhập tay tòa đã hết phòng, bỏ trống ngày bổ sung, ghi chú và biên nhận, tải đủ hai tệp khi không thể chia sẻ', async () => {
    canShare.mockReturnValue(false);
    render(view([]));
    change('Tên tòa nhà', 'Tòa hết phòng');
    change('Số phòng', '04B');
    expect(screen.queryByText(/%/)).toBeNull();
    await fillDetails();
    click('Xem lại hồ sơ');
    await screen.findByText('Kiểm tra hồ sơ');
    expect(screen.getByText('Phòng 04B')).toBeTruthy();
    expect(screen.getByText('Tòa hết phòng')).toBeTruthy();
    expect(screen.getAllByRole('link').map(a => a.getAttribute('download'))).toEqual([cover.name, 'Giay-coc-1.jpg']);
    expect(screen.queryByRole('button', { name: /Chia sẻ/ })).toBeNull();
    click('Sao chép nội dung');
    await screen.findByText(/Đã sao chép nội dung/);
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining(account));
    expect(share).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('bỏ phòng cũ khi đổi tòa, cho nhập tay khi danh sách cập nhật mất tòa', () => {
    const mounted = render(view());
    change('Phòng', 'A101');
    change('Tòa nhà', 'B');
    expect(field('Phòng').value).toBe('');
    change('Phòng', 'B101');
    mounted.rerender(view([buildings[0]]));
    expect(screen.getByRole('alert').textContent).toMatch(/Danh sách đã thay đổi/);
    expect(screen.getByRole('button', { name: 'Xem lại hồ sơ' }).hasAttribute('disabled')).toBe(true);
    change('Tòa nhà', 'other');
    expect(field('Tên tòa nhà').value).toBe('');
    expect(field('Số phòng').value).toBe('');
    expect(screen.queryByText(/%/)).toBeNull();
  });

  it('chặn hồ sơ thiếu thông tin và thiếu giấy cọc trước bước tạo ảnh', async () => {
    render(view());
    click('Xem lại hồ sơ');
    await screen.findByText('Chọn phòng.');
    expect(screen.getByText('Nhập tên khách.')).toBeTruthy();
    for (const label of ['Điện thoại khách', 'CCCD khách', 'Ngày vào ở']) {
      expect(field(label).getAttribute('aria-invalid')).toBe('true');
    }
    expect(screen.getByText('Kiểm tra lại số tài khoản.')).toBeTruthy();
    expect(screen.getByText(/Đính kèm giấy cọc để quản lý đối chiếu/)).toBeTruthy();
    expect(commissionSummaryImage).not.toHaveBeenCalled();
    expect(share).not.toHaveBeenCalled();
  });

  it.each(['00000123456', '00000012345A'])('không tạo ảnh khi CCCD khách sai định dạng %s', async invalid => {
    render(view(buildings, 'A101'));
    await fillDetails();
    change('CCCD khách', invalid);
    click('Xem lại hồ sơ');
    await waitFor(() => expect(field('CCCD khách').getAttribute('aria-invalid')).toBe('true'));
    expect(commissionSummaryImage).not.toHaveBeenCalled();
  });
});
