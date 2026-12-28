// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LifecyclePayload } from '@/lib/roomLifecycle';

const H = vi.hoisted(() => ({
  payload: null as unknown,
  lifecycle: { data: undefined as unknown, isError: false, error: null as unknown },
  extras: {data:undefined as unknown,isError:false,refetch:vi.fn()},
}));
vi.mock('@/contexts/OrganizationContext', () => ({
  useOrganization: () => ({ selectedOrganizationId: 'org' }),
}));
vi.mock('@/hooks/useRoomCashLifecycle', () => ({
  useRoomCashLifecycle: () => ({ data: H.payload, isLoading: false, isError: false, refetch: vi.fn() }),
}));
vi.mock('@/hooks/useContractLifecycle', () => ({
  useContractLifecycle: () => H.lifecycle,
}));
vi.mock('@/hooks/useRoomContractExtras', () => ({
  useRoomContractExtras: () => H.extras,
}));
vi.mock('@/lib/vnDate', () => ({ vnTodayISO: () => '2026-09-25' }));
import RoomContractLifecycleDrawer from '../RoomContractLifecycleDrawer';

const payload: LifecyclePayload = {
  room: { id: 'r204', name: '204', buildingId: 'b', buildingName: '111PVC' },
  range: { from: null, to: null },
  contracts: [
    { id: 'A', number: 'HĐ-A', status: 'TERMINATED', startDate: '2026-01-05', endDate: '2026-07-31', actualEndDate: '2026-07-31', rentPrice: 3_900_000, totalDeposit: 3_900_000, tenantName: 'Hoàng Gia Linh' },
    { id: 'B', number: 'HĐ-B', status: 'ACTIVE', startDate: '2026-08-10', endDate: '2027-02-09', actualEndDate: null, rentPrice: 3_950_000, totalDeposit: 3_950_000, tenantName: 'Ngô Phương Anh' },
  ],
  segments: [
    { contractId: 'A', contractNumber: 'HĐ-A', segIndex: 0, fromDate: '2026-01-05', toDate: '2026-07-31', sourcePath: null, trusted: true, diagnostic: null },
    { contractId: 'B', contractNumber: 'HĐ-B', segIndex: 0, fromDate: '2026-08-10', toDate: null, sourcePath: null, trusted: true, diagnostic: null },
  ],
  events: [{ type: 'CONTRACT_OPENED', date: '2026-08-10', contractId: 'B', amount: null, trusted: true, meta: null }],
  vacancies: [{ fromDate: '2026-07-31', toDate: '2026-08-10', days: 10 }],
  generatedAt: '2026-09-25T00:00:00Z',
};

beforeEach(() => {
  H.payload = payload;
  H.extras={data:undefined,isError:false,refetch:vi.fn()};
  H.lifecycle = { data: undefined, isError: false, error: null };
});
afterEach(cleanup);

describe('RoomContractLifecycleDrawer', () => {
  it('gắn chờ quyết toán theo tháng tiền phòng dù lập từ tháng trước, bỏ nhãn khi chốt', () => {
    H.payload = { ...payload, events: [
      { type: 'INVOICE_ISSUED', date: '2026-06-01', contractId: 'A', amount: 100, trusted: true, meta: { billingMonth: '2026-06' } },
      { type: 'INVOICE_ISSUED', date: '2026-06-30', contractId: 'A', amount: 150, trusted: true, meta: { billingMonth: '2026-07' } },
    ] };
    const props = { roomId: 'r204', roomName: '204', initialYear: 2026, onClose: vi.fn() };
    const pending = new Map([['A', { roomId: 'r204', month: '2026-07', kind: 'NATURAL_EXPIRY' as const }]]);
    const view = render(<RoomContractLifecycleDrawer {...props} pendingReturns={pending} />);
    fireEvent.click(screen.getByText('Hoàng Gia Linh'));
    const label = screen.getByText('Trả Phòng - Hết hạn hợp đồng - Chờ Quyết Toán');
    expect(label.parentElement?.textContent).toContain('Tiền phòng – 07/2026');
    expect(screen.queryByText(/tháng cuối/)).toBeNull();
    view.rerender(<RoomContractLifecycleDrawer {...props} pendingReturns={new Map()} />);
    expect(screen.queryByText(/Chờ Quyết Toán/)).toBeNull();
  });

  it('danh sách năm → bấm hợp đồng → chi tiết → quay lại', () => {
    render(<RoomContractLifecycleDrawer roomId="r204" roomName="204" initialYear={2026} onClose={vi.fn()} />);
    expect(screen.getByText('Phòng 204 · Vòng đời hợp đồng')).toBeTruthy();
    expect(screen.getByText('Phòng trống 10 ngày · 31/07 → 09/08 — Thanh lý HĐ')).toBeTruthy();
    // Nguồn tiền đang tải: không in số cọc nào.
    expect(screen.getAllByText('Đang tải cọc & công nợ…').length).toBe(2);

    fireEvent.click(screen.getByText('Ngô Phương Anh'));
    expect(screen.getByText('Ngô Phương Anh · HĐ-B')).toBeTruthy();
    expect(screen.getByText('Diễn biến từ ngày vào tới ngày ra')).toBeTruthy();
    expect(screen.getByText('Hôm nay · đang ở')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Quay lại danh sách hợp đồng' }));
    expect(screen.getByText('Hợp đồng trong năm 2026')).toBeTruthy();
  });

  it('không lùi quá năm có dữ liệu và không tiến quá năm nay', () => {
    render(<RoomContractLifecycleDrawer roomId="r204" roomName="204" initialYear={2026} onClose={vi.fn()} />);
    expect((screen.getByRole('button', { name: 'Năm sau' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Năm trước' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('lỗi nguồn tiền được nói ra, không đổi thành số 0', () => {
    H.lifecycle = { data: undefined, isError: true, error: new Error('Không đọc được bản ghi thanh lý — thử lại.') };
    render(<RoomContractLifecycleDrawer roomId="r204" roomName="204" initialYear={2026} onClose={vi.fn()} />);
    expect(screen.getByText(/Chưa tải được cọc và công nợ/)).toBeTruthy();
    fireEvent.click(screen.getByText('Ngô Phương Anh'));
    const kpi = (label: string) => screen.getByText(label).parentElement!.textContent!;
    expect(kpi('ĐÃ THU')).toContain('Chưa đủ dữ liệu');
    expect(kpi('KHÁCH CÒN NỢ')).toContain('Chưa đủ dữ liệu');
    // Đang ở: chủ nhà chưa tới hạn hoàn cọc — 0 có căn cứ và phải nói rõ vì sao.
    expect(kpi('CHỦ NHÀ CÒN NỢ KHÁCH')).toContain('Chưa đến hạn hoàn cọc');
  });

  it('nút đóng gọi onClose', () => {
    const onClose = vi.fn();
    render(<RoomContractLifecycleDrawer roomId="r204" roomName="204" initialYear={2026} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
    expect(onClose).toHaveBeenCalled();
  });

  describe('bề rộng panel', () => {
    const innerWidth = window.innerWidth;
    const anchors: HTMLElement[] = [];
    afterEach(() => {
      Object.defineProperty(window, 'innerWidth', { value: innerWidth, configurable: true });
      anchors.splice(0).forEach((a) => a.remove());
    });
    const anchorAt = (right: number) => {
      const el = document.createElement('div');
      el.getBoundingClientRect = () => ({ right } as DOMRect);
      document.body.appendChild(el);
      anchors.push(el);
      return el;
    };
    const panel = () => document.querySelector<HTMLElement>('.rcl')!;

    it('mép trái bám mép phải khung cuộn cột Khoản thu (chỗ thanh cuộn)', () => {
      Object.defineProperty(window, 'innerWidth', { value: 1915, configurable: true });
      render(<RoomContractLifecycleDrawer roomId="r204" roomName="204" initialYear={2026} onClose={vi.fn()} alignAfter={anchorAt(985.6)} />);
      expect(panel().style.left).toBe('985px');
      expect(panel().style.width).toBe('auto');
    });

    it('cột Thu chiếm gần hết bề ngang → giữ bề rộng mặc định 760px', () => {
      Object.defineProperty(window, 'innerWidth', { value: 1915, configurable: true });
      render(<RoomContractLifecycleDrawer roomId="r204" roomName="204" initialYear={2026} onClose={vi.fn()} alignAfter={anchorAt(1880)} />);
      expect(panel().style.left).toBe(`${1915 - 760}px`);
    });

    it('không có mốc → rộng mặc định theo CSS', () => {
      render(<RoomContractLifecycleDrawer roomId="r204" roomName="204" initialYear={2026} onClose={vi.fn()} />);
      expect(panel().style.left).toBe('');
    });
  });
});

describe('RPC mới — một nguồn tiền, hoa hồng là mốc (số giả)', () => {
  const tien = (o: { roomCount?: number } = {}) => {
    const s = { issued: 7_900_000, paidCash: 7_900_000, offset: 0, debt: 0, overpaid: 0, invoiceCount: 2, roomCount: 1, depositOnInvoices: 0 };
    return { contract: { ...s, roomCount: o.roomCount ?? 1, paidCash: 12_000_000, debt: 300_000 }, room: s, refund: null };
  };
  const phieu = (type: string, code: string) => ({
    type, date: '2026-08-12', contractId: 'B', amount: 1_000_000, trusted: false,
    meta: { voucherId: `v-${code}`, code, name: 'Phiếu giả', kind: type.startsWith('SALE') ? 'sale' : 'broker', link: 'direct', legacyDup: false },
  });
  const voi = (events: LifecyclePayload['events'], o: { roomCount?: number } = {}): LifecyclePayload => ({
    ...payload,
    contracts: payload.contracts.map((c) => (c.id === 'B' ? { ...c, originalEndDate: '2026-11-09', money: tien(o) } : c)),
    events: [...payload.events, ...events],
  });
  const moChiTiet = () => {
    render(<RoomContractLifecycleDrawer roomId="r204" roomName="204" initialYear={2026} onClose={vi.fn()} />);
    fireEvent.click(screen.getByText('Ngô Phương Anh'));
  };
  const kpi = (label: string) => screen.getByText(label).parentElement!.textContent!;

  it('phiếu chưa chi chấm rỗng, phiếu đã hoàn tác gạch ngang số tiền; dòng Ký HĐ in hạn gốc', () => {
    H.payload = voi([phieu('SALE_BONUS_PENDING', 'PC-GIA-1'), phieu('COMMISSION_REVERSED', 'PC-GIA-2')]);
    moChiTiet();
    const dong = (title: string) => screen.getByText(title).closest('.rcl-ev') as HTMLElement;
    const cho = dong('Thưởng Sale');
    expect((cho.querySelector('.rcl-ev__dot') as HTMLElement).style.background).toMatch(/#fff|rgb\(255, 255, 255\)/);
    expect(cho.textContent).toContain('Chưa chi');
    const dao = dong('Hoa hồng môi giới');
    expect((dao.querySelector('.rcl-ev__amt > div') as HTMLElement).style.textDecoration).toBe('line-through');
    expect(dao.textContent).toContain('Đã hoàn tác');
    expect(screen.getByText('HĐ-B · thời hạn 10/08/2026 → 09/11/2026 · gia hạn tới 09/02/2027')).toBeTruthy();
  });

  it('ô ĐÃ THU đọc money theo phòng, chữ phụ mới, KHÔNG đổi khi có phiếu hoa hồng', () => {
    H.payload = voi([]);
    moChiTiet();
    const khong = [kpi('ĐÃ THU'), kpi('KHÁCH CÒN NỢ')];
    expect(khong[0]).toContain('7.900.000 đ');
    expect(khong[0]).toContain('Khách đã nộp · không gồm cọc, không gồm cấn trừ');
    cleanup();
    H.payload = voi([phieu('COMMISSION_PAID', 'PC-GIA-3'), phieu('SALE_BONUS_UNPOSTED', 'PC-GIA-4')]);
    moChiTiet();
    expect([kpi('ĐÃ THU'), kpi('KHÁCH CÒN NỢ')]).toEqual(khong);
  });

  it('HĐ có hoá đơn ở ≥ 2 phòng ⇒ dòng nhỏ "Cả HĐ" dưới 3 số tổng; một phòng thì không', () => {
    H.payload = voi([], { roomCount: 2 });
    moChiTiet();
    expect(screen.getByText('Cả HĐ (2 phòng): đã nộp 12.000.000 đ · còn nợ 300.000 đ')).toBeTruthy();
    cleanup();
    H.payload = voi([]);
    moChiTiet();
    expect(document.querySelector('.rcl-kpis__note')).toBeNull();
  });
});

it('does not expose raw money diagnostics and shows a retry for missing extra sources',()=>{
 H.lifecycle={data:undefined,isError:true,error:new Error('SQL SELECT public.internal')};
 H.extras={data:undefined,isError:true,refetch:vi.fn()};
 render(<RoomContractLifecycleDrawer roomId="r204" roomName="204" initialYear={2026} onClose={vi.fn()}/>);
 expect(document.body.textContent).not.toContain('SQL SELECT');
 expect(screen.getByText(/Chưa tải đủ thông tin gia hạn/)).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'Tải lại thông tin bổ sung'}));expect(H.extras.refetch).toHaveBeenCalledTimes(1);
});
