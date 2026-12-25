// @vitest-environment jsdom
// Bộ thao tác dùng chung của Thu chi (máy tính, điện thoại, phiếu tổng, Báo cáo lợi nhuận). Từ 25/12/2026 hook chỉ giữ «đang
// mở hộp nào, cho phiếu nào»: hộp tự ghi (VoucherActionDialogs.test.tsx, IncomeExpensePostingDialog.test.tsx), nút nào bấm
// được do máy chủ trả lời (src/lib/thuChi/__tests__).
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IncomeExpenseWithRelations } from '@/hooks/useIncomeExpenses';

const m = vi.hoisted(() => ({ stopRecurring: vi.fn(), hoiNut: vi.fn(), nut: undefined as unknown }));
vi.mock('@/hooks/useIncomeExpenses', () => ({ useStopRecurring: () => ({ mutateAsync: m.stopRecurring }) }));
vi.mock('@/hooks/thu-chi/useThuChiNut', () => ({ useThuChiNut: (ids: readonly string[]) => { m.hoiNut(ids); return { data: m.nut }; } }));

import { useVoucherActions } from '../useVoucherActions';

const phieu = (id: string) => ({ id, code: `PC-${id}`, type: 'EXPENSE', total_amount: 100 }) as unknown as IncomeExpenseWithRelations;
const mo = (onChanged?: () => void, vouchers = [phieu('a'), phieu('b')]) =>
  renderHook((p: { onChanged?: () => void }) => useVoucherActions({ vouchers, onChanged: p.onChanged }), { initialProps: { onChanged } }).result;

beforeEach(() => { m.stopRecurring.mockReset().mockResolvedValue(undefined); m.hoiNut.mockReset(); m.nut = undefined; });

describe('mở hộp', () => {
  it.each(['undo', 'cancel', 'restore', 'edit', 'copy', 'quickEdit', 'verify', 'history'] as const)('%s mở đúng hộp cho đúng phiếu, mỗi lúc một hộp', kind => {
    const result = mo();
    act(() => result.current.history(phieu('b')));
    act(() => result.current[kind](phieu('a')));
    expect(result.current.dialogs.current).toMatchObject({ kind, voucher: { id: 'a' } });
    expect(result.current.anyOpen).toBe(true);
  });

  it('Chi nhận một hay nhiều phiếu; không có phiếu nào thì không mở', () => {
    const result = mo();
    act(() => result.current.pay([]));
    expect(result.current.anyOpen).toBe(false);
    act(() => result.current.pay([phieu('a'), phieu('b')]));
    expect(result.current.dialogs.current).toMatchObject({ kind: 'pay', vouchers: [{ id: 'a' }, { id: 'b' }] });
  });

  it('Huỷ cả đợt đi theo mã phiếu tổng', () => {
    const result = mo();
    act(() => result.current.cancelBatch('dot-1'));
    expect(result.current.dialogs.current).toEqual({ kind: 'cancelBatch', batchId: 'dot-1' });
  });

  it('các lệnh mở hộp giữ nguyên tham chiếu qua mỗi lần vẽ', () => {
    const result = mo();
    const { pay, cancel, undo } = result.current;
    act(() => pay([phieu('a')]));
    expect(result.current.pay).toBe(pay);
    expect(result.current.cancel).toBe(cancel);
    expect(result.current.undo).toBe(undo);
  });
});

describe('nút của từng phiếu', () => {
  it('hỏi máy chủ đúng các phiếu đang hiện và trả nguyên câu trả lời', () => {
    m.nut = { a: { voucherId: 'a' } };
    const result = mo();
    expect(m.hoiNut).toHaveBeenLastCalledWith(['a', 'b']);
    expect(result.current.nut).toBe(m.nut);
  });
});

describe('báo cho màn gọi', () => {
  it('chỉ đóng hộp thì không làm mới; ghi xong thì đóng và làm mới', () => {
    const onChanged = vi.fn();
    const result = mo(onChanged);
    act(() => result.current.cancel(phieu('a')));
    act(() => result.current.dialogs.close());
    expect(result.current.anyOpen).toBe(false);
    expect(onChanged).not.toHaveBeenCalled();
    act(() => result.current.cancel(phieu('a')));
    act(() => result.current.dialogs.done());
    expect(result.current.anyOpen).toBe(false);
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it('mới ghi được một phần: làm mới mà vẫn giữ hộp', () => {
    const onChanged = vi.fn();
    const result = mo(onChanged);
    act(() => result.current.cancelBatch('dot-1'));
    act(() => result.current.dialogs.changed());
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(result.current.anyOpen).toBe(true);
  });

  it('dừng lặp ghi ngay, xong mới làm mới; lỗi thì không', async () => {
    const onChanged = vi.fn();
    let xong!: () => void;
    m.stopRecurring.mockReturnValueOnce(new Promise<void>(resolve => { xong = resolve; }));
    const result = mo(onChanged);
    act(() => result.current.stopRecurring('a'));
    expect(m.stopRecurring).toHaveBeenCalledExactlyOnceWith('a');
    expect(result.current.anyOpen).toBe(false);
    expect(onChanged).not.toHaveBeenCalled();
    await act(async () => xong());
    expect(onChanged).toHaveBeenCalledTimes(1);

    m.stopRecurring.mockRejectedValueOnce(new Error('mất mạng'));
    await act(async () => result.current.stopRecurring('b'));
    expect(onChanged).toHaveBeenCalledTimes(1);
  });
});
