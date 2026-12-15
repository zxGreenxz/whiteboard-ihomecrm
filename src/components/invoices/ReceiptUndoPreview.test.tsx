// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReceiptUndoPreview, validateReceiptImpact, VoucherReceiptUndo } from './ReceiptUndoPreview';

const state = vi.hoisted(() => ({ data: null as unknown, isFetching: false, isError: false, isSuccess: true }));
vi.mock('@tanstack/react-query', () => ({ useQuery: () => state }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: 'employee' } }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));

const first = { id: 'a', number: 'HĐ A', month: '2026-09', applied: 60000, credit: 0, rounding: 0 };
const second = { ...first, id: 'b', number: 'HĐ B', month: '2026-10', applied: 20000 };
const impact = { retained: 80000, invoices: [first, second] };
afterEach(cleanup);

describe('Huỷ toàn bộ lần thu', () => {
  it('nêu cả hai hoá đơn và số tiền thực trừ sổ dù mở từ phần thứ hai', () => {
    render(<ReceiptUndoPreview preview={{ data: validateReceiptImpact(impact), failed: false, retry: vi.fn() }} />);
    expect(screen.getByText('80.000 đ')).toBeTruthy();
    expect(screen.getByText(/HĐ A.*60.000/)).toBeTruthy();
    expect(screen.getByText(/HĐ B.*20.000/)).toBeTruthy();
  });
  it('không công nhận nhóm thiếu phần, lặp hoá đơn hay lệch tổng', () => {
    expect(() => validateReceiptImpact({ ...impact, invoices: [second] })).toThrow();
    expect(() => validateReceiptImpact({ ...impact, invoices: [first, { ...second, id:'a' }] })).toThrow();
    expect(() => validateReceiptImpact({ ...impact, retained: 82000 })).toThrow();
  });
  it('chỉ cho xác nhận khi đã tải xong danh sách', () => {
    const dialog = <VoucherReceiptUndo id="v">{ready => <button disabled={!ready}>Huỷ lần thu</button>}</VoucherReceiptUndo>;
    Object.assign(state, { data: impact, isFetching: true });
    const view = render(dialog);
    expect((screen.getByText('Huỷ lần thu') as HTMLButtonElement).disabled).toBe(true);
    state.isFetching = false;
    view.rerender(<div>{dialog}</div>);
    expect((screen.getByText('Huỷ lần thu') as HTMLButtonElement).disabled).toBe(false);
  });
});
