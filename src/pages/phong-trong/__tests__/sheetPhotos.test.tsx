// @vitest-environment jsdom
// Thẻ phòng của nhân viên: Tải ảnh / Chia sẻ theo lô ≤ 10, phân biệt hết hạn cử chỉ với từ chối thật, máy tính báo
// «đã gửi lệnh», khung web trong Zalo nhấn giữ từng ảnh; không còn nút Tim; số phòng hiện theo mã.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DetailSheet } from '../PhongTrongSheet';
import { FloorPlan, OverviewView } from '../PhongTrongParts';
import { Icon } from '../icons';
import { mapPayloadToBuildings, type RpcPayload } from '../supabaseData';
import type { Room } from '../sampleData';

vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1';
const ANDROID_ZALO = 'Mozilla/5.0 (Linux; Android 15; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/149.0.0.0 Mobile Safari/537.36 Zalo android/500';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36';

const share = vi.fn();
const fetchFile = vi.fn();
const photo = () => ({ ok: true, status: 200, blob: async () => new Blob(['ảnh'], { type: 'image/jpeg' }) });
const device = (userAgent: string, sharesFiles: boolean) => vi.stubGlobal('navigator', {
  userAgent, maxTouchPoints: userAgent === WINDOWS ? 0 : 5,
  ...(sharesFiles ? { share, canShare: () => true } : {}),
});

const payload = (count: number, extra: Partial<RpcPayload['rooms'][number]> = {}): RpcPayload => ({
  areas: [{ id: 'cum-joey', name: 'JOEY' }],
  buildings: [{ id: 'nk', name: '950NK', code: 'NK', district: null, ward: 'Phường 3', address: '950 Đường Thử', total_floors: 6, area_ids: ['cum-joey'] }],
  rooms: [{
    id: 'paris5', building_id: 'nk', floor: 5, name: 'PARIS 5', code: '503', area: 25, rent_price: 5_000_000, max_occupants: 2,
    amenities: [], images: Array.from({ length: count }, (_, i) => `https://anh.test/p${i + 1}.jpg`), description: null,
    status_public: 'free', avail_date: null, sale_state: 'READY', sale_today: '2026-12-28', expected_ready_on: null, ...extra,
  }],
});

const open = (count: number, extra: Partial<RpcPayload['rooms'][number]> = {}) => {
  const [building] = mapPayloadToBuildings(payload(count, extra), { includeInternal: true });
  const room = building.rooms[0]!;
  const onToast = vi.fn();
  const view = render(<DetailSheet room={room} show onClose={vi.fn()} onToast={onToast} onGo={vi.fn()} buildings={[building]} />);
  return { onToast, view, room };
};
/** Cho ảnh tải sẵn lúc mở thẻ chạy xong. */
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((done) => setTimeout(done, 0)); });
const sharedNames = (call: number) => ((share.mock.calls[call]![0] as { files: File[] }).files).map((file) => file.name);
const lastToast = (onToast: ReturnType<typeof vi.fn>) => String(onToast.mock.calls.at(-1)?.[0] ?? '');
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
/** Bấm rồi chờ cả chuỗi xử lý sau cú bấm (share, chép chữ, mở ảnh lớn) chạy xong. */
const press = async (name: string) => { click(name); await settle(); };

beforeEach(() => {
  vi.stubGlobal('fetch', fetchFile);
  fetchFile.mockImplementation(async () => photo());
  share.mockResolvedValue(undefined);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); share.mockReset(); fetchFile.mockReset(); });

describe('Tải ảnh trên iPhone (chia sẻ tệp được)', () => {
  it('phòng 18 ảnh: mỗi cú bấm một lô ≤ 10, báo đã lưu bao nhiêu và còn bao nhiêu; xong thì làm lại từ đầu', async () => {
    device(IPHONE, true);
    const { onToast } = open(18);
    await settle();
    // Ảnh đã sẵn: navigator.share chạy ngay trong cú bấm, không chờ gì (iPhone từ chối nếu quá hạn cử chỉ).
    click('Tải ảnh');
    expect(share).toHaveBeenCalledTimes(1);
    await settle();
    expect(sharedNames(0)).toHaveLength(10);
    expect(sharedNames(0)[0]).toBe('950NK-503-01.jpg');
    expect(lastToast(onToast)).toBe('Đã lưu 10/18 ảnh — bấm Tải ảnh lần nữa để lưu 8 ảnh còn lại');
    await press('Tải ảnh');
    expect(sharedNames(1)).toEqual(Array.from({ length: 8 }, (_, i) => `950NK-503-${String(i + 11).padStart(2, '0')}.jpg`));
    expect(lastToast(onToast)).toBe('Đã lưu đủ 18 ảnh');
    await press('Tải ảnh');
    expect(sharedNames(2)).toHaveLength(10);
    // Tải ảnh chỉ gửi ảnh, không kèm chữ.
    expect(share.mock.calls.every(([data]) => !('text' in (data as object)))).toBe(true);
  });

  it('ảnh đã sẵn mà máy vẫn từ chối: từ chối thật, mở ảnh lớn ở ảnh đầu để nhấn giữ; không bao giờ mời bấm lại', async () => {
    device(IPHONE, true);
    share.mockRejectedValue(new DOMException('từ chối', 'NotAllowedError'));
    const { onToast, view } = open(12);
    await settle();
    await press('Tải ảnh');
    expect(share).toHaveBeenCalledTimes(1);
    expect(lastToast(onToast)).toBe('Nhấn giữ từng ảnh để lưu');
    expect(view.container.querySelector('.lightbox.show')).toBeTruthy();
    expect(view.container.querySelector('.lb-count')?.textContent).toBe('1/12');
    // Kéo chuột vẫn cuộn ảnh lớn (trình duyệt không kéo ảnh ra); nhấn giữ đi vào chính ảnh, xem bài CSS bên dưới.
    expect(view.container.querySelector('.lb-slide img')?.getAttribute('draggable')).toBe('false');
    await press('Lưu tất cả ảnh');
    expect(share).toHaveBeenCalledTimes(1);
    expect(onToast.mock.calls.map(([msg]) => String(msg)).some((msg) => msg.includes('lần nữa'))).toBe(false);
  });

  it('ảnh chưa sẵn lúc bấm (chờ tải làm hết hạn cử chỉ): mời bấm lại MỘT lần; lần sau ảnh đã sẵn thì gửi được', async () => {
    device(IPHONE, true);
    const pending: (() => void)[] = [];
    fetchFile.mockImplementation(() => new Promise((done) => { pending.push(() => done(photo())); }));
    share.mockRejectedValueOnce(new DOMException('hết hạn', 'NotAllowedError'));
    const { onToast } = open(3);
    click('Tải ảnh');
    await act(async () => { pending.forEach((finish) => finish()); });
    await settle();
    expect(onToast.mock.calls.map(([msg]) => msg)).toEqual(['Đang chuẩn bị ảnh…', 'Ảnh đã sẵn sàng — bấm Tải ảnh lần nữa']);
    await press('Tải ảnh');
    expect(share).toHaveBeenCalledTimes(2);
    expect(sharedNames(1)).toHaveLength(3);
    expect(onToast).toHaveBeenCalledTimes(2);
  });

  it('lần mời bấm lại mà vẫn bị từ chối thì sang nhấn giữ, không quay vòng', async () => {
    device(IPHONE, true);
    const pending: (() => void)[] = [];
    fetchFile.mockImplementation(() => new Promise((done) => { pending.push(() => done(photo())); }));
    share.mockRejectedValue(new DOMException('từ chối', 'NotAllowedError'));
    const { onToast, view } = open(3);
    click('Tải ảnh');
    await act(async () => { pending.forEach((finish) => finish()); });
    await settle();
    await press('Tải ảnh');
    expect(lastToast(onToast)).toBe('Nhấn giữ từng ảnh để lưu');
    expect(view.container.querySelector('.lightbox.show')).toBeTruthy();
    await press('Tải ảnh');
    expect(share).toHaveBeenCalledTimes(2);
    expect(onToast.mock.calls.filter(([msg]) => String(msg).includes('lần nữa'))).toHaveLength(1);
  });

  it('bấm hai lần liền khi bảng chia sẻ chưa đóng: lần sau bị bỏ qua, không bị coi là máy từ chối', async () => {
    device(IPHONE, true);
    let finish: () => void = () => {};
    share.mockImplementationOnce(() => new Promise<void>((done) => { finish = done; }));
    share.mockRejectedValue(new DOMException('đang có lượt chia sẻ', 'InvalidStateError'));
    const { onToast, view } = open(18);
    await settle();
    click('Tải ảnh');
    click('Tải ảnh');
    expect(share).toHaveBeenCalledTimes(1);
    await act(async () => { finish(); });
    await settle();
    expect(lastToast(onToast)).toBe('Đã lưu 10/18 ảnh — bấm Tải ảnh lần nữa để lưu 8 ảnh còn lại');
    expect(view.container.querySelector('.lightbox.show')).toBeNull();
  });

  it('có ảnh lấy không được: báo số ảnh thật và số ảnh thiếu, không nói «đủ»', async () => {
    device(IPHONE, true);
    fetchFile.mockImplementation(async (src: string) => (src.endsWith('/p12.jpg') ? { ok: false, status: 404, blob: async () => new Blob(['{}'], { type: 'application/json' }) } : photo()));
    const { onToast } = open(12);
    await settle();
    await press('Tải ảnh');
    expect(lastToast(onToast)).toBe('Đã lưu 10/11 ảnh — bấm Tải ảnh lần nữa để lưu 1 ảnh còn lại');
    await press('Tải ảnh');
    expect(sharedNames(1)).toEqual(['950NK-503-11.jpg']);
    expect(lastToast(onToast)).toBe('Đã lưu 11 ảnh (1 ảnh không lấy được)');
  });

  it('đang chờ ảnh mà đã sang phòng khác: bỏ lượt của phòng cũ', async () => {
    device(IPHONE, true);
    const pending: (() => void)[] = [];
    fetchFile.mockImplementation(() => new Promise((done) => { pending.push(() => done(photo())); }));
    const { onToast, view, room } = open(3);
    click('Tải ảnh');
    const other: Room = { ...room, id: 'khac', code: '504', images: [] };
    view.rerender(<DetailSheet room={other} show onClose={vi.fn()} onToast={onToast} onGo={vi.fn()} buildings={[]} />);
    await act(async () => { pending.forEach((done) => done()); });
    await settle();
    expect(share).not.toHaveBeenCalled();
    expect(onToast.mock.calls.map(([msg]) => msg)).toEqual(['Đang chuẩn bị ảnh…']);
  });

  it('tự đóng bảng chia sẻ: im lặng, lần bấm sau gửi lại đúng lô đó', async () => {
    device(IPHONE, true);
    share.mockRejectedValueOnce(new DOMException('đóng', 'AbortError'));
    const { onToast } = open(12);
    await settle();
    await press('Tải ảnh');
    expect(onToast).not.toHaveBeenCalled();
    await press('Tải ảnh');
    expect(sharedNames(1)).toEqual(sharedNames(0));
    expect(lastToast(onToast)).toBe('Đã lưu 10/12 ảnh — bấm Tải ảnh lần nữa để lưu 2 ảnh còn lại');
  });
});

describe('Chia sẻ', () => {
  it('lô đầu kèm chữ và tiêu đề, lô sau chỉ ảnh, theo con trỏ riêng', async () => {
    device(IPHONE, true);
    const { onToast } = open(12);
    await settle();
    await press('Chia sẻ');
    const first = share.mock.calls[0]![0] as { title?: string; text?: string; files: File[] };
    expect(first.files).toHaveLength(10);
    expect(first.title).toBe('950NK · 503');
    expect(first.text).toContain('Phòng 503');
    expect(lastToast(onToast)).toBe('Đã gửi 10/12 ảnh — bấm Chia sẻ lần nữa để gửi 2 ảnh còn lại');
    await press('Chia sẻ');
    const second = share.mock.calls[1]![0] as { text?: string; files: File[] };
    expect(second.files.map((file) => file.name)).toEqual(['950NK-503-11.jpg', '950NK-503-12.jpg']);
    expect(second.text).toBeUndefined();
    expect(lastToast(onToast)).toBe('Đã gửi đủ 12 ảnh');
    // Con trỏ của Tải ảnh không bị Chia sẻ đẩy đi.
    await press('Tải ảnh');
    expect(sharedNames(2)[0]).toBe('950NK-503-01.jpg');
  });

  it('máy không chia sẻ được tệp: giữ cách cũ, chép chữ', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { userAgent: ANDROID_ZALO, maxTouchPoints: 5, clipboard: { writeText } });
    const { onToast } = open(4);
    await press('Chia sẻ');
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(String(writeText.mock.calls[0]![0])).toContain('Phòng 503');
    expect(lastToast(onToast)).toBe('Đã copy thông tin phòng — ảnh vui lòng gửi kèm thủ công');
  });

  // Chủ chốt 06/12/2026: thưởng sale chỉ sale thấy. Thẻ phòng vẫn hiện đủ ô, tin gửi khách thì không.
  // Kiểu ô hay gặp nhất trên production: giá ưu đãi vẫn vào tin, nên lời nhắc không bảo ghi thêm gì.
  const SALE_NOTE = 'Flash Sale Giảm còn 4Tr5 cho HĐ Tới 31/8 + Thưởng Sale 500K';
  const HINT = 'Tin gửi khách đã bỏ thưởng sale';

  it('ô Khuyến mãi có thưởng sale: tin chỉ có giá ưu đãi, lô đầu nhắc người gửi', async () => {
    device(IPHONE, true);
    const { onToast } = open(12, { sale_note: SALE_NOTE });
    expect(document.body.textContent).toContain(SALE_NOTE); // nhân viên vẫn thấy đủ ô
    await settle();
    await press('Chia sẻ');
    const first = share.mock.calls[0]![0] as { text?: string };
    expect(first.text).toContain('• Khuyến mãi: Hợp đồng tới 31/8 còn 4,5 triệu/tháng');
    expect(first.text).not.toMatch(/thưởng|500k/i);
    expect(lastToast(onToast)).toBe(`Đã gửi 10/12 ảnh — bấm Chia sẻ lần nữa để gửi 2 ảnh còn lại. ${HINT}`);
    await press('Chia sẻ');
    expect(lastToast(onToast)).toBe('Đã gửi đủ 12 ảnh');
  });

  it('ô Khuyến mãi có thưởng sale, máy chỉ chép chữ: chữ chép không có thưởng, kèm lời nhắc', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { userAgent: ANDROID_ZALO, maxTouchPoints: 5, clipboard: { writeText } });
    const { onToast } = open(4, { sale_note: SALE_NOTE });
    await press('Chia sẻ');
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(String(writeText.mock.calls[0]![0])).not.toMatch(/thưởng|500k/i);
    expect(lastToast(onToast)).toBe(`Đã copy thông tin phòng — ảnh vui lòng gửi kèm thủ công. ${HINT}`);
  });
});

describe('Tải ảnh trên máy tính và trong khung web của Zalo', () => {
  it('máy tính: tải về thư mục, báo «đã gửi lệnh» theo số ảnh thật, kể cả khi có ảnh lỗi', async () => {
    device(WINDOWS, false);
    fetchFile.mockImplementation(async (src: string) => (src.endsWith('/p2.jpg') ? { ok: false, status: 404, blob: async () => new Blob(['{}'], { type: 'application/json' }) } : photo()));
    const clicks = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    URL.createObjectURL = vi.fn(() => 'blob:anh');
    URL.revokeObjectURL = vi.fn();
    const { onToast } = open(3);
    await settle();
    await press('Tải ảnh');
    await waitFor(() => expect(lastToast(onToast)).toBe('Đã gửi lệnh tải 2 ảnh — xem thư mục Tải về (1 ảnh không lấy được)'), { timeout: 3000 });
    expect(clicks).toHaveBeenCalledTimes(2);
    expect(share).not.toHaveBeenCalled();
  });

  it('ảnh lớn nhận nhấn giữ: CSS không chặn chạm vào ảnh; lời nhắc nổi trên ảnh lớn', () => {
    const css = readFileSync(resolve(__dirname, '../phongTrong.css'), 'utf8');
    const rule = /\.lb-slide img \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(rule).not.toMatch(/pointer-events:\s*none/);
    expect(rule).toMatch(/-webkit-touch-callout:\s*default/);
    expect(css).toMatch(/\.lightbox\.show ~ \.pt-toast \{[^}]*z-index: 101/);
  });

  it('CSS của màn không có luật cho lớp `toast` trần: tệp được chèn cả trang Sale Phòng, thông báo sonner mang lớp đó', () => {
    const css = readFileSync(resolve(__dirname, '../phongTrong.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toMatch(/\.toast(?![\w-])/);
  });

  it('khung web trong Zalo (không nhận tệp): mở ảnh lớn, nhắc nhấn giữ', async () => {
    device(ANDROID_ZALO, false);
    const { onToast, view } = open(5);
    await press('Tải ảnh');
    expect(lastToast(onToast)).toBe('Nhấn giữ từng ảnh để lưu');
    expect(view.container.querySelector('.lightbox.show')).toBeTruthy();
    expect(view.container.querySelector('.lb-count')?.textContent).toBe('1/5');
  });
});

describe('thẻ phòng và số phòng', () => {
  it('không còn nút Tim; biểu tượng Tim đã gỡ', () => {
    device(IPHONE, true);
    const { view } = open(1);
    expect(view.container.querySelector('.btn-ghost')).toBeNull();
    expect(view.container.querySelectorAll('.sh-actions button')).toHaveLength(4);
    expect('Heart' in Icon || 'HeartFill' in Icon).toBe(false);
  });

  it('Khu vực không ra tên cụm hay phường; ô Tổng hợp và sơ đồ tầng in mã phòng, không in số sắp xếp', () => {
    const source = payload(0);
    // Mã có chữ khác số sắp xếp («503B» → no 503) để bài này đỏ nếu màn quay lại in `no`.
    source.rooms[0] = { ...source.rooms[0]!, code: '503B' };
    const [building] = mapPayloadToBuildings(source, { includeInternal: true });
    expect(building.district).toBe('Khác');
    expect(building.rooms[0]!.buildingArea).toBe('Khác');
    const room: Room = building.rooms[0]!;
    expect(room.no).toBe(503);
    const overview = render(<OverviewView buildings={[building]} showRented={false} bandTest={() => true} onOpen={vi.fn()} />);
    expect([...overview.container.querySelectorAll('.ovq')].map((el) => el.textContent?.split('·')[0])).toEqual(['503B']);
    overview.unmount();
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const plan = render(<FloorPlan building={building} showRented={false} bandTest={() => true} onOpen={vi.fn()} />);
    expect([...plan.container.querySelectorAll('.fr-no')].map((el) => el.textContent)).toEqual(['503B']);
  });
});
