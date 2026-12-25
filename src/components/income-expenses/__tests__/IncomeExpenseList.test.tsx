// @vitest-environment jsdom
// Bảng phiếu Thu chi trên máy tính: mỗi dòng có đúng nút máy chủ cho, tick nhiều phiếu Chưa chi để Chi một lần.
import type { ComponentProps } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { IncomeExpenseWithRelations } from '@/hooks/useIncomeExpenses';
import type { VoucherActions } from '@/hooks/income-expenses/useVoucherActions';
import type { ThuChiNut } from '@/lib/thuChi/hopDong';

vi.mock('@/hooks/income-expenses/useVoucherViewer', () => ({
  useVoucherViewer: () => ({ perms: {}, isAdmin: false, isSuperAdmin: false, isCompanyOwner: false, currentUserId: 'u' }),
}));
vi.mock('@/hooks/income-expenses/revisions', () => ({ useRevisionCounts: () => ({ data: undefined }) }));
vi.mock('@/hooks/useVoucherDisplayNames', () => ({ useVoucherDisplayNames: () => (v: { name: string }) => v.name }));
vi.mock('@/components/ui/storage-image', () => ({ StorageImage: () => null }));
vi.mock('@/components/ui/data-table-pagination', () => ({ DataTablePagination: () => null }));

import IncomeExpenseList from '../IncomeExpenseList';

const phieu = (id: string, p: Record<string, unknown> = {}) => ({
  id, code: `PC-${id}`, name: `Phiếu ${id}`, type: 'EXPENSE', total_amount: 100, approval_status: 'UNAPPROVED', posting_status: 'UNPOSTED',
  posting_mode: 'CASHBOOK', system_source: null, voucher_date: '2026-12-01', items: [], attachments: [], repeat_cycle: 'NONE', ...p,
}) as unknown as IncomeExpenseWithRelations;
const sua = (reason: string | null = null): ThuChiNut['edit'] => ({ allowed: !reason, reason, locked: {}, needReason: false, postedOn: '2026-12-01', cashbookId: 'a1' });
const nut = (id: string, state: ThuChiNut['state'], pay: Partial<ThuChiNut['pay']> = {}, canhBao?: string): ThuChiNut => ({
  voucherId: id, state, pay: { allowed: true, reason: null, lockedCashbookId: null, hasImage: false, ...pay },
  undo: { allowed: true, reason: null }, cancel: { allowed: true, reason: null, mode: 'THUONG', effects: [] },
  warnings: canhBao ? [{ code: 'VUOT_MUC', text: canhBao, at: null }] : [],
});

const cac = [
  phieu('a'),
  phieu('b', { system_source: 'payroll.salary' }),
  phieu('c'),
  phieu('d', { approval_status: 'APPROVED', posting_status: 'POSTED' }),
];
const cacNut = {
  a: nut('a', 'CHUA_CHI'), b: nut('b', 'CHUA_CHI'), c: nut('c', 'CHUA_CHI', { allowed: false, reason: 'Bạn không giữ sổ quỹ nào.' }),
  d: nut('d', 'DA_CHI', {}, 'Vượt mức 1.000.000 đ.'),
};
const ve = (chon: IncomeExpenseWithRelations[] = [], vouchers = cac, them: Partial<ComponentProps<typeof IncomeExpenseList>> = {}, lenh: { nut?: Record<string, ThuChiNut> } = {}) => {
  const actions = { nut: cacNut as Record<string, ThuChiNut>, pay: vi.fn(), undo: vi.fn(), cancel: vi.fn(), history: vi.fn(), verify: vi.fn(), edit: vi.fn(), ...lenh };
  const selection = { selected: chon, toggle: vi.fn(), clear: vi.fn() };
  render(
    <IncomeExpenseList vouchers={vouchers} isLoading={false} onView={vi.fn()} actions={actions as unknown as VoucherActions} selection={selection}
      pagination={{ page: 1, pageSize: 20, setPage: vi.fn(), setPageSize: vi.fn() } as never} totalCount={vouchers.length} {...them} />,
  );
  return { actions, selection };
};
const dong = (id: string) => within(screen.getByTestId(`voucher-row-${id}`));
const chonTat = () => screen.getByRole('checkbox', { name: 'Chọn mọi phiếu chưa chi trên trang này' });
afterEach(cleanup);

it('mỗi dòng có nút theo câu trả lời của máy chủ, phiếu lương cũng vậy; không còn nút Duyệt', () => {
  const { actions } = ve();
  fireEvent.click(dong('b').getByRole('button', { name: 'Chi' }));
  expect(actions.pay).toHaveBeenCalledExactlyOnceWith([cac[1]]);
  fireEvent.click(dong('b').getByRole('button', { name: 'Huỷ' }));
  expect(actions.cancel).toHaveBeenCalledExactlyOnceWith(cac[1]);
  fireEvent.click(dong('d').getByRole('button', { name: 'Hoàn tác' }));
  expect(actions.undo).toHaveBeenCalledExactlyOnceWith(cac[3]);
  expect((dong('c').getByRole('button', { name: 'Chi: Bạn không giữ sổ quỹ nào.' }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByRole('button', { name: /^(Duyệt|Huỷ duyệt|Mở lại)/ })).toBeNull();
});

it('phiếu Đã chi có nút Sửa theo câu trả lời của máy chủ: sáng thì mở biểu mẫu, bị chặn thì mờ kèm lý do', () => {
  const daChi = [phieu('d', { approval_status: 'APPROVED', posting_status: 'POSTED' }), phieu('e', { approval_status: 'APPROVED', posting_status: 'POSTED' })];
  const { actions } = ve([], daChi, {}, { nut: { d: { ...nut('d', 'DA_CHI'), edit: sua() }, e: { ...nut('e', 'DA_CHI'), edit: sua('Sổ quỹ đã chốt tới 30/11.') } } });
  fireEvent.click(dong('d').getByRole('button', { name: 'Sửa phiếu' }));
  expect(actions.edit).toHaveBeenCalledExactlyOnceWith(daChi[0]);
  expect((dong('e').getByRole('button', { name: 'Sửa: Sổ quỹ đã chốt tới 30/11.' }) as HTMLButtonElement).disabled).toBe(true);
  expect(dong('e').getByTitle('Sửa: Sổ quỹ đã chốt tới 30/11.')).toBeTruthy();
});

it('nhãn trạng thái là Chưa chi, Đã chi; phiếu vượt mức có dấu cảnh báo', () => {
  ve();
  expect(dong('a').getByText('Chưa chi')).toBeTruthy();
  expect(dong('d').getByText('Đã chi')).toBeTruthy();
  expect(screen.getByTestId('voucher-row-d').innerHTML).toContain('Vượt mức 1.000.000 đ.');
  expect(screen.queryByText(/[Cc]hờ duyệt/)).toBeNull();
});

it('chi xong mà dòng chưa kịp tải lại: nhãn đổi cùng lúc với nút, ô tick biến mất', () => {
  ve([], [phieu('d')]);
  expect(dong('d').getByText('Đã chi')).toBeTruthy();
  expect(dong('d').getByRole('button', { name: 'Hoàn tác' })).toBeTruthy();
  expect(dong('d').queryByText('Chưa chi')).toBeNull();
  expect(dong('d').queryByRole('checkbox')).toBeNull();
});

it('hoa hồng trả qua lương mang nhãn riêng, bút toán nội bộ khác giữ nhãn cũ', () => {
  const noiBo = { approval_status: 'APPROVED', posting_status: 'NOT_APPLICABLE', posting_mode: 'NON_CASH' };
  ve([], [phieu('x', { ...noiBo, system_source: 'contract.commission' }), phieu('y', { ...noiBo, system_source: 'termination.offset' })]);
  expect(dong('x').getByText('Trả qua lương')).toBeTruthy();
  expect(dong('x').queryByText('Ghi nhận nội bộ')).toBeNull();
  expect(dong('y').getByText('Ghi nhận nội bộ')).toBeTruthy();
});

it('phiếu máy lập: hiện tên người nhận tra từ hồ sơ và ghi «Máy lập» ở cột người tạo', () => {
  ve([], [phieu('x', { salary_staff_id: 'nv-1', payee_name: 'Nhân Viên Mẫu' }), phieu('y')]);
  const o = (id: string) => dong(id).getAllByRole('cell').map(cell => cell.textContent);
  expect(o('x').slice(6, 8)).toEqual(['Nhân Viên Mẫu', 'Máy lập']);
  expect(o('y').slice(6, 8)).toEqual(['—', '—']);
});

it('tên phiếu đứng riêng một dòng, nhãn không nằm chung hàng để ép tên', () => {
  ve();
  const ten = dong('a').getByTestId('voucher-display-name');
  const nhan = dong('a').getByTestId('voucher-badges');
  expect(nhan.textContent).toContain('Chưa chi');
  expect(ten.parentElement?.contains(nhan)).toBe(false);
  expect(ten.parentElement?.textContent).toBe('Phiếu a');
});

it('danh sách trống: chưa có phiếu nào khác với tìm không thấy', () => {
  ve([], []);
  expect(screen.getByText('Chưa có phiếu thu/chi nào')).toBeTruthy();
  cleanup();
  ve([], [], { khongKhop: { tieuDe: 'Không thấy phiếu khớp', moTa: 'Phiếu đã huỷ nằm ở tab riêng.' } });
  expect(screen.getByText('Không thấy phiếu khớp')).toBeTruthy();
  expect(screen.getByText('Phiếu đã huỷ nằm ở tab riêng.')).toBeTruthy();
  expect(screen.queryByText('Chưa có phiếu thu/chi nào')).toBeNull();
});

it('chỉ tick được phiếu Chưa chi mà máy chủ cho Chi; tick cả trang lấy đúng các phiếu đó', () => {
  const { selection } = ve();
  expect((dong('c').getByRole('checkbox') as HTMLButtonElement).disabled).toBe(true);
  expect(dong('d').queryByRole('checkbox')).toBeNull();
  fireEvent.click(dong('a').getByRole('checkbox'));
  expect(selection.toggle).toHaveBeenLastCalledWith([cac[0]], true);
  fireEvent.click(chonTat());
  expect(selection.toggle).toHaveBeenLastCalledWith([cac[0], cac[1]], true);
});

it('ô tick cả trang: chọn một phần thì gạch ngang, chọn đủ thì bấm là bỏ', () => {
  ve([cac[0]!]);
  expect(chonTat().getAttribute('aria-checked')).toBe('mixed');
  cleanup();
  const { selection } = ve([cac[0]!, cac[1]!]);
  expect(chonTat().getAttribute('aria-checked')).toBe('true');
  fireEvent.click(chonTat());
  expect(selection.toggle).toHaveBeenLastCalledWith([cac[0], cac[1]], false);
});
