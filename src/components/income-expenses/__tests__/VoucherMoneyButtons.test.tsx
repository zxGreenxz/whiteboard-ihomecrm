// @vitest-environment jsdom
// Nút tiền của mọi phiếu ở trang Thu chi: Chi, Hoàn tác, Huỷ theo đúng câu trả lời của máy chủ, và chọn nhiều phiếu để Chi.
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IncomeExpenseBatchSummary, IncomeExpenseWithRelations } from '@/hooks/income-expenses/types';
import { useVoucherSelection } from '@/hooks/income-expenses/useVoucherSelection';
import type { ThuChiNut } from '@/lib/thuChi/hopDong';
import { VoucherBatchPayButton, VoucherMoneyButtons, VoucherMoneyNotes } from '../VoucherMoneyButtons';
import { VoucherPayBar } from '../VoucherPayBar';

const phieu = (p: Partial<IncomeExpenseWithRelations> = {}) => ({
  id: 'v', code: 'PC-1', name: 'Phiếu thử', type: 'EXPENSE', total_amount: 100, approval_status: 'UNAPPROVED', posting_status: 'UNPOSTED', system_source: null, ...p,
}) as unknown as IncomeExpenseWithRelations;
const nut = (state: ThuChiNut['state'], p: { pay?: Partial<ThuChiNut['pay']>; undo?: Partial<ThuChiNut['undo']>; cancel?: Partial<ThuChiNut['cancel']>; warnings?: string[] } = {}): ThuChiNut => ({
  voucherId: 'v', state,
  pay: { allowed: true, reason: null, lockedCashbookId: null, hasImage: false, ...p.pay },
  undo: { allowed: true, reason: null, ...p.undo },
  cancel: { allowed: true, reason: null, mode: 'THUONG', effects: [], ...p.cancel },
  warnings: (p.warnings ?? []).map(text => ({ code: 'VUOT_MUC', text, at: null })),
});
const lenh = () => ({ pay: vi.fn(), undo: vi.fn(), cancel: vi.fn() });
const tenNut = () => screen.queryAllByRole('button').map(b => b.textContent || b.getAttribute('aria-label'));
afterEach(cleanup);

describe('một phiếu', () => {
  // Trước 25/12/2026 các phiếu này phải sang trang riêng mới huỷ được.
  it.each(['payroll.salary', 'contract.commission', 'termination.refund', 'reservation.refund', 'profit.ledger_payout', 'profit.manager_salary', 'fee.cost', 'handover', null])(
    'nguồn %s: cùng một bộ nút, bấm là mở hộp của chính trang Thu chi', system_source => {
      const v = phieu({ system_source });
      const a = lenh();
      const view = render(<VoucherMoneyButtons look="dialog" voucher={v} nut={nut('CHUA_CHI')} actions={a} />);
      expect(tenNut()).toEqual(['Chi', 'Huỷ']);
      fireEvent.click(screen.getByRole('button', { name: 'Chi' }));
      expect(a.pay).toHaveBeenCalledExactlyOnceWith([v]);
      view.rerender(<VoucherMoneyButtons look="dialog" voucher={v} nut={nut('DA_CHI')} actions={a} />);
      expect(tenNut()).toEqual(['Hoàn tác', 'Huỷ']);
      fireEvent.click(screen.getByRole('button', { name: 'Hoàn tác' }));
      fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }));
      expect(a.undo).toHaveBeenCalledExactlyOnceWith(v);
      expect(a.cancel).toHaveBeenCalledExactlyOnceWith(v);
    });

  it.each(['row', 'dialog', 'sheet'] as const)('kiểu %s: máy chủ chặn thì nút mờ kèm nguyên câu; hộp chi tiết đóng sau khi bấm', look => {
    const a = lenh();
    const dong = vi.fn();
    const n = nut('CHUA_CHI', { pay: { allowed: false, reason: 'Bạn không giữ sổ quỹ nào.' } });
    render(<VoucherMoneyButtons look={look} voucher={phieu()} nut={n} actions={a} onPressed={dong} />);
    expect(screen.getByTitle('Chi: Bạn không giữ sổ quỹ nào.')).toBeTruthy();
    const [chi, huy] = screen.getAllByRole('button') as HTMLButtonElement[];
    expect(chi?.disabled).toBe(true);
    fireEvent.click(huy!);
    expect(a.cancel).toHaveBeenCalledTimes(1);
    expect(dong).toHaveBeenCalledTimes(1);
  });

  it('phiếu thu dùng chữ Thu; chưa có câu trả lời thì chưa bày nút nào', () => {
    const view = render(<VoucherMoneyButtons look="sheet" voucher={phieu({ type: 'INCOME' })} nut={nut('CHO_THU')} actions={lenh()} />);
    expect(tenNut()).toEqual(['Thu', 'Huỷ']);
    view.rerender(<VoucherMoneyButtons look="sheet" voucher={phieu()} nut={undefined} actions={lenh()} />);
    expect(tenNut()).toEqual([]);
  });
});

describe('câu dưới hàng nút của hộp chi tiết', () => {
  it('cảnh báo vượt mức hiện cả khi hộp chỉ để xem; lý do nút mờ chỉ hiện khi có hàng nút', () => {
    const n = nut('DA_CHI', { warnings: ['Vượt mức 1.000.000 đ.'], undo: { allowed: false, reason: 'Sổ quỹ đã chốt.' } });
    const view = render(<VoucherMoneyNotes voucher={phieu()} nut={n} coNut docHong={false} onRetry={vi.fn()} />);
    expect(view.container.textContent).toContain('Vượt mức 1.000.000 đ.');
    expect(view.container.textContent).toContain('Chưa hoàn tác được: Sổ quỹ đã chốt.');
    view.rerender(<VoucherMoneyNotes voucher={phieu()} nut={n} coNut={false} docHong={false} onRetry={vi.fn()} />);
    expect(view.container.textContent).toContain('Vượt mức 1.000.000 đ.');
    expect(view.container.textContent).not.toContain('Sổ quỹ đã chốt.');
  });

  it('chưa hỏi được máy chủ thì nói rõ kèm Thử lại', () => {
    const lai = vi.fn();
    render(<VoucherMoneyNotes voucher={phieu()} nut={undefined} coNut docHong onRetry={lai} />);
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    expect(lai).toHaveBeenCalledTimes(1);
  });
});

describe('Chi cả phiếu tổng', () => {
  const dot = (vouchers: IncomeExpenseWithRelations[]) => ({ id: 'dot', vouchers }) as unknown as IncomeExpenseBatchSummary;
  const con = [phieu({ id: 'a' }), phieu({ id: 'b', approval_status: 'APPROVED', posting_status: 'POSTED' }), phieu({ id: 'c' })];

  it('đưa mọi phiếu con còn Chưa chi vào một hộp Chi', () => {
    const a = lenh();
    render(<VoucherBatchPayButton look="dialog" batch={dot(con)} actions={a} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chi 2 phiếu' }));
    expect(a.pay).toHaveBeenCalledExactlyOnceWith([con[0], con[2]]);
  });

  it('quá 60 phiếu con: mỗi lượt đưa 60 phiếu, nhãn nói còn bao nhiêu', () => {
    const a = lenh(), nhieu = Array.from({ length: 65 }, (_, i) => phieu({ id: `p${i}` }));
    render(<VoucherBatchPayButton look="dialog" batch={dot(nhieu)} actions={a} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chi 60 trong 65 phiếu' }));
    expect(a.pay).toHaveBeenCalledExactlyOnceWith(nhieu.slice(0, 60));
    // 60 phiếu đầu đều đang bị chặn: vẫn chi được 5 phiếu còn lại, phiếu bị chặn đi sau.
    cleanup();
    const cam = nut('CHUA_CHI', { pay: { allowed: false, reason: 'Kỳ đã chốt.' } });
    const theoMa = Object.fromEntries(nhieu.map((v, i) => [v.id, i < 60 ? cam : nut('CHUA_CHI')]));
    render(<VoucherBatchPayButton batch={dot(nhieu)} actions={a} look="dialog" nut={theoMa} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chi 60 trong 65 phiếu' }));
    expect(a.pay).toHaveBeenLastCalledWith([...nhieu.slice(60), ...nhieu.slice(0, 55)]);
  });

  it('không phiếu con nào chi được: nút mờ kèm lý do; đợt đã chi hết: không có nút', () => {
    const chan = nut('CHUA_CHI', { pay: { allowed: false, reason: 'Bạn không giữ sổ quỹ nào.' } });
    const view = render(<VoucherBatchPayButton look="dialog" batch={dot(con)} actions={lenh()} nut={{ a: chan, c: chan }} />);
    expect(screen.getByTitle('Chi 2 phiếu: Bạn không giữ sổ quỹ nào.')).toBeTruthy();
    expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true);
    view.rerender(<VoucherBatchPayButton look="dialog" batch={dot([con[1]!])} actions={lenh()} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('chọn nhiều phiếu ở danh sách', () => {
  const trang = [phieu({ id: 'a' }), phieu({ id: 'b', total_amount: 200 })];
  const mo = () => renderHook((p: { scope: string; rows: IncomeExpenseWithRelations[] }) => useVoucherSelection(p.scope, p.rows), { initialProps: { scope: 'loc-1', rows: trang } });
  const ma = (h: ReturnType<typeof mo>) => h.result.current.selected.map(v => v.id);

  it('lật trang vẫn giữ phiếu đã chọn, đổi bộ lọc thì bỏ chọn', () => {
    const h = mo();
    act(() => h.result.current.toggle(trang, true));
    act(() => h.result.current.toggle([trang[1]!], false));
    expect(ma(h)).toEqual(['a']);
    h.rerender({ scope: 'loc-1', rows: [phieu({ id: 'c' })] });
    act(() => h.result.current.toggle([phieu({ id: 'c' })], true));
    expect(ma(h)).toEqual(['a', 'c']);
    h.rerender({ scope: 'loc-2', rows: trang });
    expect(ma(h)).toEqual([]);
  });

  it('phiếu đang hiện dùng số tiền mới nhất; chi xong thì bỏ chọn', () => {
    const h = mo();
    act(() => h.result.current.toggle([trang[0]!], true));
    h.rerender({ scope: 'loc-1', rows: [phieu({ id: 'a', total_amount: 999 })] });
    expect(h.result.current.selected[0]?.total_amount).toBe(999);
    act(() => h.result.current.clear());
    expect(ma(h)).toEqual([]);
  });

  it('thanh chọn: đếm, cộng tiền, Chi đúng các phiếu đã chọn; chưa chọn gì thì không hiện', () => {
    const a = lenh();
    const chon = { selected: trang, toggle: vi.fn(), clear: vi.fn() };
    const view = render(<VoucherPayBar selection={chon} actions={a} />);
    expect(screen.getByRole('status').textContent).toMatch(/Đã chọn 2 phiếu, tổng 300/);
    fireEvent.click(screen.getByRole('button', { name: 'Chi 2 phiếu' }));
    expect(a.pay).toHaveBeenCalledExactlyOnceWith(trang);
    fireEvent.click(screen.getByRole('button', { name: 'Bỏ chọn' }));
    expect(chon.clear).toHaveBeenCalledTimes(1);
    view.rerender(<VoucherPayBar selection={{ ...chon, selected: [] }} actions={a} />);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
