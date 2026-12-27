// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AssetHandoverRecord, AssetLine } from '@/lib/assetHandover';
import { RecordAssetHandoverDialog } from '../RecordAssetHandoverDialog';

const h = vi.hoisted(() => ({ handovers: {} as Record<string, unknown>, stock: {} as Record<string, unknown>, record: vi.fn(), saving: false, upload: vi.fn() }));
vi.mock('@/hooks/useAssetHandovers', () => ({
  useContractAssetHandovers: () => h.handovers,
  useSuggestedAssetLines: () => h.stock,
  useRecordAssetHandover: () => ({ mutateAsync: h.record, isPending: h.saving, isError: false, reset: vi.fn() }),
}));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ data: { id: 'tester' } }) }));
vi.mock('@/lib/storage', () => ({ uploadFile: h.upload, deleteFile: vi.fn() }));
vi.mock('@/components/PhotoRecovery', () => ({ RecoveredPicker: () => null }));
vi.mock('@/components/ui/storage-image', () => ({ StorageImage: () => null }));

const line = (name: string): AssetLine => ({ asset_id: name, name, quantity: 1, unit: 'cái', condition: 'GOOD', note: '' });
const query = (data: unknown, over: Record<string, unknown> = {}) => ({ data, isFetching: false, isError: false, refetch: vi.fn(), ...over });
const stock = (names: string[], over?: Record<string, unknown>) => query({ lines: names.map(line), notes: [] }, over);
const dialog = () => <RecordAssetHandoverDialog open onOpenChange={vi.fn()} contractId="hd" roomId="p1" type="CHECK_IN" />;
const save = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu biên bản' });

beforeEach(() => {
  h.record.mockReset().mockResolvedValue({});
  h.handovers = query([] as AssetHandoverRecord[]);
  h.saving = false;
  h.upload.mockReset().mockResolvedValue('/photo.png');
});
afterEach(cleanup);

it('không nhận thêm ảnh dán khi biên bản đang lưu', () => {
  h.stock = stock(['Giường']);
  const view = render(dialog());
  fireEvent.mouseEnter(screen.getByRole('button', { name: 'Thêm chứng từ' }));
  h.saving = true;
  view.rerender(dialog());
  const image = new File(['x'], 'bed.png', { type: 'image/png' });
  expect(fireEvent.paste(document.body, { clipboardData: { files: [image] } })).toBe(true);
  expect(screen.queryByRole('button', { name: 'Thêm chứng từ' })).toBeNull();
  expect(h.upload).not.toHaveBeenCalled();
});

it('ảnh lỗi không báo đang tải, chỉ lưu biên bản với ảnh đã thử lại thành công', async () => {
  h.stock = stock(['Giường']);
  h.upload.mockRejectedValueOnce(new Error('offline'));
  render(dialog());
  const image = new File(['x'], 'bed.png', { type: 'image/png' });
  fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [image] } });
  const retry = await screen.findByRole('button', { name: 'Thử lại bed.png' });
  expect(screen.queryByText('Đang tải ảnh...')).toBeNull();
  expect(save().disabled).toBe(true);
  fireEvent.click(retry);
  await waitFor(() => expect(save().disabled).toBe(false));
  fireEvent.click(save());
  expect(h.record).toHaveBeenCalledTimes(1);
  expect(h.record).toHaveBeenCalledWith(expect.objectContaining({ photos: ['/photo.png'] }));
});

it('mở lại hộp: đợi lượt tải mới, không điền từ bản cũ còn trong bộ nhớ đệm', async () => {
  h.stock = stock(['Giường'], { isFetching: true });
  const view = render(dialog());
  expect(screen.getByText('Đang tải tài sản của phòng...')).toBeTruthy();
  expect(save().disabled).toBe(true);
  h.stock = stock(['Giường', 'Tủ lạnh']);
  view.rerender(dialog());
  expect(screen.getByDisplayValue('Tủ lạnh')).toBeTruthy();
  fireEvent.click(save());
  await waitFor(() => expect(h.record).toHaveBeenCalledOnce());
  expect(h.record.mock.calls[0][0].lines.map((l: AssetLine) => l.name)).toEqual(['Giường', 'Tủ lạnh']);
});

it('lượt tải mới hỏng thì không dùng bản cũ; tải lại xong mới điền', () => {
  h.stock = stock(['Giường'], { isError: true });
  const view = render(dialog());
  expect(screen.getByRole('alert').textContent).toContain('Chưa tải được tài sản của phòng.');
  h.stock = stock(['Tủ lạnh']);
  view.rerender(dialog());
  expect(screen.getByDisplayValue('Tủ lạnh')).toBeTruthy();
  expect(screen.queryByDisplayValue('Giường')).toBeNull();
});

it('mất mạng thì chờ có mạng, không điền từ bản cũ', () => {
  h.stock = stock(['Giường'], { isPaused: true });
  render(dialog());
  expect(screen.queryByDisplayValue('Giường')).toBeNull();
  expect(save().disabled).toBe(true);
});

it('đang gõ mà nền tải lại thì giữ phần đang gõ', () => {
  h.stock = stock(['Giường']);
  const view = render(dialog());
  fireEvent.change(screen.getByDisplayValue('Giường'), { target: { value: 'Giường tầng' } });
  h.stock = stock(['Nệm'], { isFetching: true });
  view.rerender(dialog());
  h.stock = stock(['Nệm']);
  view.rerender(dialog());
  expect(screen.getByDisplayValue('Giường tầng')).toBeTruthy();
  expect(screen.queryByDisplayValue('Nệm')).toBeNull();
});

it('đã điền rồi mà lượt tải lại nền hỏng thì form vẫn còn và vẫn lưu được', async () => {
  h.stock = stock(['Giường']);
  const view = render(dialog());
  h.stock = stock(['Giường'], { isError: true });
  view.rerender(dialog());
  expect(screen.getByDisplayValue('Giường')).toBeTruthy();
  expect(screen.queryByText('Chưa tải được tài sản của phòng.')).toBeNull();
  fireEvent.click(save());
  await waitFor(() => expect(h.record).toHaveBeenCalledOnce());
});
