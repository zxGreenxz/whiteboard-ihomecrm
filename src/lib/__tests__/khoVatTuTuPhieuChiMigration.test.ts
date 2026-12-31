// @vitest-environment node
// Bài soát đối kháng vòng cuối cho migration kho vật tư.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CTY, CTY_KHAC, LOAI_CHI, LOAI_VIEC, MON, PHONG, TOA, MayChu, NGUOI, dongNhap, maMoi,
  moMayChu, migrationSql, type Dong, type KetQua,
} from './mayChuKhoVatTuThat';

let m: MayChu;
beforeAll(async () => {
  m = await moMayChu();
}, 60_000);
afterAll(async () => {
  await m?.db.close();
});

const asDong = <T = Dong>(r: KetQua<T>): T => {
  if (r.loi) throw new Error(`${r.loi.code ?? ''} ${r.loi.message}`);
  return r.kq as T;
};
const list = (x: unknown): Dong[] => (x ?? []) as Dong[];
const usageFor = (jobId: string) => m.dong<Dong>(
  `SELECT u.id, i.material_id, i.quantity, i.unit_cost_at_usage
   FROM public.material_usages u JOIN public.material_usage_items i ON i.usage_id = u.id
   WHERE u.job_id = $1`,
  [jobId],
);
const vietnameseError = /[ạảãàáâậầấẩẫăắằặẳẵóòọõỏôộổỗồốơờớợởỡéèẻẹẽêếềệểễúùụủũưựữửừứíìịỉĩýỳỷỵỹđ]/i;

async function reject(call: () => Promise<KetQua<unknown>>, code?: string | RegExp) {
  const before = await m.dauKho();
  const r = await call();
  expect(r.loi, 'lệnh phải bị từ chối').toBeTruthy();
  if (code) expect(r.loi?.code ?? '').toMatch(code instanceof RegExp ? code : new RegExp(`^${code}$`));
  expect(r.loi?.message ?? '').toMatch(vietnameseError);
  expect(await m.dauKho(), 'ca đỏ không được đổi kho').toBe(before);
  return r.loi?.message ?? '';
}

describe('A6 · soát đối kháng', () => {
  it('điểm 1 · request khác không được nhập lại khi thiếu mã phiếu cũ', () => m.ca(async () => {
    const phieu = await m.phieu();
    asDong(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [dongNhap()])));
    await reject(async () => m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [dongNhap()])), '23505');
    expect(await m.ton(MON.xa)).toBe(1);
    expect(await m.dong('SELECT count(*)::int AS n FROM public.material_purchases')).toEqual([{ n: 1 }]);
  }));

  it('điểm 2 · lỗi giữa chừng lùi cả đầu phiếu, món mới và tồn', () => m.ca(async () => {
    const phieu = await m.phieu({ total_amount: 160_000 });
    const before = await m.dauKho();
    await reject(async () => m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [
      dongNhap({ material_id: null, new_material: { name: 'Món giữa chừng', unit: 'cái', category_id: null }, line_total: 80_000 }),
      dongNhap({ material_id: MON.cuaCtyKhac, line_total: 80_000 }),
    ])), /^(P0002|22023)$/);
    expect(await m.dauKho()).toBe(before);
  }));

  it('điểm 3 · thay tăng, giảm rồi bỏ thì tồn bằng nhập trừ xuất', () => m.ca(async () => {
    const viec = await m.viec();
    const phieu = await m.phieu();
    const first = asDong(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [
      dongNhap({ quantity: 1, use: { target: 'JOB', job_id: viec, quantity: 1 } }),
    ])));
    const call = async (quantity: number, use: Dong | null) => m.nhap(
      NGUOI.chu,
      await m.loiGoiNhap(phieu, [dongNhap({ quantity, use })], { expected_purchase_id: first.purchase_id }),
    );
    asDong(await call(3, { target: 'JOB', job_id: viec, quantity: 3 }));
    expect(await m.ton(MON.xa)).toBe(0);
    asDong(await call(2, { target: 'JOB', job_id: viec, quantity: 1 }));
    expect(await m.ton(MON.xa)).toBe(1);
    asDong(await call(2, null));
    expect([await m.ton(MON.xa), await usageFor(viec)]).toEqual([2, []]);
  }));

  it('điểm 4 · sửa tay phiếu xuất rồi thay và gỡ không âm tồn', () => m.ca(async () => {
    const viec = await m.viec();
    const phieu = await m.phieu();
    const first = asDong(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [
      dongNhap({ quantity: 3, use: { target: 'JOB', job_id: viec, quantity: 3 } }),
    ])));
    await m.dong('UPDATE public.material_usage_items SET quantity = 1');
    asDong(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [
      dongNhap({ quantity: 2, use: { target: 'JOB', job_id: viec, quantity: 2 } }),
    ], { expected_purchase_id: first.purchase_id })));
    await m.dong('DELETE FROM public.material_usage_items');
    asDong(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [
      dongNhap({ quantity: 2, use: { target: 'JOB', job_id: viec, quantity: 1 } }),
    ], { expected_purchase_id: first.purchase_id })));
    asDong(await m.go(NGUOI.chu, phieu, String(first.purchase_id)));
    expect(await m.ton(MON.xa)).toBeGreaterThanOrEqual(0);
    expect(await m.dong('SELECT 1 FROM public.material_purchases')).toEqual([]);
  }));

  it('điểm 5 · hai phiếu cùng món chỉ trừ phần ghi tay một lần', () => m.ca(async () => {
    const viec = await m.viec();
    await m.xuat(viec, [[MON.xa, 2, 0]]);
    for (let i = 0; i < 2; i += 1) {
      asDong(await m.nhap(NGUOI.chu, await m.loiGoiNhap(await m.phieu(), [
        dongNhap({ quantity: 2, use: { target: 'JOB', job_id: viec, quantity: 2 } }),
      ])));
    }
    const rows = await usageFor(viec);
    expect(Number(rows[0].quantity)).toBe(4);
    expect(await m.dong<{ n: string }>('SELECT sum(used_added) AS n FROM public.material_purchase_items')).toEqual([{ n: '2.00' }]);
  }));

  it('điểm 6 · gấp dấu, hoa thường, khoảng trắng và món xoá mềm đều không nhân món', () => m.ca(async () => {
    const phieu = await m.phieu({ total_amount: 120_000 });
    await m.dong('UPDATE public.materials SET deleted_at = now() WHERE id = $1', [MON.daXoa]);
    asDong(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [
      dongNhap({ material_id: null, new_material: { name: '  Vòi  Nước ', unit: 'cái', category_id: null }, line_total: 40_000 }),
      dongNhap({ material_id: null, new_material: { name: 'voi nuoc', unit: 'cái', category_id: null }, line_total: 40_000 }),
      dongNhap({ material_id: null, new_material: { name: 'Món đã xoá', unit: 'cái', category_id: null }, line_total: 40_000 }),
    ])));
    expect(await m.dong<{ name: string }>(
      "SELECT name FROM public.materials WHERE organization_id = $1 AND deleted_at IS NULL "
      + "AND name IN ('Vòi Nước', 'Món đã xoá') ORDER BY name", [CTY],
    ))
      .toEqual([{ name: 'Món đã xoá' }, { name: 'Vòi Nước' }]);
  }));

  it('điểm 7 · mã của công ty khác bị từ chối ở các hàm ghi', () => m.ca(async () => {
    const foreignVoucher = await m.phieu({
      organization_id: CTY_KHAC, building_id: TOA.khac, room_id: null,
      user_id: NGUOI.ngoai, loai: [LOAI_CHI.cuaCtyKhac],
    });
    const foreignJob = await m.viec({ organization_id: CTY_KHAC, building_id: TOA.khac, room_id: PHONG.khac, job_type_id: LOAI_VIEC.cuaCtyKhac });
    await reject(async () => m.nhap(NGUOI.chu, await m.loiGoiNhap(foreignVoucher, [dongNhap()])));
    await reject(() => m.traLoiViec(NGUOI.chu, { job_id: foreignJob, lines: [{ material_id: MON.xa, quantity: 1 }], receive: [] }));
    await reject(() => m.quyet(NGUOI.chu, { voucher_ids: [foreignVoucher], state: 'SKIP' }));
    await reject(() => m.luuAi(NGUOI.chu, foreignVoucher, 'k', { version: 1 }));
    await reject(() => m.luuCaiDat(NGUOI.chu, '2027-01-01', [LOAI_CHI.dienNuoc], [LOAI_VIEC.suaNuoc], CTY_KHAC), '42501');
  }));

  it('điểm 8 · RLS giấu phiếu và không cho ghi nội dung đã biết mã', () => m.ca(async () => {
    const foreignVoucher = await m.phieu({
      organization_id: CTY_KHAC, building_id: TOA.khac, room_id: null,
      user_id: NGUOI.ngoai, loai: [LOAI_CHI.cuaCtyKhac],
    });
    expect(list(asDong(await m.hop(NGUOI.chu, { phieu: [foreignVoucher] })).vouchers)).toEqual([]);
    expect(list(asDong(await m.hop(NGUOI.chu, { phieu: [foreignVoucher] })).jobs)).toEqual([]);
    await reject(() => m.luuAi(NGUOI.chu, foreignVoucher, 'k', { version: 1 }));
    await reject(() => m.quyet(NGUOI.chu, { voucher_ids: [foreignVoucher], state: 'SKIP' }));
  }));

  it('điểm 9 · quyền xem, thêm và sửa không tự có quyền xoá', () => m.ca(async () => {
    const phieu = await m.phieu();
    const initial = asDong(await m.nhap(NGUOI.chiThem, await m.loiGoiNhap(phieu, [dongNhap()])));
    await reject(() => m.go(NGUOI.chiThem, phieu, String(initial.purchase_id)), '42501');
    await reject(async () => m.nhap(
      NGUOI.chiThem,
      await m.loiGoiNhap(phieu, [dongNhap({ quantity: 2 })], { expected_purchase_id: initial.purchase_id }),
    ), '42501');
    await reject(async () => m.nhap(NGUOI.chiXem, await m.loiGoiNhap(await m.phieu(), [dongNhap()])), '42501');
    expect(list(asDong(await m.hop(NGUOI.chiXem, { phieu: [phieu] })).vouchers)).toHaveLength(1);
  }));

  it('điểm 10 · khuôn hỏng luôn trả câu người dùng đọc được', () => m.ca(async () => {
    const phieu = await m.phieu();
    const cases: Array<{ lines: unknown; purchase_date?: string }> = [
      { lines: { a: 1 } },
      { lines: [dongNhap({ use: 'JOB' })] },
      { lines: [dongNhap({ quantity: '2' })] },
      { lines: [dongNhap({ quantity: '1e400' })] },
      { lines: [dongNhap({ quantity: null })] },
      { lines: [dongNhap({ material_id: null, new_material: null })] },
      { lines: [dongNhap()], purchase_date: '2026-02-30' },
    ];
    for (const bad of cases) {
      await reject(async () => m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, bad.lines as Dong[], bad)));
    }
    await reject(() => m.traLoiViec(NGUOI.chu, { job_id: maMoi(), lines: [{ material_id: MON.xa, quantity: '2' }], receive: [] }));
  }));

  it('điểm 11 · trả lời việc hai lần không nhân tồn và việc huỷ bị chặn', () => m.ca(async () => {
    const viec = await m.viec();
    const input = { job_id: viec, lines: [{ material_id: MON.xa, quantity: 1 }], receive: [] };
    const first = asDong(await m.traLoiViec(NGUOI.chu, input));
    const before = await m.dauKho();
    const second = asDong(await m.traLoiViec(NGUOI.chu, input));
    expect(second.usage_id).toBe(first.usage_id);
    expect(await m.dauKho()).toBe(before);
    const cancelled = await m.viec({ status: 'CANCELLED' });
    await reject(() => m.traLoiViec(NGUOI.chu, { job_id: cancelled, lines: [{ material_id: MON.xa, quantity: 1 }], receive: [] }));
  }));

  it('điểm 12 · quyết định lẫn mã nhìn thấy và mã bị giấu không đổi dòng nào', () => m.ca(async () => {
    const visible = await m.phieu();
    const hidden = await m.phieu({
      organization_id: CTY_KHAC, building_id: TOA.khac, room_id: null,
      user_id: NGUOI.ngoai, loai: [LOAI_CHI.cuaCtyKhac],
    });
    await reject(() => m.quyet(NGUOI.chu, { voucher_ids: [visible, hidden], state: 'SKIP' }), 'P0002');
    expect(await m.dong('SELECT 1 FROM public.material_flow_reviews')).toEqual([]);
  }));

  it('điểm 13 · đổi tiền sau nhập hiện cảnh báo rồi nhập lại thì hết', () => m.ca(async () => {
    const phieu = await m.phieu();
    const first = asDong(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [dongNhap()])));
    await m.dong('UPDATE public.income_expenses SET total_amount = 90_000 WHERE id = $1', [phieu]);
    const before = asDong(await m.hop(NGUOI.chu, { phieu: [phieu] }));
    expect(before.vouchers[0].issue).toBe('AMOUNT_CHANGED');
    asDong(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [dongNhap({ line_total: 90_000 })], { expected_purchase_id: first.purchase_id })));
    const after = asDong(await m.hop(NGUOI.chu, { phieu: [phieu] }));
    expect(after.vouchers[0].issue).toBeNull();
  }));

  it('điểm 14 · xoá mềm các bản gốc không chặn kho đọc lại', () => m.ca(async () => {
    const phieu = await m.phieu();
    const viec = await m.viec();
    const received = asDong(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [dongNhap({ use: { target: 'JOB', job_id: viec, quantity: 1 } })])));
    await m.dong('UPDATE public.income_expenses SET deleted_at = now() WHERE id = $1', [phieu]);
    await m.dong("UPDATE public.jobs SET status = 'CANCELLED' WHERE id = $1", [viec]);
    await m.dong('UPDATE public.rooms SET deleted_at = now() WHERE id = $1', [PHONG.g03]);
    await m.dong('UPDATE public.materials SET deleted_at = now() WHERE id = $1', [MON.xa]);
    expect(await m.mot('SELECT count(*)::int AS n FROM public.material_purchases WHERE id = $1', [received.purchase_id])).toEqual({ n: 1 });
    expect(await m.ton(MON.xa)).toBe(0);
  }));

  it('điểm 15 · phiếu nhập thường và hàm ghi vật tư cũ vẫn chạy', () => m.ca(async () => {
    const purchase = maMoi();
    await m.dong('INSERT INTO public.material_purchases (id, user_id, organization_id) VALUES ($1, $2, $3)', [purchase, NGUOI.chu, CTY]);
    const result = await m.nhu(
      NGUOI.chu,
      'SELECT public.replace_material_purchase_v1($1::uuid, $2::date, NULL, NULL, $3::jsonb) AS r',
      [purchase, '2027-01-05', JSON.stringify([{ material_id: MON.xa, quantity: 2, unit_price: 1000 }])],
    );
    expect(result.loi).toBeUndefined();
    const viec = await m.viec();
    const old = await m.nhu(
      NGUOI.chu,
      'SELECT public.save_job_material_usage_v1($1::uuid, $2::date, NULL, $3::jsonb) AS r',
      [viec, '2027-01-06', JSON.stringify([{ material_id: MON.xa, quantity: 1, unit_cost_at_usage: 1000 }])],
    );
    expect(old.loi).toBeUndefined();
    expect(await m.daDung(viec)).toEqual({ [MON.xa]: 1 });
  }));

  it('điểm 16 · chạy lại migration không đổi dữ liệu luồng mới', async () => {
    const may = await moMayChu();
    try {
      const phieu = await may.phieu();
      await may.db.exec('BEGIN');
      try {
        asDong(await may.nhap(NGUOI.chu, await may.loiGoiNhap(phieu, [dongNhap()])));
        await may.db.exec('COMMIT');
      } catch (error) {
        await may.db.exec('ROLLBACK');
        throw error;
      }
      const before = await may.dauKho();
      await may.db.exec(migrationSql);
      expect(await may.dauKho()).toBe(before);
    } finally {
      await may.db.close();
    }
  }, 60_000);
});
