// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContractWithRelations } from '@/types/contract';
import { ContractExitCasePanel } from '../ContractExitCasePanel';
import { linkedExitTermsRow } from './exitEarlyTermsFixture';

const state = vi.hoisted(() => ({ owner: false, note: null as string | null, status: 'PENDING', kind:'EARLY_RETURN', result:null as unknown, loading: false, error: false }));
const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc } }));
const refreshed = vi.hoisted(() => vi.fn());
const info = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { info, success: vi.fn() } }));
vi.mock('@/hooks/thu-chi/lamMoi', () => ({ lamMoiThuChi: refreshed }));
const contractId = '00000000-0000-4000-8000-000000000002';
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org',
  organization: { id:'org', memberType: state.owner ? 'OWNER' : 'STAFF' } }) }));
vi.mock('@/hooks/useContractExitCases', () => ({ useContractExitCases: () => ({
  data: { items: [{ id: 'exit', organization_id: 'org', state: state.status, actual_move_out_on: '2026-09-29',
    contract_id:contractId, initial_kind: state.kind, current_kind: state.kind, settlement_result:state.result, kind_history: [], return_note: state.note }] },
  isLoading: state.loading, isError: state.error,
}) }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: {} }) }));
vi.mock('../ContractReturnStep', () => ({ EXIT_KIND_LABELS: { EARLY_RETURN: 'Trả sớm' } }));
vi.mock('@/hooks/useIsCompanyOwner', () => ({ useIsCompanyOwner: () => ({ data: state.owner }) }));
vi.mock('@/hooks/useContractLifecycle', () => ({ useContractLifecycle: () => ({ isLoading: true }) }));
vi.mock('@/hooks/useAccounts', () => ({ useAccounts: () => ({ data: [] }) }));
vi.mock('@/hooks/useDepositCommitment', () => ({ useDepositCommitment: () => ({}) }));
vi.mock('../TerminateDialog', () => ({ TerminateDialog: () => null }));
vi.mock('@/hooks/useContractExitSettlementDrafts', () => ({ useContractExitSettlementDrafts: () => ({ data: [] }) }));
const early = vi.hoisted(() => ({ data: [] as unknown[] }));
vi.mock('@/hooks/contracts/useContractExitEarlyTerms', () => ({
  useContractExitEarlyTerms: () => ({ data: early.data, isLoading: false, isError: false, refetch: vi.fn() }),
}));
vi.mock('../ExitCommissionForm', () => ({ ExitCommissionDialog: () => null }));
vi.mock('../ContractMeterBoundaryPanel', () => ({ ContractMeterBoundaryPanel: () => null }));

beforeEach(() => { state.owner = false; early.data = []; state.note = null; state.status = 'PENDING'; state.kind='EARLY_RETURN';state.result=null;state.loading = false; state.error = false; });
afterEach(cleanup);
const show = () => render(<MemoryRouter><ContractExitCasePanel contract={{ id: 'contract' } as ContractWithRelations} /></MemoryRouter>);

describe('nội dung thanh lý trong chi tiết hợp đồng', () => {
  it.each([
    [{credit:{contract_id:contractId,application_kind:'FORFEIT',applied_amount:125000,remaining_amount:0}},/đã xử lý 125.000 đ, còn lại 0 đ/],
    [{credit:{contract_id:contractId,application_kind:'FORFEIT',applied_amount:0,remaining_amount:125000,deferred:true}},/còn lại 125.000 đ. Khoản còn lại chờ xử lý/],
    [{credit:{contract_id:contractId,application_kind:'FORFEIT',applied_amount:null,remaining_amount:0}},/Chưa xác nhận được/],
  ] as const)('mở lại hồ sơ bỏ cọc và đọc kết quả tiền trả dư từ chứng từ %j',(result,expected)=>{
    state.status='FINALIZED';state.kind='FORFEIT';state.result=result;
    show();
    expect(screen.getByText(expected)).toBeTruthy();
  });
  it('hồ sơ bỏ cọc bị ẩn kết quả theo quyền không hiển thị số tiền',()=>{
    state.status='FINALIZED';state.kind='FORFEIT';
    show();
    expect(screen.queryByText(/Tiền khách trả dư đã xử lý/)).toBeNull();
  });
  it.each(['PENDING', 'FINALIZED'])('hiện nội dung đã lưu với xuống dòng khi hồ sơ %s', status => {
    state.status = status;
    state.note = 'Khách trả phòng sớm vì chuyển công tác.\nĐã bàn giao đủ chìa khóa.';
    show();
    const content = within(screen.getByRole('region', { name: 'Nội dung thanh lý' }));
    const note = content.getByText(/Khách trả phòng sớm/);
    expect(note.textContent).toBe(state.note);
    expect(note.className).toContain('whitespace-pre-wrap');
  });

  it('nói rõ hồ sơ cũ chưa có nội dung thay vì suy diễn từ loại thanh lý', () => {
    show();
    expect(within(screen.getByRole('region', { name: 'Nội dung thanh lý' }))
      .getByText('Chưa có nội dung thanh lý')).toBeTruthy();
  });

  it.each(['loading', 'error'] as const)('không biến %s thành hồ sơ không có nội dung', key => {
    state[key] = true;
    show();
    expect(screen.queryByText('Chưa có nội dung thanh lý')).toBeNull();
  });
});

describe('trường hợp trả phòng trước hạn trong chi tiết hợp đồng', () => {
  it('hồ sơ trước hạn chưa có trường hợp: nhắc chọn khi quyết toán', () => {
    show();
    expect(screen.getByText(/Chưa chọn trường hợp trả phòng trước hạn/)).toBeTruthy();
  });
  it('nhờ sale đã quyết toán mà chưa có phiếu: cảnh báo kèm tên sale và số phí', () => {
    state.status = 'FINALIZED';
    early.data = [linkedExitTermsRow({ exit_state: 'FINALIZED', fee_applied_at: '2026-12-02T00:00:00Z' })];
    show();
    const alert = screen.getByRole('alert').textContent ?? '';
    expect(alert).toContain('chưa có phiếu hoa hồng môi giới cho sale Minh');
    expect(alert).toContain('2.000.000 đ');
    expect(screen.queryByRole('button', { name: 'Lập phiếu hoa hồng' })).toBeNull();
  });
  it('đã có phiếu hoa hồng thì không cảnh báo, hiện mã phiếu', () => {
    state.status = 'FINALIZED';
    early.data = [linkedExitTermsRow({ exit_state: 'FINALIZED', commission_voucher_id: '10000000-0000-4000-8000-000000000099', commission_code: 'PC-0099' })];
    show();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('PC-0099')).toBeTruthy();
  });
});

it('chủ chỉ mở bước kiểm tra đúng hồ sơ chưa chốt', () => {
  state.owner = true;
  show();
  expect(screen.getByRole('link', { name: 'Kiểm tra thanh lý nhầm' }).getAttribute('href')).toBe('/my-day/so-ngay?tab=crews&org=org&exit=exit');
  expect(screen.queryByRole('button', { name: 'Huỷ thanh lý nhầm' })).toBeNull();
});
it('nhân viên chỉ thấy hướng dẫn', () => {
  show();
  expect(screen.getByText(/liên hệ chủ công ty/)).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Kiểm tra thanh lý nhầm' })).toBeNull();
});

it('đã cấn vừa đủ thì giải thích phần chênh, lệch thêm vẫn cho chủ kiểm tra mức cọc', () => {
  state.owner = true;
  early.data = [linkedExitTermsRow({ support_amount: 500_000 })];
  const view = (paid: number) => <MemoryRouter><ContractExitCasePanel
    contract={{ id:contractId, total_deposit:4_000_000, deposit_paid:paid } as ContractWithRelations} /></MemoryRouter>;
  const panel = render(view(3_500_000));
  expect(screen.getByText('Đã cấn 500.000đ sang hợp đồng mới')).toBeTruthy();
  expect(screen.queryByText(/Mới thu/)).toBeNull();
  expect(screen.queryByText('Sửa tiền cọc trên hợp đồng')).toBeNull();
  panel.rerender(view(3_400_000));
  expect(screen.getByText(/Mới thu 3.400.000đ/)).toBeTruthy();
  expect(screen.getByText('Sửa tiền cọc trên hợp đồng')).toBeTruthy();
});

it('hồ sơ chờ chỉ chủ sửa mức cọc, cảnh báo mất đường huỷ khi huỷ phiếu', () => {
  const view=()=> <MemoryRouter><ContractExitCasePanel contract={{id:contractId, total_deposit:0, deposit_paid:1000000} as ContractWithRelations} /></MemoryRouter>;
  const panel = render(view());
  expect(screen.getByText(/Huỷ phiếu xong thì không lùi được/)).toBeTruthy();
  expect(screen.queryByText('Sửa tiền cọc trên hợp đồng')).toBeNull();
  state.owner=true;panel.rerender(view());
  expect(screen.getByText('Sửa tiền cọc trên hợp đồng')).toBeTruthy();
  state.status='FINALIZED';panel.rerender(view());
  expect(screen.queryByLabelText('So tiền cọc')).toBeNull();
});

it('chỉ chủ lùi bộ đã chốt, xem trước không ghi, bấm hai lần và lỗi mạng dùng lại đúng mã lần gửi', async () => {
  state.status = 'FINALIZED';
  state.kind = 'FORFEIT';
  const client = new QueryClient();
  const mount = () => render(<QueryClientProvider client={client}><MemoryRouter>
    <ContractExitCasePanel contract={{ id: contractId } as ContractWithRelations} />
  </MemoryRouter></QueryClientProvider>);
  const staff = mount();
  expect(screen.queryByText('Lùi lại bỏ cọc')).toBeNull();
  staff.unmount();
  state.owner = true;
  const bill = '00000000-0000-4000-8000-000000000004';
  const preview = { contractId, snapshotId: bill, deposit: 2800000, revenue: 2800000,
    credit: 100000, debts: [{ id: bill, code: 'HD001', due: 700000 }], immediate: false, checkOnly: true };
  rpc.mockResolvedValueOnce({ data: preview }).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockResolvedValueOnce({ data: preview })
    .mockResolvedValueOnce({ data: { ...preview, checkOnly: false } });
  mount();
  fireEvent.click(screen.getByText('Lùi lại bỏ cọc'));
  expect(await screen.findByText('HD001 nợ lại')).toBeTruthy();
  expect(screen.getByText('700.000đ')).toBeTruthy();
  expect(screen.getByText('Sổ quỹ không đổi.')).toBeTruthy();
  expect(rpc).toHaveBeenCalledExactlyOnceWith('reverse_contract_forfeit_v1',
    { p_contract_id: contractId, p_check_only: true, p_reason: null, p_key: null });
  const button = screen.getByText('Xác nhận lùi bỏ cọc') as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Lý do lùi bỏ cọc'), { target: { value: 'Ghi nhầm rồi' } });
  act(() => { button.click(); button.click(); });
  await screen.findByText('Đối chiếu lần vừa gửi');
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(rpc.mock.calls[1][1]).toMatchObject({ p_check_only: false, p_reason: 'Ghi nhầm rồi', p_key: expect.stringContaining(bill) });
  fireEvent.click(screen.getByText('Đóng'));
  fireEvent.click(screen.getByText('Lùi lại bỏ cọc'));
  const retry = await screen.findByText('Đối chiếu lần vừa gửi');
  expect(screen.getByLabelText('Lý do lùi bỏ cọc')).toHaveProperty('maxLength', 1000);
  expect(screen.getByLabelText('Lý do lùi bỏ cọc')).toHaveProperty('value', 'Ghi nhầm rồi');
  expect(rpc.mock.calls[2][1]).toMatchObject({ p_check_only: true });
  fireEvent.click(retry);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(rpc.mock.calls[1]).toEqual(rpc.mock.calls[3]);
  expect(refreshed).toHaveBeenCalledWith(client);
  refreshed.mockClear();
  rpc.mockResolvedValueOnce({ error: { code: 'PT409', hint: 'job_rule:forfeit_already_reversed',
    message: 'Lần bỏ cọc này đã được lùi rồi.' } });
  fireEvent.click(screen.getByText('Lùi lại bỏ cọc'));
  await waitFor(() => expect(refreshed).toHaveBeenCalledWith(client));
  expect(info).toHaveBeenCalledWith('Lần bỏ cọc này đã được lùi rồi.');
  expect(screen.queryByRole('dialog')).toBeNull();
  client.clear();
});
