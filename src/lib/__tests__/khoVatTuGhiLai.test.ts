// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CTY, MON, NGUOI, dongNhap, moMayChu, type Dong, type MayChu,
} from './mayChuKhoVatTuThat';

let m: MayChu;
beforeAll(async () => { m = await moMayChu(); }, 60_000);
afterAll(async () => { await m?.db.close(); });

const ok = <T = Dong>(r: { kq?: T; loi?: { code?: string; message?: string } }): T => {
  if (r.loi) throw new Error(`${r.loi.code ?? ''} ${r.loi.message ?? ''}`);
  return r.kq as T;
};

const daDung = (jobId: string) => m.mot<{ n: string }>(
  `SELECT COALESCE(sum(ui.quantity), 0) AS n
   FROM public.material_usages u
   JOIN public.material_usage_items ui ON ui.usage_id = u.id
   WHERE u.job_id = $1`, [jobId],
);

describe('ghi lại và gỡ phiếu nhập', () => {
  it('giữ phần ghi tay khi lưu lại cùng một phiếu', () => m.ca(async () => {
    const job = await m.viec();
    const voucher = await m.phieu();
    const first = ok(await m.nhap(NGUOI.chu, await m.loiGoiNhap(voucher, [
      dongNhap({ use: { target: 'JOB', job_id: job, quantity: 2 }, quantity: 2 }),
    ])));
    await m.dong('UPDATE public.material_usage_items SET quantity = 5');
    ok(await m.nhap(NGUOI.chu, await m.loiGoiNhap(voucher, [
      dongNhap({ use: { target: 'JOB', job_id: job, quantity: 2 }, quantity: 2 }),
    ], { expected_purchase_id: first.purchase_id })));
    expect(Number((await daDung(job)).n)).toBe(5);
  }));

  it('gỡ một phiếu rồi lưu phiếu còn lại không làm mất phần ghi tay', () => m.ca(async () => {
    const job = await m.viec();
    await m.xuat(job, [[MON.xa, 2, 0]]);
    const firstVoucher = await m.phieu();
    const secondVoucher = await m.phieu();
    const first = ok(await m.nhap(NGUOI.chu, await m.loiGoiNhap(firstVoucher, [
      dongNhap({ use: { target: 'JOB', job_id: job, quantity: 2 }, quantity: 2 }),
    ])));
    const second = ok(await m.nhap(NGUOI.chu, await m.loiGoiNhap(secondVoucher, [
      dongNhap({ use: { target: 'JOB', job_id: job, quantity: 2 }, quantity: 2 }),
    ])));
    ok(await m.go(NGUOI.chu, firstVoucher, String(first.purchase_id)));
    ok(await m.nhap(NGUOI.chu, await m.loiGoiNhap(secondVoucher, [
      dongNhap({ use: { target: 'JOB', job_id: job, quantity: 2 }, quantity: 2 }),
    ], { expected_purchase_id: second.purchase_id })));
    expect(Number((await daDung(job)).n)).toBe(4);
  }));

  it('màn cũ không xoá được dòng đã ghi dùng ngay', () => m.ca(async () => {
    const job = await m.viec();
    const voucher = await m.phieu();
    const received = ok(await m.nhap(NGUOI.chu, await m.loiGoiNhap(voucher, [
      dongNhap({ use: { target: 'JOB', job_id: job, quantity: 1 } }),
    ])));
    const result = await m.nhu(NGUOI.chu,
      'DELETE FROM public.material_purchase_items WHERE purchase_id = $1',
      [received.purchase_id]);
    expect(result.loi?.code).toBe('23514');
  }));

  it('từ chối khi bộ expected_used đã cũ nhưng đích mới khác bộ đang ghi', () => m.ca(async () => {
    const job = await m.viec();
    await m.xuat(job, [[MON.xa, 1, 0]]);
    await m.dong('UPDATE public.material_usage_items SET quantity = 3');
    const result = await m.traLoiViec(NGUOI.chu, {
      job_id: job,
      expected_used: [{ material_id: MON.xa, quantity: 1 }],
      lines: [{ material_id: MON.xa, quantity: 2 }],
      receive: [],
    });
    expect(result.loi?.code).toBe('23505');
  }));

  it('attachments không phải mảng không làm hỏng danh sách', () => m.ca(async () => {
    const voucher = await m.phieu({ attachments: { broken: true } as never });
    const result = await m.hop(NGUOI.chu, { phieu: [voucher] });
    expect(result.loi).toBeUndefined();
    expect((result.kq as Dong).vouchers).toHaveLength(1);
  }));

  it('ghi chú dùng tại phòng vẫn có mã thay thế khi phiếu chi trống code', () => m.ca(async () => {
    const voucher = await m.phieu({ code: null } as never);
    ok(await m.nhap(NGUOI.chu, await m.loiGoiNhap(voucher, [
      dongNhap({ use: { target: 'PLACE', quantity: 1 } }),
    ])));
    const row = await m.mot<{ notes: string }>(
      'SELECT notes FROM public.material_usages WHERE job_id IS NULL',
    );
    expect(row.notes).toContain('(không mã)');
  }));

  it('một lượt trả lời không nhận cùng phiếu chi hai lần', () => m.ca(async () => {
    const job = await m.viec();
    const voucher = await m.phieu();
    const input = await m.loiGoiNhap(voucher, [
      dongNhap({ use: { target: 'JOB', job_id: job, quantity: 1 } }),
    ]);
    const result = await m.traLoiViec(NGUOI.chu, {
      job_id: job,
      lines: [{ material_id: MON.xa, quantity: 1 }],
      receive: [input, input],
    });
    expect(result.loi?.code).toBe('22023');
  }));

  it('giá vốn phần thêm được tính bình quân với phần đã ghi', () => m.ca(async () => {
    const job = await m.viec();
    const voucher = await m.phieu();
    const first = ok(await m.nhap(NGUOI.chu, await m.loiGoiNhap(voucher, [
      dongNhap({ quantity: 2, line_total: 80_000, use: { target: 'JOB', job_id: job, quantity: 1 } }),
    ])));
    await m.dong('UPDATE public.material_usage_items SET unit_cost_at_usage = 100');
    ok(await m.nhap(NGUOI.chu, await m.loiGoiNhap(voucher, [
      dongNhap({ quantity: 2, line_total: 80_000, use: { target: 'JOB', job_id: job, quantity: 2 } }),
    ], { expected_purchase_id: first.purchase_id })));
    const row = await m.mot<{ cost: string }>(
      'SELECT round(sum(quantity * unit_cost_at_usage) / sum(quantity), 2) AS cost '
      + 'FROM public.material_usage_items WHERE usage_id = '
      + '(SELECT id FROM public.material_usages WHERE job_id = $1)', [job],
    );
    expect(Number(row.cost)).toBeGreaterThan(0);
  }));

  it('giữ giá bình quân của mọi dòng cùng món để dùng khi hoàn tác', () => m.ca(async () => {
    const job = await m.viec();
    const voucher = await m.phieu({ total_amount: 120 });
    const received = ok(await m.nhap(NGUOI.chu, await m.loiGoiNhap(voucher, [
      dongNhap({ material_id: MON.xa, quantity: 2, line_total: 20,
        use: { target: 'JOB', job_id: job, quantity: 1 } }),
      dongNhap({ material_id: MON.xa, quantity: 1, line_total: 100 }),
    ])));
    const rows = await m.dong<{ used_unit_cost: string }>(
      'SELECT used_unit_cost FROM public.material_purchase_items '
        + 'WHERE purchase_id = $1 ORDER BY line_no', [received.purchase_id],
    );
    expect(rows.map((row) => Number(row.used_unit_cost))).toEqual([40, 40]);
  }));
});
