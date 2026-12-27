// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PermissionsMap } from '@/hooks/useMyPermissions';
import type { Building } from '../../sampleData';
import { PublicRoomLinkError } from '../../supabaseData';
import { makeBuilding, makeRoom, photosOf, TERMS } from './data';

const h = vi.hoisted(() => ({
  list: {} as Record<string, unknown>, tokens: [] as unknown[], signedIn: false, permissions: vi.fn(), track: vi.fn(), trackError: vi.fn(), draw: vi.fn(),
}));
vi.mock('../../usePhongTrong', () => ({ usePhongTrong: (token: unknown) => { h.tokens.push(token); return h.list; } }));
vi.mock('@/hooks/useAuth', () => ({ useSession: () => ({ data: h.signedIn ? { user: { id: 'nhan-vien' } } : null }) }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: h.permissions }));
vi.mock('../../QuickDepositModal', () => ({ QuickDepositModal: ({ room }: { room: { code: string } }) => <div role="dialog">Hộp tạo cọc {room.code}</div> }));
vi.mock('../../LockRoomModal', () => ({ LockRoomModal: () => null }));
vi.mock('../../exportRoomListImage', () => ({ PHONE_MAX_PIXELS: 1, createRoomListPicture: h.draw }));
vi.mock('../../SaleDepositPage', () => ({
  default: ({ initialRoomId, onClose }: { initialRoomId?: string; onClose: () => void }) =>
    <div>Biểu mẫu giấy cọc {initialRoomId}<button type="button" onClick={onClose}>Đóng biểu mẫu</button></div>,
}));
vi.mock('../../useTracking', async () => {
  const { useRef } = await import('react');
  const tracker = { track: h.track, trackError: h.trackError };
  return {
    useTracking: () => tracker, useTrack: () => tracker, useRoomImpression: () => useRef(null),
    TrackingProvider: ({ children }: { children: React.ReactNode }) => children,
  };
});
import SaleLinkPage from '../SaleLinkPage';

const buildings: Building[] = [
  makeBuilding({
    imageTerms: TERMS,
    rooms: [
      makeRoom({ images: photosOf(5), saleNote: 'Giảm còn 3Tr cho HĐ tới 30/6 + Thưởng Sale 200K' }),
      makeRoom({ id: 'room-102', no: 102, code: '102', status: 'rented' }),
      makeRoom({ id: 'room-201', no: 201, code: '201', floor: 2, price: 5.5, status: 'soon', saleFact: { kind: 'notice', label: '', availableOn: '2030-06-05' } }),
    ],
  }),
  makeBuilding({
    id: 'b', name: 'Toà B', district: 'Quận Khác',
    rooms: [makeRoom({ id: 'room-b', code: '301', no: 301, floor: 3, buildingId: 'b', buildingName: 'Toà B', price: 4.5, status: 'pass', passContactName: 'Khách Mẫu', passContactPhone: '0900000002', passSalePolicy: 'Chia 20%' })],
  }),
];
const ready = (patch: Record<string, unknown> = {}) => ({
  data: buildings, isError: false, isFetching: false, error: null, dataUpdatedAt: new Date(2030, 5, 1, 9, 5).getTime(),
  retry: vi.fn(), readFresh: vi.fn(async () => buildings), ...patch,
});
const page = () => <BrowserRouter><Routes><Route path="/r/:token" element={<SaleLinkPage />} /><Route path="/khong-ma" element={<SaleLinkPage />} /></Routes></BrowserRouter>;
const openPage = (url = '/r/thu') => { window.history.pushState(null, '', url); return render(page()); };
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const back = () => act(async () => {
  const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
  window.history.back();
  await popped;
});
let copied: string[];

// Phần của nhân viên nạp riêng; nạp trước một lần để ca đầu không tính cả giờ đọc tệp.
beforeAll(() => import('../StaffTools').then(() => undefined));
beforeEach(() => {
  h.list = ready(); h.tokens = []; h.signedIn = false;
  h.permissions.mockReturnValue({ data: undefined });
  localStorage.clear(); sessionStorage.clear();
  copied = [];
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => { copied.push(text); } }, configurable: true });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks(); });

describe('các tình huống tải danh sách', () => {
  it('đang tải: chưa có phòng, chưa có số phòng, không bịa phòng mẫu', () => {
    h.list = ready({ data: undefined, isFetching: true });
    openPage();
    expect(screen.getByText('Đang tải danh sách phòng…').className).toBe('sr-only');
    expect(screen.queryByRole('article')).toBeNull();
    expect(screen.queryByRole('button', { name: 'DS TỔNG' })).toBeNull();
  });

  it.each([['link đã thu hồi', '/r/thu', new PublicRoomLinkError()], ['đường dẫn thiếu mã', '/khong-ma', null]])('%s: xin link mới, không hiện phòng nào', (_, url, error) => {
    h.list = ready({ error, isError: !!error });
    openPage(url);
    expect(screen.getByRole('heading', { name: 'Liên kết không hợp lệ hoặc đã hết hạn' })).toBeTruthy();
    expect(screen.queryByRole('article')).toBeNull();
  });

  it('mất mạng ngay lúc mở: cho thử lại, vẫn gọi được admin bằng số đã nhớ, không nói link hỏng', () => {
    openPage();
    cleanup();
    h.list = ready({ data: undefined, isError: true, error: new Error('Failed to fetch') });
    openPage();
    expect(screen.getByRole('heading', { name: 'Chưa tải được danh sách phòng' })).toBeTruthy();
    expect(screen.queryByText(/Liên kết không hợp lệ/)).toBeNull();
    expect(screen.getByRole('link', { name: 'Gọi admin' }).getAttribute('href')).toBe('tel:0900000009');
    press('Thử lại');
    expect(h.list.retry).toHaveBeenCalledTimes(1);
    expect(h.trackError).toHaveBeenCalledWith(expect.objectContaining({ kind: 'fetch_or_token' }));
  });

  it('không cập nhật được khi đã có danh sách: giữ danh sách và nói rõ là của mấy giờ', () => {
    h.list = ready({ isError: true, error: new Error('Failed to fetch') });
    const view = openPage();
    expect(screen.getByText('Chưa cập nhật được. Danh sách lúc 09:05 có thể đã đổi.')).toBeTruthy();
    expect(screen.getAllByRole('article')).toHaveLength(3);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    view.rerender(page());
    expect(screen.getByText('Mất mạng. Danh sách lúc 09:05 có thể đã đổi.')).toBeTruthy();
  });

  it('mở thẳng đường dẫn một phòng mà danh sách chưa về: trang phía dưới vẫn bấm được', () => {
    h.list = ready({ data: undefined, isError: true, error: new Error('Failed to fetch') });
    const view = openPage('/r/thu?phong=To%C3%A0+A-101');
    const behind = () => view.container.querySelector('.sl-page')!.hasAttribute('inert');
    expect(behind()).toBe(false);
    h.list = ready();
    view.rerender(page());
    expect(screen.getByRole('dialog', { name: 'Phòng 101 · Toà A' })).toBeTruthy();
    expect(behind()).toBe(true);
  });

  it('hết phòng vẫn gọi được số admin đã nhớ; công ty bỏ số thì không gọi số cũ', () => {
    openPage();
    cleanup();
    h.list = ready({ data: [] });
    openPage();
    expect(screen.getByRole('link', { name: 'Gọi admin' }).getAttribute('href')).toBe('tel:0900000009');
    cleanup();
    const quiet = buildings.map((building) => ({ ...building, hotline: '', phone: '' }));
    h.list = ready({ data: quiet });
    openPage();
    expect(screen.queryByRole('link', { name: 'Gọi admin' })).toBeNull();
    cleanup();
    h.list = ready({ data: undefined, isError: true, error: new Error('Failed to fetch') });
    openPage();
    expect(screen.queryByRole('link', { name: 'Gọi admin' })).toBeNull();
  });

  it('hết phòng thì nói hết phòng', () => {
    h.list = ready({ data: [] });
    openPage();
    expect(screen.getByRole('heading', { name: 'Hiện chưa có phòng trống' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'DS TỔNG' })).toBeNull();
  });
});

describe('danh sách phòng', () => {
  it('chỉ phòng đang chào, chia nhóm; đầu trang ghi «Còn 3P»', () => {
    openPage();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Còn 3P');
    expect(screen.getAllByRole('article').map((card) => within(card).getByText(/^Phòng/).textContent))
      .toEqual(['Phòng 101 · Toà A', 'Phòng 201 · Toà A', 'Phòng 301 · Toà B']);
    expect(screen.queryByText(/Phòng 102/)).toBeNull();
    expect(screen.getByText('Hoa hồng 30–40%, thưởng 200K')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tải 5 ảnh' })).toBeTruthy();
  });

  it('thẻ ở xa chưa tải ảnh; tới gần thì ảnh bìa về trước, xong mới tới hai ảnh nhỏ', () => {
    let near: () => void = () => undefined;
    vi.stubGlobal('IntersectionObserver', class {
      constructor(seen: (entries: { isIntersecting: boolean }[]) => void) { near = () => seen([{ isIntersecting: true }]); }
      observe() { /* chưa thẻ nào tới gần */ }
      disconnect() { /* không giữ gì */ }
    });
    h.list = ready({ data: [makeBuilding({ rooms: [makeRoom({ images: photosOf(7) })] })] });
    openPage();
    const photos = () => [...screen.getByRole('article').querySelectorAll('img')].map((image) => image.src.slice(-6));
    expect(photos()).toEqual([]);
    act(() => near());
    expect(photos()).toEqual(['p1.jpg']);
    fireEvent.load(screen.getByRole('img', { name: 'Ảnh phòng 101, toà Toà A' }));
    expect(photos()).toEqual(['p1.jpg', 'p4.jpg', 'p7.jpg']);
  });

  it('lọc khu vực và khoảng giá; lọc hết phòng thì cho gỡ từng bộ lọc', () => {
    openPage();
    press('Khác');
    expect(screen.getAllByRole('article')).toHaveLength(1);
    press('Mọi giá');
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Chọn khoảng giá' })).getByRole('button', { name: /Dưới 4 triệu/ }));
    expect(screen.getByRole('heading', { name: 'Chưa có phòng dưới 4 triệu ở Khác' })).toBeTruthy();
    press('Xem mọi giá ở Khác');
    expect(screen.getAllByRole('article')).toHaveLength(1);
  });

  it('khu vực nhớ từ lần trước mà nay hết phòng thì xem tất cả', () => {
    sessionStorage.setItem('flt:link-sale:khu', JSON.stringify('Đã hết'));
    openPage();
    expect(screen.getAllByRole('article')).toHaveLength(3);
  });

  it('chép tin gửi khách không kèm hoa hồng, thưởng', async () => {
    openPage();
    fireEvent.click(screen.getAllByRole('button', { name: 'Chép tin' })[0]!);
    await screen.findByText('Đã chép tin phòng 101. Mở Zalo rồi dán cho khách.');
    expect(copied[0]).toContain('Hợp đồng tới 30/6 còn 3 triệu/tháng');
    expect(copied[0]).not.toMatch(/hoa hồng|thưởng|%/i);
    expect(screen.getByRole('button', { name: 'Đã chép' })).toBeTruthy();
  });

  it('ưu đãi không đưa được vào tin thì nhắc sale tự ghi thêm', async () => {
    h.list = ready({ data: [makeBuilding({ rooms: [makeRoom({ saleNote: 'Giảm 500k tháng đầu, áp dụng HĐ 12 tháng' })] })] });
    openPage();
    press('Chép tin');
    await screen.findByText('Đã chép tin phòng 101. Tin chưa có đủ ưu đãi, bạn tự ghi thêm.');
    expect(copied[0]).not.toMatch(/500k|12 tháng/);
  });
});

describe('xem phòng và nút quay lại', () => {
  it('mở phòng → quay lại về danh sách → quay lại nữa thì hỏi', async () => {
    openPage();
    press(/^Xem Phòng 101/);
    const room = screen.getByRole('dialog', { name: 'Phòng 101 · Toà A' });
    expect(within(room).getByText('Tin chép gửi khách không có phần này.')).toBeTruthy();
    expect(window.location.search).toContain('phong=');
    await back();
    expect(screen.queryByRole('dialog')).toBeNull();
    await back();
    expect(screen.getByRole('alertdialog', { name: 'Bạn muốn thoát trang này?' })).toBeTruthy();
    press('Ở lại');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getAllByRole('article')).toHaveLength(3);
  });

  it('phòng đang xem có người thuê mất: đóng lại và nói rõ, không để sale chào tiếp', async () => {
    const view = openPage();
    press(/^Xem Phòng 101/);
    h.list = ready({ data: [makeBuilding({ rooms: buildings[0]!.rooms.map((room) => (room.id === 'room-101' ? { ...room, status: 'rented' as const } : room)) })] });
    view.rerender(page());
    await screen.findByText('Phòng này không còn trong danh sách.');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it.each([['chưa khai số riêng thì gọi admin', '', 'Gọi admin', 'tel:0900000009'], ['có số riêng thì gọi số đó', '0900 000 001', 'Gọi quản lý toà', 'tel:0900000001']])(
    'nút gọi trong phòng: toà %s', (_, contactPhone, name, href) => {
      h.list = ready({ data: [makeBuilding({ contactPhone })] });
      openPage('/r/thu?phong=To%C3%A0+A-101');
      expect(within(screen.getByRole('dialog')).getByRole('link', { name }).getAttribute('href')).toBe(href);
    });

  it('phòng hết đúng lúc trang đang đóng ảnh lớn: lùi xong vẫn đóng phòng, không kẹt trang', async () => {
    const view = openPage();
    press(/^Xem Phòng 101/);
    press('Xem ảnh 1 cả màn hình');
    press('Đóng ảnh');
    h.list = ready({ data: [buildings[1]!] });
    view.rerender(page());
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(view.container.querySelector('.sl-page')!.hasAttribute('inert')).toBe(false);
  });

  it('phòng khách pass: hẹn xem gọi khách đang ở, không có nút gọi admin trong phòng', () => {
    openPage('/r/thu?phong=To%C3%A0+B-301');
    const room = within(screen.getByRole('dialog', { name: 'Phòng 301 · Toà B' }));
    expect(room.getByRole('link', { name: 'Gọi' }).getAttribute('href')).toBe('tel:0900000002');
    expect(room.queryByRole('link', { name: 'Gọi admin' })).toBeNull();
  });
});

describe('DS TỔNG', () => {
  it('đọc máy chủ lần nữa rồi mới vẽ, không vẽ từ danh sách đang nhớ', async () => {
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:ds-tong', revokeObjectURL: () => undefined }));
    const fresh = [makeBuilding({ name: 'Bản mới' })];
    h.list = ready({ readFresh: vi.fn(async () => fresh) });
    h.draw.mockResolvedValue({ file: new File(['ảnh'], 'ds.png'), rooms: 1 });
    openPage();
    press('DS TỔNG');
    expect((await screen.findByRole('img', { name: /^Bảng 1 phòng trống/ })).getAttribute('src')).toBe('blob:ds-tong');
    expect(h.draw).toHaveBeenCalledWith(fresh, expect.anything());
  });

  it.each([
    ['máy tính: ảnh đủ nét', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/149.0.0.0 Safari/537.36', undefined],
    ['iPhone: ảnh trong cỡ máy mở được', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) Mobile/15E148 Safari/604.1', 1],
  ])('%s', async (_, userAgent, maxPixels) => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
    h.draw.mockResolvedValue(null);
    openPage();
    press('DS TỔNG');
    await waitFor(() => expect(h.draw).toHaveBeenCalledTimes(1));
    expect(h.draw.mock.calls[0]![1]).toEqual({ maxPixels });
  });

  it('đọc lại không được thì không cho xem bản cũ; thử lại được', async () => {
    const readFresh = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue([]);
    h.list = ready({ readFresh });
    h.draw.mockResolvedValue(null);
    openPage();
    press('DS TỔNG');
    const list = within(await screen.findByRole('dialog', { name: 'Danh sách tổng các phòng trống' }));
    await list.findByText('Chưa mở được DS TỔNG mới nhất. Kiểm tra mạng rồi bấm Thử lại.');
    expect(h.draw).not.toHaveBeenCalled();
    fireEvent.click(list.getByRole('button', { name: 'Thử lại' }));
    await list.findByText('Hiện chưa có phòng trống.');
  });
});

describe('giấy cọc', () => {
  it('mở từ phòng: điền sẵn phòng đó, không tải danh sách song song; đóng thì về đúng phòng', async () => {
    openPage();
    press(/^Xem Phòng 101/);
    press('Gửi giấy cọc phòng này');
    expect(await screen.findByText(/Biểu mẫu giấy cọc room-101/)).toBeTruthy();
    expect(h.tokens[h.tokens.length - 1]).toBeUndefined();
    press('Đóng biểu mẫu');
    expect(await screen.findByRole('dialog', { name: 'Phòng 101 · Toà A' })).toBeTruthy();
  });

  it('mở thẳng đường dẫn giấy cọc rồi đóng thì về danh sách', async () => {
    openPage('/r/thu?giay-coc=1');
    await screen.findByText(/Biểu mẫu giấy cọc/);
    press('Đóng biểu mẫu');
    expect(await screen.findAllByRole('article')).toHaveLength(3);
    expect(window.location.search).toBe('');
  });
});

describe('nhân viên đang đăng nhập', () => {
  const allow = (permissions: PermissionsMap) => { h.signedIn = true; h.permissions.mockReturnValue({ data: permissions }); };

  it('người ngoài mở link: không hỏi quyền, không có nút của nhân viên', async () => {
    openPage();
    press(/^Xem Phòng 101/);
    await act(async () => { await Promise.resolve(); });
    expect(h.permissions).not.toHaveBeenCalled();
    expect(screen.queryByText('Dành cho nhân viên')).toBeNull();
  });

  it('chỉ toà được giao mới có nút Tạo cọc; danh sách đổi giữa chừng thì hộp đang nhập vẫn giữ', async () => {
    allow({ deposits: { create: { org_wide: false, building_ids: ['a'] } } });
    const view = openPage();
    press(/^Xem Phòng 101/);
    fireEvent.click(await screen.findByRole('button', { name: 'Tạo cọc' }));
    expect(await screen.findByText('Hộp tạo cọc 101')).toBeTruthy();
    h.list = ready({ data: [buildings[1]!] });
    view.rerender(page());
    expect(screen.getByText('Hộp tạo cọc 101')).toBeTruthy();
  });

  it('phòng ở toà khác thì không có nút', async () => {
    allow({ deposits: { create: { org_wide: false, building_ids: ['a'] } } });
    openPage('/r/thu?phong=To%C3%A0+B-301');
    await waitFor(() => expect(h.permissions).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Tạo cọc' })).toBeNull();
  });
});
