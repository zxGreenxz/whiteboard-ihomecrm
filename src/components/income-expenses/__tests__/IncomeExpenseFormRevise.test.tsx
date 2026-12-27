// @vitest-environment jsdom
vi.mock('@/hooks/useDepositIncomeHold',()=>({useDepositIncomeHold:()=>({data:null,isError:false,isLoading:false,refetch:vi.fn()})}));
vi.mock('@/contexts/OrganizationContext',()=>({useOrganization:()=>({selectedOrganizationId:'o1'})}));
//
// Form SỬA phiếu (chưa vào sổ từ 25/09/2026, đã chi và đã thu từ 25/12/2026): mọi lần lưu đi một cửa,
// useThuChiSua. Phiếu chưa vào sổ, chốt bốn điều người dùng thấy được:
//   1. chỉ gửi ô đã đổi (mở form rồi Lưu không sinh "lần sửa" ma);
//   2. hạng mục chưa ghi kỳ giữ kỳ trống, không bị gán tháng hiện tại;
//   3. đổi số tiền ⇒ phải ghi lý do ≥ 8 ký tự mới bấm Lưu được;
//   4. phiếu hệ thống (hoa hồng) khoá khung, lệch phiên bản ⇒ khoá Lưu + báo.
// Phiếu đã vào sổ: ô nào khoá là câu trả lời của máy chủ, xem khối «Form sửa phiếu đã chi».
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IncomeExpenseWithRelations } from '@/hooks/useIncomeExpenses';
import { FinancialWorkflowError } from '@/lib/financialWorkflowError';
import { docDanhSachNut, type ThuChiNut } from '@/lib/thuChi/hopDong';

const h = vi.hoisted(() => ({ revise: vi.fn(), create: vi.fn(), detail: null as unknown, fetching: false, error: false,contractError:false, slots:{} as Record<string,unknown>, retrySlots:vi.fn(), postLock:{ data: undefined } as { data: unknown }, postLockArgs:null as unknown,
  nut: { data: undefined, isFetching: false, refetch: vi.fn() } as { data?: Record<string, ThuChiNut>; isFetching: boolean; refetch: ReturnType<typeof vi.fn> }, anh: [] as Record<string, unknown>[] }));

vi.mock("@/hooks/income-expenses/detailRead", () => ({ useIncomeExpenseDetail: () => ({data:h.detail,isFetching:h.fetching,isError:h.error,isSuccess:!h.error,isFetchedAfterMount:true,refetch:vi.fn()}) }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { from: vi.fn(), rpc: vi.fn(), auth: { getUser: vi.fn() } },
}));
vi.mock('@/hooks/useIncomeExpenses', () => ({
  useCreateIncomeExpense: () => ({ mutateAsync: h.create, isPending: false }),
}));
vi.mock('@/hooks/thu-chi/useThuChiSua', () => ({ useThuChiSua: () => ({ mutateAsync: h.revise, isPending: false }) }));
vi.mock('@/hooks/thu-chi/useThuChiNut', () => ({ useThuChiNut: () => h.nut }));
vi.mock('@/hooks/income-expenses/forfeitKqkd', () => ({
  useSetForfeitVoucherKqkd: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock('@/hooks/income-expenses/financeV2Mutations', () => ({
  useMyCashbookAccessV2: () => ({ data: undefined }),
}));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: 'u1' } }) }));
const role = vi.hoisted(() => ({ admin: false }));
vi.mock('@/hooks/useIsAdmin', () => ({ useIsAdmin: () => ({ data: role.admin }) }));
vi.mock('@/hooks/useIsCompanyOwner', () => ({ useIsCompanyOwner: () => ({ data: false }) }));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }));
vi.mock('@/hooks/useIncomeExpenseFormScope', () => ({
  useIncomeExpenseFormBuildings: () => ({ data: [{ id: 'b1', name: 'Toà A', managed: true }] }),
  useIncomeExpenseFormRooms: () => ({ data: [] }),
}));
vi.mock('@/hooks/useAccounts', () => ({
  useAccounts: () => ({ data: [{ id: 'a1', name: 'Sổ Hiệp', bank_name: null, is_virtual: false }, { id: 'a2', name: 'Sổ hai', bank_name: null, is_virtual: false }] }),
}));
vi.mock('@/hooks/useContracts', () => ({ useContractsLegacy: () => ({ data: h.contractError?undefined:[],isError:h.contractError,refetch:vi.fn() }) }));
vi.mock('@/hooks/useIncomeExpenseTypes', () => ({ useIncomeExpenseTypes: () => ({ data: [] }) }));
vi.mock('@/hooks/useVoucherSlotWarning', () => ({ useVoucherSlotWarning: () => h.slots }));
// F06: tháng đã chốt LN của toà (RPC profit_post_lock_vouchers_v1) — mặc định chưa chốt tháng nào.
vi.mock('@/hooks/useProfitPostLock', () => ({ useProfitLockedMonthsForForm: (o: unknown) => { h.postLockArgs = o; return h.postLock; } }));
// Ghi lại prop form truyền cho ô chọn hạng mục (để kiểm mục "Tạm Ứng" chỉ được mở ở chế độ TẠO MỚI).
const selector = vi.hoisted(() => ({ props: [] as Record<string, unknown>[] }));
vi.mock('../IncomeExpenseItemSelector', () => ({ default: (props: Record<string, unknown>) => { selector.props.push(props); return null; } }));
vi.mock('../AttachmentUpload', () => ({ default: (props: Record<string, unknown>) => { h.anh.push(props); return null; } }));

import IncomeExpenseForm from '../IncomeExpenseForm';

// jsdom không có ResizeObserver; Radix Switch/Checkbox đo kích thước bằng nó.
if (!('ResizeObserver' in globalThis)) {
  class ResizeObserverGia {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverGia;
}

const phieu =(over: Partial<IncomeExpenseWithRelations> = {}): IncomeExpenseWithRelations =>
  ({
    detail_read:{complete:true,expected_item_count:1},
    id: 'v1', code: 'PC2609001', type: 'EXPENSE', name: 'Chi sửa ống nước', building_id: 'b1',
    building_name: 'Toà A', room_id: null, tenant_id: null, contract_id: null, payer_name: null,
    receive_bank_account: null, receive_bank_name: null, account_id: 'a1', voucher_date: '2026-09-20',
    business_result_accounting: null, repeat_cycle: 'NONE', repeat_infinity: false, repeat_count: 0,
    attachments: [], approval_status: 'UNAPPROVED', posting_status: 'UNPOSTED', approval_version: 5,
    system_source: null, invoice_id: null, shareholder_id: null, total_amount: 500000,
    items: [{
      id: 'i1', income_expense_id: 'v1', income_expense_type_id: 't1', type_name: 'Sửa chữa',
      category: null, is_deposit: false, description: null, quantity: 1, unit_price: 500000,
      amount: 500000, start_date: null, end_date: null,
    }],
    ...over,
  }) as unknown as IncomeExpenseWithRelations;

const moForm = (v: IncomeExpenseWithRelations) =>
  { h.detail=v; return render(<IncomeExpenseForm open onOpenChange={() => {}} voucher={v} />); };

const nutLuu = () => screen.getByTestId('ie-form-save') as HTMLButtonElement;

beforeEach(() => {
  role.admin = false;
  h.retrySlots.mockReset();h.slots={data:[],status:'success',fetchStatus:'idle',isLoading:false,isError:false,error:null,refetch:h.retrySlots};
  h.fetching=false; h.error=false;h.contractError=false; h.create.mockReset(); h.postLock={ data: undefined }; h.postLockArgs=null;
  h.revise.mockReset().mockResolvedValue({ voucherId: 'v1', changed: true });
  h.nut = { data: undefined, isFetching: false, refetch: vi.fn().mockResolvedValue(undefined) }; h.anh = [];
});
afterEach(cleanup);

describe('Form sửa phiếu Chưa chi', () => {
  it('chỉ đổi tên ⇒ gửi đúng khoá name, không gửi hạng mục, kèm phiên bản lúc mở', async () => {
    moForm(phieu());
    fireEvent.change(screen.getByDisplayValue('Chi sửa ống nước'), { target: { value: 'Chi thay vòi nước' } });
    fireEvent.click(nutLuu());
    await waitFor(() => expect(h.revise).toHaveBeenCalledOnce());
    expect(h.revise).toHaveBeenCalledWith({
      voucherId: 'v1', expectedApprovalVersion: 5, patch: { name: 'Chi thay vòi nước' }, items: null, reason: null,
    });
  });

  it('mở rồi Lưu không đổi gì ⇒ không gọi máy chủ', async () => {
    const dong = vi.fn();
    render(<IncomeExpenseForm open onOpenChange={dong} voucher={phieu()} />);
    fireEvent.click(nutLuu());
    await waitFor(() => expect(dong).toHaveBeenCalledWith(false));
    expect(h.revise).not.toHaveBeenCalled();
  });

  it('hạng mục chưa ghi kỳ: báo rõ và lưu vẫn giữ kỳ trống', async () => {
    moForm(phieu());
    expect(screen.getByText(/Phiếu gốc chưa ghi kỳ/)).toBeTruthy();
    const tien = screen.getByPlaceholderText('Số tiền');
    fireEvent.focus(tien);
    fireEvent.change(tien, { target: { value: '600000' } });
    fireEvent.change(screen.getByTestId('revision-reason'), { target: { value: 'Thợ báo giá lại' } });
    fireEvent.click(nutLuu());
    await waitFor(() => expect(h.revise).toHaveBeenCalledOnce());
    const goi = h.revise.mock.calls[0][0];
    expect(goi.items).toEqual([{
      income_expense_type_id: 't1', description: null, quantity: 1, unit_price: 600000, start_date: null, end_date: null,
    }]);
    expect(goi.reason).toBe('Thợ báo giá lại');
  });

  it('đổi số tiền thiếu lý do ⇒ báo đỏ và focus lý do, không gọi máy chủ', async () => {
    moForm(phieu());
    expect(screen.queryByTestId('revision-reason')).toBeNull();
    const tien = screen.getByPlaceholderText('Số tiền');
    fireEvent.focus(tien);
    fireEvent.change(tien, { target: { value: '700000' } });
    const lyDo = screen.getByTestId('revision-reason');
    fireEvent.click(nutLuu());
    await waitFor(() => expect(document.activeElement).toBe(lyDo));
    expect(lyDo.getAttribute('aria-invalid')).toBe('true');
    expect(h.revise).not.toHaveBeenCalled();
    fireEvent.change(lyDo, { target: { value: 'ngắn' } });
    fireEvent.click(nutLuu());
    expect(h.revise).not.toHaveBeenCalled();
    fireEvent.change(lyDo, { target: { value: 'Sai đơn giá lúc lập' } });
    expect(nutLuu().disabled).toBe(false);
  });

  it('phiếu hoa hồng chưa có sổ: khoá khung, không cho thêm hạng mục, sổ để trống vẫn lưu được', async () => {
    moForm(phieu({ system_source: 'contract.commission', account_id: null }));
    expect(screen.getByText(/Phiếu do hệ thống lập \(hoa hồng/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Thêm hạng mục/ })).toBeNull();
    expect(screen.getByText('Sổ quỹ (chọn lúc bấm Chi)')).toBeTruthy();
    fireEvent.change(screen.getByDisplayValue('Chi sửa ống nước'), { target: { value: 'Hoa hồng P101' } });
    fireEvent.click(nutLuu());
    await waitFor(() => expect(screen.getByTestId('revision-reason').getAttribute('aria-invalid')).toBe('true'));
    expect(h.revise).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId('revision-reason'), { target: { value: 'Ghi rõ phòng hưởng hoa hồng' } });
    fireEvent.click(nutLuu());
    await waitFor(() => expect(h.revise).toHaveBeenCalledOnce());
    expect(h.revise.mock.calls[0][0].patch).toEqual({ name: 'Hoa hồng P101' });
  });

  it('phiếu vừa bị người khác sửa (PT409) ⇒ báo mở lại và khoá Lưu', async () => {
    h.revise.mockRejectedValueOnce({ code: 'PT409', message: 'Phiếu vừa được người khác sửa' });
    moForm(phieu());
    fireEvent.change(screen.getByDisplayValue('Chi sửa ống nước'), { target: { value: 'Chi thay vòi nước' } });
    fireEvent.click(nutLuu());
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/Phiếu vừa có thay đổi ở nơi khác/));
    expect(nutLuu().disabled).toBe(true);
  });

  it('tiêu đề và lời dẫn nói đúng trạng thái: Chưa chi, trả tiền thì bấm Chi', () => {
    moForm(phieu());
    expect(screen.getByText('SỬA PHIẾU CHƯA CHI')).toBeTruthy();
    expect(screen.getByRole('dialog').textContent).toMatch(/Phiếu đang Chưa chi\..*khi trả tiền thì bấm Chi/);
    expect(screen.getByRole('dialog').textContent).not.toMatch(/duyệt/i);
  });

});

describe('Form sửa phiếu đã chi', () => {
  // Phiếu ghi ngày 20/09, sổ a1; tiền ra ngày 22/09. Máy chủ trả ngày và sổ đang nằm trong sổ quỹ.
  const daChi = (over: Partial<IncomeExpenseWithRelations> = {}) => phieu({ approval_status: 'APPROVED', posting_status: 'POSTED', posting_version: 2, attachments: ['https://kho.test/anh-cu.jpg'], ...over });
  const traLoi = (edit: object = {}, phienBan: object = {}) => {
    h.nut.data = docDanhSachNut([{
      voucherId: 'v1', state: 'DA_CHI', approvalVersion: 5, postingVersion: 2, amount: 500000, ...phienBan,
      pay: { allowed: false }, undo: { allowed: true }, cancel: { allowed: true },
      edit: { allowed: true, reason: null, locked: {}, needReason: false, postedOn: '2026-09-22', cashbookId: 'a1', ...edit },
    }]);
  };
  const doiTien = (so: string) => { const o = screen.getByPlaceholderText('Số tiền'); fireEvent.focus(o); fireEvent.change(o, { target: { value: so } }); };
  /** Ô ngày gồm ba phần; phần đầu là ngày trong tháng. */
  const oNgay = () => document.querySelector<HTMLInputElement>('input[name="voucher_date"]')!;
  const ten = () => screen.getByDisplayValue('Chi sửa ống nước') as HTMLInputElement;

  const hoaHong = (over: Partial<IncomeExpenseWithRelations> = {}) => phieu({
    system_source: 'contract.commission', commission_kind: 'broker', contract_id: 'hd1', posting_mode: 'CASHBOOK',
    items: [{ ...phieu().items[0], start_date: '2026-09-20', end_date: '2026-09-20' }], ...over,
  });
  const ky = () => Array.from(document.querySelectorAll<HTMLInputElement>('input[type="month"]'));
  const quyenKy = { locked: { items: 'Theo hợp đồng.', amount: 'Theo hợp đồng.', place: 'Theo hợp đồng.' }, needReason: true, brokerAccounting: true };

  it.each([false, true])('admin sửa kỳ và KQKD hoa hồng, giữ nguyên hợp đồng và loại, đã chi = %s', async (paid) => {
    role.admin = true;
    if (paid) traLoi(quyenKy);
    moForm(hoaHong(paid ? { approval_status: 'APPROVED', posting_status: 'POSTED', posting_version: 2 } : { account_id: null }));
    expect(ky().map(o => o.disabled)).toEqual([false, false]);
    expect(screen.queryByRole('button', { name: /Thêm hạng mục/ })).toBeNull();
    expect((screen.getByPlaceholderText('Số tiền') as HTMLInputElement).disabled).toBe(paid);
    fireEvent.change(ky()[0], { target: { value: '2026-10' } });
    fireEvent.change(ky()[1], { target: { value: '2026-10' } });
    fireEvent.click(screen.getByTestId('kqkd-switch'));
    const reason = screen.getByTestId('revision-reason');
    fireEvent.change(reason, { target: { value: '1234567' } });
    fireEvent.click(nutLuu());
    await waitFor(() => expect(reason.getAttribute('aria-invalid')).toBe('true'));
    expect(h.revise).not.toHaveBeenCalled();
    fireEvent.change(reason, { target: { value: 'Đổi tháng ghi nhận' } });
    fireEvent.click(nutLuu());
    await waitFor(() => expect(h.revise).toHaveBeenCalledOnce());
    expect(h.revise.mock.calls[0][0]).toEqual({
      voucherId: 'v1', patch: { business_result_accounting: false }, expectedApprovalVersion: 5,
      ...(paid ? { expectedPostingVersion: 2 } : {}), reason: 'Đổi tháng ghi nhận',
      items: [{ income_expense_type_id: 't1', description: null, quantity: 1, unit_price: 500000, start_date: '2026-10-01', end_date: '2026-10-31' }],
    });
  });

  it.each([[false, 'broker'], [true, 'sale']] as const)('không mở kỳ hoa hồng sai quyền hoặc sai loại, admin=%s, loại=%s', (admin, kind) => {
    role.admin = admin;
    moForm(hoaHong({ commission_kind: kind }));
    expect(ky().map(o => o.disabled)).toEqual([true, true]);
    expect(screen.getByTestId('kqkd-switch').hasAttribute('disabled')).toBe(true);
  });

  it('phiếu hoa hồng đã chi vẫn kiểm cả kỳ gốc và kỳ mới dù tắt KQKD', () => {
    role.admin = true; traLoi(quyenKy);
    h.postLock = { data: { locked: [{ building_id: 'b1', building_name: 'Toà A', month: '2026-08-01', locked_at: '2026-09-03T03:00:00+00:00' }] } };
    moForm(hoaHong({ approval_status: 'APPROVED', posting_status: 'POSTED', posting_version: 2 }));
    fireEvent.click(screen.getByTestId('kqkd-switch'));
    fireEvent.change(ky()[0], { target: { value: '2026-08' } });
    expect(h.postLockArgs).toMatchObject({ enabled: true, months: ['2026-08-01', '2026-09-01'] });
    expect(nutLuu().disabled).toBe(true);
    expect(screen.getByTestId('ie-form-profit-locked').textContent).toContain('08/2026');
  });

  it('mở cùng biểu mẫu, ô ngày và sổ theo sổ quỹ; mở rồi Lưu không đổi gì thì không gọi máy chủ', async () => {
    traLoi();
    moForm(daChi());
    expect(screen.getByText('SỬA PHIẾU ĐÃ CHI')).toBeTruthy();
    expect(screen.getByTestId('ie-form-da-vao-so').textContent).toMatch(/sổ quỹ đổi theo ngay khi Lưu/);
    expect(oNgay().value).toBe('22');
    expect(screen.queryByTestId('revision-reason')).toBeNull();
    fireEvent.click(nutLuu());
    await new Promise((r) => setTimeout(r, 0));
    expect(h.revise).not.toHaveBeenCalled();
  });

  it('đổi số tiền: hiện ô lý do, thiếu thì chưa gửi; gửi một lần kèm hai phiên bản lúc mở', async () => {
    traLoi();
    moForm(daChi());
    doiTien('650000');
    const lyDo = screen.getByTestId('revision-reason');
    fireEvent.click(nutLuu());
    await waitFor(() => expect(lyDo.getAttribute('aria-invalid')).toBe('true'));
    expect(h.revise).not.toHaveBeenCalled();
    fireEvent.change(lyDo, { target: { value: 'Ghi nhầm số tiền' } });
    fireEvent.click(nutLuu());
    await waitFor(() => expect(h.revise).toHaveBeenCalledOnce());
    expect(h.revise).toHaveBeenCalledWith({
      voucherId: 'v1', expectedApprovalVersion: 5, expectedPostingVersion: 2, patch: {}, reason: 'Ghi nhầm số tiền',
      items: [{ income_expense_type_id: 't1', description: null, quantity: 1, unit_price: 650000, start_date: null, end_date: null }],
    });
  });

  it('đổi ngày chi là đổi sổ quỹ nên cũng cần lý do; trả ngày về như cũ thì thôi hỏi', async () => {
    traLoi();
    moForm(daChi());
    fireEvent.change(oNgay(), { target: { value: '23' } });
    fireEvent.change(await screen.findByTestId('revision-reason'), { target: { value: 'Tiền ra ngày 23' } });
    fireEvent.change(oNgay(), { target: { value: '22' } });
    await waitFor(() => expect(screen.queryByTestId('revision-reason')).toBeNull());
    fireEvent.change(oNgay(), { target: { value: '23' } });
    await screen.findByTestId('revision-reason');
    fireEvent.click(nutLuu());
    await waitFor(() => expect(h.revise).toHaveBeenCalledOnce());
    expect(h.revise.mock.calls[0][0]).toMatchObject({ patch: { voucher_date: '2026-09-23' }, items: null, reason: 'Tiền ra ngày 23' });
  });

  it('chỉ đổi tên: không hỏi lý do, chỉ gửi ô tên', async () => {
    traLoi();
    moForm(daChi());
    fireEvent.change(ten(), { target: { value: 'Chi thay vòi nước' } });
    expect(screen.queryByTestId('revision-reason')).toBeNull();
    fireEvent.click(nutLuu());
    await waitFor(() => expect(h.revise).toHaveBeenCalledOnce());
    expect(h.revise.mock.calls[0][0]).toMatchObject({ patch: { name: 'Chi thay vòi nước' }, items: null, reason: null });
  });

  it('ô bị khoá thì mờ kèm lý do ngắn; lỗi cũ ở ô khoá không chặn sửa phần đang mở', async () => {
    traLoi({ locked: { amount: 'Số tiền theo hồ sơ hoa hồng.', items: 'Số tiền theo hồ sơ hoa hồng.', place: 'Tháng 09 đã chốt lợi nhuận.' }, needReason: true });
    moForm(daChi({ system_source: 'contract.commission', building_id: null as unknown as string }));
    expect(screen.getByText('Khoá số tiền, hạng mục: Số tiền theo hồ sơ hoa hồng.')).toBeTruthy();
    expect(screen.getByText('Khoá toà, phòng: Tháng 09 đã chốt lợi nhuận.')).toBeTruthy();
    expect((screen.getByPlaceholderText('Số tiền') as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: /Thêm hạng mục/ })).toBeNull();
    expect(ten().disabled).toBe(false); expect(oNgay().disabled).toBe(false);
    fireEvent.change(ten(), { target: { value: 'Hoa hồng P101' } });
    fireEvent.change(screen.getByTestId('revision-reason'), { target: { value: 'Ghi rõ phòng hưởng' } });
    fireEvent.click(nutLuu());
    await waitFor(() => expect(h.revise).toHaveBeenCalledOnce());
    expect(h.revise.mock.calls[0][0]).toMatchObject({ patch: { name: 'Hoa hồng P101' }, items: null });
  });

  it('ảnh đang có giữ nguyên, chỉ thêm được', () => {
    traLoi();
    moForm(daChi());
    expect(h.anh.at(-1)).toMatchObject({ disabled: false, keep: ['https://kho.test/anh-cu.jpg'] });
  });

  it('chưa rõ kết quả: giữ nội dung, nút Lưu không khoá, bấm lại gửi đúng nội dung cũ', async () => {
    traLoi();
    h.revise.mockRejectedValueOnce(new FinancialWorkflowError('Chưa xác nhận được kết quả sửa phiếu.', 'unknown', []));
    moForm(daChi());
    doiTien('650000');
    fireEvent.change(screen.getByTestId('revision-reason'), { target: { value: 'Ghi nhầm số tiền' } });
    fireEvent.click(nutLuu());
    await waitFor(() => expect(screen.getAllByRole('alert').map((a) => a.textContent).join(' ')).toContain('không ghi hai lần'));
    expect(nutLuu().disabled).toBe(false);
    fireEvent.click(nutLuu());
    await waitFor(() => expect(h.revise).toHaveBeenCalledTimes(2));
    expect(h.revise.mock.calls[1]).toEqual(h.revise.mock.calls[0]);
  });

  it('người khác vừa sửa trong lúc biểu mẫu mở: vẫn gửi phiên bản lúc mở; máy chủ từ chối thì khoá Lưu', async () => {
    traLoi();
    h.revise.mockRejectedValueOnce(new FinancialWorkflowError('Phiếu vừa có người đổi.', 'failure', [], { code: 'PT409', message: 'Phiếu vừa có người đổi.' }));
    const v = daChi();
    const view = moForm(v);
    fireEvent.change(ten(), { target: { value: 'Chi thay vòi nước' } });
    traLoi({ postedOn: '2026-09-25', cashbookId: 'a2' }, { postingVersion: 4 });
    view.rerender(<IncomeExpenseForm open onOpenChange={() => {}} voucher={v} />);
    expect(oNgay().value).toBe('22');
    fireEvent.click(nutLuu());
    await waitFor(() => expect(h.revise).toHaveBeenCalledOnce());
    expect(h.revise.mock.calls[0][0]).toMatchObject({ expectedApprovalVersion: 5, expectedPostingVersion: 2 });
    await waitFor(() => expect(nutLuu().disabled).toBe(true));
  });

  it('người khác vừa sửa: chỉ một câu nói đúng việc, không báo «Chưa tải đủ» cả lúc đang tải lại lẫn khi tải xong', async () => {
    const CAU = 'Phiếu vừa có thay đổi ở nơi khác. Đóng rồi mở lại để xem bản mới trước khi sửa tiếp.';
    const baoDo = () => screen.queryAllByRole('alert').map((a) => a.textContent?.trim());
    traLoi();
    h.revise.mockRejectedValueOnce(new FinancialWorkflowError('Phiếu vừa có người đổi.', 'failure', [], { code: 'PT409', message: 'Phiếu vừa có người đổi.' }));
    const v = daChi();
    const view = moForm(v);
    const veLai = () => view.rerender(<IncomeExpenseForm open onOpenChange={() => {}} voucher={v} />);
    fireEvent.change(ten(), { target: { value: 'Chi thay vòi nước' } });
    // Danh sách tự tải lại vì người khác vừa lưu, chưa biết bản mới thế nào.
    h.fetching = true; veLai();
    expect(baoDo()).toEqual([]);
    expect(screen.getByText('Đang tải lại phiếu…')).toBeTruthy();
    expect(nutLuu().disabled).toBe(true);
    // Bấm Lưu bị máy chủ từ chối, phiếu tải lại rồi về bản mới.
    h.fetching = false; veLai();
    fireEvent.click(nutLuu());
    await waitFor(() => expect(baoDo()).toEqual([CAU]));
    h.fetching = true; veLai();
    expect(baoDo()).toEqual([CAU]);
    h.fetching = false; h.detail = { ...v, posting_version: 4, approval_version: 6 }; veLai();
    expect(baoDo()).toEqual([CAU]);
    expect(nutLuu().disabled).toBe(true);
  });

  it('phiếu chưa có ảnh: đổi số tiền hoặc ngày là báo ngay ở ô ảnh; có ảnh hoặc trả về như cũ thì thôi', async () => {
    const bao = () => screen.queryByTestId('ie-form-thieu-anh');
    traLoi();
    moForm(daChi({ attachments: [] }));
    fireEvent.change(ten(), { target: { value: 'Chi thay vòi nước' } });
    expect(bao()).toBeNull();
    doiTien('650000');
    expect(bao()?.textContent).toBe('Đổi số tiền, sổ quỹ hoặc ngày thì phiếu phải có ảnh. Thêm ít nhất một ảnh rồi lưu.');
    doiTien('500000');
    expect(bao()).toBeNull();
    fireEvent.change(oNgay(), { target: { value: '23' } });
    await waitFor(() => expect(bao()).toBeTruthy());
    await act(async () => { await (h.anh.at(-1)!.onChange as (ds: string[]) => unknown)(['https://kho.test/anh-moi.jpg']); });
    expect(bao()).toBeNull();
  });

  it('ảnh nằm ở lần chi trước hoặc trên phiếu: đổi số tiền không đòi thêm ảnh', () => {
    traLoi();
    h.nut.data!.v1.pay.hasImage = true;
    moForm(daChi({ attachments: [] }));
    doiTien('650000');
    expect(screen.queryByTestId('ie-form-thieu-anh')).toBeNull();
  });

  it('câu trả lời cũ còn trong bộ nhớ, khác phiên bản phiếu: hỏi lại một lần, có câu mới mới cho sửa', async () => {
    traLoi({ postedOn: '2026-09-19' }, { postingVersion: 0 });
    h.nut.refetch = vi.fn(async () => { traLoi(); });
    moForm(daChi());
    expect(nutLuu().disabled).toBe(true);
    await waitFor(() => expect(oNgay().value).toBe('22'));
    expect(h.nut.refetch).toHaveBeenCalledOnce();
    expect(nutLuu().disabled).toBe(false);
  });

  it.each([
    ['máy chủ không cho sửa: chỉ xem, nói nguyên lý do', { allowed: false, reason: 'Sổ quỹ đã chốt tới 30/09.' }, /Sổ quỹ đã chốt tới 30\/09\./],
    ['máy chủ chưa có cửa Sửa: chỉ xem, chỉ sang nút Hoàn tác', null, /bấm Hoàn tác trên dòng phiếu để đưa về Chưa chi/],
  ] as const)('%s', (_ten, edit, cau) => {
    traLoi(edit ?? { allowed: 'chưa có' });
    moForm(daChi());
    expect(screen.getByText('CHI TIẾT PHIẾU')).toBeTruthy();
    expect(screen.queryByTestId('ie-form-save')).toBeNull();
    expect(screen.getByRole('dialog').textContent).toMatch(cau);
  });
});

describe("Complete detail baseline",()=>{
 it("blocks submit until detail is verified",()=>{const v=phieu({detail_read:undefined});moForm(v);expect(nutLuu().disabled).toBe(true);fireEvent.click(nutLuu());expect(h.revise).not.toHaveBeenCalled();});
 it("does not reset a typed edit on realtime refresh and blocks a changed version",()=>{const v=phieu();const view=moForm(v);fireEvent.change(screen.getByDisplayValue("Chi sửa ống nước"),{target:{value:"Đang sửa dở"}});h.detail={...v,approval_version:6,name:"Đã đổi trên máy khác"};view.rerender(<IncomeExpenseForm open onOpenChange={()=>{}} voucher={v}/>);expect(screen.getByDisplayValue("Đang sửa dở")).toBeTruthy();expect(nutLuu().disabled).toBe(true);});
});

describe('Lỗi biểu mẫu theo trường', () => {
  it('phiếu trống báo đúng Toà nhà, Sổ quỹ và focus Toà nhà trước Tên phiếu', async () => {
    render(<IncomeExpenseForm open onOpenChange={() => {}} />);
    fireEvent.click(nutLuu());
    await screen.findByText('Chọn toà nhà cho phiếu.');
    expect(screen.getByText('Chọn sổ quỹ ghi nhận phiếu.')).toBeTruthy();
    const toa = screen.getByRole('combobox', { name: /Tòa nhà/ });
    await waitFor(() => expect(document.activeElement).toBe(toa));
    expect(toa.getAttribute('aria-invalid')).toBe('true');
    expect(h.create).not.toHaveBeenCalled();
  });

  it('kỳ áp dụng sai ở dòng hạng mục hiển thị tại dòng và focus tháng kết thúc', async () => {
    const source = phieu();
    source.items = [{ ...source.items[0], start_date: '2026-10-01', end_date: '2026-09-30' }];
    h.detail = source;
    render(<IncomeExpenseForm open onOpenChange={() => {}} copyFrom={source} />);
    fireEvent.click(nutLuu());
    await screen.findByText('Ngày bắt đầu không được sau ngày kết thúc');
    const denThang = document.querySelector('[name="items.0.end_date"]');
    expect(denThang).not.toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(denThang));
    expect(denThang?.getAttribute('aria-invalid')).toBe('true');
    expect(h.create).not.toHaveBeenCalled();
  });
});

describe('Mục "Tạm Ứng" (tạm ứng cổ đông) chỉ mở cho phiếu TẠO MỚI', () => {
  const lastSelector = () => selector.props[selector.props.length - 1]!;
  beforeEach(() => { selector.props = []; });

  it('tạo mới ⇒ ô chọn hạng mục được phép hiện mục Tạm Ứng (theo công ty đang chọn)', () => {
    render(<IncomeExpenseForm open onOpenChange={() => {}} defaultType="EXPENSE" />);
    expect(lastSelector().shareholderAdvance).toMatchObject({ organizationId: 'o1' });
  });
  it('sửa phiếu Chưa chi ⇒ không có mục Tạm Ứng', () => {
    moForm(phieu());
    expect(selector.props.length).toBeGreaterThan(0);
    expect(selector.props.every((props) => props.shareholderAdvance === undefined)).toBe(true);
  });
  it('tạo bản sao: ô ảnh khoá tới khi phiếu gốc đổ xong, để ảnh vừa chọn không bị đè mất', () => {
    const source = phieu();
    h.detail = source; h.fetching = true;
    const ve = () => <IncomeExpenseForm open onOpenChange={() => {}} copyFrom={source} />;
    const { rerender } = render(ve());
    expect(h.anh.at(-1)).toMatchObject({ disabled: true });
    h.fetching = false;
    rerender(ve());
    expect(h.anh.at(-1)).toMatchObject({ disabled: false });
  });
  it('tạo bản sao từ phiếu cũ ⇒ không có mục Tạm Ứng', () => {
    const source = phieu();
    h.detail = source;
    render(<IncomeExpenseForm open onOpenChange={() => {}} copyFrom={source} />);
    expect(selector.props.length).toBeGreaterThan(0);
    expect(selector.props.every((props) => props.shareholderAdvance === undefined)).toBe(true);
  });
});

it('không coi lỗi đọc hợp đồng phòng là danh sách trống và khóa lưu',async()=>{h.contractError=true;moForm(phieu({room_id:'r1'}));expect(nutLuu().disabled).toBe(true);expect(screen.getByRole('alert').textContent).toMatch(/Chưa tải được|Chưa tải đủ/);fireEvent.click(nutLuu());expect(h.revise).not.toHaveBeenCalled();});

it('slot read failure stays beside items, has retry and does not block saving an otherwise valid voucher',async()=>{
 h.slots={data:undefined,status:'error',fetchStatus:'idle',isLoading:false,isError:true,error:new Error('Failed to fetch'),refetch:h.retrySlots};
 const v=phieu();v.items=[{...v.items[0],start_date:'2026-09-01',end_date:'2026-09-30'}];moForm(v);
 expect(screen.getByRole('alert').textContent).toContain('Chưa tải được các phiếu cùng hạng mục trong kỳ');
 expect(nutLuu().disabled).toBe(false);
 fireEvent.click(screen.getByRole('button',{name:'Tải lại'}));await waitFor(()=>expect(h.retrySlots).toHaveBeenCalledOnce());
 fireEvent.change(screen.getByDisplayValue('Chi sửa ống nước'),{target:{value:'Chi sửa mới'}});
 fireEvent.click(nutLuu());await waitFor(()=>expect(h.revise).toHaveBeenCalledOnce());
});
it('cảnh báo trùng hạng mục ghi ngày phiếu kiểu ngày/tháng/năm',()=>{
 h.slots={...h.slots,data:[{voucherId:'v9',code:'PC-CU',matchedAmount:1000,totalAmount:1000,typeNames:'Sửa chữa',creatorName:'An',voucherDate:'2026-12-25',approvalStatus:'APPROVED'}]};
 const v=phieu();v.items=[{...v.items[0]!,start_date:'2026-12-01',end_date:'2026-12-31'}];moForm(v);
 const chu=screen.getByTestId('voucher-slot-warning').textContent;expect(chu).toContain('An · 25/12/2026');expect(chu).not.toContain('2026-12-25');
});
describe('F06 — tháng đã chốt LN khoá phiếu có kỳ trong tháng đó', () => {
  const CAU = 'Tháng 08/2026 của toà Toà A đã chốt lợi nhuận — không ghi được phiếu có kỳ trong tháng này. Muốn ghi: mở khoá tháng ở tab Chốt LN.';
  const chotT8 = { data: { from: '2026-08-01', to: '2026-09-01', after_lock: [],
    locked: [{ building_id: 'b1', building_name: 'Toà A', month: '2026-08-01', locked_at: '2026-09-03T03:00:00+00:00' }] } };

  it('kỳ hạng mục rơi vào tháng đã chốt ⇒ báo đỏ đúng câu, nút Lưu mờ, không gọi máy chủ', async () => {
    h.postLock = chotT8;
    const v = phieu();
    v.items = [{ ...v.items[0], start_date: '2026-08-01', end_date: '2026-08-31' }];
    moForm(v);
    expect(screen.getByTestId('ie-form-profit-locked').textContent).toBe(CAU);
    expect(nutLuu().disabled).toBe(true);
    // form hỏi đúng toà + tháng phiếu chạm tới (kỳ 08 + ngày phiếu 09)
    expect(h.postLockArgs).toMatchObject({ buildingIds: ['b1', 'b1'], months: ['2026-08-01', '2026-09-01'], enabled: true });
    fireEvent.submit(nutLuu().closest('form')!);
    await new Promise((r) => setTimeout(r, 0));
    expect(h.revise).not.toHaveBeenCalled();
  });

  it('kỳ tháng mở ⇒ không báo, lưu được', async () => {
    h.postLock = chotT8;
    const v = phieu();
    v.items = [{ ...v.items[0], start_date: '2026-09-01', end_date: '2026-09-30' }];
    moForm(v);
    expect(screen.queryByTestId('ie-form-profit-locked')).toBeNull();
    fireEvent.change(screen.getByDisplayValue('Chi sửa ống nước'), { target: { value: 'Chi thay vòi nước' } });
    fireEvent.click(nutLuu());
    await waitFor(() => expect(h.revise).toHaveBeenCalledOnce());
  });

  it('máy chủ chặn (form chưa biết tháng đã chốt) ⇒ hiện đúng câu, bỏ tiền tố máy-đọc', async () => {
    h.revise.mockRejectedValueOnce({ code: 'P0001', message: `[PROFIT_LOCKED] ${CAU}` });
    moForm(phieu());
    fireEvent.change(screen.getByDisplayValue('Chi sửa ống nước'), { target: { value: 'Chi thay vòi nước' } });
    fireEvent.click(nutLuu());
    await waitFor(() => expect(screen.getAllByRole('alert').map((a) => a.textContent)).toContain(CAU));
  });
});

it('a slot query not enabled before choosing a building and period does not show a false source error',()=>{
 h.slots={data:undefined,status:'pending',fetchStatus:'idle',isLoading:false,isError:false,error:null,refetch:h.retrySlots};
 render(<IncomeExpenseForm open onOpenChange={()=>{}}/>);expect(screen.queryByText(/Chưa tải được các phiếu cùng hạng mục/)).toBeNull();
});
