// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listSaleDeposits, readSaleDeposit } from '@/lib/saleDepositApi';
import SaleDepositInbox from '../SaleDepositInbox';

const company = vi.hoisted(() => ({ selectedOrganizationId: 'org-a' as string | null }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => company }));
vi.mock('@/lib/saleDepositApi', () => ({ listSaleDeposits: vi.fn(), readSaleDeposit: vi.fn() }));

const first = { id: 'private-key'.repeat(20), building: 'Tòa A', room: '001', createdAt: '2026-12-26T18:30:00Z' };
const second = { ...first, id: 'row-b', building: 'Tòa B', room: '203' };
const jpeg = new Blob(['demo'], { type: 'image/jpeg' });
const pdf = new Blob(['demo'], { type: 'application/pdf' });
const record = {
  amount: '1250000',
  customer: 'Khách mẫu', customerPhone: '0900000000', identity: '000000000001', topup: '', moveIn: '2027-02-07',
  bank: 'Ngân hàng mẫu', account: '000123456', holder: 'Sale mẫu', note: 'Giờ hẹn buổi chiều',
  proofs: [pdf, jpeg], transfers: [jpeg], qr: new Blob(['qr'], { type: 'image/png' }),
};
const list = vi.mocked(listSaleDeposits);
const read = vi.mocked(readSaleDeposit);
const writeText = vi.fn();
const revoke = vi.fn();
const open = async (room = '001') => fireEvent.click(await screen.findByText(new RegExp('Phòng ' + room)));
const click = (label: string) => fireEvent.click(screen.getByRole('button', { name: label }));

beforeEach(() => {
  company.selectedOrganizationId = 'org-a';
  let count = 0;
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = vi.fn(() => 'blob:test-' + ++count);
    static revokeObjectURL = revoke;
  });
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
  list.mockResolvedValue({ items: [first], more: false });
  read.mockResolvedValue(record);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('hồ sơ giấy cọc trong Sale Phòng', () => {
  it('chỉ đọc dữ liệu riêng khi mở một hồ sơ, tải PDF riêng, hiện QR và gỡ URL khi đóng', async () => {
    render(<SaleDepositInbox />);
    await screen.findByText(/Phòng 001 · Tòa A/);
    expect(document.body.textContent).not.toContain(first.id);
    expect(screen.queryByText(record.identity)).toBeNull();
    expect(read).not.toHaveBeenCalled();
    await open();
    expect(await screen.findByText(record.customer)).toBeTruthy();
    expect(read).toHaveBeenCalledWith('org-a', first.id);
    expect(screen.getByText('Số tiền đã cọc').nextElementSibling?.textContent).toBe('1.250.000 đ');
    for (const text of [record.customerPhone, record.identity, '07/02/2027', record.bank, record.holder, record.note]) {
      expect(screen.getByText(text)).toBeTruthy();
    }
    await screen.findByRole('img', { name: 'Mã QR nhận tiền' });
    expect(screen.getAllByRole('img')).toHaveLength(3);
    expect(screen.getByRole('link', { name: /giấy cọc 1 \(PDF\)/ }).getAttribute('download')).toMatch(/\.pdf$/);
    expect(document.querySelector('iframe,embed,object')).toBeNull();
    expect(screen.queryByRole('button', { name: /chuyển tiền|đã thanh toán/i })).toBeNull();
    expect(writeText).not.toHaveBeenCalled();
    click('Sao chép số tài khoản');
    await screen.findByText('Đã sao chép số tài khoản.');
    expect(writeText).toHaveBeenCalledWith(record.account);
    click('Đóng');
    expect(screen.queryByText(record.identity)).toBeNull();
    expect(revoke).toHaveBeenCalledTimes(4);
    for (const storage of [localStorage, sessionStorage]) expect(JSON.stringify(storage)).not.toContain(record.identity);
    await open();
    await screen.findByText(record.identity);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('không đọc trước khi chọn công ty, hủy ảnh và dữ liệu khi đổi công ty', async () => {
    company.selectedOrganizationId = null;
    const view = render(<SaleDepositInbox />);
    expect(list).not.toHaveBeenCalled();
    company.selectedOrganizationId = 'org-a';
    view.rerender(<SaleDepositInbox />);
    await open();
    await screen.findByText(record.identity);
    company.selectedOrganizationId = 'org-b';
    list.mockResolvedValue({ items: [], more: false });
    view.rerender(<SaleDepositInbox />);
    expect(screen.queryByText(record.identity)).toBeNull();
    expect(revoke).toHaveBeenCalledTimes(4);
    expect(list).toHaveBeenLastCalledWith('org-b', 0);
    expect(await screen.findByText('Chưa có giấy cọc nào.')).toBeTruthy();
  });

  it('tải thêm đúng vị trí, bỏ phản hồi muộn của hồ sơ cũ khi đã chọn phòng khác', async () => {
    const rows = Array.from({ length: 19 }, (_, i) => ({ ...first, room: 'B' + i, id: 'row-' + i }));
    list.mockResolvedValueOnce({ items: [...rows, first], more: true }).mockResolvedValueOnce({ items: [first, second], more: false });
    let finish!: (value: typeof record) => void;
    read.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    read.mockResolvedValueOnce({ ...record, customer: 'Khách thứ hai', qr: null, transfers: [] });
    render(<SaleDepositInbox />);
    fireEvent.click(await screen.findByText('Xem thêm'));
    await screen.findByText(/Phòng 203/);
    expect(list).toHaveBeenLastCalledWith('org-a', 20);
    expect(screen.getAllByText(/Phòng 001/)).toHaveLength(1);
    await open();
    await open('203');
    await screen.findByText('Khách thứ hai');
    await act(async () => { finish(record); });
    expect(screen.queryByText(record.customer)).toBeNull();
    expect(screen.queryByRole('img', { name: 'Mã QR nhận tiền' })).toBeNull();
    expect(screen.getByText('Sale không đính kèm biên nhận.')).toBeTruthy();
    click('Làm mới');
    await screen.findByText(/Phòng 001/);
    expect(list).toHaveBeenLastCalledWith('org-a', 0);
    expect(screen.queryByText('Khách thứ hai')).toBeNull();
  });

  it('cho thử lại cả hai bước khi lỗi mạng, không lộ lỗi thô hoặc coi lỗi như danh sách rỗng', async () => {
    list.mockRejectedValueOnce(new Error('PRIVATE_RESPONSE'));
    read.mockRejectedValueOnce(new Error('PRIVATE_RESPONSE'));
    render(<SaleDepositInbox />);
    await screen.findByRole('alert');
    expect(screen.queryByText('Chưa có giấy cọc nào.')).toBeNull();
    click('Thử lại');
    await open();
    await screen.findByRole('alert');
    expect(document.body.textContent).not.toContain('PRIVATE_RESPONSE');
    click('Thử lại');
    await screen.findByText(record.identity);
  });

  it.each([401, 403])('dọn cả danh sách khi máy chủ từ chối đọc chi tiết (%s)', async status => {
    read.mockRejectedValueOnce(Object.assign(new Error('PRIVATE'), { status }));
    render(<SaleDepositInbox />);
    await open();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(status === 401 ? /hết hạn/ : /không có quyền/);
    expect(screen.queryByText(/Phòng 001/)).toBeNull();
    expect(document.body.textContent).not.toContain('PRIVATE');
    click('Thử lại');
    await screen.findByText(/Phòng 001/);
    expect(list).toHaveBeenCalledTimes(2);
  });
});
