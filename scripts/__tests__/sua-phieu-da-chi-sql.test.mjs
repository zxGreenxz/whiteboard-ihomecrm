// Sửa phiếu đã vào sổ quỹ trong một bước (public.thu_chi_sua_v1), chạy trên PostgreSQL thật với RPC, trigger và RLS thật lấy từ
// repo. Nền dựng ở mot-duong-thu-chi-nen.mjs.
//
// Test bám hợp đồng: mã lỗi, trạng thái phiếu, bút toán, số dư từng sổ, lịch sử. Không ghim câu chữ báo lỗi.
// Nguồn của phiếu hệ thống ở đây chỉ là nhãn gắn vào phiếu tay: chưa phủ hồ sơ lương, hoa hồng, trả phòng, chia lợi nhuận thật.
import { readFileSync, readdirSync } from 'node:fs';
import { thanHamSong } from '../lib/than-ham-song.mjs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CHU, CTY, GIU_A, GIU_AB, LAP, LOAI_CHI, NGOAI, NGUONG, SO_A, SO_B, SO_KHAC, SO_KHOA, SO_SAP_CHOT, TOA, homNay, id, lenh, maBam, moNen } from './mot-duong-thu-chi-nen.mjs';

const TIEN = 200_000;
const LY_DO = 'gõ nhầm lúc chi';
const [LOAI_THU, SO_AO] = [44, 36].map(id);
vi.setConfig({ testTimeout: 30_000 });

let n;
beforeAll(async () => {
  n = await moNen({ goc: ['public.thu_chi_sua_v1'] });
  await n.batMotDuong(true);
  await n.pool.query(`INSERT INTO public.income_expense_types(id,organization_id,user_id,name,type) VALUES($1,$2,$3,'Thu thử','income')`, [LOAI_THU, CTY, CHU]);
  await n.pool.query(`INSERT INTO public.accounts(id,organization_id,user_id,code,name,is_virtual) VALUES($1,$2,$3,'SOAO','Sổ nội bộ',true)`, [SO_AO, CTY, CHU]);
}, 60_000);
afterAll(async () => { await n?.dong(); }, 60_000);

const xong = (r) => { expect(r.loi).toBeUndefined(); return r.ok; };
const lapXong = async (them) => xong(await n.lap({ tien: TIEN, ...them })).id;
const lapChi = async (so = SO_A, them = {}, nguoi = GIU_AB, chi = {}) => { const ie = await lapXong(them); xong(await n.bam(nguoi, lenh.chi(ie, so, chi))); return ie; };
const hang = (tien, them = {}) => [{ income_expense_type_id: LOAI_CHI, quantity: 1, unit_price: tien, start_date: homNay(-1), end_date: homNay(-1), ...them }];
const luocTat = async (viec) => { await n.batMotDuong(false); try { await viec(); } finally { await n.batMotDuong(true); } };
/** Câu lệnh Sửa kèm đúng phiên bản phiếu đang có, như web gửi khi màn hình vừa tải. */
async function cauSua(ie, them) {
  const p = await n.phieu(ie);
  return lenh.sua(ie, { expectedApprovalVersion: p.bacDuyet, expectedPostingVersion: p.bacSo, ...them });
}
const sua = async (nguoi, ie, them) => n.bam(nguoi, await cauSua(ie, them));
/** Ảnh chụp đủ thứ một lần sửa hỏng không được chạm tới. */
const chup = async (ie) => {
  const { rows } = await n.pool.query(`SELECT to_jsonb(e)-'updated_at' phieu, (SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM public.income_expense_items i WHERE i.income_expense_id=e.id) hang,
    (SELECT count(*)::int FROM public.income_expense_revisions r WHERE r.income_expense_id=e.id) lich_su FROM public.income_expenses e WHERE e.id=$1`, [ie]);
  return [rows[0], await n.butToan(ie), await Promise.all([SO_A, SO_B, SO_KHOA, SO_SAP_CHOT, SO_KHAC].map(n.soDu))];
};
async function biTuChoi(ma, nguoi, ie, them) {
  const truoc = await chup(ie), r = await sua(nguoi, ie, them);
  expect(r, r.loi).toMatchObject({ ma });
  expect(await chup(ie)).toEqual(truoc);
  return r;
}
const lichSu = async (ie) => (await n.pool.query(`SELECT kind, actor_id nguoi, reason ly_do, changed_fields doi, before_snapshot truoc, after_snapshot sau
  FROM public.income_expense_revisions WHERE income_expense_id=$1 ORDER BY revision_no`, [ie])).rows;
const ngaySo = async (ie) => (await n.pool.query(`SELECT event_kind loai, posted_on::text ngay FROM public.income_expense_postings WHERE voucher_id=$1 ORDER BY created_at, event_kind DESC`, [ie])).rows.map((r) => `${r.loai} ${r.ngay}`);
/** Mỗi sổ đổi bao nhiêu kể từ lúc gọi. */
async function moc() { const s = [SO_A, SO_B], dau = await Promise.all(s.map(n.soDu)); return async () => Promise.all(s.map(async (x, i) => (await n.soDu(x)) - dau[i])); }
const nutSua = async (nguoi, ie) => xong(await n.bam(nguoi, lenh.thaoTac(ie)))[0].edit;
let ngayChot = -30;
async function chiRoiChot() {
  const ngay = homNay(ngayChot += 2), ie = await lapChi(SO_SAP_CHOT, {}, GIU_AB, { postedOn: ngay });
  await n.pool.query('UPDATE public.accounts SET lock_date=$2 WHERE id=$1', [SO_SAP_CHOT, ngay]);
  return ie;
}

describe('phần không phải tiền', () => {
  it('đổi tên, người nhận: ghi thẳng lên phiếu, sổ quỹ và bút toán không đổi, lịch sử có trước và sau', async () => {
    const ie = await lapChi(), doi = await moc();
    const kq = xong(await sua(LAP, ie, { patch: { name: 'Tên đúng', payer_name: 'Thợ B' } }));
    expect(kq).toMatchObject({ voucherId: ie, changed: true, revisionNo: 1, approvalVersion: 3, postingVersion: 2, reversalPostingId: null, warnings: [] });
    expect(kq.changedFields.sort()).toEqual(['name', 'payer_name']);
    expect(await n.phieu(ie)).toMatchObject({ duyet: 'APPROVED', so: 'POSTED', soQuy: SO_A });
    expect([await n.butToan(ie), await doi()]).toEqual([[`POSTING ${-TIEN} Sổ A`], [0, 0]]);
    expect(await lichSu(ie)).toMatchObject([{ kind: 'EDIT_POSTED', nguoi: LAP, ly_do: null, truoc: { name: 'Phiếu thử' }, sau: { name: 'Tên đúng', payer_name: 'Thợ B' } }]);
  });

  it('đổi mô tả hạng mục mà tổng tiền giữ nguyên: không sinh bút toán, không đòi lý do', async () => {
    const ie = await lapChi(), doi = await moc();
    expect(xong(await sua(GIU_AB, ie, { items: hang(TIEN, { description: 'thay vòi nước' }) }))).toMatchObject({ changed: true, changedFields: ['items'], postingVersion: 2 });
    expect([await n.butToan(ie), await doi()]).toEqual([[`POSTING ${-TIEN} Sổ A`], [0, 0]]);
  });

  it('lưu mà không đổi gì: không thêm dòng lịch sử, không tăng phiên bản', async () => {
    const ie = await lapChi(), truoc = await chup(ie);
    expect(xong(await sua(GIU_AB, ie, { patch: { name: 'Phiếu thử', account_id: SO_A, voucher_date: homNay() }, items: hang(TIEN) }))).toMatchObject({ changed: false, revisionNo: null });
    expect(await chup(ie)).toEqual(truoc);
  });

  it('ghi chú chỉ viết thêm; chủ công ty sửa được phần đã có', async () => {
    const ie = await lapChi();
    xong(await sua(LAP, ie, { patch: { notes: 'đã gọi thợ' } }));
    await biTuChoi('55000', LAP, ie, { patch: { notes: 'xoá câu cũ' } });
    xong(await sua(LAP, ie, { patch: { notes: 'đã gọi thợ\nhẹn thứ hai' } }));
    xong(await sua(CHU, ie, { patch: { notes: 'chủ viết lại' } }));
  });
});

describe('ảnh', () => {
  it('thêm được, gỡ ảnh đã có thì không; chỉ thêm ảnh thì phiếu không đổi phiên bản', async () => {
    const ie = await lapChi(), moi = await n.anh(LAP), con = await n.anh(LAP);
    const { rows: [{ a: cu }] } = await n.pool.query('SELECT attachments a FROM public.income_expenses WHERE id=$1', [ie]);
    await biTuChoi('55000', LAP, ie, { patch: { attachments: [moi] } });
    expect(xong(await sua(LAP, ie, { patch: { name: 'Có thêm ảnh', attachments: [...cu, moi] } })).changedFields.sort()).toEqual(['attachments', 'name']);
    expect(await n.phieu(ie)).toMatchObject({ anh: 2 });
    const truoc = await n.phieu(ie);
    expect(xong(await sua(LAP, ie, { attachmentUrls: [con] }))).toMatchObject({ changed: true, changedFields: ['attachments'] });
    expect(await n.phieu(ie)).toEqual({ ...truoc, anh: 3 });
  });
});

describe('số tiền, sổ quỹ, ngày chi', () => {
  it.each([['tăng', TIEN + 50_000], ['giảm', TIEN - 80_000]])('%s số tiền: một bút toán ngược, một bút toán mới, sổ đổi đúng phần chênh', async (_, tien) => {
    const ie = await lapChi(SO_A, {}, GIU_A), doi = await moc();
    const kq = xong(await sua(GIU_A, ie, { items: hang(tien), reason: LY_DO }));
    expect(kq).toMatchObject({ changed: true, changedFields: ['items'], approvalVersion: 3, postingVersion: 3, warnings: [] });
    expect(kq.reversalPostingId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await doi()).toEqual([TIEN - tien, 0]);
    expect((await n.butToan(ie)).sort()).toEqual([`POSTING ${-TIEN} Sổ A`, `POSTING ${-tien} Sổ A`, `REVERSAL ${TIEN} Sổ A`].sort());
    expect(await n.phieu(ie)).toMatchObject({ duyet: 'APPROVED', so: 'POSTED', soQuy: SO_A, anh: 1 });
    expect(await lichSu(ie)).toMatchObject([{ kind: 'EDIT_POSTED', nguoi: GIU_A, ly_do: LY_DO, truoc: { total_amount: TIEN }, sau: { total_amount: tien } }]);
  });

  it('đổi sổ: tiền về sổ cũ, ra ở sổ mới', async () => {
    const ie = await lapChi(), doi = await moc();
    xong(await sua(GIU_AB, ie, { patch: { account_id: SO_B }, reason: LY_DO }));
    expect(await doi()).toEqual([TIEN, -TIEN]);
    expect(await n.phieu(ie)).toMatchObject({ so: 'POSTED', soQuy: SO_B, bacDuyet: 2, bacSo: 3 });
  });

  it('đổi ngày: bút toán ngược nằm ở ngày cũ, bút toán mới ở ngày mới, tổng các sổ không đổi', async () => {
    const ie = await lapChi(SO_A, {}, GIU_AB, { postedOn: homNay(-3) }), doi = await moc();
    xong(await sua(GIU_AB, ie, { patch: { voucher_date: homNay(-7) }, reason: LY_DO }));
    expect(await doi()).toEqual([0, 0]);
    expect((await ngaySo(ie)).sort()).toEqual([`POSTING ${homNay(-3)}`, `POSTING ${homNay(-7)}`, `REVERSAL ${homNay(-3)}`].sort());
    expect(await lichSu(ie)).toMatchObject([{ doi: ['posted_on'], truoc: { posted_on: homNay(-3) }, sau: { posted_on: homNay(-7) } }]);
  });

  it('ngày phiếu đi theo khi lúc đầu lập và chi cùng ngày', async () => {
    const ie = await lapChi(SO_A, {}, GIU_AB, { postedOn: homNay(-1) }), ngay = async () => (await n.mot('SELECT voucher_date::text d FROM public.income_expenses WHERE id=$1', [ie])).d;
    xong(await sua(GIU_AB, ie, { patch: { voucher_date: homNay(-2) }, reason: LY_DO }));
    expect(await ngay()).toBe(homNay(-2));
  });

  it('đổi cả ba cùng tên phiếu trong một lần lưu: một dòng lịch sử, đúng hai bút toán thêm vào', async () => {
    const ie = await lapChi(), doi = await moc();
    const kq = xong(await sua(GIU_AB, ie, { patch: { name: 'Đúng cả', account_id: SO_B, voucher_date: homNay(-2) }, items: hang(TIEN + 5_000), reason: LY_DO }));
    expect(kq.changedFields.sort()).toEqual(['account_id', 'items', 'name', 'posted_on']);
    expect(await doi()).toEqual([TIEN, -TIEN - 5_000]);
    expect([(await n.butToan(ie)).length, (await lichSu(ie)).length]).toEqual([3, 1]);
  });

  it('sửa rồi Hoàn tác, Chi lại, sửa tiếp, Huỷ: sổ về đúng số ban đầu', async () => {
    const doi = await moc(), ie = await lapChi();
    xong(await sua(GIU_AB, ie, { items: hang(TIEN + 1_000), reason: LY_DO }));
    xong(await n.bam(GIU_AB, lenh.hoanTac(ie)));
    expect(await doi()).toEqual([0, 0]);
    xong(await n.bam(GIU_AB, lenh.chi(ie, SO_B)));
    xong(await sua(GIU_AB, ie, { items: hang(TIEN + 2_000), patch: { account_id: SO_A }, reason: LY_DO }));
    expect(await doi()).toEqual([-TIEN - 2_000, 0]);
    xong(await n.bam(GIU_AB, lenh.huy(ie)));
    expect(await doi()).toEqual([0, 0]);
    expect(await n.phieu(ie)).toMatchObject({ duyet: 'CANCELLED', so: 'REVERSED' });
    await biTuChoi('55000', GIU_AB, ie, { patch: { name: 'x' } });
  });

  it('vượt mức chỉ cảnh báo, và chủ công ty nhận tin; đổi ngày sau đó thì cảnh báo còn nguyên, không báo lại', async () => {
    const ie = await lapChi(SO_A, {}, GIU_A);
    const tin = async () => (await n.pool.query("SELECT count(*)::int c FROM public.notifications WHERE user_id=$1 AND metadata->>'event'='THU_CHI_CANH_BAO' AND metadata->'voucher_ids' ? $2", [CHU, ie])).rows[0].c;
    expect(xong(await sua(GIU_A, ie, { items: hang(NGUONG * 2), reason: LY_DO })).warnings.map((w) => w.code)).toEqual(['VUOT_MUC']);
    expect(await tin()).toBe(1);
    xong(await sua(GIU_A, ie, { patch: { voucher_date: homNay(-2) }, reason: LY_DO }));
    expect(xong(await n.bam(CHU, lenh.thaoTac(ie)))[0].warnings.map((w) => w.code)).toEqual(['VUOT_MUC']);
    expect(await tin()).toBe(1);
  });

  it('thiếu lý do, về 0đ, ngày chưa tới, sổ nội bộ, sổ công ty khác, ô không được sửa: từ chối và không đổi gì', async () => {
    const ie = await lapChi();
    await biTuChoi('22023', GIU_AB, ie, { items: hang(TIEN + 1) });
    await biTuChoi('22023', GIU_AB, ie, { items: hang(TIEN + 1), reason: 'nhầm' });
    await biTuChoi('22023', GIU_AB, ie, { items: hang(0), reason: LY_DO });
    await biTuChoi('22023', GIU_AB, ie, { items: hang(TIEN, { quantity: 1.5 }), reason: LY_DO });
    await biTuChoi('22023', GIU_AB, ie, { items: [], reason: LY_DO });
    await biTuChoi('22023', GIU_AB, ie, { patch: { voucher_date: homNay(1) }, reason: LY_DO });
    await biTuChoi('22023', GIU_AB, ie, { patch: { voucher_date: null }, reason: LY_DO });
    await biTuChoi('42501', GIU_AB, ie, { patch: { account_id: SO_AO }, reason: LY_DO });
    await biTuChoi('42501', GIU_AB, ie, { patch: { account_id: SO_KHAC }, reason: LY_DO });
    await biTuChoi('42501', GIU_AB, ie, { items: hang(TIEN + 1, { income_expense_type_id: LOAI_THU }), reason: LY_DO });
    for (const patch of [{ type: 'INCOME' }, { tenant_id: null }, { contract_id: null }, { la: 1 }]) await biTuChoi('22023', GIU_AB, ie, { patch, reason: LY_DO });
    await biTuChoi('22023', GIU_AB, ie, { patch: { name: '   ' } });
    await biTuChoi('22023', GIU_AB, ie, {});
  });
});

describe('ai sửa được', () => {
  it('tiền: người giữ sổ đã chi, đổi sổ thì giữ cả sổ mới; người lập và người ngoài không', async () => {
    const ie = await lapChi(SO_A, {}, GIU_A);
    await biTuChoi('42501', LAP, ie, { items: hang(TIEN + 1), reason: LY_DO });
    await biTuChoi('42501', GIU_A, ie, { patch: { account_id: SO_B }, reason: LY_DO });
    await biTuChoi('P0002', NGOAI, ie, { patch: { name: 'x' } });
    xong(await sua(GIU_AB, ie, { patch: { account_id: SO_B }, reason: LY_DO }));
    // Tiền đã sang sổ B: người chỉ giữ sổ A thôi quyền đổi tiền.
    await biTuChoi('42501', GIU_A, ie, { items: hang(TIEN + 1), reason: LY_DO });
  });

  it('chủ công ty sửa được phiếu chi từ sổ mình không giữ; công tắc tắt thì theo luật cũ: phải giữ sổ', async () => {
    const ie = await lapChi(), doi = await moc();
    xong(await sua(CHU, ie, { items: hang(TIEN + 3_000), reason: LY_DO }));
    expect(await doi()).toEqual([-3_000, 0]);
    await luocTat(() => biTuChoi('42501', CHU, ie, { items: hang(TIEN), reason: LY_DO }));
  });

  it('công tắc tắt: người giữ sổ thiếu quyền hoàn tác không đổi được tiền; đủ quyền thì được', () => luocTat(async () => {
    const ie = await lapChi();
    await biTuChoi('42501', GIU_A, ie, { items: hang(TIEN + 1), reason: LY_DO });
    const doi = await moc();
    xong(await sua(GIU_AB, ie, { items: hang(TIEN + 1), reason: LY_DO }));
    expect(await doi()).toEqual([-1, 0]);
  }));

  it('người chỉ lập phiếu không đổi được hạng mục sau khi đã vào sổ, dù tổng tiền giữ nguyên', async () => {
    const ie = await lapChi();
    await biTuChoi('42501', LAP, ie, { items: hang(TIEN, { description: 'đổi mô tả' }) });
  });

  it('chưa đăng nhập thì không gọi được', async () => {
    const { rows: [r] } = await n.pool.query("SELECT has_function_privilege('anon','public.thu_chi_sua_v1(jsonb)','EXECUTE') anon, has_function_privilege('authenticated','public.thu_chi_sua_v1(jsonb)','EXECUTE') web, has_function_privilege('authenticated','app_private.thu_chi_sua_loi_v1(jsonb)','EXECUTE') ruot");
    expect(r).toEqual({ anon: false, web: true, ruot: false });
  });
});

describe('phiên bản và bấm lặp', () => {
  it('phiếu đã đổi so với lúc mở biểu mẫu thì PT409; thiếu phiên bản thì từ chối', async () => {
    const ie = await lapChi(), cu = await cauSua(ie, { items: hang(TIEN + 1), reason: LY_DO });
    xong(await sua(LAP, ie, { patch: { name: 'Người khác vừa sửa' } }));
    const truoc = await chup(ie);
    expect(await n.bam(GIU_AB, cu)).toMatchObject({ ma: 'PT409' });
    for (const thieu of ['expectedApprovalVersion', 'expectedPostingVersion']) expect(await sua(GIU_AB, ie, { patch: { name: 'x' }, [thieu]: null })).toMatchObject({ ma: '22023' });
    expect(await chup(ie)).toEqual(truoc);
  });

  it('gửi lại cùng mã: trả câu cũ, không ghi thêm; khác nội dung thì 23505; phiếu đã đổi tiếp thì PT409', async () => {
    const ie = await lapChi(), khoa = maBam(), cau = await cauSua(ie, { items: hang(TIEN + 1), reason: LY_DO, idempotencyKey: khoa });
    const dau = xong(await n.bam(GIU_AB, cau)), truoc = await chup(ie);
    expect(xong(await n.bam(GIU_AB, cau))).toEqual({ ...dau, replayed: true });
    expect(await sua(GIU_AB, ie, { items: hang(TIEN + 2), reason: LY_DO, idempotencyKey: khoa })).toMatchObject({ ma: '23505' });
    expect(await chup(ie)).toEqual(truoc);
    xong(await sua(LAP, ie, { patch: { name: 'đổi tiếp' } }));
    expect(await n.bam(GIU_AB, cau)).toMatchObject({ ma: 'PT409' });
  });

  const giuPhieu = (...ds) => ['SELECT 1 FROM public.income_expenses WHERE id=ANY($1) ORDER BY id FOR UPDATE', [ds]];
  const ma = (kq) => kq.map((r) => r.ma ?? 'ok');

  it('hai người lưu cùng lúc: người sau nhận PT409, sổ chỉ đổi theo người trước', async () => {
    const ie = await lapChi(), doi = await moc();
    const kq = await n.cungLuc(giuPhieu(ie), [[GIU_AB, await cauSua(ie, { items: hang(TIEN + 1_000), reason: LY_DO })], [GIU_AB, await cauSua(ie, { items: hang(TIEN + 2_000), reason: LY_DO })]]);
    expect(ma(kq).sort()).toEqual(['PT409', 'ok']);
    expect(await doi()).toEqual([ma(kq)[0] === 'ok' ? -1_000 : -2_000, 0]);
    expect(await n.butToan(ie)).toHaveLength(3);
  });

  it('bấm đúp Lưu: ghi một lần', async () => {
    const ie = await lapChi(), doi = await moc(), cau = await cauSua(ie, { items: hang(TIEN + 1_000), reason: LY_DO });
    expect(ma(await n.cungLuc(giuPhieu(ie), [[GIU_AB, cau], [GIU_AB, cau]]))).toEqual(['ok', 'ok']);
    expect([await doi(), (await n.butToan(ie)).length]).toEqual([[-1_000, 0], 3]);
  });

  it('hai phiếu đổi sổ ngược chiều nhau cùng lúc: không khoá chéo', async () => {
    const [x, y] = [await lapChi(SO_A), await lapChi(SO_B)], doi = await moc();
    expect(ma(await n.cungLuc(['SELECT 1 FROM public.accounts WHERE id=ANY($1) ORDER BY id FOR UPDATE', [[SO_A, SO_B]]],
      [[GIU_AB, await cauSua(x, { patch: { account_id: SO_B }, reason: LY_DO })], [GIU_AB, await cauSua(y, { patch: { account_id: SO_A }, reason: LY_DO })]]))).toEqual(['ok', 'ok']);
    expect(await doi()).toEqual([0, 0]);
  });
});

describe('sổ đã chốt', () => {
  it('khoản nằm trong kỳ chốt: khoá hết phần tiền và nội dung', async () => {
    const ie = await chiRoiChot();
    for (const them of [{ items: hang(TIEN + 1) }, { patch: { account_id: SO_A } }, { patch: { voucher_date: homNay() } }]) await biTuChoi('55000', GIU_AB, ie, { ...them, reason: LY_DO });
  });

  it('không chuyển được khoản chi vào ngày đã chốt của sổ khác; sau ngày chốt thì được', async () => {
    const ie = await lapChi(SO_A, {}, GIU_AB, { postedOn: homNay(-25) });
    await biTuChoi('55000', GIU_AB, ie, { patch: { account_id: SO_KHOA }, reason: LY_DO });
    xong(await sua(GIU_AB, ie, { patch: { account_id: SO_KHOA, voucher_date: homNay(-19) }, reason: LY_DO }));
    await biTuChoi('55000', GIU_AB, ie, { patch: { voucher_date: homNay(-25) }, reason: LY_DO });
  });
});

describe('phiếu lập từ hồ sơ khác', () => {
  const ganNguon = async (ie, nguon) => { const c = await n.pool.connect(); try { await c.query("BEGIN; SET LOCAL session_replication_role='replica'"); await c.query('UPDATE public.income_expenses SET system_source=$2 WHERE id=$1', [ie, nguon]); await c.query('COMMIT'); } finally { c.release(); } };
  it('số tiền, hạng mục, tên giữ theo hồ sơ gốc; sổ quỹ và ngày chi vẫn đổi được', async () => {
    const ie = await lapChi();
    await ganNguon(ie, 'utility_bill');
    const nut = await nutSua(GIU_AB, ie);
    expect(nut).toMatchObject({ allowed: true, cashbookId: SO_A, postedOn: homNay() });
    expect(Object.keys(nut.locked).sort()).toEqual(['amount', 'content', 'items', 'place']);
    await biTuChoi('55000', GIU_AB, ie, { items: hang(TIEN + 1), reason: LY_DO });
    await biTuChoi('55000', GIU_AB, ie, { patch: { name: 'x' } });
    const doi = await moc();
    xong(await sua(GIU_AB, ie, { patch: { account_id: SO_B, voucher_date: homNay(-2) }, reason: LY_DO }));
    expect(await doi()).toEqual([TIEN, -TIEN]);
  });

  it('khoản có dòng tiền thối đi kèm: khoá phần tiền', async () => {
    const ie = await lapChi(), c = await n.pool.connect();
    try {
      await c.query("BEGIN; SET LOCAL session_replication_role='replica'");
      await c.query(`INSERT INTO public.income_expense_posting_lines(organization_id,posting_id,account_id,line_kind,signed_amount)
        SELECT organization_id,id,account_id,'ROUNDING',0.01 FROM public.income_expense_postings WHERE voucher_id=$1`, [ie]);
      await c.query('COMMIT');
      await biTuChoi('55000', GIU_AB, ie, { items: hang(TIEN + 1), reason: LY_DO });
    } finally { await c.query("BEGIN; SET LOCAL session_replication_role='replica'"); await c.query("DELETE FROM public.income_expense_posting_lines WHERE line_kind='ROUNDING'"); await c.query('COMMIT'); c.release(); }
  });
});

describe('phiếu thu lập tay', () => {
  it('sửa số tiền, sổ, ngày bằng cùng một cửa; người không giữ sổ không đổi được tiền', async () => {
    const doi = await moc();
    const ie = xong(await n.bam(GIU_AB, [`SELECT to_jsonb(public.create_income_expense_v1('INCOME','Thu thử',$1,NULL,NULL,NULL,NULL,NULL,NULL,$2,$3::jsonb,true,NULL,$4,$5::jsonb,$6)) r`,
      [TOA, SO_A, JSON.stringify([await n.anh(GIU_AB)]), homNay(-1), JSON.stringify(hang(TIEN, { income_expense_type_id: LOAI_THU })), 'lap-phieu-thu-1']])).id;
    expect(await n.phieu(ie)).toMatchObject({ duyet: 'APPROVED', so: 'POSTED', soQuy: SO_A });
    expect(await doi()).toEqual([TIEN, 0]);
    await biTuChoi('42501', LAP, ie, { patch: { account_id: SO_B }, reason: LY_DO });
    xong(await sua(GIU_AB, ie, { patch: { account_id: SO_B }, items: hang(TIEN - 1_000, { income_expense_type_id: LOAI_THU }), reason: LY_DO }));
    expect(await doi()).toEqual([0, TIEN - 1_000]);
    xong(await n.bam(GIU_AB, lenh.huy(ie)));
    expect(await doi()).toEqual([0, 0]);
  });

  it('nằm ở sổ đã ngưng: ba ô tiền khoá sẵn kèm lý do, kể cả với chủ; tên vẫn sửa được; mở lại sổ thì đổi được tiền', async () => {
    const so = (await n.mot("INSERT INTO public.accounts(organization_id,user_id,name,code) VALUES($1,$2,'Sổ sắp ngưng','SONGUNG') RETURNING id", [CTY, CHU])).id;
    await n.pool.query(`INSERT INTO public.cashbook_possession_bindings(organization_id,cashbook_id,membership_id,possession_kind,valid_from)
      SELECT organization_id,$1,id,'CUSTODIAN','2020-01-01' FROM public.organization_memberships WHERE user_id=$2`, [so, GIU_AB]);
    const ie = xong(await n.bam(GIU_AB, [`SELECT to_jsonb(public.create_income_expense_v1('INCOME','Thu thử',$1,NULL,NULL,NULL,NULL,NULL,NULL,$2,$3::jsonb,true,NULL,$4,$5::jsonb,$6)) r`,
      [TOA, so, JSON.stringify([await n.anh(GIU_AB)]), homNay(-1), JSON.stringify(hang(TIEN, { income_expense_type_id: LOAI_THU })), 'lap-phieu-thu-so-ngung']])).id;
    expect(await nutSua(GIU_AB, ie)).toMatchObject({ allowed: true, locked: {} });
    await n.pool.query('UPDATE public.accounts SET stopped_at=now() WHERE id=$1', [so]);
    for (const nguoi of [GIU_AB, CHU]) {
      const { allowed, locked } = await nutSua(nguoi, ie);
      expect([allowed, Object.keys(locked).sort()]).toEqual([true, ['amount', 'cashbook', 'date']]);
      for (const nhom of ['amount', 'cashbook', 'date']) expect(locked[nhom]).toContain('ngưng dùng');
    }
    await biTuChoi('55000', GIU_AB, ie, { items: hang(TIEN + 1, { income_expense_type_id: LOAI_THU }), reason: LY_DO });
    xong(await sua(GIU_AB, ie, { patch: { name: 'Tên khác' } }));
    await n.pool.query('UPDATE public.accounts SET stopped_at=NULL WHERE id=$1', [so]);
    expect(await nutSua(GIU_AB, ie)).toMatchObject({ allowed: true, locked: {} });
    xong(await sua(GIU_AB, ie, { patch: { account_id: SO_A }, reason: LY_DO }));
    xong(await n.bam(GIU_AB, lenh.huy(ie)));
  });
});

describe('phiếu chưa vào sổ', () => {
  it('cùng một cửa: sửa thẳng phiếu, giữ Chưa chi, không có bút toán, lịch sử là sửa phiếu chờ', async () => {
    const ie = await lapXong();
    expect(await nutSua(LAP, ie)).toMatchObject({ allowed: true, locked: {} });
    const kq = xong(await sua(LAP, ie, { patch: { name: 'Sửa trước khi chi' }, items: hang(TIEN + 7), reason: LY_DO }));
    expect(kq).toMatchObject({ voucherId: ie, changed: true, revisionNo: 1, approvalVersion: 2, postingId: null });
    expect([await n.phieu(ie), await n.butToan(ie)]).toMatchObject([{ duyet: 'UNAPPROVED', so: 'UNPOSTED' }, []]);
    expect(await lichSu(ie)).toMatchObject([{ kind: 'EDIT_PENDING' }]);
    expect(await n.bam(LAP, lenh.sua(ie, { patch: { name: 'x' }, expectedApprovalVersion: 1, expectedPostingVersion: 1 }))).toMatchObject({ ma: 'PT409' });
  });
});

describe('chi nhiều phiếu khi có phiếu vừa bị sửa', () => {
  const dangThay = async (ds) => Promise.all(ds.map(async (ie) => { const p = await n.phieu(ie); return { voucherId: ie, expectedApprovalVersion: p.bacDuyet, expectedPostingVersion: p.bacSo }; }));
  const chuaChi = async (ds) => { for (const ie of ds) expect([await n.phieu(ie), await n.butToan(ie)]).toMatchObject([{ duyet: 'UNAPPROVED', so: 'UNPOSTED' }, []]); };

  it('hai phiếu bị sửa bù nhau nên tổng không đổi: từ chối, nêu đúng phiếu, không phiếu nào được chi; tải lại thì chi được', async () => {
    const [a, b, c] = [await lapXong(), await lapXong(), await lapXong()], ds = [a, b, c], doi = await moc(), { code } = await n.mot('SELECT code FROM public.income_expenses WHERE id=$1', [b]);
    const lucMo = await dangThay(ds), cau = (them) => n.bam(GIU_AB, lenh.chiNhieu(ds, SO_A, { expectedTotal: TIEN * 3, ...them }));
    xong(await sua(LAP, b, { items: hang(TIEN + 50_000), reason: LY_DO }));
    expect(await cau({ expectedVersions: lucMo })).toMatchObject({ ma: 'PT409', loi: expect.stringContaining(code) });
    xong(await sua(LAP, c, { items: hang(TIEN - 50_000), reason: LY_DO }));
    expect(await cau({ expectedVersions: lucMo })).toMatchObject({ ma: 'PT409' });
    await chuaChi(ds);
    expect(await doi()).toEqual([0, 0]);
    // Người bấm tải lại, thấy số mới rồi bấm lại.
    expect(xong(await cau({ expectedVersions: await dangThay(ds) }))).toMatchObject({ count: 3, total: TIEN * 3 });
    expect(await doi()).toEqual([-TIEN * 3, 0]);
  });

  it('một phiếu được chi rồi hoàn tác trong lúc hộp đang mở: phiên bản sổ đổi nên cũng từ chối', async () => {
    const ds = [await lapXong(), await lapXong()], lucMo = await dangThay(ds);
    xong(await n.bam(GIU_AB, lenh.chi(ds[1], SO_A))); xong(await n.bam(GIU_AB, lenh.hoanTac(ds[1])));
    expect(await n.bam(GIU_AB, lenh.chiNhieu(ds, SO_A, { expectedVersions: lucMo }))).toMatchObject({ ma: 'PT409' });
    await chuaChi(ds.slice(0, 1));
  });

  it('danh sách phiên bản hỏng hoặc thiếu phiếu: từ chối, không lặng lẽ bỏ phép kiểm', async () => {
    const ds = [await lapXong(), await lapXong()], [a, b] = await dangThay(ds), doi = await moc();
    const { voucherId: _ma, ...khongMa } = b, { expectedPostingVersion: _so, ...khongSo } = b;
    const hong = [null, 'x', {}, { [a.voucherId]: a }, [], [a], [a, null], [a, 5], [a, khongMa], [a, khongSo], [a, { ...b, voucherId: 'khong-phai-ma' }], [a, { ...b, voucherId: '00000000-0000-4000-8000-999999999999' }],
      [a, a], [a, b, b], [a, b, {}], ...[null, '1', 'x', 1.5, -1, true].flatMap((v) => [[a, { ...b, expectedApprovalVersion: v }], [a, { ...b, expectedPostingVersion: v }]])];
    for (const expectedVersions of hong) {
      expect(await n.bam(GIU_AB, lenh.chiNhieu(ds, SO_A, { expectedVersions })), JSON.stringify(expectedVersions))
        .toMatchObject({ ma: '22023', loi: 'Danh sách phiếu gửi lên chưa hợp lệ. Tải lại trang rồi chi lại.' });
    }
    await chuaChi(ds);
    expect(await doi()).toEqual([0, 0]);
    // Đủ và đúng thì chi, không kể thứ tự dòng hay chữ hoa trong mã.
    expect(xong(await n.bam(GIU_AB, lenh.chiNhieu(ds, SO_A, { expectedVersions: [{ ...b, voucherId: b.voucherId.toUpperCase() }, a] })))).toMatchObject({ count: 2 });
  });

  it('gửi lại đúng lần bấm đó thì nhận kết quả cũ, dù phiên bản nay đã tăng; web bản cũ không gửi phiên bản vẫn chi được', async () => {
    const ds = [await lapXong(), await lapXong()], cau = lenh.chiNhieu(ds, SO_A, { expectedVersions: await dangThay(ds) }), dau = xong(await n.bam(GIU_AB, cau)), doi = await moc();
    expect(xong(await n.bam(GIU_AB, cau))).toEqual(dau);
    expect(await doi()).toEqual([0, 0]);
    expect(xong(await n.bam(GIU_AB, lenh.chiNhieu([await lapXong(), await lapXong()], SO_A)))).toMatchObject({ count: 2 });
  });
});

describe('ô nào sáng trong thu_chi_thao_tac_v1 thì lưu được ô đó', () => {
  const TRANG_THAI = {
    'chưa chi': () => lapXong(),
    'sổ A, người giữ một sổ chi': () => lapChi(SO_A, {}, GIU_A),
    'sổ A, người khác chi': () => lapChi(SO_A),
    'sổ B': () => lapChi(SO_B, { nguoi: GIU_A }),
    'sổ đã chốt': chiRoiChot,
    'đã huỷ': async () => { const ie = await lapXong(); xong(await n.bam(LAP, lenh.huy(ie))); return ie; },
  };
  const NGUOI = { chủ: CHU, 'giữ hai sổ': GIU_AB, 'giữ một sổ': GIU_A, 'người lập': LAP };

  it.each([['tắt', false], ['bật', true]])('công tắc %s', async (_, bat) => {
    const phieu = {};
    for (const [ten, lam] of Object.entries(TRANG_THAI)) phieu[ten] = await lam();
    const lech = [], sang = new Set();
    await n.batMotDuong(bat);
    try {
      for (const [ai, nguoi] of Object.entries(NGUOI)) for (const [ten, ie] of Object.entries(phieu)) {
        const nut = await nutSua(nguoi, ie), anhMoi = await n.anh(nguoi), soKhac = nut.cashbookId === SO_B ? SO_A : SO_B;
        const { rows: [{ a: cu }] } = await n.pool.query('SELECT attachments a FROM public.income_expenses WHERE id=$1', [ie]);
        if (!nut.allowed) expect(nut.reason, `${ai} / ${ten}: nút tối phải kèm lý do`).toBeTruthy();
        const viec = {
          amount: { items: hang(TIEN + 1), reason: LY_DO }, items: { items: hang(TIEN, { description: 'mô tả khác' }) }, content: { patch: { name: 'Tên khác' } },
          date: { patch: { voucher_date: homNay(-4) }, reason: LY_DO }, images: { patch: { attachments: [...cu, anhMoi] } },
          // Sổ mới phải là sổ người sửa giữ; công tắc bật thì chủ công ty chuyển sang sổ nào cũng được.
          ...(nguoi === GIU_AB || (nguoi === CHU && (bat || soKhac === SO_B)) ? { cashbook: { patch: { account_id: soKhac }, reason: LY_DO } } : {}),
        };
        for (const [nhom, them] of Object.entries(viec)) {
          if (ten === 'chưa chi' && nhom !== 'content') continue; // luật từng ô của phiếu chưa vào sổ nằm ở hàm sửa phiếu chờ
          const c = await n.pool.connect(), cau = await cauSua(ie, them);
          let kq;
          try {
            await c.query('BEGIN');
            await c.query("SELECT set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: nguoi, role: 'authenticated' })]);
            await c.query('SET LOCAL ROLE authenticated');
            try { kq = (await c.query(...cau)).rows[0].r; } catch (e) { kq = { ma: e.code, loi: e.message }; }
          } finally { await c.query('ROLLBACK'); c.release(); }
          const mo = !(nhom in nut.locked) && (nut.allowed || Object.keys(nut.locked).length > 0);
          if (mo) sang.add(nhom);
          if (mo !== (kq.changed === true)) lech.push(`${ai} / ${ten} / ${nhom}: ô ${mo ? 'mở' : `khoá (${nut.locked[nhom] ?? nut.reason})`} nhưng lưu ${kq.changed ? 'được' : `bị từ chối ${kq.ma} ${kq.loi}`}`);
        }
      }
    } finally { await n.batMotDuong(true); }
    if (lech.length) throw new Error(`Ô và việc lưu lệch nhau:\n${lech.join('\n')}`);
    expect([...sang].sort()).toEqual(['amount', 'cashbook', 'content', 'date', 'images', 'items']);
  });
});

describe('migration', () => {
  const tep = readdirSync('supabase/migrations').find((f) => f.endsWith('_thu_chi_sua_phieu_da_chi.sql'));
  const sql = readFileSync(`supabase/migrations/${tep}`, 'utf8').replaceAll('\r', '');
  const khoi = (ten) => sql.match(new RegExp(`^DO \\$${ten}\\$[\\s\\S]*?^\\$${ten}\\$;`, 'm'))[0];

  it('thân các hàm bị vá trong repo đúng bản đã ghim, chạy lại không đổi gì; thân lạ thì dừng, không đè', async () => {
    const c = await n.pool.connect();
    try {
      await c.query('BEGIN');
      // Chỉ trong giao dịch này, kiểm lần chạy lại ở đúng phiên bản trước bản vá kỳ hoa hồng.
      const truoc = readdirSync('supabase/migrations').find(f => f.endsWith('_admin_ky_kqkd_hoa_hong_moi_gioi.sql'));
      await c.query(thanHamSong('app_private.ie_revise_scope_delta_guard', { truoc }).sql);
      await c.query(khoi('va_than_ham'));
      const { rows: [{ dn }] } = await c.query("SELECT pg_get_functiondef('public.thu_chi_thao_tac_v1(uuid[])'::regprocedure) dn");
      await c.query(dn.replace('\nBEGIN\n', '\nBEGIN\n  -- bản sửa nóng\n'));
      await expect(c.query(khoi('va_than_ham'))).rejects.toMatchObject({ code: '55000' });
    } finally { await c.query('ROLLBACK'); c.release(); }
  });
});

it('sau mọi ca: mỗi phiếu Đã chi có đúng một bút toán sống, khớp số tiền và sổ; không có lỗi nào bị nuốt', async () => {
  expect(n.loiNuot).toEqual([]);
  const { rows } = await n.pool.query(`SELECT e.code, e.posting_status, e.total_amount FROM public.income_expenses e WHERE
    (SELECT count(*) FROM public.income_expense_postings p WHERE p.voucher_id=e.id AND p.event_kind='POSTING' AND NOT EXISTS (SELECT 1 FROM public.income_expense_postings r WHERE r.reversal_of_id=p.id)
      AND p.id=e.active_posting_id_v2 AND p.account_id=e.account_id AND p.gross_amount=e.total_amount) <> (e.posting_status='POSTED')::int
    OR COALESCE((SELECT sum(l.signed_amount) FROM public.income_expense_posting_lines l JOIN public.income_expense_postings p ON p.id=l.posting_id WHERE p.voucher_id=e.id),0) <> CASE WHEN e.posting_status='POSTED' THEN CASE e.type WHEN 'EXPENSE' THEN -1 ELSE 1 END * e.total_amount ELSE 0 END`);
  expect(rows).toEqual([]);
  expect((await n.pool.query('SELECT 1 FROM app_private.ie_transition_authorization')).rowCount).toBe(0);
  expect((await n.pool.query('SELECT 1 FROM app_private.ie_flex_writer_xids')).rowCount).toBe(0);
});
