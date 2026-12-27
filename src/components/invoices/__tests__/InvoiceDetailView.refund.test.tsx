// @vitest-environment jsdom
// Nút «Hoàn trả khách» và câu trạng thái của hoá đơn thu vượt, cả bản máy tính lẫn điện thoại.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ dienThoai: false, quyen: true, hoaDon: {} as Record<string, unknown>, tra: [] as unknown[], loi: null as unknown, hoi: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => {
  const doc = { select: () => doc, eq: () => doc, is: () => doc, order: () => Promise.resolve({ data: [], error: null }) };
  return { supabase: { from: () => doc, rpc: (ten: string, args: unknown) => { h.hoi(ten, args); return Promise.resolve({ data: h.loi ? null : h.tra, error: h.loi }); } } };
});
vi.mock('@/hooks/useInvoices', () => ({
  useInvoice: () => ({ data: h.hoaDon, isLoading: false, isError: false, status: 'success', fetchStatus: 'idle', error: null, refetch: vi.fn() }),
  useCancelInvoice: () => ({ mutate: vi.fn() }), useRestoreInvoice: () => ({ mutate: vi.fn() }), useReviewInvoiceAdjustment: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock('@/hooks/use-mobile', () => ({ usePhoneViewport: () => h.dienThoai }));
vi.mock('@/hooks/useMyContext', () => ({ useMyContext: () => ({ data: { isSuper: false } }) }));
vi.mock('@/hooks/useMyPermissions', () => ({ useMyPermissions: () => ({ data: {} }) }));
vi.mock('@/lib/permissionPages', () => ({ canUse: (_: unknown, trang: string, viec: string) => h.quyen && trang === 'invoices' && viec === 'record_payment' }));
vi.mock('../RecordRefundDialog', () => ({ default: ({ open }: { open: boolean }) => (open ? <p>hộp hoàn trả</p> : null) }));
vi.mock('../RecordPaymentDialog', () => ({ default: ({ open }: { open: boolean }) => (open ? <p>hộp thu tiền</p> : null) }));
vi.mock('../PrintInvoiceDialog', () => ({ default: () => null }));
vi.mock('../EditInvoiceDialog', () => ({ default: () => null }));
vi.mock('../InvoiceAdjustmentHistory', () => ({ default: () => null }));
vi.mock('../InvoiceMeterEvidence', () => ({ InvoiceMeterEvidence: () => null }));
vi.mock('@/components/contracts/ContractQRDialog', () => ({ default: () => null }));
vi.mock('@/components/ui/storage-image', () => ({ StorageImage: () => null }));
vi.mock('@/components/ui/attachment-lightbox', () => ({ AttachmentLightbox: () => null }));

import InvoiceDetailView from '../InvoiceDetailView';

// Bản điện thoại nạp trễ: máy đang bận thì lâu hơn 1 giây mặc định.
const CHO = { timeout: 15_000 };
vi.setConfig({ testTimeout: 30_000 });

const phan = (o: object) => [{ invoice_id: 'hd', refundable: 0, pending: 0, refunded: 0, credited: 0, ...o }];
const hoaDon = (o: object = {}) => ({ id: 'hd', invoice_number: 'HD-1', building_id: 'toa', status: 'PAID', total_amount: 700, paid_amount: 1000, invoice_items: [], payments: [], ...o });
const ve = (client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) => render(<QueryClientProvider client={client}><InvoiceDetailView id="hd" onBack={vi.fn()} /></QueryClientProvider>);
const nutHoan = () => screen.queryByRole('button', { name: 'Hoàn trả khách' });
beforeEach(() => { Object.assign(h, { dienThoai: false, quyen: true, hoaDon: hoaDon(), tra: [], loi: null }); h.hoi.mockClear(); });
afterEach(cleanup);

it.each([false, true])('xem chi tiết trên điện thoại %s, lỗi đọc cờ thì thử lại tại chỗ',async dienThoai=>{
  h.dienThoai=dienThoai;
  h.hoaDon=hoaDon({organization_id:'org',contract_id:'contract'});
  h.loi=new TypeError('Failed to fetch');
  ve();
  const message=await screen.findByText(/Chưa tải được nợ các tháng trước/,{},CHO);
  h.loi=null;
  fireEvent.click(message.querySelector('button')!);
  await waitFor(()=>expect(screen.queryByText(/Chưa tải được nợ các tháng trước/)).toBeNull(),CHO);
  expect(h.hoi.mock.calls.filter(([key])=>key==='get_contract_collection_flags_v1')).toHaveLength(2);
});

it.each([false, true])('hạn thanh toán theo số còn phải thu trên chi tiết, điện thoại %s', async dienThoai => {
  h.dienThoai = dienThoai;
  for (const [status, total_amount, paid_amount] of [
    ['APPROVED', 0, 0], ['OVERDUE', 0, 0], ['OVERDUE', 1_000, 1_000], ['APPROVED', 1_000, 0],
  ] as const) {
    h.hoaDon = hoaDon({ status, due_date: '2020-01-01', total_amount, paid_amount });
    ve();
    await screen.findByText('Hạn thanh toán', undefined, CHO);
    expect(screen.queryAllByText(/quá hạn/i).length > 0).toBe(total_amount > paid_amount);
    cleanup();
  }
});

it.each([['máy tính', false], ['điện thoại', true]])('%s: hoá đơn Đã thanh toán còn dư thì có nút Hoàn trả khách', async (_, dienThoai) => {
  h.dienThoai = dienThoai; h.tra = phan({ refundable: 300 }); ve();
  await waitFor(() => expect(nutHoan()).toBeTruthy(), CHO);
  expect(screen.getByText(/Thu vượt, cần hoàn trả khách 300/)).toBeTruthy();
  expect(h.hoi).toHaveBeenCalledWith('invoice_refundable_v1', { p_invoice_ids: ['hd'] });
});
it.each([
  ['đã giữ làm tiền thừa', { credited: 300 }, /đã tính vào tiền thừa/], ['phiếu hoàn chưa chi', { pending: 300 }, /Đã lập phiếu hoàn 300/], ['đã hoàn', { refunded: 300 }, /Đã hoàn khách 300/],
])('%s: nói đúng việc, không mời hoàn lần nữa', async (_, o, cau) => {
  h.tra = phan(o); ve();
  expect(await screen.findByText(cau, undefined, CHO)).toBeTruthy(); expect(nutHoan()).toBeNull();
});
it('chưa hỏi được máy chủ: chỉ nói thu vượt, không có nút', async () => {
  h.loi = { code: 'PGRST202', message: 'x' }; ve();
  expect(await screen.findByText(/Đã thu vượt 300/, undefined, CHO)).toBeTruthy();
  await waitFor(() => expect(h.hoi).toHaveBeenCalled(), CHO); expect(nutHoan()).toBeNull();
});
it.each([['máy tính', false], ['điện thoại', true]])('%s: thu đủ mà khách đã chuyển sang phòng rẻ hơn thì vẫn có nút Hoàn trả khách', async (_, dienThoai) => {
  h.dienThoai = dienThoai; h.hoaDon = hoaDon({ paid_amount: 700 }); h.tra = phan({ refundable: 200 }); ve();
  await waitFor(() => expect(nutHoan()).toBeTruthy(), CHO);
  expect(screen.getByText(/Cần hoàn trả khách 200/)).toBeTruthy();
});
it.each([['máy tính', false], ['điện thoại', true]])('%s: lập xong phiếu hoàn trọn số thì hộp hoàn trả vẫn mở, không nhảy sang hộp thu tiền', async (_, dienThoai) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  h.dienThoai = dienThoai; h.hoaDon = hoaDon({ paid_amount: 700 }); h.tra = phan({ refundable: 200 }); ve(client);
  await waitFor(() => expect(nutHoan()).toBeTruthy(), CHO);
  fireEvent.click(nutHoan()!);
  expect(screen.getByText('hộp hoàn trả')).toBeTruthy();
  h.tra = phan({ pending: 200 });
  await act(() => client.invalidateQueries({ queryKey: ['invoice-refundable'] }));
  await waitFor(() => expect(nutHoan()).toBeNull(), CHO);
  expect(screen.getByText('hộp hoàn trả')).toBeTruthy(); expect(screen.queryByText('hộp thu tiền')).toBeNull();
});
it('thu đủ, không còn khoản hoàn: nói Đã thu đủ, không có nút', async () => {
  h.hoaDon = hoaDon({ paid_amount: 700 }); h.tra = phan({}); ve();
  await waitFor(() => expect(h.hoi).toHaveBeenCalledWith('invoice_refundable_v1', { p_invoice_ids: ['hd'] }), CHO);
  expect(await screen.findByText('Đã thu đủ', undefined, CHO)).toBeTruthy(); expect(nutHoan()).toBeNull();
});
it('còn nợ, hoặc không có quyền ghi nhận thanh toán: không hỏi máy chủ, không có nút hoàn', async () => {
  h.hoaDon = hoaDon({ total_amount: 5000, status: 'PARTIAL_PAID' }); ve(); expect(await screen.findByRole('button', { name: /Thu tiền|thanh toán/i }, CHO)).toBeTruthy(); expect(nutHoan()).toBeNull(); cleanup();
  h.quyen = false; h.hoaDon = hoaDon(); ve(); expect(await screen.findByText(/Đã thu vượt 300/, undefined, CHO)).toBeTruthy();
  expect(nutHoan()).toBeNull(); expect(h.hoi).not.toHaveBeenCalled();
});
