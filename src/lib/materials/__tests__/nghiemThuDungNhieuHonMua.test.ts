// Nghiệm thu «Vật tư đã dùng»: tăng số của món đến từ phiếu chi thì phiếu nhập và việc phải nhận đúng số đang thấy.
import { describe, expect, it } from 'vitest';
import { suggestJobMaterials, toJobAnswerInput } from '@/lib/materials/jobSuggest';
import type { FlowVoucher, JobAnswerInput } from '@/types/materialFlow';
import { duLieu, phieu, viec } from './mauKhoVatTu';

const mo = (thay: Partial<FlowVoucher>) => {
  const p = phieu(thay);
  const job = viec({ title: 'sửa cửa toilet kêu', voucher_ids: [p.id] });
  const s = suggestJobMaterials(job, [p], duLieu());
  const dong = s.items.filter(item => item.source === 'voucher');
  /** Mỗi phần tử là số lượng của dòng thứ i; `[món, số]` là đã «Đổi món». */
  const gui = (...so: Array<number | [string, number]>) => toJobAnswerInput({
    job, vouchers: [p], suggestions: s, requestIdFor: () => 'yc',
    picked: so.map((x, i) => ({
      key: dong[i]?.key ?? '', material_id: typeof x === 'number' ? dong[i]?.material_id ?? null : x[0], quantity: typeof x === 'number' ? x : x[1],
    })),
  });
  return { s, dong, gui };
};
/** Phiếu nhập: [số mua, số dùng ngay, tiền] của từng món; việc: [món, số]. */
const xem = (input: JobAnswerInput) => ({
  nhap: input.receive[0]?.lines.map(line => [line.quantity, line.use?.quantity ?? null, line.line_total]),
  viec: input.lines.map(line => [line.material_id, line.quantity]),
});

describe('phiếu không ghi số lượng, máy đang để là 1', () => {
  it('món mới: gõ 3 là mua 3, dùng 3, tiền phiếu giữ nguyên', () => {
    expect(xem(mo({ name: 'mua đệm cao su gắn cửa' }).gui(3))).toEqual({ nhap: [[3, 3, 80_000]], viec: [] });
  });

  it('món có sẵn mà chưa biết giá: gõ 3 là mua 3', () => {
    expect(xem(mo({ name: 'mua túi thơm', total_amount: 90_000 }).gui(3))).toEqual({ nhap: [[3, 3, 90_000]], viec: [['tui-thom', 3]] });
  });

  it('tiền gấp ba giá lần trước: gõ 3 là mua 3', () => {
    expect(xem(mo({ total_amount: 240_000 }).gui(3))).toEqual({ nhap: [[3, 3, 240_000]], viec: [['xa-chen', 3]] });
  });

  it.each([[48_600, 1], [80_000, 1], [129_600, 1], [48_599, 3], [129_601, 3]])('tiền %i, giá lần trước 81.000: gõ 3 thì phiếu nhập ghi mua %i', (total_amount, mua) => {
    expect(xem(mo({ total_amount }).gui(3))).toEqual({ nhap: [[mua, mua, total_amount]], viec: [['xa-chen', 3]] });
  });

  it('gõ ít hơn 1: vẫn mua 1, phần còn lại cất kho', () => {
    expect(xem(mo({ total_amount: 240_000 }).gui(0.5))).toEqual({ nhap: [[1, 0.5, 240_000]], viec: [['xa-chen', 0.5]] });
  });

  it('đổi sang món khác thì giá của món cũ không còn chứng minh được số mua', () => {
    expect(xem(mo({}).gui(['bong-den', 2]))).toEqual({ nhap: [[2, 2, 80_000]], viec: [['bong-den', 2]] });
  });

  it('phiếu nhiều món: xét từng món theo phần tiền của món đó', () => {
    const haiMon = { name: 'mua T Cầu + băng keo lụa' };
    expect(xem(mo({ ...haiMon, total_amount: 80_000 }).gui(3, 1))).toEqual({ nhap: [[1, 1, 60_000], [1, 1, 20_000]], viec: [['t-cau', 3], ['bang-keo', 1]] });
    expect(xem(mo({ ...haiMon, total_amount: 240_000 }).gui(3, 3))).toEqual({ nhap: [[3, 3, 180_000], [3, 3, 60_000]], viec: [['t-cau', 3], ['bang-keo', 3]] });
  });
});

describe('phiếu ghi rõ số lượng', () => {
  it('dùng nhiều hơn số mua: phiếu nhập giữ số mua, phần dư lấy từ kho', () => {
    expect(xem(mo({ name: 'mua 2 bóng đèn', total_amount: 56_000 }).gui(3))).toEqual({ nhap: [[2, 2, 56_000]], viec: [['bong-den', 3]] });
    expect(xem(mo({ name: 'mua 2 bóng đèn', total_amount: 56_000 }).gui(['ban-nguyet', 3]))).toEqual({ nhap: [[2, 2, 56_000]], viec: [['ban-nguyet', 3]] });
  });

  it('dùng ít hơn số mua: phần còn lại cất kho', () => {
    expect(xem(mo({ name: 'mua 3 bóng đèn', total_amount: 84_000 }).gui(2))).toEqual({ nhap: [[3, 2, 84_000]], viec: [['bong-den', 2]] });
  });

  it('món mới thì kho chưa có để lấy thêm: không gửi, nói rõ', () => {
    const { gui } = mo({ name: 'mua 2 đệm cao su gắn cửa' });
    expect(xem(gui(2))).toEqual({ nhap: [[2, 2, 80_000]], viec: [] });
    expect(() => gui(3)).toThrow('Phiếu chỉ mua 2. Món mới nên kho chưa có để lấy thêm.');
    expect(xem(gui(['bang-keo', 3]))).toEqual({ nhap: [[2, 2, 80_000]], viec: [['bang-keo', 3]] });
  });
});

describe('số mua đi kèm từng gợi ý', () => {
  it('nói số mua và có chắc hay không; món lấy từ kho thì không có', () => {
    expect(mo({}).dong[0]?.bought).toMatchObject({ quantity: 1, sure: true });
    expect(mo({ total_amount: 240_000 }).dong[0]?.bought).toMatchObject({ quantity: 1, sure: false });
    expect(mo({ name: 'mua 2 đệm cao su gắn cửa' }).dong[0]?.bought).toMatchObject({ quantity: 2, sure: true });
    const tuKho = suggestJobMaterials(viec({ title: 'thay bóng đèn' }), [], duLieu()).items;
    expect(tuKho.length).toBeGreaterThan(0);
    for (const item of tuKho) expect(item.bought ?? null).toBeNull();
  });
});
