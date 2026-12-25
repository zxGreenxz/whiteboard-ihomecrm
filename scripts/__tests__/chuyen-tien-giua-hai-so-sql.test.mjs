// Chuyển tiền giữa hai sổ quỹ (20261225072740): chạy trên PostgreSQL thật với RPC và trigger lấy từ repo. Nền dựng ở mot-duong-thu-chi-nen.mjs.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CHU, CTY, GIU_A, GIU_AB, LAP, NGOAI, SO_A, SO_B, SO_KHAC, SO_KHOA, homNay, lenh, maBam, moNen } from './mot-duong-thu-chi-nen.mjs';
import { thanHamSong } from '../lib/than-ham-song.mjs';

vi.setConfig({ testTimeout: 30_000 });
const TIEN = 250_000;

let n;
beforeAll(async () => {
  n = await moNen({ goc: ['public.thu_chi_chuyen_so_v1', 'public.thu_chi_sua_v1'], trigger: ['cashbook_transfer_pair', 'guard_stopped_book'] });
  await n.batMotDuong(true);
  // Phiếu chuyển tiền đứng ở toà chung của công ty.
  await n.pool.query("INSERT INTO public.buildings(organization_id,user_id,name,province,district,ward,is_virtual) VALUES($1,$2,'Toà chung thử','-','-','-',true)", [CTY, CHU]);
}, 60_000);
afterAll(async () => { await n?.dong(); }, 60_000);

const xong = (r) => { expect(r.loi).toBeUndefined(); return r.ok; };
const chuyen = (them = {}) => ['SELECT public.thu_chi_chuyen_so_v1($1::jsonb) r', [JSON.stringify({
  fromCashbookId: SO_A, toCashbookId: SO_B, amount: TIEN, movedOn: homNay(), note: null, idempotencyKey: maBam(), ...them })]];
const haiSo = async () => [await n.soDu(SO_A), await n.soDu(SO_B)];
const demPhieu = async () => Number((await n.mot("SELECT count(*) c FROM public.income_expenses WHERE system_source='cashbook.transfer'")).c);

describe('chuyển', () => {
  it('một lần bấm ghi hai phiếu, hai sổ đổi đúng số tiền, không tính vào lợi nhuận', async () => {
    const [a, b] = await haiSo();
    const kq = xong(await n.bam(GIU_AB, chuyen({ note: 'nộp tiền mặt vào ngân hàng' })));
    expect(await haiSo()).toEqual([a - TIEN, b + TIEN]);
    expect([await n.butToan(kq.fromVoucherId), await n.butToan(kq.toVoucherId)]).toEqual([[`POSTING -${TIEN} Sổ A`], [`POSTING ${TIEN} Sổ B`]]);
    for (const ie of [kq.fromVoucherId, kq.toVoucherId]) {
      expect(await n.mot(`SELECT business_result_accounting kqkd, approval_status duyet, posting_status so, notes, (SELECT string_agg(DISTINCT accounting_class,',') FROM public.income_expense_items WHERE income_expense_id=ie.id) loai
        FROM public.income_expenses ie WHERE id=$1`, [ie])).toEqual({ kqkd: false, duyet: 'APPROVED', so: 'POSTED', notes: 'nộp tiền mặt vào ngân hàng', loai: 'INTERNAL' });
    }
  });

  it('gửi lại cùng mã trả y lần đầu; cùng mã khác số tiền thì từ chối', async () => {
    const ma = maBam(), dau = xong(await n.bam(GIU_AB, chuyen({ idempotencyKey: ma }))), truoc = [await demPhieu(), ...await haiSo()];
    expect(xong(await n.bam(GIU_AB, chuyen({ idempotencyKey: ma })))).toEqual(dau);
    expect(await n.bam(GIU_AB, chuyen({ idempotencyKey: ma, amount: TIEN + 1 }))).toMatchObject({ ma: '23505' });
    expect([await demPhieu(), ...await haiSo()]).toEqual(truoc);
  });

  it('chặn người không giữ sổ đi, sổ nhận ngoài tầm xem, số tiền và ngày sai; không ghi gì', async () => {
    const truoc = [await demPhieu(), ...await haiSo()];
    for (const [nguoi, dau, ma] of [
      [LAP, {}, '42501'],
      [CHU, {}, '42501'], // chủ công ty giữ sổ B, không giữ sổ A
      [NGOAI, {}, 'P0002'],
      [GIU_A, {}, 'P0002'], // giữ sổ A, không được xem sổ B
      [GIU_AB, { toCashbookId: SO_KHAC }, 'P0002'],
      [GIU_AB, { toCashbookId: SO_A }, '22023'],
      [GIU_AB, { toCashbookId: null }, '22023'],
      ...[0, -1, 1.5, 'NaN', null].map((amount) => [GIU_AB, { amount }, '22023']),
      [GIU_AB, { movedOn: homNay(1) }, '22023'],
      [GIU_AB, { movedOn: homNay(-400) }, '22023'],
    ]) expect(await n.bam(nguoi, chuyen(dau)), JSON.stringify(dau)).toMatchObject({ ma });
    expect([await demPhieu(), ...await haiSo()]).toEqual(truoc);
  });

  it('sổ đã chốt tới ngày đó, hay đã ngưng dùng, thì không chuyển đi và không nhận', async () => {
    const truoc = await demPhieu();
    for (const dau of [{ fromCashbookId: SO_KHOA }, { toCashbookId: SO_KHOA }]) {
      expect(await n.bam(GIU_AB, chuyen({ ...dau, movedOn: homNay(-25) }))).toMatchObject({ ma: '55000', loi: expect.stringContaining('đã chốt') });
    }
    await n.pool.query('UPDATE public.accounts SET stopped_at=now() WHERE id=$1', [SO_B]);
    try {
      for (const dau of [{}, { fromCashbookId: SO_B, toCashbookId: SO_A }]) {
        expect(await n.bam(GIU_AB, chuyen(dau))).toMatchObject({ ma: '55000', loi: expect.stringContaining('ngưng dùng') });
      }
    } finally { await n.pool.query('UPDATE public.accounts SET stopped_at=NULL WHERE id=$1', [SO_B]); }
    expect(await demPhieu()).toBe(truoc);
  });
});

describe('huỷ', () => {
  it.each(['fromVoucherId', 'toVoucherId'])('huỷ từ phiếu %s là huỷ cả lần chuyển, hai sổ về như cũ, giữ nguyên lịch sử', async (phia) => {
    const truoc = await haiSo(), ma = maBam(), kq = xong(await n.bam(GIU_AB, chuyen({ idempotencyKey: ma })));
    expect(xong(await n.bam(GIU_AB, lenh.huy(kq[phia])))).toMatchObject({ mode: 'CHUYEN_SO', changed: true });
    expect(await haiSo()).toEqual(truoc);
    for (const ie of [kq.fromVoucherId, kq.toVoucherId]) {
      expect(await n.phieu(ie)).toMatchObject({ duyet: 'CANCELLED', so: 'REVERSED' });
      expect(await n.butToan(ie)).toHaveLength(2);
      expect(xong(await n.bam(GIU_AB, lenh.huy(ie))).changed).toBe(false);
    }
    expect(await n.bam(GIU_AB, chuyen({ idempotencyKey: ma }))).toMatchObject({ ma: 'PT409' });
  });

  it('chỉ người giữ sổ đi hoặc chủ công ty huỷ được; Hoàn tác thì không ai; nút và hàm ghi nói cùng một lý do', async () => {
    const kq = xong(await n.bam(GIU_AB, chuyen({ fromCashbookId: SO_B, toCashbookId: SO_A })));
    const nut = xong(await n.bam(GIU_A, lenh.thaoTac(kq.toVoucherId)))[0]; // giữ sổ nhận, không giữ sổ đi
    expect([nut.cancel.allowed, nut.undo.allowed]).toEqual([false, false]);
    expect(await n.bam(GIU_A, lenh.huy(kq.toVoucherId))).toEqual({ ma: '42501', loi: expect.stringContaining(nut.cancel.reason) });
    expect((await n.bam(GIU_AB, lenh.hoanTac(kq.fromVoucherId))).ma).toBe('55000');
    xong(await n.bam(CHU, lenh.huy(kq.toVoucherId)));
  });

  it('hai người huỷ hai phiếu cùng lúc: một người huỷ, người kia thấy đã huỷ, không khoá chết', async () => {
    const truoc = await haiSo(), kq = xong(await n.bam(GIU_AB, chuyen()));
    const ra = await n.cungLuc(['SELECT 1 FROM public.income_expenses WHERE id=ANY($1::uuid[]) FOR UPDATE', [[kq.fromVoucherId, kq.toVoucherId]]],
      [[GIU_AB, lenh.huy(kq.fromVoucherId)], [CHU, lenh.huy(kq.toVoucherId)]]);
    expect(ra.map((r) => xong(r).changed).sort()).toEqual([false, true]);
    expect(await haiSo()).toEqual(truoc);
  });

  // Huỷ đứng trước trong hàng chờ khoá công ty. Sửa, Hoàn tác mà đã cầm phiếu chi lúc chờ khoá đó thì hai bên chờ nhau (40P01).
  it.each(['hoanTac', 'sua'])('%s phiếu chi đúng lúc có người huỷ lần chuyển: không khoá chết, lần chuyển huỷ trọn', async (viec) => {
    const truoc = await haiSo(), kq = xong(await n.bam(GIU_AB, chuyen())), { bacDuyet, bacSo } = await n.phieu(kq.fromVoucherId);
    const them = viec === 'sua' ? { patch: { notes: 'ghi lại' }, reason: 'ghi nhầm', expectedApprovalVersion: bacDuyet, expectedPostingVersion: bacSo } : {};
    const [huy, kia] = await n.cungLuc(['SELECT 1 FROM public.organizations WHERE id=$1 FOR NO KEY UPDATE', [CTY]],
      [[CHU, lenh.huy(kq.toVoucherId)], [GIU_AB, lenh[viec](kq.fromVoucherId, them)]]);
    expect(xong(huy)).toMatchObject({ mode: 'CHUYEN_SO', changed: true });
    expect(kia.ma).toBeDefined();
    expect(kia.ma).not.toBe('40P01');
    expect(await haiSo()).toEqual(truoc);
  });

  it('không đường nào đổi được riêng một phiếu', async () => {
    const kq = xong(await n.bam(GIU_AB, chuyen())), truoc = await haiSo();
    expect((await n.bam(GIU_AB, ['SELECT to_jsonb(public.cancel_income_voucher_v1($1,$2)) r', [kq.toVoucherId, 'huỷ một phiếu']])).ma).toBeDefined();
    await expect(n.pool.query('UPDATE public.income_expenses SET deleted_at=now() WHERE id=$1', [kq.toVoucherId])).rejects.toMatchObject({ code: '55000' });
    expect([(await n.phieu(kq.fromVoucherId)).duyet, (await n.phieu(kq.toVoucherId)).duyet, await haiSo()]).toEqual(['APPROVED', 'APPROVED', truoc]);
  });
});

// Báo cáo cần nhiều bảng ngoài nền này, nên ở đây chỉ giữ điều kiện loại trong thân hàm đang sống. Bàn giao hỏi chung phieu_chuyen_so_v1; tỷ lệ chi phí
// lấy từ bộ máy lợi nhuận, vốn không nhận dòng INTERNAL (20261225070946).
it.each([['public.ie_expense_categories_v1', "'cashbook.closing.diff', 'cashbook.transfer'"], ['public.copilot_report_cash_flow_v1', "'cashbook.closing.diff', 'cashbook.transfer'"],
  ['public.copilot_report_daily_cashbook_v1', "'cashbook.closing.diff', 'cashbook.transfer'"], ['public.phieu_chuyen_so_v1', "'cashbook.transfer'"],
  ['public.copilot_cashbook_settlement_v2', 'phieu_chuyen_so_v1()'], ['public.copilot_report_handover_v1', 'phieu_chuyen_so_v1()'],
  ['public.copilot_report_expense_ratio_v1', 'fa_accrual_allocations']])('%s không cộng tiền chuyển giữa hai sổ', (ham, doan) => {
  expect(thanHamSong(ham).than).toContain(doan);
});
