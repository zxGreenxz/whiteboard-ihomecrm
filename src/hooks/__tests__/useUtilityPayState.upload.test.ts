// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { useUtilityPayState, type MeterRow } from '../useUtilityPayState';

const io = vi.hoisted(() => ({ upload: vi.fn(), pay: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('sonner', () => ({ toast: { info: vi.fn(), error: vi.fn(), success: vi.fn() } }));
vi.mock('@/lib/receiptUpload', () => ({ uploadReceiptToStorage: io.upload, validateReceiptFile: () => null }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org' }) }));
vi.mock('@/hooks/thu-chi/useSoMinhGiu', () => ({ useSoMinhGiu: () => ({ so: [], truyVan: [] }) }));
vi.mock('@/hooks/thu-chi/useThuChiNut', () => ({ useThuChiNut: () => ({}) }));
vi.mock('@/hooks/useUtilityBills', () => ({
  useUtilityAccounts: () => ({ byBuilding: {} }),
  useUtilityPayments: () => ({ rows: [], paidThisKy: () => null, pendingThisKy: () => null }),
  usePayUtilityBill: () => ({ mutateAsync: io.pay }),
  useAddUtilityMeter: () => ({}), useDeleteUtilityMeter: () => ({}), useSaveUtilityMeter: () => ({}),
}));

const meter = (key: string): MeterRow => ({
  key, accountId: key, buildingId: 'b', buildingName: 'Toà thử', type: 'water', persistedCode: '',
  persistedHolder: '', isSynthetic: false, canDelete: false,
});
const url = 'https://kho.test/receipt.jpg';
function paste() {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { files: [new File(['test'], 'bill.jpg', { type: 'image/jpeg' })] } });
  document.dispatchEvent(event);
}
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it('chặn bấm đóng tiền khi ảnh đang tải ở cả hai bề mặt, gửi đúng ảnh khi tải xong', async () => {
  const row = meter('meter-a');
  const { result } = renderHook(() => ({
    desktop: useUtilityPayState('2026-10', []), mobile: useUtilityPayState('2026-10', []),
  }));
  act(() => {
    result.current.desktop.setAmount(row.key, 100);
    result.current.mobile.setAmount(row.key, 100);
    result.current.mobile.setActiveKey(row.key);
  });
  let finish!: (url: string) => void;
  const pending = new Promise<string>(resolve => { finish = resolve; });
  io.upload.mockReturnValue(pending);
  io.pay.mockResolvedValue({ id: 'voucher', approval_status: 'APPROVED', posting_status: 'POSTED' });
  await act(async () => {
    paste();
    await result.current.mobile.submitPay(row, 'Toà thử');
    await result.current.desktop.submitPay(row, 'Toà thử');
  });
  expect(io.pay).not.toHaveBeenCalled();
  expect(result.current.mobile.uploading(row.key)).toBe(true);
  expect(result.current.desktop.uploading(row.key)).toBe(true);
  expect(result.current.desktop.uploading('another')).toBe(false);
  const progress = result.current.mobile.progressOf(row.key);
  expect(progress).toBe(result.current.desktop.progressOf(row.key));
  expect(progress?.read()).toContain('0%');
  io.upload.mock.calls[0][2]({ phase: 'sending', loaded: 123, total: 300, attempt: 1 });
  expect(progress?.read()).toContain('41%');
  io.upload.mock.calls[0][2]({ phase: 'waiting', loaded: 300, total: 300, attempt: 1 });
  expect(progress?.read()).toContain('99%');
  await act(async () => { finish(url); await pending; });
  expect(progress?.read()).toContain('100%');
  expect(result.current.mobile.progressOf(row.key)).toBeUndefined();
  expect(result.current.mobile.attach[row.key]).toBe(url);
  expect(result.current.desktop.attach[row.key]).toBeUndefined();
  await act(async () => { await result.current.mobile.submitPay(row, 'Toà thử'); });
  expect(io.pay).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ attachments: [url], amount: 100, utilityAccountId: row.key }));
  expect(result.current.mobile.attach[row.key]).toBeUndefined();
});

it('không gắn nhầm ảnh sang kỳ khác và cho tải lại sau lỗi', async () => {
  const row = meter('meter-b');
  const { result, rerender } = renderHook((month: string) => useUtilityPayState(month, []), { initialProps: '2026-10' });
  io.upload.mockRejectedValueOnce(new Error('offline'));
  await act(async () => { result.current.setActiveKey(row.key); paste(); });
  expect(result.current.uploading(row.key)).toBe(false);
  expect(result.current.attach[row.key]).toBeUndefined();
  let finish!: (url: string) => void;
  const pending = new Promise<string>(resolve => { finish = resolve; });
  io.upload.mockReturnValue(pending);
  act(() => { result.current.setAmount(row.key, 100); paste(); });
  rerender('2026-11');
  await act(async () => { finish(url); await pending; });
  expect(result.current.attach[row.key]).toBeUndefined();
  expect(result.current.amountOf(row.key)).toBe(0);
  rerender('2026-10');
  expect(result.current.amountOf(row.key)).toBe(100);
  expect(result.current.attach[row.key]).toBe(url);
  expect(io.pay).not.toHaveBeenCalled();
});

it('rời màn hình khi ảnh đang tải thì không báo đã đính kèm', async () => {
  const { result, unmount } = renderHook(() => useUtilityPayState('2026-10', []));
  let finish!: (url: string) => void;
  const pending = new Promise<string>(resolve => { finish = resolve; });
  io.upload.mockReturnValueOnce(pending);
  act(() => { result.current.setActiveKey('meter-c'); paste(); });
  unmount();
  await act(async () => { finish(url); await pending; });
  expect(toast.success).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('chưa gắn vào phiếu'));
  expect(io.pay).not.toHaveBeenCalled();
});
