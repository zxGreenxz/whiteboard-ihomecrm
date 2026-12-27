// @vitest-environment jsdom
// Nút của một phiếu trên các màn ngoài trang Thu chi: bày đúng những gì máy chủ cho, và mở đúng hộp chung của trang Thu chi.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NutPhieu, type NutPhieuProps } from '../NutPhieu';
import HopPhieu from '../HopPhieu';
import type { ThuChiNut } from '@/lib/thuChi/hopDong';

const H = vi.hoisted(() => ({
  phieu: null as Record<string, unknown> | null,
  actions: { anyOpen: true, pay: vi.fn(), undo: vi.fn(), cancel: vi.fn() },
}));
vi.mock('@/hooks/income-expenses/detailRead', () => ({ useIncomeExpenseDetail: () => ({ data: H.phieu, isFetchedAfterMount: true, isError: false, refetch: vi.fn() }) }));
vi.mock('@/hooks/income-expenses/useVoucherActions', () => ({ useVoucherActions: () => H.actions }));
vi.mock('@/components/income-expenses/VoucherActionDialogs', () => ({ default: () => null }));

const nut = (over: Partial<ThuChiNut>): ThuChiNut => ({
  voucherId: 'v1', state: 'CHUA_CHI',
  pay: { allowed: false, reason: null, lockedCashbookId: null, hasImage: false },
  undo: { allowed: false, reason: null },
  cancel: { allowed: false, reason: null, mode: null, effects: [] },
  warnings: [], ...over,
});
const hop = { chi: vi.fn(), hoanTac: vi.fn(), huy: vi.fn() };
const hoi = (data?: Record<string, ThuChiNut>, them: Partial<NutPhieuProps['hoi']> = {}) =>
  ({ data, isError: false, isFetching: false, refetch: vi.fn(), ...them }) as NutPhieuProps['hoi'];
const cacNut = () => screen.queryAllByRole('button').map((item) => item.textContent);

beforeEach(() => { vi.clearAllMocks(); H.phieu = null; });
afterEach(cleanup);

describe('NutPhieu', () => {
  it('phiếu Chưa chi: bày Chi và Huỷ, bấm là mở hộp của đúng phiếu', () => {
    render(<NutPhieu voucherId="v1" organizationId="o1" hop={hop} hoi={hoi({ v1: nut({ pay: { allowed: true, reason: null, lockedCashbookId: null, hasImage: true }, cancel: { allowed: true, reason: null, mode: 'THUONG', effects: [] } }) })} />);
    expect(cacNut()).toEqual(['Chi', 'Huỷ']);
    fireEvent.click(screen.getByRole('button', { name: 'Chi' }));
    fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }));
    expect(hop.chi).toHaveBeenCalledWith({ id: 'v1', organizationId: 'o1' });
    expect(hop.huy).toHaveBeenCalledWith({ id: 'v1', organizationId: 'o1' });
  });

  it('phiếu Đã chi: bày Hoàn tác và Huỷ, không còn nút Chi', () => {
    render(<NutPhieu voucherId="v1" hop={hop} hoi={hoi({ v1: nut({ state: 'DA_CHI', undo: { allowed: true, reason: null }, cancel: { allowed: true, reason: null, mode: 'THUONG', effects: [] } }) })} />);
    expect(cacNut()).toEqual(['Hoàn tác', 'Huỷ']);
    fireEvent.click(screen.getByRole('button', { name: 'Hoàn tác' }));
    expect(hop.hoanTac).toHaveBeenCalledWith({ id: 'v1', organizationId: undefined });
  });

  it('chưa chi được thì khoá nút Chi và nói đúng lý do của máy chủ', () => {
    render(<NutPhieu voucherId="v1" hop={hop} hoi={hoi({ v1: nut({ pay: { allowed: false, reason: 'Bạn chưa giữ sổ quỹ nào.', lockedCashbookId: null, hasImage: false } }) })} />);
    expect((screen.getByRole('button', { name: 'Chi' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Bạn chưa giữ sổ quỹ nào.')).toBeTruthy();
  });

  it('phiếu Đã chi không nháy nút Chi trong lúc chờ hỏi; hỏi hỏng thì cho thử lại', () => {
    const view = render(<NutPhieu voucherId="v1" trangThai="DA_CHI" hop={hop} hoi={hoi(undefined, { isFetching: true })} />);
    expect(cacNut()).toEqual([]);
    const refetch = vi.fn();
    view.rerender(<NutPhieu voucherId="v1" trangThai="DA_CHI" hop={hop} hoi={hoi(undefined, { isError: true, refetch })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    expect(refetch).toHaveBeenCalledOnce();
  });
});

describe('HopPhieu', () => {
  const phieu = (over: Record<string, unknown>) => ({ id: 'v1', code: 'PC01', type: 'EXPENSE', approval_status: 'APPROVED', posting_status: 'POSTED', posting_mode: 'CASH', ...over });
  it('Hoàn tác mở đúng hộp Hoàn tác của trang Thu chi', () => {
    H.phieu = phieu({});
    render(<HopPhieu viec="HOAN_TAC" voucherId="v1" onClose={vi.fn()} />);
    expect(H.actions.undo).toHaveBeenCalledWith(H.phieu);
    expect(H.actions.pay).not.toHaveBeenCalled();
    expect(H.actions.cancel).not.toHaveBeenCalled();
  });
  it.each([
    ['HOAN_TAC', { approval_status: 'UNAPPROVED', posting_status: 'UNPOSTED' }, 'Phiếu PC01 đang ở trạng thái «Chưa chi», không cần hoàn tác nữa.'],
    ['CHI', {}, 'Phiếu PC01 đang ở trạng thái «Đã chi», không cần chi nữa.'],
    ['HUY', { approval_status: 'CANCELLED' }, 'Phiếu PC01 đang ở trạng thái «Đã huỷ», không cần huỷ nữa.'],
  ] as const)('%s: người khác vừa làm xong thì nói trạng thái thật, không mở hộp', (viec, over, cau) => {
    H.phieu = phieu(over);
    render(<HopPhieu viec={viec} voucherId="v1" onClose={vi.fn()} />);
    expect(screen.getByRole('alert').textContent).toBe(cau);
    for (const mo of [H.actions.pay, H.actions.undo, H.actions.cancel]) expect(mo).not.toHaveBeenCalled();
  });
});

it('phiếu ghi nhận bỏ cọc khoá nút Huỷ và giải thích khi không phải chủ', () => {
  const cancel: ThuChiNut['cancel'] = { allowed: false, reason: 'Chỉ chủ lùi được bỏ cọc', mode: 'BO_COC', effects: [] };
  render(<NutPhieu voucherId="v1" hop={hop} hoi={hoi({ v1: nut({ state: 'GHI_NHAN', cancel }) })} />);
  const button = screen.getByRole('button', { name: 'Huỷ' }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  expect(screen.getByText(/Chỉ chủ lùi được bỏ cọc/)).toBeTruthy();
  fireEvent.click(button);
  expect(hop.huy).not.toHaveBeenCalled();
});
