// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { IncomeExpenseDetailDialog } from '../IncomeExpenseDetailDialog';
import type { IncomeExpenseWithRelations } from '@/hooks/useIncomeExpenses';
import type { VoucherActions } from '@/hooks/income-expenses/useVoucherActions';

const detailState = vi.hoisted(() => ({data:null as unknown,isFetching:false,isSuccess:true}));
vi.mock("@/hooks/income-expenses/detailRead",()=>({useIncomeExpenseDetail:()=>({...detailState,isFetchedAfterMount:true,refetch:vi.fn()})}));
const state = vi.hoisted(() => ({ data: null as unknown, error: null as Error | null, isSuccess: true, isLoading: false }));
vi.mock('@/hooks/useReservationSettlement', async () => {
  const React = await import('react');
  return { useReservationSettlementForVoucher: () => { React.useState(0); return state; } };
});
vi.mock('@/hooks/useIncomeExpenses', () => ({ useIncomeExpenseHistory: () => ({ data: [] }) }));
vi.mock('@/hooks/useIsCompanyOwner', () => ({ useIsCompanyOwner: () => ({ data: false }) }));
const nut = vi.hoisted(() => ({ data: undefined as unknown }));
vi.mock('@/hooks/thu-chi/useThuChiNut', () => ({ useThuChiNut: () => ({ data: nut.data, isError: false, refetch: vi.fn() }) }));
vi.mock('@/hooks/useIsAdmin', () => ({ useIsAdmin: () => ({ data: true }), useIsSuperAdmin: () => ({ data: true }) }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: { __superadmin: true } }) }));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: 'owner' } }) }));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }));
vi.mock('@/components/income-expenses/PayViaBankAppSheet', () => ({ PayViaBankAppSheet: () => null }));
vi.mock('@/components/deposits/ReservationSettlementDialog', () => ({ ReservationSettlementDialog: () => null }));

const source = {
  id: '00000000-0000-4000-8000-000000000001', type: 'INCOME', name: 'Cọc thử', code: 'PT-TEST',
  approval_status: 'APPROVED', total_amount: 3000000, user_id: 'owner',
  contract_id: null, invoice_id: null, system_source: null, attachments: [],
  items: [{ id: 'item', is_deposit: true, amount: 3000000, quantity: 1, unit_price: 3000000 }],
} as unknown as IncomeExpenseWithRelations;

const actions = Object.fromEntries(['pay', 'undo', 'cancel', 'edit', 'quickEdit', 'verify', 'history'].map(k => [k, vi.fn()])) as unknown as VoucherActions;

function fixture(voucher: IncomeExpenseWithRelations | null, client: QueryClient) {
  detailState.data = voucher ? {...voucher,detail_read:{complete:true,expected_item_count:voucher.items.length}} : null;
  return <QueryClientProvider client={client}><MemoryRouter><IncomeExpenseDetailDialog
    open={!!voucher} voucher={voucher} onOpenChange={() => {}}
    actions={actions}
  /></MemoryRouter></QueryClientProvider>;
}
afterEach(() => { cleanup(); state.data = null; state.error = null; state.isSuccess = true; state.isLoading = false; nut.data = undefined; });

describe('reservation voucher detail lifecycle', () => {
  it('admin, phiếu đã duyệt: chỉ còn Bổ sung chứng từ — "Sửa phiếu (Super Admin)" đã bỏ (đợt 1 sửa phiếu)', () => {
    render(fixture(source, new QueryClient()));
    const supplement = screen.getByRole('button', { name: 'Bổ sung chứng từ / ghi chú' });
    expect(supplement.querySelector('svg')?.classList.contains('lucide-file-plus2')).toBe(true);
    expect(screen.queryByTitle(/^Sửa phiếu/)).toBeNull();
  });
  it('phiếu cọc chưa thu: nút sửa riêng, tách khỏi Bổ sung chứng từ', () => {
    render(fixture({ ...source, approval_status: 'UNAPPROVED', posting_status: 'UNPOSTED' }, new QueryClient()));
    const edit = screen.getByTitle(/^Sửa phiếu/);
    expect(edit.querySelector('svg')?.classList.contains('lucide-pencil')).toBe(true);
    expect(screen.getByRole('button', { name: 'Bổ sung chứng từ / ghi chú' })).toBeTruthy();
  });
  it('opens and closes from a null voucher without changing hook order', () => {
    const client = new QueryClient();
    const view = render(fixture(null, client));
    expect(() => view.rerender(fixture(source, client))).not.toThrow();
    expect(screen.getByText('PT-TEST')).toBeTruthy();
    expect(() => view.rerender(fixture(null, client))).not.toThrow();
  });
  // Từ 25/12/2026 Thu chi là trang gốc: phiếu của hồ sơ xử lý cọc cũng chi, hoàn tác, huỷ tại chỗ theo câu trả lời của máy
  // chủ. Nội dung phiếu vẫn sửa ở luồng Đặt cọc.
  it.each(['reservation.forfeit_revenue', 'reservation.forfeit_offset', 'reservation.refund'])('%s: huỷ tại chỗ theo máy chủ, không sửa nội dung ở đây', system_source => {
    nut.data = { [source.id]: { voucherId: source.id, state: 'DA_CHI', pay: { allowed: false, reason: null, lockedCashbookId: null, hasImage: true }, undo: { allowed: true, reason: null }, cancel: { allowed: true, reason: null, mode: 'THUONG', effects: [] }, warnings: [] } };
    render(fixture({ ...source, system_source, type: system_source.endsWith('revenue') ? 'INCOME' : 'EXPENSE', items: [] }, new QueryClient()));
    fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }));
    expect(actions.cancel).toHaveBeenLastCalledWith(expect.objectContaining({ system_source }));
    expect(screen.queryByTitle(/^Sửa phiếu/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Bổ sung chứng từ / ghi chú' })).toBeTruthy();
  });
  it('tra cứu xử lý cọc lỗi thì không mời sửa', () => {
    state.error = new Error('lookup failed'); state.isSuccess = false;
    render(fixture({ ...source, approval_status: 'UNAPPROVED', posting_status: 'UNPOSTED' }, new QueryClient()));
    expect(screen.queryByTitle(/^Sửa phiếu/)).toBeNull();
  });
});

it("does not display a cached voucher after access is revoked or the refresh fails",()=>{
 const client=new QueryClient();const view=render(fixture(source,client));expect(screen.getByText("PT-TEST")).toBeTruthy();
 detailState.isSuccess=false;view.rerender(fixture(source,client));expect(screen.queryByText("PT-TEST")).toBeNull();expect(screen.queryByTitle("In phiếu")).toBeNull();expect(screen.getByText("Thử lại")).toBeTruthy();detailState.isSuccess=true;
});
