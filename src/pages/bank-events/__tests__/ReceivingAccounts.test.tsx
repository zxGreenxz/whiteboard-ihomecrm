// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { fixtureActor, fixtureSource } from '@/lib/bank-events/__tests__/fixtures';
import { bank, BankError } from '@/lib/bank-reconcile/service';
import { type Account, type Catalog, type Mapping, bindAccount, bindSource, cancelSource, catalog, inspect } from '@/lib/bank-reconcile/sources';
import { flagKey } from '@/lib/bank-reconcile/context';
import { Panel } from '../ReceivingAccounts';

vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ organization: null }) }));
vi.mock('@/lib/bank-reconcile/sources', () => ({
  catalog: vi.fn(), inspect: vi.fn(), bindAccount: vi.fn(), bindSource: vi.fn(), cancelSource: vi.fn(),
  changeBook: vi.fn(), missingChannels: () => [],
}));
const scope = { actor: fixtureActor, org: 'org', permissions: 1 };
const books = [{ accountId: 'book', label: 'Sổ nhận tiền mẫu', k: 2 }];
const channel = { channel: 'app' as const, senderRule: 'bank', observationId: 'sample' };
const row: Account = { sourceId: fixtureSource.id, accountKey: 'key', bankCode: 'MB', tail4: '1234',
  observationId: 'sample', channels: [channel], active: true, firstDay: '2026-12-01', n: 4,
  status: 'unmapped', mappingId: null, receiverId: null, books };
const linked: Mapping = { ...channel, sourceId: row.sourceId, bankCode: row.bankCode, tail4: row.tail4,
  mappingId: 'map', receiverId: 'receiver', accountId: 'book', label: books[0].label, rev: 1,
  singleAccount: false, from: '2026-12-01T00:00:00+07:00', to: null, seenAt: null, gap: null };
const options = { rev: 0, enabled: false, confirmEnabled: false, aiEnabled: false, canManage: true };
const empty: Catalog = { rows: [], mappings: [], inspecting: 0, remaining: 0, paused: 0, errors: 0 };
const button = (name: string) => screen.getByRole('button', { name });
const toggle = (name: string) => screen.getByRole('switch', { name });
function show(canView = true, sources = [fixtureSource]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<MemoryRouter><QueryClientProvider client={client}>
    <Panel sources={sources} actorId={scope.actor} company="Công ty mẫu" today="2026-12-26" scope={scope} canView={canView} />
  </QueryClientProvider></MemoryRouter>);
  return client;
}
beforeEach(() => {
  vi.spyOn(bank, 'settings').mockResolvedValue(options);
  vi.mocked(catalog).mockResolvedValue(empty);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.resetAllMocks(); });

it('ghép tay trước tin đầu, đổi nguồn phải chọn lại sổ và xác nhận lại', async () => {
  const mail = { ...fixtureSource, id: 'mail', name: 'Hộp thư mẫu' };
  const waiting = { ...linked, sourceId: mail.id, bankCode: '@manual', tail4: null,
    observationId: null, senderRule: '@manual', singleAccount: true };
  vi.mocked(catalog).mockResolvedValueOnce({ ...empty, books }).mockResolvedValue({ ...empty, books, mappings: [waiting] });
  const save = vi.fn().mockResolvedValue(undefined);
  vi.mocked(bindSource).mockReturnValue(save);
  vi.mocked(cancelSource).mockReturnValue(vi.fn().mockResolvedValue(undefined));
  show(true, [fixtureSource, mail, { ...mail, id: 'off', enabled: false }, { ...mail, id: 'foreign', organizationId: 'other' }]);
  fireEvent.click(await screen.findByRole('button', { name: 'Ghép tay' }));
  const source = screen.getByLabelText('Chọn nguồn nhận tin');
  expect(within(source).getAllByRole('option')).toHaveLength(3);
  const picker = () => screen.getByRole('combobox', { name: 'Sổ quỹ ghép tay' }) as HTMLSelectElement;
  fireEvent.change(source, { target: { value: fixtureSource.id } });
  fireEvent.change(picker(), { target: { value: 'book' } });
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.change(source, { target: { value: mail.id } });
  expect(picker().value).toBe('');
  fireEvent.change(picker(), { target: { value: 'book' } });
  expect(button('Ghép tay').hasAttribute('disabled')).toBe(true);
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(button('Ghép tay'));
  const dialog = screen.getByRole('dialog');
  expect(dialog.textContent).toContain('26/12/2026');
  expect(bindSource).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Ghép tay' }));
  await screen.findByText('Chờ tin tiền vào');
  expect(bindSource).toHaveBeenCalledWith(scope.org, mail.id, 'book', '2026-12-26');
  expect(save).toHaveBeenCalledOnce();
  expect(inspect).not.toHaveBeenCalled();
  expect(screen.queryByText(/@manual/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Ghép tay' })).toBeNull();
  fireEvent.click(button('Ngừng gắn'));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Ngừng gắn' }));
  await waitFor(() => expect(cancelSource).toHaveBeenCalledWith(scope.org, waiting));
});

it('đổi bộ lọc nguồn không làm mất cảnh báo của nguồn ghép tay có tin cần kiểm tra', async () => {
  const other = { ...fixtureSource, id: 'other', name: 'Nguồn khác' };
  const waiting = { ...linked, bankCode: '@manual', tail4: null, observationId: null, senderRule: '@manual', singleAccount: true };
  vi.mocked(catalog).mockResolvedValue({ ...empty, books, mappings: [waiting], rows: [row] });
  show(true, [fixtureSource, other]);
  await screen.findByText('Cần kiểm tra tài khoản');
  fireEvent.change(screen.getByRole('combobox', { name: /Sổ quỹ MB/ }), { target: { value: 'book' } });
  expect(button('Gắn sổ').hasAttribute('disabled')).toBe(true);
  fireEvent.click(button('Kết nối tài khoản'));
  fireEvent.change(screen.getByLabelText('Chọn nguồn nhận tin'), { target: { value: other.id } });
  expect(screen.getByText('Cần kiểm tra tài khoản')).toBeTruthy();
  expect(screen.queryByText('Chờ tin tiền vào')).toBeNull();
  expect(screen.getByRole('combobox', { name: 'Sổ quỹ ghép tay' })).toBeTruthy();
});

it('phân biệt hàng đợi thường với khảo sát, chặn quét lặp và gắn trước khi đọc xong', async () => {
  const run = vi.fn().mockResolvedValue(undefined);
  vi.mocked(inspect).mockReturnValue(run);
  vi.mocked(catalog).mockResolvedValueOnce({ ...empty, remaining: 6 })
    .mockResolvedValue({ ...empty, rows: [row], remaining: 10, inspecting: 4, errors: 2 });
  show();
  await screen.findByText(/Chọn Tìm tài khoản/);
  fireEvent.click(button('Tìm tài khoản'));
  await screen.findByText(/Đang tìm tài khoản · còn 4 tin/);
  expect(inspect).toHaveBeenCalledWith([fixtureSource.id], '2026-12-26');
  expect(run).toHaveBeenCalledOnce();
  expect(button('Đang tìm…').hasAttribute('disabled')).toBe(true);
  expect(screen.getByText(/2 tin cần kiểm tra/)).toBeTruthy();
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'book' } });
  expect(button('Gắn sổ').hasAttribute('disabled')).toBe(true);
  expect(bindAccount).not.toHaveBeenCalled();
});

it('chỉ gắn sổ sau khi chọn, xác nhận rõ nguồn và mốc ngày, bấm hủy không ghi', async () => {
  vi.mocked(catalog).mockResolvedValue({ ...empty, rows: [row] });
  const run = vi.fn().mockResolvedValue(undefined);
  vi.mocked(bindAccount).mockReturnValue(run);
  show();
  const select = await screen.findByRole('combobox');
  expect(button('Gắn sổ').hasAttribute('disabled')).toBe(true);
  fireEvent.change(select, { target: { value: 'book' } });
  fireEvent.click(button('Gắn sổ'));
  const dialog = screen.getByRole('dialog');
  expect(dialog.textContent).toContain('01/12/2026');
  expect(dialog.textContent).toContain(books[0].label);
  expect(dialog.textContent).toContain(fixtureSource.name);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Hủy' }));
  expect(bindAccount).not.toHaveBeenCalled();
  fireEvent.click(button('Gắn sổ'));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Gắn sổ' }));
  await waitFor(() => expect(run).toHaveBeenCalledOnce());
  expect(bindAccount).toHaveBeenCalledWith(scope.org, row, 'book', false);
  expect(bank.settings).toHaveBeenCalledOnce();
});

it('thiếu đuôi cần tự kiểm tra nguồn, không tự chọn sổ theo số trùng', async () => {
  vi.mocked(catalog).mockResolvedValue({ ...empty, rows: [{ ...row, tail4: null, status: 'no_tail' }] });
  show();
  const select = await screen.findByRole('combobox');
  expect((select as HTMLSelectElement).value).toBe('');
  fireEvent.change(select, { target: { value: 'book' } });
  expect(button('Gắn sổ').hasAttribute('disabled')).toBe(true);
  fireEvent.click(screen.getByRole('checkbox'));
  expect(button('Gắn sổ').hasAttribute('disabled')).toBe(false);
});

it('tắt thì ẩn lối đi, chủ bật dò không tự bật ghép hay AI, đường dẫn chỉ mang tên nhánh', async () => {
  vi.mocked(catalog).mockResolvedValue({ ...empty, mappings: [linked] });
  vi.mocked(bank.settings).mockResolvedValueOnce(options).mockResolvedValue({ ...options, enabled: true, rev: 1 });
  const client = show();
  await screen.findByRole('switch', { name: 'Dò tiền vào' });
  expect(toggle('Cho xác nhận ghép').hasAttribute('disabled')).toBe(true);
  expect(toggle('AI đối soát').hasAttribute('disabled')).toBe(true);
  expect(screen.queryByRole('link')).toBeNull();
  fireEvent.click(toggle('Dò tiền vào'));
  await screen.findByRole('link', { name: 'Xem tiền vào chưa có phiếu' });
  expect(screen.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual([
    '/income-expense?doi-soat=tien-vao', '/income-expense?doi-soat=phieu-thu',
  ]);
  expect(bank.settings).toHaveBeenLastCalledWith(scope.org, expect.any(String), { rev: 0, enabled: true });
  expect(client.getQueryData(flagKey(scope))).toMatchObject({ enabled: true, aiEnabled: false });
  expect(toggle('Cho xác nhận ghép').getAttribute('aria-checked')).toBe('false');
  expect(toggle('AI đối soát').getAttribute('aria-checked')).toBe('false');
  expect(screen.getByText(/9router mới nhận toàn bộ ảnh bill/)).toBeTruthy();
});

it('người không quản lý không bật được cờ, không mở lối sang sổ thiếu quyền, không có nguồn thì không quét', async () => {
  vi.mocked(catalog).mockResolvedValue({ ...empty, mappings: [linked] });
  vi.mocked(bank.settings).mockResolvedValue({ ...options, canManage: false, enabled: true });
  show(false, []);
  await screen.findByText(/Bạn cần quyền xem Thu chi/);
  expect(button('Tìm lại tài khoản').hasAttribute('disabled')).toBe(true);
  expect(toggle('Dò tiền vào').hasAttribute('disabled')).toBe(false);
  expect(toggle('Cho xác nhận ghép').hasAttribute('disabled')).toBe(true);
  expect(toggle('AI đối soát').hasAttribute('disabled')).toBe(true);
  expect(screen.queryByRole('link')).toBeNull();
});
it('lỗi quyền đọc tài khoản không hiển thị như danh sách trống', async () => {
  vi.mocked(catalog).mockRejectedValue(new BankError('42501'));
  show();
  await screen.findByText(/Chưa tải được tài khoản. Không đủ quyền/);
  expect(button('Tìm tài khoản').hasAttribute('disabled')).toBe(true);
  expect(screen.queryByText(/Chưa có tài khoản để gắn/)).toBeNull();
});

it('chọn riêng một nguồn để dò, còn sổ nhận chờ chủ xác nhận và không ảnh hưởng sổ đã gắn', async () => {
  const mail = { ...fixtureSource, id: 'mail-source', name: 'Email nhận tiền' };
  const acb: Account = { ...row, bankCode: 'ACB', tail4: '4567', accountKey: 'email-key',
    sourceId: mail.id, channels: [{ ...channel, channel: 'email', senderRule: 'acb.com.vn' }] };
  const run = vi.fn().mockResolvedValue(undefined);
  vi.mocked(inspect).mockReturnValue(run);
  vi.mocked(catalog).mockResolvedValueOnce({ ...empty, mappings: [linked] })
    .mockResolvedValue({ ...empty, mappings: [linked], rows: [acb, { ...row, tail4: '8901' }] });
  show(true, [fixtureSource, mail]);
  await screen.findByText(/1 tài khoản đã gắn sổ/);
  fireEvent.click(button('Kết nối tài khoản'));
  expect(button('Dò nguồn này').hasAttribute('disabled')).toBe(true);
  fireEvent.change(screen.getByLabelText('Chọn nguồn nhận tin'), { target: { value: mail.id } });
  fireEvent.click(button('Dò nguồn này'));
  const pick = await screen.findByRole('combobox', { name: /Sổ quỹ ACB.*4567/ });
  expect(inspect).toHaveBeenCalledWith([mail.id], '2026-12-26');
  expect(run).toHaveBeenCalledOnce();
  expect(screen.getByText(/Email nhận tiền · 1 tài khoản chờ chọn sổ/)).toBeTruthy();
  expect(screen.queryByRole('combobox', { name: /8901/ })).toBeNull();
  expect(button('Đổi sổ')).toBeTruthy();
  expect((pick as HTMLSelectElement).value).toBe('');
  expect(button('Gắn sổ').hasAttribute('disabled')).toBe(true);
  fireEvent.change(pick, { target: { value: 'book' } });
  fireEvent.click(button('Gắn sổ'));
  const dialog = screen.getByRole('dialog');
  expect(dialog.textContent).toContain(mail.name);
  expect(dialog.textContent).toContain('4567');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Hủy' }));
  expect(bindAccount).not.toHaveBeenCalled();
  fireEvent.click(button('Xem tất cả nguồn'));
  expect(screen.getByRole('combobox', { name: /8901/ })).toBeTruthy();
});
