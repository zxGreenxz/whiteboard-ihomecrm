// Lõi thu chi (20261224204938) khi nhiều người bấm cùng lúc: nhiều KẾT NỐI PostgreSQL thật. PGlite chỉ có một phiên nên không
// bao giờ thấy khoá chéo.
//
// Luật đang canh, đặt ra từ 20261222073146 và giữ nguyên ở lõi mới: mọi thao tác tiền khoá PHIẾU, rồi CÔNG TY, rồi mới tới sổ quỹ,
// bút toán, chứng từ. Nhờ vậy các lần bấm trong một công ty xếp hàng, không chờ chéo nhau (40P01), không ghi hai lần. Trước
// 22/12/2026 khoá công ty đứng SAU sổ quỹ và 24% lần chi song song của Hermes bị huỷ vì khoá chéo.
//
// Hàm, bảng, trigger lấy từ repo (mot-duong-thu-chi-nen.mjs). Mỗi ca chạy qua RPC mới hoặc qua tên cũ mà web bản cũ, app điện thoại và
// Hermes còn gọi. Hành vi khi chỉ có một phiên: mot-duong-thu-chi-sql.test.mjs.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { thanHamSong } from '../lib/than-ham-song.mjs';
import { CTY, GIU_A, GIU_AB, LAP, NGOAI, NGUONG, SO_A, SO_B, SO_KHAC, SO_SAP_CHOT, homNay, id, lenh, maBam, moNen } from './mot-duong-thu-chi-nen.mjs';

// Máy đang nặng thì một ca có thể chạm trần 5 giây mặc định; ca nào treo thật vẫn dừng ở statement_timeout 10 giây của cụm.
vi.setConfig({ testTimeout: 30_000 });

const TIEN = 200_000, KHOA_CHEO = '40P01';
let n;
beforeAll(async () => { n = await moNen(); await n.batMotDuong(true); }, 60_000);
afterAll(async () => { await n?.dong(); }, 60_000);

const lapXong = async (them) => { const r = await n.lap({ tien: TIEN, ...them }); expect(r.loi).toBeUndefined(); return r.ok.id; };
const lapChi = async (so = SO_A, them) => { const ie = await lapXong(them); xong(await n.bam(GIU_AB, lenh.chi(ie, so))); return ie; };
const xong = (r) => { expect(r.loi).toBeUndefined(); return r.ok; };

const cungLuc = (...a) => n.cungLuc(...a);
const giuPhieu = (...ds) => ['SELECT 1 FROM public.income_expenses WHERE id=ANY($1) ORDER BY id FOR UPDATE', [ds]];
const giuSo = (...ds) => ['SELECT 1 FROM public.accounts WHERE id=ANY($1) ORDER BY id FOR UPDATE', [ds]];
const giuAnh = (...ds) => [`SELECT 1 FROM public.finance_evidence_objects WHERE id IN (SELECT le.evidence_id FROM public.income_expense_posting_evidence le JOIN public.income_expense_postings p ON p.id=le.posting_id
  WHERE p.voucher_id=ANY($1)) FOR UPDATE`, [ds]];
const ma = (kq) => kq.map((r) => r.ma ?? 'ok');

/** Số dư hai sổ trước ca; gọi lại để biết mỗi sổ đổi bao nhiêu. */
async function moc(...so) { const dau = await Promise.all(so.map(n.soDu)); return async () => Promise.all(so.map(async (s, i) => (await n.soDu(s)) - dau[i])); }

/** Luật chung sau mọi ca: mỗi phiếu có nhiều nhất một bút toán đang sống, khớp trạng thái phiếu; mỗi bút toán bị đảo nhiều nhất một lần. */
async function soSachSach() {
  const { rows } = await n.pool.query(`SELECT e.code, e.approval_status a, e.posting_status p, v.song, v.dao_hai_lan, v.tong FROM public.income_expenses e,
    LATERAL (SELECT count(*) FILTER (WHERE p.event_kind='POSTING' AND NOT EXISTS (SELECT 1 FROM public.income_expense_postings r WHERE r.reversal_of_id=p.id))::int song,
      (count(*) FILTER (WHERE p.event_kind='REVERSAL') - count(DISTINCT p.reversal_of_id))::int dao_hai_lan,
      COALESCE(sum((SELECT sum(l.signed_amount) FROM public.income_expense_posting_lines l WHERE l.posting_id=p.id)),0)::int tong
      FROM public.income_expense_postings p WHERE p.voucher_id=e.id) v
    WHERE v.dao_hai_lan<>0 OR v.song <> (e.posting_status='POSTED')::int OR v.tong <> CASE WHEN e.posting_status='POSTED' THEN -e.total_amount ELSE 0 END
      OR (e.posting_status='POSTED') <> (e.approval_status='APPROVED' AND e.posting_status<>'REVERSED' AND e.posting_status<>'UNPOSTED')`);
  expect(rows).toEqual([]);
}

describe('cùng một phiếu', () => {
  it('hai người chi cùng lúc: một người được, người kia biết phiếu đã vào sổ, đúng một bút toán', async () => {
    const ie = await lapXong(), doi = await moc(SO_A, SO_B);
    const kq = await cungLuc(giuPhieu(ie), [[GIU_A, lenh.chi(ie, SO_A)], [GIU_AB, lenh.chi(ie, SO_B)]]);
    expect(ma(kq).sort()).toEqual(['55000', 'ok']);
    expect(await n.butToan(ie)).toHaveLength(1);
    expect((await doi()).sort()).toEqual([-TIEN, 0].sort());
    await soSachSach();
  });

  it.each([
    ['Chi', async () => { const ie = await lapXong(); return [ie, lenh.chi(ie, SO_A), 1, -TIEN]; }],
    ['Chi nhiều', async () => { const ie = await lapXong(); return [ie, lenh.chiNhieu([ie], SO_A), 1, -TIEN]; }],
    ['Hoàn tác', async () => { const ie = await lapChi(); return [ie, lenh.hoanTac(ie), 2, TIEN]; }],
    ['Huỷ', async () => { const ie = await lapChi(); return [ie, lenh.huy(ie), 2, TIEN]; }],
  ])('bấm đúp %s (cùng mã lần bấm, hai lời gọi song song): cùng một câu trả lời, ghi một lần', async (_, dung) => {
    const [ie, cau, soButToan, tien] = await dung(), doi = await moc(SO_A);
    const kq = await cungLuc(giuPhieu(ie), [[GIU_AB, cau], [GIU_AB, cau]]);
    expect(ma(kq)).toEqual(['ok', 'ok']);
    expect(kq[1].ok).toEqual(kq[0].ok);
    expect(await n.butToan(ie)).toHaveLength(soButToan);
    expect(await doi()).toEqual([tien]);
    await soSachSach();
  });

  // Ai đến trước thì xong trước; phiếu và tiền phải khớp nhau dù thứ tự nào.
  it('chi trước, người giữ sổ huỷ sau: phiếu bị huỷ và tiền về lại sổ', async () => {
    const ie = await lapXong(), doi = await moc(SO_A);
    expect(ma(await cungLuc(giuPhieu(ie), [[GIU_A, lenh.chi(ie, SO_A)], [GIU_AB, lenh.huy(ie)]]))).toEqual(['ok', 'ok']);
    expect(await n.phieu(ie)).toMatchObject({ duyet: 'CANCELLED', so: 'REVERSED' });
    expect([await n.butToan(ie), await doi()]).toEqual([[`POSTING ${-TIEN} Sổ A`, `REVERSAL ${TIEN} Sổ A`], [0]]);
    await soSachSach();
  });

  it('chi trước, người lập huỷ sau: lúc bấm thì huỷ được, tới lượt thì tiền đã rời sổ người khác giữ nên bị từ chối', async () => {
    const ie = await lapXong(), doi = await moc(SO_A);
    expect(ma(await cungLuc(giuPhieu(ie), [[GIU_AB, lenh.chi(ie, SO_A)], [LAP, lenh.huy(ie)]]))).toEqual(['ok', '42501']);
    expect(await n.phieu(ie)).toMatchObject({ duyet: 'APPROVED', so: 'POSTED' });
    expect(await doi()).toEqual([-TIEN]);
    await soSachSach();
  });

  it('huỷ trước, chi sau: lần chi bị từ chối, không bút toán nào', async () => {
    const ie = await lapXong(), doi = await moc(SO_A);
    const kq = await cungLuc(giuPhieu(ie), [[GIU_AB, lenh.huy(ie)], [GIU_A, lenh.chi(ie, SO_A)]]);
    expect(ma(kq)).toEqual(['ok', '55000']);
    expect(await n.phieu(ie)).toMatchObject({ duyet: 'CANCELLED', so: 'UNPOSTED' });
    expect([await n.butToan(ie), await doi()]).toEqual([[], [0]]);
  });

  it.each([['hoàn tác trước, huỷ sau', 0], ['huỷ trước, hoàn tác sau', 1]])('%s: tiền chỉ trả về một lần', async (_, dao) => {
    const ie = await lapChi(), doi = await moc(SO_A);
    const viec = [[GIU_AB, lenh.hoanTac(ie)], [GIU_AB, lenh.huy(ie)]];
    const kq = await cungLuc(giuPhieu(ie), dao ? viec.reverse() : viec);
    expect(ma(kq)).toEqual(dao ? ['ok', '55000'] : ['ok', 'ok']);
    expect(await n.phieu(ie)).toMatchObject({ duyet: 'CANCELLED' });
    expect((await n.butToan(ie)).filter((x) => x.startsWith('REVERSAL'))).toHaveLength(1);
    expect(await doi()).toEqual([TIEN]);
    await soSachSach();
  });

  it('hai người hoàn tác cùng lúc: một bút toán ngược', async () => {
    const ie = await lapXong();
    xong(await n.bam(GIU_A, lenh.chi(ie, SO_A)));
    const doi = await moc(SO_A), kq = await cungLuc(giuPhieu(ie), [[GIU_A, lenh.hoanTac(ie)], [GIU_AB, lenh.hoanTac(ie)]]);
    expect(ma(kq)).toEqual(['ok', '55000']);
    expect(await doi()).toEqual([TIEN]);
    await soSachSach();
  });
});

describe('nhiều phiếu trong một công ty', () => {
  it('chi hai phiếu khác nhau từ cùng một sổ: cả hai vào sổ, sổ giảm đủ hai khoản', async () => {
    const [x, y] = [await lapXong(), await lapXong()], doi = await moc(SO_A);
    expect(ma(await cungLuc(giuSo(SO_A), [[GIU_AB, lenh.chi(x, SO_A)], [GIU_A, lenh.chi(y, SO_A)]]))).toEqual(['ok', 'ok']);
    expect(await doi()).toEqual([-2 * TIEN]);
    await soSachSach();
  });

  it.each([['Hoàn tác', 'hoanTac'], ['Huỷ', 'huy']])('Chi một phiếu và %s một phiếu khác trên cùng một sổ, ai đến trước cũng được: cả hai xong', async (_, viec) => {
    for (const chiTruoc of [true, false]) {
      const cau = [[GIU_A, lenh.chi(await lapXong(), SO_A)], [GIU_AB, lenh[viec](await lapChi())]], doi = await moc(SO_A);
      expect(ma(await cungLuc(giuSo(SO_A), chiTruoc ? cau : cau.reverse()))).toEqual(['ok', 'ok']);
      expect(await doi()).toEqual([0]);
    }
    await soSachSach();
  });

  it('hai loạt chi nhiều chồng nhau, gửi theo thứ tự ngược: một loạt được trọn, loạt kia không phiếu nào', async () => {
    const [a, b, c, d] = [await lapXong(), await lapXong(), await lapXong(), await lapXong()], doi = await moc(SO_A, SO_B);
    const kq = await cungLuc(giuPhieu(a, b, c, d), [[GIU_AB, lenh.chiNhieu([a, b, c], SO_A)], [GIU_AB, lenh.chiNhieu([d, c, b], SO_B)]]);
    expect(ma(kq).sort()).toEqual(['55000', 'ok']);
    const thang = kq.findIndex((r) => r.ok);
    expect(await doi()).toEqual(thang === 0 ? [-3 * TIEN, 0] : [0, -3 * TIEN]);
    expect((await n.phieu(thang === 0 ? d : a)).duyet).toBe('UNAPPROVED');
    await soSachSach();
  });

  it('hai loạt chi nhiều xen kẽ, không trùng phiếu nhưng chung một ảnh: cả hai được, ảnh có đúng một chứng từ gốc', async () => {
    const ds = []; for (let i = 0; i < 4; i++) ds.push(await lapXong({ anh: 0 }));
    const url = await n.anh(GIU_AB), doi = await moc(SO_A, SO_B);
    const kq = await cungLuc(giuSo(SO_A, SO_B), [[GIU_AB, lenh.chiNhieu([ds[0], ds[2]], SO_A, { attachmentUrls: [url] })], [GIU_AB, lenh.chiNhieu([ds[3], ds[1]], SO_B, { attachmentUrls: [url] })]]);
    expect(ma(kq)).toEqual(['ok', 'ok']);
    expect(await doi()).toEqual([-2 * TIEN, -2 * TIEN]);
    const { rows } = await n.pool.query(`SELECT l.relation_kind k, count(*)::int so, count(DISTINCT l.evidence_id)::int anh FROM public.income_expense_posting_evidence l
      JOIN public.income_expense_postings p ON p.id=l.posting_id WHERE p.voucher_id=ANY($1) GROUP BY 1 ORDER BY 1 DESC`, [ds]);
    expect(rows).toEqual([{ k: 'ORIGINAL', so: 1, anh: 1 }, { k: 'INHERITED_LEGACY_DELTA', so: 3, anh: 1 }]);
    await soSachSach();
  });

  it('đang chốt sổ thì lần chi phải chờ, và ngày trong kỳ vừa chốt bị từ chối', async () => {
    const ie = await lapXong();
    const kq = await cungLuc(['UPDATE public.accounts SET lock_date=$2 WHERE id=$1', [SO_SAP_CHOT, homNay(-5)]], [[GIU_AB, lenh.chi(ie, SO_SAP_CHOT, { postedOn: homNay(-5) })]]);
    expect(ma(kq)).toEqual(['55000']);
    expect(await n.butToan(ie)).toEqual([]);
  });

  it('hai người lập phiếu và chi luôn cùng lúc: cả hai được', async () => {
    const loai = (await n.mot("SELECT id FROM public.income_expense_types WHERE organization_id=$1", [CTY])).id;
    const lapNgay = async (nguoi) => ["SELECT to_jsonb(public.create_income_expense_v1('EXPENSE','tự ghi',$1,NULL,NULL,NULL,NULL,NULL,NULL,$2,$3::jsonb,true,NULL,$6,$4::jsonb,$5)) r",
      [id(11), SO_A, JSON.stringify([await n.anh(nguoi)]), JSON.stringify([{ income_expense_type_id: loai, quantity: 1, unit_price: TIEN, start_date: homNay(-1), end_date: homNay(-1) }]), maBam(), homNay(-1)]];
    const doi = await moc(SO_A);
    // Giữ công ty: hai lần lập đều phải chờ ngay từ đầu, thả ra thì chạy cùng lúc.
    const kq = await cungLuc(['SELECT 1 FROM public.organizations WHERE id=$1 FOR UPDATE', [CTY]], [[GIU_AB, await lapNgay(GIU_AB)], [GIU_A, await lapNgay(GIU_A)]]);
    expect(ma(kq)).toEqual(['ok', 'ok']);
    expect(await doi()).toEqual([-2 * TIEN]);
    await soSachSach();
  });

  it('công ty khác không phải chờ', async () => {
    const ie = await lapXong(), nguoiGiu = await n.pool.connect(), c = await n.pool.connect();
    const khac = id(9001);
    await n.pool.query(`INSERT INTO public.income_expenses(id,organization_id,user_id,type,name,building_id,voucher_date,total_amount,approval_status,review_state,posting_mode,posting_status)
      VALUES($1,$2,$3,'EXPENSE','phiếu công ty khác',$4,'2026-12-01',1000,'UNAPPROVED','PENDING','CASHBOOK','UNPOSTED')`, [khac, id(2), NGOAI, id(12)]);
    try {
      await nguoiGiu.query('BEGIN');
      await nguoiGiu.query(...giuSo(SO_A));
      const { ketQua } = await n.guiRoiCho(c, GIU_AB, lenh.chi(ie, SO_A));
      expect(xong(await n.bam(NGOAI, lenh.chi(khac, SO_KHAC, { attachmentUrls: [await n.anh(NGOAI)] })))).toMatchObject({ postingStatus: 'POSTED' });
      await nguoiGiu.query('COMMIT');
      xong(await ketQua);
    } finally { nguoiGiu.release(); c.release(); }
  });
});

// Các cặp mà migration 20261222073146 sửa. Tên cũ: công tắc tắt thì chạy thân cũ (app_private.cu_*), bật thì là vỏ gọi lõi mới.
// Web bản cũ và Hermes còn gọi nên cả hai đều phải canh.
describe('qua tên cũ', () => {
  // Như web bản cũ: nhận ảnh trên phiếu làm chứng từ trước, rồi gửi mã chứng từ. Thân cũ không tự gom ảnh, và ảnh của lần chi đã hoàn tác
  // không dùng lại được, nên chi lại thì phải thêm một ảnh mới.
  const chungTu = async (ie) => {
    const { evidence_ids: ds } = xong(await n.bam(GIU_AB, ['SELECT public.adopt_voucher_attachments_as_evidence_v2($1) r', [ie]]));
    if (ds.length) return ds;
    const tep = (await n.anh(GIU_AB)).split('/income-expense-attachments/')[1];
    return (await n.pool.query(`INSERT INTO public.finance_evidence_objects (organization_id, bucket_id, object_name, uploader_membership_id, uploader_user_id, provenance_kind, state, finalized_at, byte_size, mime_type)
      SELECT organization_id, bucket_id, $1, uploader_membership_id, uploader_user_id, provenance_kind, 'FINALIZED', now(), byte_size, mime_type
        FROM public.finance_evidence_objects WHERE organization_id = $2 AND uploader_user_id = $3 AND bucket_id = 'income-expense-attachments' LIMIT 1 RETURNING id`, [tep, CTY, GIU_AB])).rows.map((r) => r.id);
  };
  const dauVao = async (ie, so) => { const evidenceIds = await chungTu(ie), p = await n.phieu(ie); return JSON.stringify({ subjectId: ie, cashbookId: so, postedOn: homNay(), evidenceIds, idempotencyKey: maBam(), expectedApprovalVersion: p.bacDuyet, expectedPostingVersion: p.bacSo }); };
  const cu = {
    duyetVaChi: async (ie, so) => ['SELECT public.approve_and_post_income_expense_v2($1::jsonb) r', [await dauVao(ie, so)]],
    chi: async (ie, so) => ['SELECT public.post_approved_income_expense_v2($1::jsonb) r', [await dauVao(ie, so)]],
    dao: async (ie, so) => ["SELECT public.reverse_posted_income_expense_v2($1,$2,CURRENT_DATE,'chi nhầm sổ quỹ',$3) r", [ie, so, maBam()]],
    huy: async (ie) => ["SELECT public.cancel_income_expense_flex_v1($1,'lập trùng phiếu',NULL,NULL) r", [ie]],
  };
  // Phiếu chờ duyệt; phiếu đã duyệt mà chưa ở trong sổ (công tắc tắt: hoàn tác giữ dấu duyệt); phiếu đã chi.
  const cho = () => lapXong({ tien: NGUONG * 2 });
  const daDuyet = async (so) => { const ie = await cho(); xong(await n.bam(GIU_AB, await cu.duyetVaChi(ie, so))); xong(await n.bam(GIU_AB, await cu.dao(ie, so))); return ie; };
  const daVao = async (so) => { const ie = await cho(); xong(await n.bam(GIU_AB, await cu.duyetVaChi(ie, so))); return ie; };
  const TO = NGUONG * 2;

  const CAP = [
    ['duyệt và chi hai phiếu, hai sổ', async () => [await cu.duyetVaChi(await cho(), SO_A), await cu.duyetVaChi(await cho(), SO_B)], [-TO, -TO]],
    ['duyệt và chi hai phiếu, một sổ', async () => [await cu.duyetVaChi(await cho(), SO_A), await cu.duyetVaChi(await cho(), SO_A)], [-2 * TO, 0]],
    ['chi phiếu đã duyệt với duyệt và chi', async () => [await cu.chi(await daDuyet(SO_A), SO_A), await cu.duyetVaChi(await cho(), SO_B)], [-TO, -TO]],
    ['đảo với duyệt và chi', async () => [await cu.dao(await daVao(SO_A), SO_A), await cu.duyetVaChi(await cho(), SO_B)], [TO, -TO]],
    ['huỷ phiếu đã chi với duyệt và chi', async () => [await cu.huy(await daVao(SO_A)), await cu.duyetVaChi(await cho(), SO_B)], [TO, -TO]],
    ['huỷ với đảo', async () => [await cu.huy(await daVao(SO_A)), await cu.dao(await daVao(SO_B), SO_B)], [TO, TO]],
  ];
  for (const [congTac, bat] of [['công tắc tắt', false], ['công tắc bật', true]]) {
    it.each(CAP)(`${congTac}: %s`, async (_, dung, tien) => {
      await n.batMotDuong(false);
      const cau = await dung(), doi = await moc(SO_A, SO_B);
      await n.batMotDuong(bat);
      try {
        // Giữ hai sổ: lời gọi đầu đã có khoá công ty và chờ sổ, lời gọi sau chờ công ty.
        const kq = await cungLuc(giuSo(SO_A, SO_B), cau.map((c) => [GIU_AB, c]));
        expect(ma(kq), JSON.stringify(kq)).toEqual(['ok', 'ok']);
      } finally { await n.batMotDuong(true); }
      expect(await doi()).toEqual(tien);
      await soSachSach();
    });
  }
});

it('bốn kết nối bấm lẫn lộn 60 lượt trên 6 phiếu, 2 sổ: không khoá chéo, sổ sách khớp', async () => {
  const ds = []; for (let i = 0; i < 6; i++) ds.push(await lapXong());
  let hat = 20261225; const ngau = (k) => (hat = (hat * 48271) % 2147483647) % k;
  const viec = Array.from({ length: 60 }, () => {
    const ie = ds[ngau(6)], so = [SO_A, SO_B][ngau(2)], mot = ngau(10);
    return mot < 4 ? lenh.chi(ie, so) : mot < 7 ? lenh.hoanTac(ie) : mot < 9 ? lenh.chiNhieu([ie, ds[ngau(6)], ds[ngau(6)]], so) : lenh.thaoTac(...ds);
  });
  const la = [];
  await Promise.all(Array.from({ length: 4 }, async () => {
    const c = await n.pool.connect();
    try { for (let v; (v = viec.pop());) la.push(await n.goi(c, GIU_AB, v)); } finally { c.release(); }
  }));
  // Bị từ chối vì phiếu đang ở trạng thái khác là đúng; mã khác (khoá chéo, trùng khoá, hết giờ) là hỏng.
  expect([...new Set(ma(la))].filter((x) => !['ok', '55000'].includes(x))).toEqual([]);
  expect(la.filter((r) => r.ok?.postingId || r.ok?.reversalPostingId).length).toBeGreaterThan(5);
  await soSachSach();
}, 60_000);

// Các ca trên có đo được gì không: dời khoá công ty của lõi Chi ra SAU sổ quỹ, đúng hình lỗi trước 22/12/2026, thì ca «Chi một phiếu và Huỷ
// một phiếu khác trên cùng một sổ» phải khoá chéo.
it('đột biến: lõi Chi khoá công ty sau sổ quỹ thì Chi và Huỷ trên cùng một sổ khoá chéo nhau', async () => {
  const [chi, khoaPhieu] = ['thu_chi_chi_loi_v1', 'thu_chi_khoa_phieu_v1'].map((t) => thanHamSong(`app_private.${t}`).sql);
  const khoa = 'PERFORM app_private.lock_org_for_decision_v1(v_ie.organization_id);', so = /FROM public\.accounts a\s+WHERE a\.id = v_so\b[^;]*FOR UPDATE;/;
  expect([khoaPhieu.includes(khoa), so.test(chi)], 'không còn thấy chỗ khoá công ty hoặc sổ quỹ của lõi Chi').toEqual([true, true]);
  const cau = [[GIU_A, lenh.chi(await lapXong(), SO_A)], [GIU_AB, lenh.huy(await lapChi())]];
  await n.datHam(khoaPhieu.replaceAll(khoa, 'NULL;'));
  await n.datHam(chi.replace(so, (s) => `${s}\n  ${khoa}`));
  try { expect(ma(await cungLuc(giuSo(SO_A), cau)).sort()).toEqual([KHOA_CHEO, 'ok']); } finally { await n.datHam(khoaPhieu); await n.datHam(chi); }
  await soSachSach();
});

it('không có lỗi nào bị nuốt trong lúc báo tin', () => { expect(n.loiNuot).toEqual([]); });
