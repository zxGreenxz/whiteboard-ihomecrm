// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ContractWithRelations } from '@/types/contract';
import { PrintContractDialog } from '../PrintContractDialog';

type Result = { data: unknown; error: unknown };
const spy = vi.hoisted(() => ({
  read: vi.fn<() => Promise<{ data: unknown; error: unknown }>>(),
  filters: [] as unknown[][],
  render: vi.fn(),
  download: vi.fn(),
  error: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), warning: vi.fn(), error: spy.error } }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'cong-ty' }) }));
vi.mock('@/hooks/useDocumentTemplates', () => ({ useDocumentTemplatesByType: () => ({ data: [
  { id: 't-1', name: 'Mẫu', file_name: 'hd.docx', file_url: 'tpl/hd.docx', is_default: true, is_active: true },
], isLoading: false }) }));
vi.mock('@/hooks/useContractRentSupport', () => ({ useContractRentSupport: () => ({ data: undefined, isPending: false, isError: false }) }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: {} }) }));
vi.mock('@/lib/contractTemplateEngine', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/contractTemplateEngine')>()),
  renderContractDocx: spy.render,
  downloadDocxBlob: spy.download,
}));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: (table: string) => {
  if (table !== 'asset_handovers') throw new Error(`Không chờ đọc bảng ${table}`);
  const chain = {
    select: () => chain, order: () => chain, limit: () => chain,
    eq: (...filter: unknown[]) => { spy.filters.push(filter); return chain; },
    then: (ok: (value: Result) => unknown, fail: (error: unknown) => unknown) => spy.read().then(ok, fail),
  };
  return chain;
} } }));

const contract = {
  id: 'k-1', contract_number: 'HD-1', discounts: null, room_id: 'phong-moi',
  room: { id: 'phong-moi', name: '201', building_id: 'b-1', building: { id: 'b-1', name: '44TL', type: 'APARTMENT' } }, contract_customers: [],
} as unknown as ContractWithRelations;
const record = (change: Record<string, unknown>) => ({
  id: 'bb', contract_id: 'k-1', room_id: 'phong-moi', type: 'CHECK_IN', handover_date: '2026-12-20', created_at: '2026-12-20T01:00:00Z',
  room_name: '201', building_name: '44TL', customer_name: 'Khách', actor_name: null, notes: null, photos: [], voided_at: null, void_reason: null, exit_case_id: null,
  items: { version: 1, items: [{ asset_id: null, name: 'Tủ lạnh', quantity: 1, unit: 'cái', condition: 'FAIR', note: 'trầy cửa' }] }, ...change,
});
const items = (name: string) => ({ items: { version: 1, items: [{ name, quantity: 1 }] } });
const PRINTED = [{ index: 1, name: 'Tủ lạnh', quantity: 1, unit: 'cái', condition: 'Khá, trầy cửa' }];

let client: QueryClient;
const dialog = (open = true) => <QueryClientProvider client={client}><PrintContractDialog open={open} onOpenChange={vi.fn()} contract={contract} /></QueryClientProvider>;
const download = () => fireEvent.click(screen.getByRole('button', { name: 'Tải xuống .docx' }));

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  spy.filters.length = 0;
  for (const fn of [spy.read, spy.render, spy.download, spy.error]) fn.mockReset();
  spy.render.mockResolvedValue(new Blob(['hop-dong']));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('in danh sách đang có hiệu lực của phòng hiện tại', async () => {
  spy.read.mockResolvedValue({ error: null, data: [
    record({ id: 'da-huy', handover_date: '2026-12-22', voided_at: '2026-12-23', ...items('Bản đã huỷ') }),
    record({ id: 'tra', type: 'CHECK_OUT', handover_date: '2026-12-21', room_id: 'phong-cu', ...items('Bản trả phòng') }),
    record({}),
    record({ id: 'phong-cu', handover_date: '2026-12-21', room_id: 'phong-cu', ...items('Đồ phòng cũ') }),
  ] });
  render(dialog());
  expect(await screen.findByText('Bản in có danh sách 1 món tài sản bàn giao.')).toBeTruthy();
  download();
  await waitFor(() => expect(spy.download).toHaveBeenCalledTimes(1));
  expect(spy.filters).toEqual([['organization_id', 'cong-ty'], ['contract_id', 'k-1']]);
  expect(spy.render).toHaveBeenCalledWith('tpl/hd.docx', expect.objectContaining({ ASSETS_TABLE: PRINTED }));
});

it('hợp đồng chưa có biên bản vẫn in được', async () => {
  spy.read.mockResolvedValue({ data: [], error: null });
  render(dialog());
  expect(await screen.findByText('Hợp đồng chưa có danh sách tài sản bàn giao.')).toBeTruthy();
  download();
  await waitFor(() => expect(spy.download).toHaveBeenCalledTimes(1));
  expect(spy.render).toHaveBeenCalledWith('tpl/hd.docx', expect.objectContaining({ ASSETS_TABLE: [] }));
});

it('bấm in khi danh sách còn đang tải thì chờ tải xong', async () => {
  let finish!: (result: Result) => void;
  spy.read.mockReturnValue(new Promise<Result>(resolve => { finish = resolve; }));
  render(dialog());
  download();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(spy.render).not.toHaveBeenCalled();
  finish({ data: [record({})], error: null });
  await waitFor(() => expect(spy.download).toHaveBeenCalledTimes(1));
  expect(spy.read).toHaveBeenCalledTimes(1);
  expect(spy.render).toHaveBeenCalledWith('tpl/hd.docx', expect.objectContaining({ ASSETS_TABLE: PRINTED }));
});

it('đang làm mới sau khi vừa lập biên bản thì in theo danh sách mới', async () => {
  spy.read.mockResolvedValueOnce({ data: [], error: null });
  const view = render(dialog());
  await screen.findByText('Hợp đồng chưa có danh sách tài sản bàn giao.');
  view.rerender(dialog(false));
  await client.invalidateQueries({ queryKey: ['asset-handovers'] });
  spy.read.mockImplementation(() => new Promise(resolve => { setTimeout(() => resolve({ data: [record({})], error: null }), 20); }));
  view.rerender(dialog());
  download();
  await waitFor(() => expect(spy.download).toHaveBeenCalledTimes(1));
  expect(spy.render).toHaveBeenCalledWith('tpl/hd.docx', expect.objectContaining({ ASSETS_TABLE: PRINTED }));
});

it('đọc hỏng thì báo rõ, không in; tải lại xong thì in được', async () => {
  spy.read.mockResolvedValue({ data: null, error: { code: '57014', message: 'canceling statement' } });
  render(dialog());
  expect(await screen.findByText('Chưa tải được danh sách tài sản bàn giao.')).toBeTruthy();
  download();
  await waitFor(() => expect(spy.error).toHaveBeenCalledWith('Không thể tạo file hợp đồng',
    { description: 'Chưa đọc được danh sách tài sản bàn giao nên chưa in. Bấm «Tải lại» rồi in lại.' }));
  expect(spy.render).not.toHaveBeenCalled();
  expect(spy.download).not.toHaveBeenCalled();

  spy.read.mockResolvedValue({ data: [record({})], error: null });
  fireEvent.click(await screen.findByRole('button', { name: 'Tải lại' }));
  await screen.findByText('Bản in có danh sách 1 món tài sản bàn giao.');
  download();
  await waitFor(() => expect(spy.download).toHaveBeenCalledTimes(1));
});

it('hộp đang đóng thì không đọc biên bản', () => {
  render(dialog(false));
  expect(spy.read).not.toHaveBeenCalled();
});
