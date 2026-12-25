// Hành vi của lõi thu chi (20261224204938): Chi, Chi nhiều, Hoàn tác, Huỷ và câu trả lời «nút nào bấm được», chạy trên PostgreSQL
// thật với RPC, trigger và RLS thật lấy từ repo. Nền dựng ở mot-duong-thu-chi-nen.mjs; nhiều phiên cùng lúc ở
// ghi-so-khoa-cong-ty-truoc-sql.test.mjs.
//
// Test bám hợp đồng: mã lỗi, trạng thái phiếu, bút toán, số dư. Không ghim câu chữ báo lỗi.
// Phiếu ở đây là phiếu lập tay. Phiếu của nguồn khác có test riêng: lương (mot-duong-thu-chi-luong-sql), hoa hồng, hoàn khách, điện nước, chia lợi nhuận
// (mot-duong-thu-chi-nguon-chi-sql), phiếu THU, bỏ cọc, bàn giao (mot-duong-thu-chi-thu-ban-giao-sql).
import { readFileSync, readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CHU, CTY, GIU_A, GIU_AB, LAP, NGOAI, NGUONG, SO_A, SO_B, SO_KHAC, SO_KHOA, SO_SAP_CHOT, TOA, homNay, lenh, maBam, moNen } from './mot-duong-thu-chi-nen.mjs';
import { thanHamSong } from '../lib/than-ham-song.mjs';

const CHUA_CHI = { duyet: 'UNAPPROVED', so: 'UNPOSTED', xem: 'PENDING', soQuy: null };
const daChi = (soQuy) => ({ duyet: 'APPROVED', so: 'POSTED', soQuy });
const TIEN = 200_000; // dưới mức cảnh báo

// Máy đang nặng thì một ca có thể chạm trần 5 giây mặc định; ca nào treo thật vẫn dừng ở statement_timeout 10 giây của cụm.
vi.setConfig({ testTimeout: 30_000 });

let n;
beforeAll(async () => { n = await moNen(); await n.batMotDuong(true); }, 60_000);
afterAll(async () => { await n?.dong(); }, 60_000);

const lapXong = async (them) => { const r = await n.lap({ tien: TIEN, ...them }); expect(r.loi).toBeUndefined(); return r.ok.id; };
const xong = (r) => { expect(r.loi).toBeUndefined(); return r.ok; };
/** Chạy `viec` với công tắc tắt rồi bật lại. */
const luocTat = async (viec) => { await n.batMotDuong(false); try { await viec(); } finally { await n.batMotDuong(true); } };
/** Phiếu chi từ «Sổ sắp chốt», rồi sổ chốt luôn ngày đó. Sổ đã chốt thì không mở lại được, nên mỗi lần gọi lùi mốc chốt ra sau hai ngày. */
let ngayChot = -30;
async function chiRoiChot() {
  const ie = await lapXong(), ngay = homNay(ngayChot += 2);
  xong(await n.bam(GIU_AB, lenh.chi(ie, SO_SAP_CHOT, { postedOn: ngay })));
  await n.pool.query('UPDATE public.accounts SET lock_date=$2 WHERE id=$1', [SO_SAP_CHOT, ngay]);
  return ie;
}
/** Lời gọi bị từ chối bằng đúng mã đó, và không để lại dấu vết nào trên phiếu, bút toán, số dư. */
async function biTuChoi(ma, nguoi, ie, cau, so = SO_A) {
  const truoc = [await n.phieu(ie), await n.butToan(ie), await n.soDu(so)];
  const r = await n.bam(nguoi, cau);
  expect(r, r.loi).toMatchObject({ ma });
  expect([await n.phieu(ie), await n.butToan(ie), await n.soDu(so)]).toEqual(truoc);
  return r;
}

describe('công tắc một đường thu chi', () => {
  it('tắt: chi phiếu chờ duyệt vẫn đòi quyền duyệt', () => luocTat(async () => {
    const ie = await lapXong({ tien: NGUONG * 2 });
    expect(await n.phieu(ie)).toMatchObject({ duyet: 'UNAPPROVED' });
    await biTuChoi('42501', GIU_A, ie, lenh.chi(ie, SO_A));
    expect(xong(await n.bam(GIU_AB, lenh.chi(ie, SO_A)))).toMatchObject({ approvalStatus: 'APPROVED', postingStatus: 'POSTED' });
  }));

  it('bật: người giữ sổ chi được mà không cần quyền duyệt, tiền rời đúng sổ đó đúng một lần', async () => {
    const ie = await lapXong(), [a, b] = [await n.soDu(SO_A), await n.soDu(SO_B)];
    expect(await n.phieu(ie)).toMatchObject(CHUA_CHI);
    const kq = xong(await n.bam(GIU_A, lenh.chi(ie, SO_A)));
    expect(kq).toMatchObject({ voucherId: ie, approvalStatus: 'APPROVED', postingStatus: 'POSTED', approvalVersion: 2, postingVersion: 2, warnings: [] });
    expect(kq.postingId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await n.phieu(ie)).toMatchObject(daChi(SO_A));
    expect(await n.butToan(ie)).toEqual([`POSTING ${-TIEN} Sổ A`]);
    expect([await n.soDu(SO_A), await n.soDu(SO_B)]).toEqual([a - TIEN, b]);
  });

  it('bật: cửa Duyệt cũ từ chối phiếu chi', async () => {
    const ie = await lapXong();
    await biTuChoi('55000', GIU_AB, ie, ['SELECT to_jsonb(public.approve_income_expense_v2($1,1,$2)) r', [ie, maBam()]]);
  });
});

describe('ảnh chứng từ', () => {
  it('phiếu không có ảnh thì không chi được, dù công tắc tắt hay bật; đưa ảnh vào lúc bấm Chi thì được và ảnh ở lại trên phiếu', async () => {
    await luocTat(async () => { const ie = await lapXong({ tien: NGUONG * 2, anh: 0 }); await biTuChoi('55000', GIU_AB, ie, lenh.chi(ie, SO_A)); });
    const ie = await lapXong({ anh: 0 });
    await biTuChoi('55000', GIU_AB, ie, lenh.chi(ie, SO_A));
    xong(await n.bam(GIU_AB, lenh.chi(ie, SO_A, { attachmentUrls: [await n.anh(GIU_AB)] })));
    expect(await n.phieu(ie)).toMatchObject({ ...daChi(SO_A), anh: 1 });
  });

  it('địa chỉ ảnh không có thật trong kho, hoặc trỏ ra ngoài kho, thì không chi được', async () => {
    const ie = await lapXong({ anh: 0 }), that = await n.anh(GIU_AB);
    for (const url of [that.replace(/\d+\.jpg$/, 'khong-co.jpg'), that.replace('.supabase.co', '.vi-du.test'), 'https://vi-du.test/anh.jpg']) {
      await biTuChoi('22023', GIU_AB, ie, lenh.chi(ie, SO_A, { attachmentUrls: [url] }));
    }
    expect(await n.phieu(ie)).toMatchObject({ ...CHUA_CHI, anh: 0 });
  });

  it('người tự ghi khoản đã trả: đủ ảnh và giữ đúng sổ đã chọn thì vào Đã chi ngay; thiếu một điều thì nằm ở Chưa chi, sổ trống', async () => {
    const duoc = await lapXong({ nguoi: GIU_A, so: SO_A });
    expect(await n.phieu(duoc)).toMatchObject(daChi(SO_A));
    expect(await n.butToan(duoc)).toEqual([`POSTING ${-TIEN} Sổ A`]);
    for (const them of [{ nguoi: GIU_A, so: SO_A, anh: 0 }, { nguoi: GIU_A, so: null }]) {
      const ie = await lapXong(them);
      expect(await n.phieu(ie)).toMatchObject(CHUA_CHI);
      expect(await n.butToan(ie)).toEqual([]);
    }
  });

  it('tự ghi với ngày chưa tới, hoặc lùi quá một năm: phiếu vẫn được lưu, nằm ở Chưa chi', async () => {
    for (const ngay of [homNay(3), homNay(-367)]) {
      const ie = await lapXong({ nguoi: GIU_A, so: SO_A, ngay });
      expect([await n.phieu(ie), await n.butToan(ie)]).toMatchObject([CHUA_CHI, []]);
    }
  });

  it('một ảnh dùng cho nhiều phiếu và nhiều lần chi: đúng một chứng từ gốc, các lần sau trỏ về nó', async () => {
    const ds = [await lapXong({ anh: 0 }), await lapXong({ anh: 0 }), await lapXong({ anh: 0 })];
    const url = await n.anh(GIU_AB);
    xong(await n.bam(GIU_AB, lenh.chiNhieu(ds.slice(0, 2), SO_A, { attachmentUrls: [url] })));
    xong(await n.bam(GIU_AB, lenh.chi(ds[2], SO_B, { attachmentUrls: [url] })));
    const { rows } = await n.pool.query(`SELECT l.evidence_id anh, l.relation_kind loai, l.inherited_from_link_id goc, l.id FROM public.income_expense_posting_evidence l
      JOIN public.income_expense_postings p ON p.id=l.posting_id WHERE p.voucher_id=ANY($1) ORDER BY l.relation_kind DESC`, [ds]);
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((r) => r.anh)).size).toBe(1);
    const goc = rows.filter((r) => r.loai === 'ORIGINAL');
    expect(goc).toHaveLength(1);
    expect(rows.filter((r) => r.loai !== 'ORIGINAL').map((r) => r.goc)).toEqual([goc[0].id, goc[0].id]);
  });
});

describe('sổ quỹ', () => {
  it('sổ đã chốt: ngày chi trong kỳ chốt bị từ chối, ngày sau kỳ chốt thì được', async () => {
    const ie = await lapXong({ ngay: homNay(-30) });
    await biTuChoi('55000', GIU_AB, ie, lenh.chi(ie, SO_KHOA, { postedOn: homNay(-20) }), SO_KHOA);
    xong(await n.bam(GIU_AB, lenh.chi(ie, SO_KHOA, { postedOn: homNay(-19) })));
    expect(await n.phieu(ie)).toMatchObject(daChi(SO_KHOA));
  });

  it('chỉ người đang giữ sổ chi được từ sổ đó, chủ công ty không giữ sổ cũng không', async () => {
    const ie = await lapXong();
    await biTuChoi('42501', LAP, ie, lenh.chi(ie, SO_A));
    await biTuChoi('42501', GIU_A, ie, lenh.chi(ie, SO_B), SO_B);
    await biTuChoi('42501', CHU, ie, lenh.chi(ie, SO_A));
    // Đã trao sổ cho người khác thì thôi quyền chi từ sổ đó.
    const giu = `FROM public.organization_memberships m WHERE m.id=b.membership_id AND m.user_id='${GIU_A}' AND b.cashbook_id='${SO_A}'`;
    await n.pool.query(`UPDATE public.cashbook_possession_bindings b SET valid_to=now()-interval '1 minute' ${giu}`);
    try { await biTuChoi('42501', GIU_A, ie, lenh.chi(ie, SO_A)); } finally { await n.pool.query(`UPDATE public.cashbook_possession_bindings b SET valid_to=NULL ${giu}`); }
    xong(await n.bam(GIU_A, lenh.chi(ie, SO_A)));
  });

  it('không chi được phiếu của công ty này từ sổ của công ty khác', async () => {
    const ie = await lapXong();
    const r = await n.bam(GIU_AB, lenh.chi(ie, SO_KHAC));
    expect(r.ok).toBeUndefined();
    expect([await n.phieu(ie), await n.soDu(SO_KHAC)]).toMatchObject([CHUA_CHI, 0]);
  });

  it('người công ty khác không thấy phiếu, không bấm được gì', async () => {
    const [cho, roi] = [await lapXong(), await lapXong()];
    xong(await n.bam(GIU_AB, lenh.chi(roi, SO_A)));
    const truoc = [await n.phieu(cho), await n.phieu(roi), await n.soDu(SO_A)];
    expect(xong(await n.bam(NGOAI, lenh.thaoTac(cho, roi)))).toEqual([]);
    for (const cau of [lenh.chi(cho, SO_KHAC), lenh.chi(cho, SO_A), lenh.chiNhieu([cho], SO_KHAC), lenh.hoanTac(roi), lenh.huy(cho), lenh.huy(roi)]) {
      expect((await n.bam(NGOAI, cau)).ma).toMatch(/^(P0002|42501)$/);
    }
    expect([await n.phieu(cho), await n.phieu(roi), await n.soDu(SO_A)]).toEqual(truoc);
  });
});

describe('cảnh báo vượt mức', () => {
  const canhBao = async (ie) => (await n.pool.query('SELECT ma, so_tien::int tien, nguoi_chi nguoi FROM app_private.thu_chi_canh_bao WHERE voucher_id=$1', [ie])).rows;
  const tin = async (ie) => (await n.pool.query("SELECT user_id u FROM public.notifications WHERE metadata->>'event'='THU_CHI_CANH_BAO' AND metadata->'voucher_ids' ? $1 ORDER BY user_id", [ie])).rows.map((r) => r.u);

  it('vượt mức vẫn chi đủ số, câu trả lời có VUOT_MUC, phiếu giữ cảnh báo và chủ công ty nhận tin', async () => {
    const tien = NGUONG + 1, ie = await lapXong({ tien }), truoc = await n.soDu(SO_A);
    expect(xong(await n.bam(GIU_A, lenh.chi(ie, SO_A))).warnings.map((w) => w.code)).toEqual(['VUOT_MUC']);
    expect(await n.soDu(SO_A)).toBe(truoc - tien);
    expect(await canhBao(ie)).toEqual([{ ma: 'VUOT_MUC', tien, nguoi: GIU_A }]);
    expect(await tin(ie)).toContain(CHU);
    expect(await tin(ie)).not.toContain(GIU_A);
    expect(xong(await n.bam(GIU_A, lenh.thaoTac(ie)))[0].warnings.map((w) => w.code)).toEqual(['VUOT_MUC']);
  });

  it('dưới mức, hoặc chủ công ty tự chi, thì không báo; người có quyền duyệt chi hộ thì vẫn báo', async () => {
    const [nho, lon, chiHo] = [await lapXong({ tien: NGUONG - 1 }), await lapXong({ tien: NGUONG * 3 }), await lapXong({ tien: NGUONG * 3 })];
    expect(xong(await n.bam(GIU_A, lenh.chi(nho, SO_A))).warnings).toEqual([]);
    expect(xong(await n.bam(CHU, lenh.chi(lon, SO_B))).warnings).toEqual([]);
    expect([...await canhBao(nho), ...await canhBao(lon), ...await tin(nho), ...await tin(lon)]).toEqual([]);
    expect(xong(await n.bam(GIU_AB, lenh.chi(chiHo, SO_A))).warnings.map((w) => w.code)).toEqual(['VUOT_MUC']);
    expect(await tin(chiHo)).toContain(CHU);
  });

  it('gửi tin hỏng: vẫn chi được, phiếu vẫn giữ cảnh báo, câu trả lời vẫn có VUOT_MUC', async () => {
    const ie = await lapXong({ tien: NGUONG * 2 });
    await n.pool.query("ALTER TABLE public.notifications ADD CONSTRAINT thu_hong_tin CHECK (metadata->>'event' IS DISTINCT FROM 'THU_CHI_CANH_BAO') NOT VALID");
    try { expect(xong(await n.bam(GIU_A, lenh.chi(ie, SO_A))).warnings.map((w) => w.code)).toEqual(['VUOT_MUC']); } finally { await n.pool.query('ALTER TABLE public.notifications DROP CONSTRAINT thu_hong_tin'); }
    expect(await canhBao(ie)).toEqual([{ ma: 'VUOT_MUC', tien: NGUONG * 2, nguoi: GIU_A }]);
    expect([await n.phieu(ie), await tin(ie)]).toMatchObject([daChi(SO_A), []]);
    expect(n.loiNuot.splice(0)).toHaveLength(1); // máy chủ có ghi lại là không gửi được
  });

  it('chi nhiều phiếu vượt mức trong một lần bấm: mỗi phiếu một cảnh báo, chủ công ty nhận một tin gộp', async () => {
    const ds = [await lapXong({ tien: NGUONG * 2 }), await lapXong({ tien: NGUONG * 3 })];
    const kq = xong(await n.bam(GIU_A, lenh.chiNhieu(ds, SO_A)));
    expect(kq).toMatchObject({ count: 2, total: NGUONG * 5 });
    expect(kq.results.map((r) => r.warnings.map((w) => w.code))).toEqual([['VUOT_MUC'], ['VUOT_MUC']]);
    const { rows } = await n.pool.query("SELECT (metadata->>'count')::int so, (metadata->>'amount')::numeric::int tien FROM public.notifications WHERE user_id=$1 AND metadata->>'event'='THU_CHI_CANH_BAO' AND metadata->'voucher_ids' ?| $2", [CHU, ds]);
    expect(rows).toEqual([{ so: 2, tien: NGUONG * 5 }]);
  });
});

describe('hoàn tác', () => {
  it('đưa phiếu về Chưa chi, sổ về đúng số cũ, rồi chi lại được từ sổ khác', async () => {
    const ie = await lapXong(), [a, b] = [await n.soDu(SO_A), await n.soDu(SO_B)];
    xong(await n.bam(GIU_AB, lenh.chi(ie, SO_A)));
    const kq = xong(await n.bam(GIU_AB, lenh.hoanTac(ie)));
    expect(kq).toMatchObject({ voucherId: ie, approvalStatus: 'UNAPPROVED', postingStatus: 'UNPOSTED', approvalVersion: 3, postingVersion: 3 });
    expect(await n.phieu(ie)).toMatchObject({ ...CHUA_CHI, anh: 1 });
    expect([await n.soDu(SO_A), await n.soDu(SO_B)]).toEqual([a, b]);
    xong(await n.bam(GIU_AB, lenh.chi(ie, SO_B)));
    expect(await n.phieu(ie)).toMatchObject(daChi(SO_B));
    expect([await n.soDu(SO_A), await n.soDu(SO_B)]).toEqual([a, b - TIEN]);
    expect((await n.butToan(ie)).sort()).toEqual([`POSTING ${-TIEN} Sổ A`, `POSTING ${-TIEN} Sổ B`, `REVERSAL ${TIEN} Sổ A`]);
  });

  it('người vừa chi tự hoàn tác được dù không có quyền đảo; người không giữ sổ thì không', async () => {
    const ie = await lapXong();
    xong(await n.bam(GIU_A, lenh.chi(ie, SO_A)));
    await biTuChoi('42501', LAP, ie, lenh.hoanTac(ie));
    expect(xong(await n.bam(GIU_A, lenh.hoanTac(ie)))).toMatchObject({ postingStatus: 'UNPOSTED' });
  });

  it('thiếu lý do, hoặc phiếu chưa chi, thì từ chối', async () => {
    const ie = await lapXong();
    await biTuChoi('55000', GIU_AB, ie, lenh.hoanTac(ie));
    xong(await n.bam(GIU_AB, lenh.chi(ie, SO_A)));
    await biTuChoi('22023', GIU_AB, ie, lenh.hoanTac(ie, { reason: 'nhầm' }));
  });

  it('sổ đã chốt sau khi chi: khoản nằm trong kỳ chốt không hoàn tác được', async () => {
    const ie = await chiRoiChot();
    await biTuChoi('55000', GIU_AB, ie, lenh.hoanTac(ie), SO_SAP_CHOT);
  });
});

describe('huỷ', () => {
  it('phiếu đã chi: tiền về đúng sổ, phiếu thành CANCELLED; huỷ lần nữa không đổi gì; phiếu đã huỷ không chi được', async () => {
    const ie = await lapXong(), truoc = await n.soDu(SO_A);
    xong(await n.bam(GIU_AB, lenh.chi(ie, SO_A)));
    expect(xong(await n.bam(GIU_AB, lenh.huy(ie)))).toMatchObject({ voucherId: ie, changed: true, pending: false, mode: 'THUONG' });
    expect(await n.phieu(ie)).toMatchObject({ duyet: 'CANCELLED', so: 'REVERSED' });
    expect((await n.butToan(ie)).sort()).toEqual([`POSTING ${-TIEN} Sổ A`, `REVERSAL ${TIEN} Sổ A`]);
    expect(await n.soDu(SO_A)).toBe(truoc);
    expect(xong(await n.bam(GIU_AB, lenh.huy(ie)))).toMatchObject({ changed: false });
    await biTuChoi('55000', GIU_AB, ie, lenh.chi(ie, SO_A));
  });

  it('phiếu chưa chi: người lập tự huỷ được, không sinh bút toán', async () => {
    const ie = await lapXong();
    await biTuChoi('42501', GIU_A, ie, lenh.huy(ie));
    expect(xong(await n.bam(LAP, lenh.huy(ie)))).toMatchObject({ changed: true });
    expect(await n.phieu(ie)).toMatchObject({ duyet: 'CANCELLED', so: 'UNPOSTED' });
    expect(await n.butToan(ie)).toEqual([]);
  });

  it('phiếu đã hoàn tác rồi huỷ: không trả tiền lần thứ hai', async () => {
    const ie = await lapXong(), truoc = await n.soDu(SO_A);
    xong(await n.bam(GIU_AB, lenh.chi(ie, SO_A)));
    xong(await n.bam(GIU_AB, lenh.hoanTac(ie)));
    xong(await n.bam(GIU_AB, lenh.huy(ie)));
    expect(await n.phieu(ie)).toMatchObject({ duyet: 'CANCELLED' });
    expect(await n.butToan(ie)).toHaveLength(2);
    expect(await n.soDu(SO_A)).toBe(truoc);
  });
});

describe('chi nhiều', () => {
  it('được cả loạt: mỗi phiếu một bút toán, tổng đúng', async () => {
    const ds = [await lapXong(), await lapXong({ tien: 150_000 }), await lapXong({ tien: 30_000 })], truoc = await n.soDu(SO_A);
    const kq = xong(await n.bam(GIU_AB, lenh.chiNhieu(ds, SO_A)));
    expect(kq).toMatchObject({ count: 3, total: TIEN + 180_000 });
    expect(kq.results.map((r) => r.voucherId).sort()).toEqual([...ds].sort());
    expect(new Set(kq.results.map((r) => r.postingId)).size).toBe(3);
    for (const ie of ds) expect(await n.phieu(ie)).toMatchObject(daChi(SO_A));
    expect(await n.soDu(SO_A)).toBe(truoc - TIEN - 180_000);
  });

  it.each([
    ['một phiếu thiếu ảnh', async () => lapXong({ anh: 0 })],
    ['một phiếu đã chi từ trước', async () => { const ie = await lapXong(); xong(await n.bam(GIU_AB, lenh.chi(ie, SO_B))); return ie; }],
    ['một phiếu đã huỷ', async () => { const ie = await lapXong(); xong(await n.bam(LAP, lenh.huy(ie))); return ie; }],
  ])('%s: không phiếu nào trong loạt được chi', async (_, phieuHong) => {
    const lanh = [await lapXong(), await lapXong()], ds = [...lanh, await phieuHong()], truoc = [await n.soDu(SO_A), await n.soDu(SO_B)];
    expect(await n.bam(GIU_AB, lenh.chiNhieu(ds, SO_A))).toMatchObject({ ma: '55000' });
    for (const ie of lanh) { expect(await n.phieu(ie)).toMatchObject(CHUA_CHI); expect(await n.butToan(ie)).toEqual([]); }
    expect([await n.soDu(SO_A), await n.soDu(SO_B)]).toEqual(truoc);
  });

  it('tổng tiền khác số trên hộp (có phiếu vừa bị sửa): không phiếu nào được chi; đúng tổng thì chi', async () => {
    const ds = [await lapXong(), await lapXong({ tien: 150_000 })], truoc = await n.soDu(SO_A);
    expect(await n.bam(GIU_AB, lenh.chiNhieu(ds, SO_A, { expectedTotal: TIEN + 100_000 }))).toMatchObject({ ma: 'PT409' });
    for (const ie of ds) expect(await n.phieu(ie)).toMatchObject(CHUA_CHI);
    expect(await n.soDu(SO_A)).toBe(truoc);
    expect(xong(await n.bam(GIU_AB, lenh.chiNhieu(ds, SO_A, { expectedTotal: TIEN + 150_000 })))).toMatchObject({ count: 2, total: TIEN + 150_000 });
  });

  it('gửi lại cùng mã lần bấm: cùng câu trả lời, không chi thêm', async () => {
    const ds = [await lapXong(), await lapXong()], cau = lenh.chiNhieu(ds, SO_A);
    const dau = xong(await n.bam(GIU_AB, cau)), truoc = await n.soDu(SO_A);
    expect(xong(await n.bam(GIU_AB, cau))).toEqual(dau);
    expect(await n.soDu(SO_A)).toBe(truoc);
  });
});

describe('trả lương nhiều đợt', () => {
  // Cửa lập phiếu lương thật cần cả bảng lương nên không nằm trong nền; ở đây thay bằng hàm giả trả về phiếu đã lập sẵn, và ghi
  // đúng dòng thao tác mà hàm trả lương tra. Thân hàm trả lương là thân thật.
  const NV = LAP, KY = '2026-12-01';
  const ghiThaoTac = (ie, khoa) => n.pool.query(`INSERT INTO app_private.canonical_write_operations(organization_id,operation,subject_scope,actor_id,idempotency_key,payload_hash,subject_id,response_payload,completed_at)
    VALUES($1,'salary.payout.v1',$2,$3,$4,md5($4),$5,'{}',now())`, [CTY, `${NV}|${KY}`, CHU, khoa, ie]);
  const lapSan = (ie) => n.pool.query(`CREATE OR REPLACE FUNCTION public.salary_payout_v1(p_staff_id uuid, p_period_month date, p_take_home numeric, p_account_id uuid, p_voucher_date date, p_note text,
    p_idempotency_key text, p_rent_invoice_id uuid DEFAULT NULL, p_rent_amount numeric DEFAULT NULL) RETURNS json LANGUAGE sql AS $$ SELECT json_build_object('salary_voucher_id','${ie}') $$`);
  const tra = (khoa) => ['SELECT public.thu_chi_tra_luong_v1($1::jsonb) r', [JSON.stringify({ staffId: NV, periodMonth: KY, takeHome: TIEN, cashbookId: SO_B, paidOn: homNay(), idempotencyKey: khoa })]];

  it('kỳ còn một phiếu lương chưa chi thì không trả thêm; chi hoặc huỷ phiếu đó rồi mới trả tiếp; gửi lại lần đã xong vẫn trả đúng câu cũ', async () => {
    const [cu, moi] = [await lapXong(), await lapXong()], truoc = await n.soDu(SO_B);
    await ghiThaoTac(cu, maBam()); await ghiThaoTac(moi, maBam()); await lapSan(moi);
    await n.pool.query(`${thanHamSong('public.thu_chi_tra_luong_v1').sql}; GRANT EXECUTE ON FUNCTION public.thu_chi_tra_luong_v1(jsonb) TO authenticated`);
    const chan = await n.bam(CHU, tra('luong-dot-2'));
    expect(chan, chan.loi).toMatchObject({ ma: '55000' });
    expect(await n.phieu(moi)).toMatchObject(CHUA_CHI);
    expect(await n.soDu(SO_B)).toBe(truoc);

    xong(await n.bam(LAP, lenh.huy(cu)));
    const kq = xong(await n.bam(CHU, tra('luong-dot-2')));
    expect(kq.voucherId).toBe(moi);
    expect(await n.soDu(SO_B)).toBe(truoc - TIEN);

    const treo = await lapXong(); await ghiThaoTac(treo, maBam());
    expect(xong(await n.bam(CHU, tra('luong-dot-2')))).toEqual(kq);
    expect(await n.soDu(SO_B)).toBe(truoc - TIEN);
  });
});

describe('gửi lại và dữ liệu cũ', () => {
  it('cùng mã lần bấm: Chi, Hoàn tác, Huỷ đều trả đúng câu đã trả; cùng mã mà khác nội dung thì từ chối', async () => {
    const ie = await lapXong(), khac = await lapXong();
    const [chi, hoan, huy] = [lenh.chi(ie, SO_A), lenh.hoanTac(ie), lenh.huy(ie)];
    for (const cau of [chi, hoan, huy]) {
      const dau = xong(await n.bam(GIU_AB, cau)), truoc = [await n.phieu(ie), await n.butToan(ie)];
      expect(xong(await n.bam(GIU_AB, cau))).toEqual(dau);
      expect([await n.phieu(ie), await n.butToan(ie)]).toEqual(truoc);
    }
    const ma = JSON.parse(chi[1][0]).idempotencyKey;
    await biTuChoi('23505', GIU_AB, khac, lenh.chi(khac, SO_A, { idempotencyKey: ma }));
  });

  it('phiếu đã đổi so với lúc mở màn thì báo tải lại', async () => {
    const ie = await lapXong();
    await biTuChoi('PT409', GIU_AB, ie, lenh.chi(ie, SO_A, { expectedApprovalVersion: 9 }));
    xong(await n.bam(GIU_AB, lenh.chi(ie, SO_A, { expectedApprovalVersion: 1, expectedPostingVersion: 1 })));
    await biTuChoi('PT409', GIU_AB, ie, lenh.hoanTac(ie, { expectedPostingVersion: 1 }));
    await biTuChoi('PT409', GIU_AB, ie, lenh.huy(ie, { expectedPostingVersion: 1 }));
  });

  it('ngày chi ở tương lai hay lùi quá một năm, thiếu sổ, mã lần bấm hỏng, phiếu không có thật thì từ chối', async () => {
    const ie = await lapXong(), roi = await lapXong();
    xong(await n.bam(GIU_AB, lenh.chi(roi, SO_A)));
    for (const ngay of [1, -367]) await biTuChoi('22023', GIU_AB, ie, lenh.chi(ie, SO_A, { postedOn: homNay(ngay) }));
    for (const idempotencyKey of [null, 'ngan', 'co dau cach o giua', `x${'y'.repeat(200)}`]) {
      await biTuChoi('22023', GIU_AB, ie, lenh.chi(ie, SO_A, { idempotencyKey }));
      await biTuChoi('22023', GIU_AB, roi, lenh.hoanTac(roi, { idempotencyKey }));
      await biTuChoi('22023', GIU_AB, roi, lenh.huy(roi, { idempotencyKey }));
    }
    await biTuChoi('22023', GIU_AB, ie, lenh.chi(ie, null));
    expect(await n.bam(GIU_AB, lenh.chi(CTY, SO_A))).toMatchObject({ ma: 'P0002' });
  });
});

describe('nút trong thu_chi_thao_tac_v1 khớp với việc bấm thật', () => {
  // Với mỗi người và mỗi phiếu: hỏi nút, rồi bấm thật trong giao dịch hoàn lại. Nút sáng phải bấm được, nút tối phải bị từ chối.
  const TRANG_THAI = {
    CHUA_CHI: () => lapXong(),
    'CHUA_CHI, thiếu ảnh': () => lapXong({ anh: 0 }),
    'CHUA_CHI, vừa hoàn tác': async () => { const ie = await lapXong(); xong(await n.bam(GIU_A, lenh.chi(ie, SO_A))); xong(await n.bam(GIU_A, lenh.hoanTac(ie))); return ie; },
    'DA_CHI từ sổ A do người giữ một sổ chi': async () => { const ie = await lapXong(); xong(await n.bam(GIU_A, lenh.chi(ie, SO_A))); return ie; },
    'DA_CHI từ sổ A do người khác chi': async () => { const ie = await lapXong(); xong(await n.bam(GIU_AB, lenh.chi(ie, SO_A))); return ie; },
    'DA_CHI từ sổ B': async () => { const ie = await lapXong({ nguoi: GIU_A }); xong(await n.bam(GIU_AB, lenh.chi(ie, SO_B))); return ie; },
    'DA_CHI từ sổ đã chốt': chiRoiChot,
    'DA_CHI, ngày phiếu trong kỳ sổ đã chốt nhưng chi sau ngày chốt': async () => { const ie = await lapXong({ ngay: homNay(-60) }); xong(await n.bam(GIU_AB, lenh.chi(ie, SO_SAP_CHOT))); return ie; },
    DA_HUY: async () => { const ie = await lapXong(); xong(await n.bam(LAP, lenh.huy(ie))); return ie; },
  };
  const NGUOI = { chủ: CHU, 'giữ hai sổ': GIU_AB, 'giữ một sổ': GIU_A, 'người lập': LAP };

  async function thu(nguoi, cau) {
    const c = await n.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: nguoi, role: 'authenticated' })]);
      await c.query('SET LOCAL ROLE authenticated');
      try { const { rows } = await c.query(...cau); return { ok: rows[0].r }; } catch (e) { return { ma: e.code, loi: e.message }; }
    } finally { await c.query('ROLLBACK'); c.release(); }
  }

  it.each([['tắt', false], ['bật', true]])('công tắc %s', async (_, bat) => {
    const phieu = {};
    for (const [ten, lam] of Object.entries(TRANG_THAI)) phieu[ten] = await lam();
    const anh = await n.anh(GIU_AB), lech = [], sang = new Set();
    await n.batMotDuong(bat);
    try {
      for (const [ai, nguoi] of Object.entries(NGUOI)) {
        const nut = xong(await n.bam(nguoi, lenh.thaoTac(...Object.values(phieu))));
        expect(nut).toHaveLength(Object.keys(phieu).length);
        for (const [ten, ie] of Object.entries(phieu)) {
          const v = nut.find((x) => x.voucherId === ie);
          expect(v.state).toBe(ten.split(',')[0].split(' ')[0]);
          expect(v.pay.hasImage).toBe(!ten.includes('thiếu ảnh'));
          // Sổ thử: chủ giữ sổ B, người lập không giữ sổ nào nên thử đại sổ A.
          const bam = { pay: lenh.chi(ie, nguoi === CHU ? SO_B : SO_A, { attachmentUrls: [anh] }), undo: lenh.hoanTac(ie), cancel: lenh.huy(ie) };
          for (const [viec, cau] of Object.entries(bam)) {
            const kq = await thu(nguoi, cau), duoc = kq.ok !== undefined && kq.ok.changed !== false;
            if (v[viec].allowed) sang.add(viec); else expect(v[viec].reason, `${ai} / ${ten} / ${viec}: nút tối phải kèm lý do`).toBeTruthy();
            if (duoc !== v[viec].allowed) lech.push(`${ai} / ${ten} / ${viec}: nút ${v[viec].allowed ? 'sáng' : `tối (${v[viec].reason})`} nhưng bấm ${duoc ? 'được' : `bị từ chối ${kq.ma} ${kq.loi}`}`);
          }
        }
      }
    } finally { await n.batMotDuong(true); }
    if (lech.length) throw new Error(`Nút và việc bấm lệch nhau:\n${lech.join('\n')}`);
    expect([...sang].sort()).toEqual(['cancel', 'pay', 'undo']);
  });
});

// Migration chép thân chín cửa cũ sang app_private.cu_<tên>. Công tắc tắt thì cửa cũ phải chạy đúng bản chép đó.
describe('chín cửa cũ', () => {
  const dauVao = (ie) => [JSON.stringify({ subjectId: ie })];
  const CUA = [
    ['approve_and_post_income_expense_v2', dauVao],
    ['post_approved_income_expense_v2', dauVao],
    ['reverse_posted_income_expense_v2', (ie) => [ie, SO_A, homNay(), 'chi nhầm sổ quỹ', maBam()]],
    ['cancel_income_expense_flex_v1', (ie) => [ie, 'lập trùng phiếu', null, null]],
    ['ie_compat_cancel_v2', (ie) => [[ie], 'lập trùng phiếu']],
    ['cancel_unposted_income_expense_v2', (ie) => [ie, 1, 1, 'lập trùng phiếu', maBam()]],
    ['cancel_income_expense_v1', (ie) => [ie, 'lập trùng phiếu']],
    ['cancel_utility_bill', (ie) => [ie]],
    ['cancel_period_fee', (ie) => [ie]],
  ];
  /** Chạy trong giao dịch hoàn lại, bản chép thân cũ đã bị thay bằng một câu báo lỗi nhận ra được. */
  async function goiCua(ten, tham) {
    const c = await n.pool.connect();
    try {
      await c.query('BEGIN');
      const { rows: [h] } = await c.query(`SELECT pg_get_functiondef(p.oid) dn, p.prosrc than FROM pg_proc p
        WHERE p.pronamespace='app_private'::regnamespace AND p.proname=$1`, [`cu_${ten}`]);
      await c.query(h.dn.replace(h.than, () => "\nBEGIN RAISE EXCEPTION 'THÂN CŨ'; END\n").replace(/LANGUAGE sql/i, 'LANGUAGE plpgsql'));
      await c.query("SELECT set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: GIU_AB, role: 'authenticated' })]);
      try { await c.query(`SELECT public.${ten}(${tham.map((_, i) => `$${i + 1}`).join(',')})`, tham); return 'chạy'; } catch (e) { return e.message; }
    } finally { await c.query('ROLLBACK'); c.release(); }
  }

  it.each(CUA)('%s: tắt thì vào thân cũ, bật thì không', async (ten, tham) => {
    const ie = await lapXong();
    await luocTat(async () => { expect(await goiCua(ten, tham(ie))).toBe('THÂN CŨ'); });
    expect(await goiCua(ten, tham(ie))).not.toBe('THÂN CŨ');
  });

  it('thân trên máy chủ khác bản đã rà thì migration dừng, không đè', async () => {
    const thuMuc = 'supabase/migrations', tep = readdirSync(thuMuc).find((f) => f.endsWith('_mot_duong_thu_chi.sql'));
    const khoi = readFileSync(`${thuMuc}/${tep}`, 'utf8').match(/^DO \$giu_cua_cu\$[\s\S]*?^\$giu_cua_cu\$;/m)[0];
    const doiTen = 'ALTER FUNCTION app_private.cu_cancel_utility_bill(uuid) RENAME TO cu_doi_ten_de_thu';
    for (const [dau, sql] of [['chưa có bản chép', doiTen], ['đã có bản chép', 'SELECT 1']]) {
      const c = await n.pool.connect();
      try {
        await c.query('BEGIN');
        await c.query(khoi); // chạy lại trên bản vừa áp thì không kêu
        const { rows: [{ dn }] } = await c.query("SELECT pg_get_functiondef('public.cancel_utility_bill(uuid)'::regprocedure) dn");
        await c.query(sql);
        await c.query(dn.replace('\nBEGIN\n', '\nBEGIN\n  -- bản sửa nóng\n'));
        await expect(c.query(khoi), dau).rejects.toMatchObject({ code: '55000' });
      } finally { await c.query('ROLLBACK'); c.release(); }
    }
  });
});

it('không có lỗi nào bị nuốt trong lúc báo tin, và sổ quỹ bằng tổng các phiếu Đã chi', async () => {
  expect(n.loiNuot).toEqual([]);
  const { rows } = await n.pool.query(`SELECT a.id FROM public.accounts a WHERE a.organization_id=$1 AND
    COALESCE((SELECT sum(l.signed_amount) FROM public.income_expense_posting_lines l WHERE l.account_id=a.id),0)
    <> -COALESCE((SELECT sum(e.total_amount) FROM public.income_expenses e WHERE e.account_id=a.id AND e.building_id=$2 AND e.posting_status='POSTED'),0)`, [CTY, TOA]);
  expect(rows).toEqual([]);
});
