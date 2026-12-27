// @vitest-environment jsdom
// Đợt 2 (06/12/2026): đầu trang gọn và cuộn CÙNG danh sách, thu thành một dòng tóm tắt khi cuộn xuống;
// Khoảng giá thành một ô chọn; sơ đồ tầng giữ chữ đọc được và cuộn ngang thay vì ép vừa bề ngang.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { layoutFloor, type Building, type Room } from '../sampleData';
import { shouldCollapseHeader } from '../useCollapsingHeader';
import { FLOOR_MIN_ROOM_PX, FloorPlan, floorScale } from '../PhongTrongParts';

vi.mock('../usePhongTrong', () => ({ usePhongTrong: () => ({ data: [], isLoading: false, isError: false }) }));
vi.mock('@/hooks/useAuth', () => ({ useSession: () => ({ data: null }) }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: null }) }));
vi.mock('../useTracking', () => ({
  useTracking: () => ({ track: vi.fn(), trackError: vi.fn() }),
  useTrack: () => ({ track: vi.fn(), trackError: vi.fn() }),
  useRoomImpression: () => () => {},
  TrackingProvider: ({ children }: { children: React.ReactNode }) => children,
}));
import PhongTrongPage from '../PhongTrongPage';

const room = (id: string, buildingId: string, floor: number, price: number, i: number): Room => ({
  id, no: floor * 100 + i, code: String(floor * 100 + i), buildingId, buildingName: buildingId, buildingArea: 'Quận 1',
  buildingAddr: '', floor, type: 'Studio', price, area: 20, status: 'free', amenities: [], availDate: null,
  imgCount: 0, phClass: '', x: 0, y: 0, w: 150, h: 118,
});
const building = (id: string, district: string, n: number): Building => {
  const rooms = Array.from({ length: n }, (_, i) => room(`${id}-${i}`, id, 3, 3 + (i % 3), i + 1));
  return {
    id, code: id, name: id, area: district, district, address: '', manager: '', phone: '', lift: false, policy: '',
    floors: [layoutFloor(3, rooms)], rooms, freeCount: n, total: n,
  };
};
const buildings = [building('102LVT', 'Quận Gò Vấp', 3), building('1392QT', 'Quận Tân Bình', 20)];

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('shouldCollapseHeader', () => {
  it('chỉ thu gọn khi đầu trang đã gần cuộn khỏi màn', () => {
    expect(shouldCollapseHeader(0, 147)).toBe(false);
    expect(shouldCollapseHeader(120, 147)).toBe(false);
    expect(shouldCollapseHeader(140, 147)).toBe(true);
    expect(shouldCollapseHeader(900, 147)).toBe(true);
    expect(shouldCollapseHeader(500, 0)).toBe(false); // chưa đo được chiều cao
  });
});

describe('đầu trang công khai', () => {
  const view = () => render(<MemoryRouter><PhongTrongPage buildings={buildings} /></MemoryRouter>);

  it('nằm TRONG vùng cuộn: vuốt dọc trên thanh chip vẫn cuộn trang', () => {
    const { container } = view();
    const scroll = container.querySelector('.scroll')!;
    expect(scroll.querySelector('.hdr .districts')).toBeTruthy();
    expect(scroll.querySelector('.hdr .props')).toBeTruthy();
    // Không còn ba nhãn mục chiếm dòng riêng.
    expect(container.querySelector('.sel-lbl')).toBeNull();
    expect(screen.getByRole('button', { name: 'Mọi khu vực' })).toBeTruthy();
  });

  it('cuộn xuống ⇒ dòng tóm tắt bộ lọc hiện; chạm ⇒ cuộn lên đầu', async () => {
    const { container } = view();
    const scroll = container.querySelector('.scroll') as HTMLDivElement;
    const hdr = container.querySelector('.hdr') as HTMLDivElement;
    Object.defineProperty(hdr, 'offsetHeight', { configurable: true, value: 147 });
    const mini = container.querySelector('.hdr-mini') as HTMLButtonElement;
    expect(mini.className).not.toContain('show');
    expect(mini.getAttribute('aria-hidden')).toBe('true');
    expect(mini.tabIndex).toBe(-1);

    scroll.scrollTop = 600;
    await act(async () => { fireEvent.scroll(scroll); await new Promise((r) => setTimeout(r, 40)); });
    expect(mini.className).toContain('show');
    expect(scroll.className).toContain('collapsed');
    expect(mini.getAttribute('aria-hidden')).toBe('false');
    expect(mini.textContent).toContain('Tổng hợp');
    expect(mini.textContent).toContain('Mọi khu vực');
    expect(mini.textContent).toContain('Mọi giá');
    expect(mini.textContent).toContain('23 đang chào');

    const scrollTo = vi.fn();
    scroll.scrollTo = scrollTo as unknown as typeof scroll.scrollTo;
    fireEvent.click(mini);
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
  });

  it('Khoảng giá là một ô chọn: chip toà giữ tổng trước khi lọc giá, dòng «Theo bộ lọc» đổi theo dải giá', () => {
    view();
    const select = screen.getByRole('combobox', { name: 'Khoảng giá' }) as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(['Mọi giá', '< 4tr', '4–5tr', '> 5tr']);
    expect(screen.getByText('Theo bộ lọc · 23 đang chào')).toBeTruthy();
    fireEvent.change(select, { target: { value: 'lt4' } });
    expect(select.value).toBe('lt4');
    // Chip toà: tổng trước khi lọc giá (main 27/12), không đổi theo dải giá.
    expect(screen.getByRole('button', { name: /1392QT/ }).textContent).toContain('20 đang chào');
    expect(screen.getByRole('button', { name: /Tổng hợp/ }).textContent).toContain('23 đang chào');
    // 20 phòng giá 3/4/5 lặp lại → 7 phòng < 4tr; 3 phòng của toà kia → 1.
    expect(screen.getByText('Theo bộ lọc · 8 đang chào')).toBeTruthy();
  });

  it('chế độ nhúng trong app: không có thanh thương hiệu, vẫn đủ Danh sách/Sơ đồ + Khoảng giá', () => {
    const { container } = render(<MemoryRouter><PhongTrongPage buildings={buildings} embedded /></MemoryRouter>);
    expect(container.querySelector('.brand-mark')).toBeNull();
    expect(container.querySelector('.hdr-dl')).toBeNull();
    expect(screen.getByRole('button', { name: 'Sơ đồ' })).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Khoảng giá' })).toBeTruthy();
  });
});

describe('sơ đồ tầng: chữ đọc được, cuộn ngang', () => {
  it('floorScale giữ ô phòng ≥ FLOOR_MIN_ROOM_PX thay vì ép vừa 311 px', () => {
    const big = buildings[1].floors[0];
    const s = floorScale(big, 311);
    expect(big.canvasW * s).toBeGreaterThan(311); // phải cuộn ngang
    expect(Math.min(...big.rooms.map((r) => Math.min(r.w, r.h))) * s).toBeGreaterThanOrEqual(FLOOR_MIN_ROOM_PX - 0.01);
    expect(17 * s).toBeGreaterThanOrEqual(9); // cỡ chữ gốc × hệ số; CSS còn chặn dưới 13/11 px
    const small = buildings[0].floors[0];
    expect(floorScale(small, 311)).toBeCloseTo(Math.min(1, 311 / small.canvasW)); // tầng nhỏ vẫn vừa khung
    expect(floorScale(small, 2000)).toBe(1); // không phóng to quá cỡ thiết kế
  });

  it('toà 20 phòng/tầng: toạ độ nhân hệ số, không transform; có gợi ý vuốt ngang', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(311);
    const { container } = render(<FloorPlan building={buildings[1]} showRented={false} bandTest={() => true} onOpen={vi.fn()} />);
    const canvas = container.querySelector('.fp-canvas') as HTMLDivElement;
    expect(canvas.style.transform).toBe('');
    expect(parseFloat(canvas.style.width)).toBeGreaterThan(311);
    const roomBox = container.querySelector('.fp-room') as HTMLButtonElement;
    expect(parseFloat(roomBox.style.width)).toBeGreaterThanOrEqual(64);
    expect(parseFloat(roomBox.style.height)).toBeGreaterThanOrEqual(FLOOR_MIN_ROOM_PX - 0.1);
    expect(container.querySelector('.fp-hint')?.textContent).toContain('Vuốt ngang');
  });
});
