// Phiếu CHI sinh từ hồ sơ khác, qua lõi thu chi (20261224204938): hoa hồng, hoàn cọc khách trả phòng, hoàn tiền theo hoá đơn, tiền điện, chia lợi
// nhuận, hoàn cọc giữ chỗ. Chạy trên PostgreSQL thật; phiếu lập bằng đúng RPC màn hình gọi (mot-duong-thu-chi-ho-so.mjs).
//
// Điều cần giữ: chi, hoàn tác, chi lại, huỷ xong thì sổ về đúng số cũ VÀ hồ sơ gốc về đúng trạng thái, lập lại được. Không ghim câu chữ báo lỗi.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CHU, CTY, GIU_A, GIU_AB, LAP, NGOAI, SO_A, SO_B, lenh, maBam } from './mot-duong-thu-chi-nen.mjs';
import { SO_GIAO, SO_NHAN, moHoSo } from './mot-duong-thu-chi-ho-so.mjs';

vi.setConfig({ testTimeout: 30_000 });

let n;
beforeAll(async () => { n = await moHoSo(); }, 90_000);
afterAll(async () => { await n?.dong(); }, 60_000);

const xong = (r) => { expect(r.loi).toBeUndefined(); return r.ok; };
const chi = async (ie, so, nguoi) => lenh.chi(ie, so, { attachmentUrls: [await n.anh(nguoi)] });
const luocTat = async (viec) => { await n.batMotDuong(false); try { await viec(); } finally { await n.batMotDuong(true); } };
const DA_HUY = { duyet: 'CANCELLED', so: 'REVERSED' };
const CHUA_CHI = { duyet: 'UNAPPROVED', so: 'UNPOSTED', soQuy: null };

/** Lập phiếu rồi đưa vào Đã chi. Tiền điện và hoàn cọc giữ chỗ thì chính lúc lập đã ra tiền từ Sổ A. */
async function daChi(ten) {
  const truoc = await n.cacSo(), x = await n.nguon[ten]();
  const coc = ten === 'hoanKhach' ? { 'Sổ A': 2_000_000 } : ten === 'hoanGiuCho' ? { 'Sổ A': 1_000_000 } : ten === 'hoanHoaDon' ? { 'Sổ B': 900_000 } : {}; // tiền khách đã đóng trước đó
  const nen = Object.fromEntries(Object.entries(truoc).map(([so, t]) => [so, t + (coc[so] ?? 0)]));
  const tuTrong = ['dien', 'hoanGiuCho'].includes(ten);
  if (!tuTrong) xong(await n.bam(CHU, await chi(x.ie, SO_B, CHU)));
  expect(await n.phieu(x.ie)).toMatchObject({ duyet: 'APPROVED', so: 'POSTED', soQuy: tuTrong ? SO_A : SO_B });
  expect(await n.doiSo(nen)).toEqual({ [tuTrong ? 'Sổ A' : 'Sổ B']: -x.tien });
  return { ...x, nen, so: tuTrong ? 'Sổ A' : 'Sổ B' };
}

describe('nguồn hoàn tác được: chi, hoàn tác, chi lại từ sổ khác, huỷ', () => {
  // [nguồn, cách huỷ, hồ sơ khi đã chi, khi vừa hoàn tác, khi đã huỷ]. Hoa hồng: số phiếu còn sống. Hoàn khách: cọc hợp đồng còn giữ.
  it.each([
    ['hoa hồng', 'hoaHong', 'HOA_HONG', 1, 1, 0],
    ['hoàn cọc khách trả phòng', 'hoanKhach', 'HOAN_KHACH', 500_000, 2_000_000, 2_000_000],
    ['tiền điện', 'dien', 'THUONG', null, null, null],
  ])('%s', async (_, ten, mode, khiChi, khiHoanTac, khiHuy) => {
    const x = await daChi(ten);
    expect(await x.hoSo()).toEqual(khiChi);
    await n.bamDuoc(CHU, lenh.hoanTac(x.ie), x);
    expect(await n.phieu(x.ie)).toMatchObject(CHUA_CHI);
    expect(await n.doiSo(x.nen)).toEqual({});
    expect(await x.hoSo()).toEqual(khiHoanTac);

    const [so, tenSo] = x.so === 'Sổ A' ? [SO_B, 'Sổ B'] : [SO_A, 'Sổ A'];
    await n.bamDuoc(GIU_AB, await chi(x.ie, so, GIU_AB), x);
    expect(await n.doiSo(x.nen)).toEqual({ [tenSo]: -x.tien });
    expect(await x.hoSo()).toEqual(khiChi);

    expect(await n.bamDuoc(CHU, lenh.huy(x.ie), x)).toMatchObject({ mode, changed: true, pending: false, alsoCancelled: [], cancellationKind: 'CANCELLED_AFTER_POSTING' });
    expect(await n.phieu(x.ie)).toMatchObject(DA_HUY);
    expect(await n.butToan(x.ie)).toEqual([`POSTING ${-x.tien} ${x.so}`, `REVERSAL ${x.tien} ${x.so}`, `POSTING ${-x.tien} ${tenSo}`, `REVERSAL ${x.tien} ${tenSo}`]);
    expect(await n.doiSo(x.nen)).toEqual({});
    expect(await x.hoSo()).toEqual(khiHuy);
    // Huỷ rồi thì lập lại được từ hồ sơ gốc.
    expect(await x.lapLai()).not.toBe(x.ie);
  });
});

describe('nguồn chỉ huỷ, không hoàn tác', () => {
  it.each([
    ['hoàn tiền hoá đơn', 'hoanHoaDon', CHU, 'HOAN_HOA_DON', 'CONSUMED', 'REVERSED'],
    ['chia lợi nhuận', 'loiNhuan', CHU, 'LOI_NHUAN', { cho: 0, daChia: 300_000 }, { cho: 0, daChia: 0 }],
    ['hoàn cọc giữ chỗ', 'hoanGiuCho', GIU_AB, 'HOAN_KHACH', 'PAID', 'PENDING'],
  ])('%s: hoàn tác bị từ chối, huỷ thì sổ và hồ sơ gốc cùng về', async (_, ten, nguoi, mode, khiChi, khiHuy) => {
    const x = await daChi(ten);
    expect(await x.hoSo()).toEqual(khiChi);
    await n.tuChoi('55000', nguoi, lenh.hoanTac(x.ie), x);
    expect(await n.bamDuoc(nguoi, lenh.huy(x.ie), x)).toMatchObject({ mode, changed: true, pending: false, cancellationKind: 'CANCELLED_AFTER_POSTING' });
    expect(await n.phieu(x.ie)).toMatchObject(DA_HUY);
    expect(await n.butToan(x.ie)).toEqual([`POSTING ${-x.tien} ${x.so}`, `REVERSAL ${x.tien} ${x.so}`]);
    expect(await n.doiSo(x.nen)).toEqual({});
    expect(await x.hoSo()).toEqual(khiHuy);
    // Huỷ lần nữa không trả tiền thêm, phiếu đã huỷ không chi lại được.
    expect(await n.bamDuoc(nguoi, lenh.huy(x.ie), x)).toMatchObject({ changed: false });
    expect(await n.doiSo(x.nen)).toEqual({});
    await n.tuChoi('55000', nguoi, await chi(x.ie, x.so === 'Sổ A' ? SO_A : SO_B, nguoi), x);
    expect(await x.lapLai()).not.toBe(x.ie);
  });

  it('hoàn cọc giữ chỗ: phiếu cọc gốc đã xử lý thì không huỷ được; huỷ phiếu hoàn không để sót quyền ghi', async () => {
    const x = await daChi('hoanGiuCho');
    await n.tuChoi('55000', CHU, lenh.huy(x.goc), x);
    xong(await n.bam(GIU_AB, lenh.huy(x.ie)));
    expect(await n.chay('SELECT count(*)::int c FROM app_private.reservation_settlement_write_tokens')).toEqual({ c: 0 });
    // Hoàn lại lần hai: đúng một lần tiền ra.
    await x.lapLai();
    expect(await x.hoSo()).toBe('PAID');
    expect(await n.doiSo(x.nen)).toEqual({ 'Sổ A': -x.tien });
  });
});

describe('huỷ khi chưa chi', () => {
  it.each([
    ['hoa hồng', 'hoaHong', 0], ['hoàn cọc khách trả phòng', 'hoanKhach', 2_000_000], ['hoàn tiền hoá đơn', 'hoanHoaDon', 'RELEASED'], ['chia lợi nhuận', 'loiNhuan', { cho: 0, daChia: 0 }],
  ])('%s: hồ sơ gốc được nhả, không sinh bút toán', async (_, ten, khiHuy) => {
    const x = await n.nguon[ten](), truoc = await n.cacSo();
    expect(await n.bamDuoc(CHU, lenh.huy(x.ie), x)).toMatchObject({ changed: true, cancellationKind: 'CANCELLED_UNPOSTED' });
    expect(await n.phieu(x.ie)).toMatchObject({ duyet: 'CANCELLED', so: 'UNPOSTED' });
    expect(await n.butToan(x.ie)).toEqual([]);
    expect(await n.doiSo(truoc)).toEqual({});
    expect(await x.hoSo()).toEqual(khiHuy);
  });
});

describe('ai được bấm', () => {
  it.each([['hoa hồng', 'hoaHong'], ['hoàn cọc khách trả phòng', 'hoanKhach'], ['hoàn tiền hoá đơn', 'hoanHoaDon'], ['tiền điện', 'dien'], ['hoàn cọc giữ chỗ', 'hoanGiuCho']])('%s đã chi: người không giữ sổ và người công ty khác không hoàn tác, không huỷ được', async (_, ten) => {
    const x = await daChi(ten);
    for (const nguoi of [LAP, NGOAI]) {
      const ma = nguoi === NGOAI ? 'P0002' : '42501';
      await n.tuChoi(ma, nguoi, lenh.huy(x.ie), x);
      // Nguồn không có Hoàn tác thì từ chối vì loại phiếu, trước khi xét người.
      await n.tuChoi(nguoi === LAP && ['hoanHoaDon', 'hoanGiuCho'].includes(ten) ? '55000' : ma, nguoi, lenh.hoanTac(x.ie), x);
    }
  });

  it('chia lợi nhuận: người không có quyền xem lợi nhuận coi như không có phiếu; chi thì phải đúng sổ đã lập', async () => {
    const x = await n.nguon.loiNhuan();
    for (const nguoi of [GIU_AB, GIU_A, NGOAI]) {
      await n.tuChoi('P0002', nguoi, await chi(x.ie, SO_B, nguoi), x);
      await n.tuChoi('P0002', nguoi, lenh.huy(x.ie), x);
    }
    // Chủ giữ thêm một sổ khác thì vẫn phải chi từ sổ đã lập.
    await n.pool.query(`INSERT INTO public.cashbook_possession_bindings(organization_id,cashbook_id,membership_id,possession_kind,valid_from)
      SELECT organization_id,$1,id,'CUSTODIAN','2020-01-01' FROM public.organization_memberships WHERE user_id=$2 AND organization_id=$3`, [SO_NHAN, CHU, CTY]);
    expect(xong(await n.bam(CHU, lenh.thaoTac(x.ie)))[0].pay).toMatchObject({ allowed: true, lockedCashbookId: SO_B });
    await n.tuChoi('55000', CHU, await chi(x.ie, SO_NHAN, CHU), x);
    xong(await n.bam(CHU, await chi(x.ie, SO_B, CHU)));
  });

  it('hoàn cọc giữ chỗ: chủ công ty không giữ sổ đó cũng không huỷ được', async () => {
    const x = await daChi('hoanGiuCho');
    await n.tuChoi('42501', CHU, lenh.huy(x.ie), x);
  });

  it('người lập phiếu có quyền huỷ nhưng không giữ sổ đã ra tiền thì không huỷ, không hoàn tác được; chủ công ty thì được', async () => {
    const x = await n.nguon.hoaHong(GIU_AB), truoc = await n.cacSo();
    xong(await n.bam(GIU_A, await chi(x.ie, SO_GIAO, GIU_A)));
    expect(await n.doiSo(truoc)).toEqual({ 'Sổ người giao': -x.tien });
    for (const cau of [lenh.huy(x.ie), lenh.hoanTac(x.ie)]) await n.tuChoi('42501', GIU_AB, cau, x);
    await n.bamDuoc(CHU, lenh.huy(x.ie), x);
    expect(await n.doiSo(truoc)).toEqual({});
  });
});

describe('chi nhiều phiếu khác nguồn', () => {
  const loat = async () => [await n.nguon.hoaHong(), await n.nguon.hoanKhach(), await n.nguon.hoanHoaDon()];
  const mo = async (ds, nguoi) => ({ attachmentUrls: [await n.anh(nguoi)], expectedTotal: ds.reduce((t, x) => t + x.tien, 0) });

  it('cùng thành: sổ ra đúng tổng, hồ sơ gốc của từng phiếu đổi theo', async () => {
    const ds = await loat(), truoc = await n.cacSo(), tong = 750_000 + 1_500_000 + 300_000;
    const kq = await n.bamDuoc(CHU, lenh.chiNhieu(ds.map((x) => x.ie), SO_B, await mo(ds, CHU)), ds[0]);
    expect(kq).toMatchObject({ count: 3, total: tong });
    expect(await n.doiSo(truoc)).toEqual({ 'Sổ B': -tong });
    expect(await Promise.all(ds.map((x) => x.hoSo()))).toEqual([1, 500_000, 'CONSUMED']);
    for (const x of ds) expect(await n.butToan(x.ie)).toEqual([`POSTING ${-x.tien} Sổ B`]);
  });

  it('một phiếu không chi được từ sổ đang chọn thì cả loạt đứng yên, hồ sơ gốc cũng vậy', async () => {
    const lanh = await loat(), luong = await n.bangLuong(), hoa = await n.hoaDon(900_000);
    // Lương đã trừ tiền phòng phải chi từ Sổ B, mà loạt này chọn Sổ A.
    const ie = xong(await n.bam(CHU, await luong.tra(CHU, 1_000_000, SO_B, { rentInvoiceId: hoa, rentAmount: 400_000 }))).voucherId;
    xong(await n.bam(CHU, lenh.hoanTac(ie)));
    const ds = [...lanh, { ie, tien: 1_400_000, hoSo: luong.hoSo }], hoSoTruoc = await Promise.all(ds.map((x) => x.hoSo()));
    await n.tuChoi('55000', GIU_AB, lenh.chiNhieu(ds.map((x) => x.ie), SO_A, await mo(ds, GIU_AB)), ds[0]);
    for (const x of ds) expect(await n.phieu(x.ie)).toMatchObject(CHUA_CHI);
    expect(await Promise.all(ds.map((x) => x.hoSo()))).toEqual(hoSoTruoc);
  });

  it('có phiếu người bấm không được thấy (chia lợi nhuận) thì không phiếu nào được chi; cùng mã khác nội dung bị từ chối', async () => {
    const ds = await loat(), kin = await n.nguon.loiNhuan();
    await n.tuChoi('P0002', GIU_AB, lenh.chiNhieu([...ds.map((x) => x.ie), kin.ie], SO_B, { attachmentUrls: [await n.anh(GIU_AB)] }), ds[0]);
    for (const x of ds) expect(await n.phieu(x.ie)).toMatchObject(CHUA_CHI);
    const idempotencyKey = maBam(), them = { ...await mo(ds, CHU), idempotencyKey };
    xong(await n.bam(CHU, lenh.chiNhieu(ds.map((x) => x.ie), SO_B, them)));
    const khac = await n.nguon.hoaHong();
    await n.tuChoi('23505', CHU, lenh.chiNhieu([khac.ie], SO_B, { attachmentUrls: them.attachmentUrls, idempotencyKey }), khac);
  });
});

describe('công tắc tắt: giữ luật cũ', () => {
  it.each([['hoa hồng', 'hoaHong', 1, 0], ['hoàn cọc khách trả phòng', 'hoanKhach', 500_000, 2_000_000]])('%s: hoàn tác giữ dấu duyệt nên hồ sơ gốc chưa đổi; chi lại rồi huỷ thì sổ và hồ sơ cùng về', (_, ten, khiChi, khiHuy) => luocTat(async () => {
    const x = await daChi(ten);
    await n.bamDuoc(CHU, lenh.hoanTac(x.ie), x);
    expect(await n.phieu(x.ie)).toMatchObject({ duyet: 'APPROVED', so: 'REVERSED' });
    expect(await n.doiSo(x.nen)).toEqual({});
    expect(await x.hoSo()).toEqual(khiChi);
    await n.bamDuoc(CHU, await chi(x.ie, SO_B, CHU), x);
    expect(await n.doiSo(x.nen)).toEqual({ 'Sổ B': -x.tien });
    await n.bamDuoc(CHU, lenh.huy(x.ie), x);
    expect(await n.doiSo(x.nen)).toEqual({});
    expect(await x.hoSo()).toEqual(khiHuy);
  }));

  it('phiếu chờ của hồ sơ khác: người giữ sổ mà không có quyền duyệt thì chưa chi được', () => luocTat(async () => {
    const x = await n.nguon.hoaHong();
    await n.tuChoi('42501', GIU_A, await chi(x.ie, SO_A, GIU_A), x);
  }));

  it('người lập huỷ được phiếu tay dù không giữ sổ, nhưng phiếu máy sinh thì không', async () => {
    const may = await n.nguon.hoaHong(GIU_AB), tay = { ie: xong(await n.lap({ nguoi: GIU_AB, tien: 200_000 })).id }, truoc = await n.cacSo();
    for (const x of [may, tay]) xong(await n.bam(GIU_A, await chi(x.ie, SO_GIAO, GIU_A)));
    // Công tắc bật thì cả hai đều phải là người giữ sổ.
    await n.tuChoi('42501', GIU_AB, lenh.huy(tay.ie), tay);
    await luocTat(async () => {
      await n.tuChoi('42501', GIU_AB, lenh.huy(may.ie), may);
      await n.bamDuoc(GIU_AB, lenh.huy(tay.ie), tay);
    });
    expect(await n.doiSo(truoc)).toEqual({ 'Sổ người giao': -may.tien });
  });
});
