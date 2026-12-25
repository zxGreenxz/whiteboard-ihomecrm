// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AssetLine } from '@/lib/assetHandover';
import type { ContractFormData } from '@/lib/contractValidation';
import { AssetsSection } from './AssetsSection';
import { rejectInvalidAssets, useContractAssets, type ContractAssets } from './useContractAssets';

type Suggested = { lines: AssetLine[]; notes: string[] };
const room = vi.hoisted(() => ({ load: vi.fn(), upload: vi.fn() }));
vi.mock('sonner', () => ({ toast: { info: vi.fn(), error: vi.fn() } }));
vi.mock('@/hooks/useAssetHandovers', () => ({ useSuggestedAssetLines: (roomId: string, enabled: boolean) => useQuery<Suggested>({
  queryKey: ['assets', roomId], enabled: !!roomId && enabled, queryFn: () => room.load(roomId) }) }));
vi.mock('@/components/income-expenses/AttachmentUpload', () => ({ default: (props: { attachments: string[]; onChange: (urls: string[]) => void }) => {
  room.upload(props);
  return <button type="button" onClick={() => props.onChange([...props.attachments, 'https://anh/1.jpg'])}>Thêm ảnh ({props.attachments.length})</button>;
} }));
vi.mock('@/lib/vnDate', async original => ({ ...await original<typeof import('@/lib/vnDate')>(), vnTodayISO: () => '2026-12-25' }));

const line = (name: string, change: Partial<AssetLine> = {}): AssetLine => ({ asset_id: `id-${name}`, name, quantity: 1, unit: 'cái', condition: 'GOOD', note: '', ...change });
let assets: ContractAssets;
let client: QueryClient;

function Harness({ roomId, draft = false, saved, startDate = '2026-12-25', locked = false, pending }: {
  roomId: string; draft?: boolean; saved?: AssetLine[]; startDate?: string; locked?: boolean; pending?: (value: boolean) => void;
}) {
  const form = useForm<ContractFormData>({ values: { start_date: startDate } as ContractFormData });
  assets = useContractAssets({ enabled: true, roomId });
  return <form>
    {draft && <button type="button" onClick={() => assets.reset({ roomId: 'A', lines: saved })}>Mở nháp</button>}
    <button type="button" onClick={() => rejectInvalidAssets({ assets, form }, document.querySelector('form'))}>Lưu thử</button>
    <AssetsSection form={form} assets={assets} authUser={{ id: 'nguoi-dung' } as never} selectedRoomId={roomId} isDraftMode={draft}
      readonlySupportSchedule={(locked ? {} : undefined) as never} onAttachmentPending={pending} />
  </form>;
}
const page = (props: Parameters<typeof Harness>[0]) => <QueryClientProvider client={client}><Harness {...props} /></QueryClientProvider>;
const names = () => screen.queryAllByLabelText('Tài sản').map(input => (input as HTMLInputElement).value);
const later = () => { let resolve!: (value: Suggested) => void; const promise = new Promise<Suggested>(done => { resolve = done; }); return { promise, resolve }; };

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
  vi.clearAllMocks();
  room.load.mockReset().mockImplementation(async (roomId: string) => ({ lines: [line(`Đồ phòng ${roomId}`)], notes: [] }));
});
afterEach(() => { cleanup(); client.clear(); });

it('chọn phòng thì tự điền đồ của phòng, kèm điều cần xem từ lần trả trước', async () => {
  room.load.mockResolvedValue({ lines: [line('Máy lạnh', { condition: 'BROKEN' })], notes: ['Máy lạnh: hư ở lần trả phòng trước'] });
  const { rerender } = render(page({ roomId: '' }));
  expect(screen.getByText('Chọn phòng để lấy danh sách đồ của phòng.')).toBeTruthy();
  expect(assets.lines).toBeNull();
  rerender(page({ roomId: 'A' }));
  expect(screen.getByRole('status').textContent).toContain('Đang tải');
  await waitFor(() => expect(names()).toEqual(['Máy lạnh']));
  expect(screen.getByText('Máy lạnh: hư ở lần trả phòng trước.')).toBeTruthy();
});

it('dữ liệu phòng cũ về muộn không đè phòng mới', async () => {
  const slow = later();
  room.load.mockImplementation((roomId: string) => roomId === 'A' ? slow.promise : Promise.resolve({ lines: [line('Giường B')], notes: [] }));
  const { rerender } = render(page({ roomId: 'A' }));
  act(() => assets.changeRoom('B'));
  rerender(page({ roomId: 'B' }));
  await waitFor(() => expect(names()).toEqual(['Giường B']));
  await act(async () => slow.resolve({ lines: [line('Tủ A')], notes: [] }));
  expect(names()).toEqual(['Giường B']);
  expect(toast.info).not.toHaveBeenCalled();
});

it('đã sửa tay rồi đổi phòng: nạp danh sách phòng mới và báo một câu', async () => {
  const { rerender } = render(page({ roomId: 'A' }));
  await waitFor(() => expect(names()).toEqual(['Đồ phòng A']));
  fireEvent.change(screen.getByLabelText('Tài sản'), { target: { value: 'Tủ gõ tay' } });
  act(() => assets.changeRoom('A'));
  expect(names()).toEqual(['Tủ gõ tay']);
  expect(toast.info).not.toHaveBeenCalled();
  act(() => assets.changeRoom('B'));
  rerender(page({ roomId: 'B' }));
  await waitFor(() => expect(names()).toEqual(['Đồ phòng B']));
  expect(toast.info).toHaveBeenCalledOnce();
  expect(vi.mocked(toast.info).mock.calls[0][0]).toContain('đổi theo phòng mới');
});

it('tải lại nền không đè phần đang gõ', async () => {
  render(page({ roomId: 'A' }));
  await waitFor(() => expect(names()).toEqual(['Đồ phòng A']));
  fireEvent.change(screen.getByLabelText('Tài sản'), { target: { value: 'Đang gõ' } });
  await act(async () => { client.setQueryData(['assets', 'A'], { lines: [line('Bản mới')], notes: [] }); });
  expect(names()).toEqual(['Đang gõ']);
});

it('tải lỗi: báo tại mục kèm nút tải lại, không chặn lưu', async () => {
  room.load.mockRejectedValueOnce(new Error('mất mạng'));
  render(page({ roomId: 'A' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Chưa tải được tài sản của phòng'));
  expect(assets.lines).toBeNull();
  expect(assets.check()).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Tải lại' }));
  await waitFor(() => expect(names()).toEqual(['Đồ phòng A']));
  expect(screen.queryByRole('alert')).toBeNull();
});

it('nháp cũ không tự điền, bấm «Lấy đồ của phòng» mới lấy', async () => {
  render(page({ roomId: 'A', draft: true }));
  fireEvent.click(screen.getByRole('button', { name: 'Mở nháp' }));
  expect(screen.getByText(/Bản nháp này chưa có danh sách tài sản/)).toBeTruthy();
  expect(assets.lines).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Lấy đồ của phòng' }));
  await waitFor(() => expect(names()).toEqual(['Đồ phòng A']));
});

it('nháp có danh sách: dùng danh sách đã lưu, đổi phòng rồi quay lại vẫn còn', async () => {
  const { rerender } = render(page({ roomId: 'A', draft: true, saved: [line('Bàn đã lưu')] }));
  fireEvent.click(screen.getByRole('button', { name: 'Mở nháp' }));
  expect(names()).toEqual(['Bàn đã lưu']);
  act(() => assets.changeRoom('B'));
  rerender(page({ roomId: 'B', draft: true }));
  await waitFor(() => expect(names()).toEqual(['Đồ phòng B']));
  expect(toast.info).toHaveBeenCalledOnce();
  act(() => assets.changeRoom('A'));
  rerender(page({ roomId: 'A', draft: true }));
  expect(names()).toEqual(['Bàn đã lưu']);
});

it('nháp chỉ xem: khoá cả danh sách và không mời lấy đồ của phòng', async () => {
  render(page({ roomId: 'A', draft: true, saved: [line('Bàn đã lưu')], locked: true }));
  fireEvent.click(screen.getByRole('button', { name: 'Mở nháp' }));
  expect((screen.getByLabelText('Tài sản') as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: /Thêm món/ }) as HTMLButtonElement).disabled).toBe(true);
  cleanup();
  render(page({ roomId: 'A', draft: true, locked: true }));
  fireEvent.click(screen.getByRole('button', { name: 'Mở nháp' }));
  expect(screen.queryByRole('button', { name: 'Lấy đồ của phòng' })).toBeNull();
});

it('phòng chưa có đồ: nói rõ thêm món vào kho hoặc để trống', async () => {
  room.load.mockResolvedValue({ lines: [], notes: [] });
  render(page({ roomId: 'A' }));
  await waitFor(() => expect(screen.getByText(/Phòng này chưa có tài sản nào/)).toBeTruthy());
  expect(assets.lines).toEqual([]);
  expect(assets.check()).toBeNull();
});

it('bỏ dòng trống, báo dòng sai tại mục và đưa mắt tới đó; sửa thì lỗi mất', async () => {
  render(page({ roomId: 'A' }));
  await waitFor(() => expect(names()).toEqual(['Đồ phòng A']));
  fireEvent.click(screen.getByRole('button', { name: /Thêm món/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Lưu thử' }));
  expect(names()).toEqual(['Đồ phòng A']);
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.change(screen.getByLabelText('Tài sản'), { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: 'Lưu thử' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Tài sản dòng 1: chưa có tên.'));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Tài sản')));
  fireEvent.change(screen.getByLabelText('Tài sản'), { target: { value: 'Tủ lạnh' } });
  expect(screen.queryByRole('alert')).toBeNull();
});

it('câu dưới tiêu đề theo ngày bắt đầu', async () => {
  const { rerender } = render(page({ roomId: '' }));
  expect(screen.getByText('Ký xong là lập biên bản nhận phòng với danh sách này. Kho của phòng đổi theo nếu bạn có quyền sửa tài sản.')).toBeTruthy();
  rerender(page({ roomId: '', startDate: '2026-12-26' }));
  await waitFor(() => expect(screen.getByText(/chỉ ghi danh sách theo hợp đồng/)).toBeTruthy());
});

it('ảnh hiện trạng: nhắc khi danh sách trống, bỏ khi đổi phòng, bản nháp không nhận ảnh', async () => {
  room.load.mockResolvedValue({ lines: [], notes: [] });
  const pending = vi.fn();
  const { rerender } = render(page({ roomId: 'A', pending }));
  fireEvent.click(await screen.findByRole('button', { name: 'Thêm ảnh (0)' }));
  expect(assets.photos).toEqual(['https://anh/1.jpg']);
  expect(room.upload).toHaveBeenLastCalledWith(expect.objectContaining({ maxFiles: 30, userId: 'nguoi-dung', onPendingChange: pending }));
  expect(screen.getByText(/ảnh sẽ không được lưu/)).toBeTruthy();
  act(() => assets.changeRoom('B'));
  rerender(page({ roomId: 'B', pending }));
  expect(assets.photos).toEqual([]);
  expect(toast.info).toHaveBeenCalledOnce();
  rerender(page({ roomId: 'B', draft: true }));
  await waitFor(() => expect(screen.getByText(/Bản nháp không giữ ảnh hiện trạng/)).toBeTruthy());
  expect(screen.queryByRole('button', { name: /Thêm ảnh/ })).toBeNull();
});
