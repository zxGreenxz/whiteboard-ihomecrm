// @vitest-environment jsdom
// Nghiệm thu hộp «Sửa» vật tư của việc: hiện số mới nhất, không đè chữ đang gõ, và không đổi giá vốn của phần đã ghi.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MaterialUsageSection from '../MaterialUsageSection';

interface Dong { key: string; material_id: string | null; quantity: string }
interface DaGhi { material_id: string; quantity: number; unit_cost_at_usage: number }
const may = vi.hoisted(() => ({
  daGhi: [] as Array<{ material_id: string; quantity: number; unit_cost_at_usage: number }>,
  hang: [] as Array<{ key: string; material_id: string | null; quantity: string }>,
  doi: (_hang: Array<{ key: string; material_id: string | null; quantity: string }>) => undefined as void,
  luu: vi.fn(),
}));
vi.mock('@/hooks/useMaterialUsages', () => ({
  useMaterialUsageByJob: () => ({
    data: { id: 'px-1', code: 'PX-1', items: may.daGhi.map((d, i) => ({ id: `d-${i}-${d.material_id}-${d.quantity}`, ...d })) },
    isPending: false, isError: false,
  }),
  useUpsertJobMaterialUsage: () => ({ mutateAsync: may.luu, isPending: false }),
}));
vi.mock('@/hooks/useMaterials', () => ({
  useMaterials: () => ({
    data: [['a', 50_000], ['b', 12_000], ['c', 9_000], ['z', 7_000], ['k', 0]].map(([id, gia]) => ({ id, name: `món ${id}`, avg_unit_cost: gia })),
    isPending: false, isError: false,
  }),
}));
vi.mock('@/components/materials/MaterialUsageItemsEditor', () => ({
  default: ({ items, onItemsChange }: { items: Dong[]; onItemsChange: (hang: Dong[]) => void }) => {
    may.hang = items;
    may.doi = onItemsChange;
    return <p data-testid="hang">{items.map(d => `${d.material_id ?? '?'}×${d.quantity}`).join(' ')}</p>;
  },
  newUsageItemRow: () => ({ key: 'moi', material_id: null, quantity: '' }),
}));

const thay = () => screen.getByTestId('hang').textContent;
const daGhi = (...dong: Array<[string, number, number]>): void => {
  may.daGhi = dong.map(([material_id, quantity, unit_cost_at_usage]): DaGhi => ({ material_id, quantity, unit_cost_at_usage }));
};
const go = (...dong: Array<[string, number]>) => act(() => may.doi(dong.map(([material_id, so], i) => ({ key: `g-${i}`, material_id, quantity: String(so) }))));
const luu = async (): Promise<DaGhi[]> => {
  fireEvent.click(screen.getByRole('button', { name: 'Lưu vật tư' }));
  await waitFor(() => expect(may.luu).toHaveBeenCalledOnce());
  return may.luu.mock.calls[0]?.[0].items;
};

beforeEach(() => { may.luu.mockReset(); may.luu.mockResolvedValue(undefined); });
afterEach(cleanup);

describe('số trong ô', () => {
  it('nhập kho vừa cộng thêm vào cùng phiếu xuất: tải lại thì ô hiện số mới', () => {
    daGhi(['a', 1, 80_000]);
    const ket = render(<MaterialUsageSection jobId="cv-1" />);
    expect(thay()).toBe('a×1');
    daGhi(['a', 3, 80_000]);
    ket.rerender(<MaterialUsageSection jobId="cv-1" className="x" />);
    expect(thay()).toBe('a×3');
  });

  it('cùng số dòng mà đổi món: ô hiện món mới', () => {
    daGhi(['a', 1, 80_000]);
    const ket = render(<MaterialUsageSection jobId="cv-1" />);
    daGhi(['b', 1, 10_000]);
    ket.rerender(<MaterialUsageSection jobId="cv-1" className="x" />);
    expect(thay()).toBe('b×1');
  });

  it('đang gõ dở thì tải lại không đè lên', () => {
    daGhi(['a', 1, 80_000]);
    const ket = render(<MaterialUsageSection jobId="cv-1" />);
    go(['a', 5]);
    daGhi(['a', 3, 80_000]);
    ket.rerender(<MaterialUsageSection jobId="cv-1" className="x" />);
    expect(thay()).toBe('a×5');
  });
});

describe('giá vốn gửi khi lưu', () => {
  const gia = (dong: DaGhi[]) => Object.fromEntries(dong.map(d => [d.material_id, d.unit_cost_at_usage]));

  it('món giữ nguyên hoặc giảm số thì giữ giá đã ghi, không lấy giá trung bình của kho', async () => {
    daGhi(['a', 2, 80_000], ['b', 4, 10_000]);
    render(<MaterialUsageSection jobId="cv-1" />);
    go(['a', 2], ['b', 1]);
    expect(gia(await luu())).toEqual({ a: 80_000, b: 10_000 });
  });

  it('tăng số thì chỉ phần thêm lấy giá trung bình; món chưa có giá hoặc mới ghi thì lấy giá trung bình', async () => {
    daGhi(['b', 1, 10_000], ['z', 1, 0], ['k', 1, 5_000]);
    render(<MaterialUsageSection jobId="cv-1" />);
    go(['b', 3], ['z', 1], ['k', 2], ['c', 1]);
    expect(gia(await luu())).toEqual({ b: 11_333.33, z: 7_000, k: 5_000, c: 9_000 });
  });

  it('một món đã ghi thành hai dòng khác giá: lấy giá chung của món đó', async () => {
    daGhi(['a', 1, 80_000], ['a', 3, 60_000]);
    render(<MaterialUsageSection jobId="cv-1" />);
    go(['a', 4]);
    expect(gia(await luu())).toEqual({ a: 65_000 });
  });

  it('chỉ thêm một món mới: món cũ vẫn giữ giá', async () => {
    daGhi(['a', 2, 80_000]);
    render(<MaterialUsageSection jobId="cv-1" />);
    go(['a', 2], ['c', 1]);
    expect(await luu()).toEqual([
      { material_id: 'a', quantity: 2, unit_cost_at_usage: 80_000 }, { material_id: 'c', quantity: 1, unit_cost_at_usage: 9_000 },
    ]);
  });
});
