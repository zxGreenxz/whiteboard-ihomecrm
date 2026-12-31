// @vitest-environment jsdom
// Nghiệm thu hộp «Sửa» vật tư của việc qua các lượt tải lại: chạy React Query thật để thấy đúng thứ tự «bản cũ → bản mới».
import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import MaterialUsageSection from '../MaterialUsageSection';

interface Hang { key: string; material_id: string | null; quantity: string }
interface Mon { material_id: string; quantity: number; unit_cost_at_usage: number }
const may = vi.hoisted(() => ({
  kho: [] as Array<{ material_id: string; quantity: number; unit_cost_at_usage: number }>,
  gui: [] as Array<Array<{ material_id: string; quantity: number; unit_cost_at_usage: number }>>,
  loi: [] as string[], loiDoc: 0, cho: 0,
  doi: (_: unknown) => undefined as void,
}));
vi.mock('@/hooks/useMaterialUsages', () => ({
  useMaterialUsageByJob: (id: string) => useQuery({
    queryKey: ['material-usages', 'by-job', id],
    queryFn: async () => {
      const ban = structuredClone(may.kho);
      await new Promise(het => { setTimeout(het, may.cho); });
      if (may.loiDoc > 0) { may.loiDoc -= 1; throw new Error('Mất mạng'); }
      return ban.length ? { id: 'px-1', code: 'PX-1', items: ban.map((m, i) => ({ id: `d-${i}`, ...m })) } : null;
    },
  }),
  useUpsertJobMaterialUsage: () => {
    const qc = useQueryClient();
    return useMutation({
      mutationFn: async (vao: { items: Mon[] }) => {
        may.gui.push(vao.items);
        const loi = may.loi.shift();
        if (loi) throw new Error(loi);
        may.kho = vao.items;
      },
      onSettled: () => { void qc.invalidateQueries({ queryKey: ['material-usages'] }); },
    });
  },
}));
vi.mock('@/hooks/useMaterials', () => ({
  useMaterials: () => ({ data: ['a', 'b'].map(id => ({ id, name: `món ${id}`, avg_unit_cost: 5 })), isPending: false, isError: false }),
}));
vi.mock('@/components/materials/MaterialUsageItemsEditor', () => ({
  default: ({ items, onItemsChange }: { items: Hang[]; onItemsChange: (hang: Hang[]) => void }) => {
    may.doi = onItemsChange as (_: unknown) => void;
    return <p data-testid="hang">{items.map(d => `${d.material_id ?? '?'}×${d.quantity}`).join(' ')}</p>;
  },
  newUsageItemRow: () => ({ key: 'moi', material_id: null, quantity: '' }),
}));
const thay = () => screen.getByTestId('hang').textContent;
const mon = (material_id: string, quantity: number): Mon => ({ material_id, quantity, unit_cost_at_usage: 5 });
const go = (...dong: Array<[string, number]>) => act(() => may.doi(dong.map(([material_id, so], i) => ({ key: `g-${i}`, material_id, quantity: String(so) }))));
const nghi = (ms = 40) => act(async () => { await new Promise(het => { setTimeout(het, ms); }); });
const moHop = (qc: QueryClient) => render(<QueryClientProvider client={qc}><MaterialUsageSection jobId="cv-1" /></QueryClientProvider>);
const qcMoi = () => new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
const luu = () => fireEvent.click(screen.getByRole('button', { name: 'Lưu vật tư' }));
beforeEach(() => { may.kho = []; may.gui = []; may.loi = []; may.loiDoc = 0; may.cho = 0; });
afterEach(cleanup);

it('đóng rồi mở lại sau khi nhập kho cộng thêm: hiện số cũ trong chốc lát rồi ra số mới', async () => {
  const qc = qcMoi();
  may.kho = [mon('a', 1)];
  const dau = moHop(qc);
  await waitFor(() => expect(thay()).toBe('a×1'));
  dau.unmount();
  may.kho = [mon('a', 3)];
  moHop(qc);
  await waitFor(() => expect(thay()).toBe('a×3'));
});

it('sửa rồi lưu: không nháy về số cũ, cuối cùng đúng số máy chủ', async () => {
  may.kho = [mon('a', 1)];
  moHop(qcMoi());
  await waitFor(() => expect(thay()).toBe('a×1'));
  go(['a', 4]);
  may.cho = 30;
  luu();
  await waitFor(() => expect(may.gui).toHaveLength(1));
  await nghi(5);
  expect(thay()).toBe('a×4');
  await nghi(80);
  expect(thay()).toBe('a×4');
});

it('lưu xoá hết món: ô về trống, không hiện lại món cũ', async () => {
  may.kho = [mon('a', 1)];
  moHop(qcMoi());
  await waitFor(() => expect(thay()).toBe('a×1'));
  act(() => may.doi([{ key: 'x', material_id: null, quantity: '' }]));
  luu();
  await waitFor(() => expect(may.gui).toEqual([[]]));
  await nghi(80);
  expect(thay()).toBe('?×');
});

it('lưu hỏng: chữ đang gõ còn nguyên qua lượt tải lại, bấm lại gửi đúng', async () => {
  may.kho = [mon('a', 1)];
  moHop(qcMoi());
  await waitFor(() => expect(thay()).toBe('a×1'));
  go(['a', 4]);
  may.loi = ['Mất mạng'];
  luu();
  await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
  await nghi(80);
  expect(thay()).toBe('a×4');
  luu();
  await waitFor(() => expect(may.gui).toHaveLength(2));
  await nghi(80);
  expect([thay(), may.kho[0]?.quantity]).toEqual(['a×4', 4]);
});

it('mở lại bằng bản cũ còn nhớ trong máy: khoá ô tới khi có bản mới, để không ghi đè 3 về 1', async () => {
  const khoa = () => screen.getByRole<HTMLFieldSetElement>('group').disabled;
  const qc = qcMoi();
  may.kho = [mon('a', 1)];
  const dau = moHop(qc);
  await waitFor(() => expect([thay(), khoa()]).toEqual(['a×1', false]));
  dau.unmount();
  may.kho = [mon('a', 3)];
  may.cho = 60;
  moHop(qc);
  expect([thay(), khoa()]).toEqual(['a×1', true]);
  await waitFor(() => expect([thay(), khoa()]).toEqual(['a×3', false]));
  // Đang mở mà máy tải lại ngầm thì không khoá, để người đang gõ không bị ngắt.
  void qc.invalidateQueries({ queryKey: ['material-usages'] });
  await nghi(20);
  expect([qc.isFetching(), khoa()]).toEqual([1, false]);
  await nghi(80);
});

it('mở lại khi bản trong máy còn mới, đang gõ thì có lượt làm mới ngầm: không khoá ô, chữ còn nguyên', async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
  may.kho = [mon('a', 1)];
  const dau = moHop(qc);
  await waitFor(() => expect(thay()).toBe('a×1'));
  dau.unmount();
  moHop(qc);
  go(['a', 4]);
  may.cho = 60;
  void qc.invalidateQueries({ queryKey: ['material-usages'] });
  await nghi(20);
  expect([qc.isFetching(), thay(), screen.getByRole<HTMLFieldSetElement>('group').disabled]).toEqual([1, 'a×4', false]);
  await nghi(80);
  expect(thay()).toBe('a×4');
});
