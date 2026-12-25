// Ngưng dùng sổ quỹ (20261225064701): chạy trên PostgreSQL thật với RPC, trigger và RLS lấy từ repo. Nền dựng ở mot-duong-thu-chi-nen.mjs.
// Test bám hợp đồng: mã lỗi, trạng thái sổ, bút toán, số dư. Phiếu THU, bàn giao, lương không đo ở đây.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHU, CTY, GIU_AB, LAP, NGOAI, SO_B, TOA, homNay, lenh, moNen } from './mot-duong-thu-chi-nen.mjs';
import { thanHamSong } from '../lib/than-ham-song.mjs';

vi.setConfig({ testTimeout: 30_000 });
const TIEN = 200_000;

let n;
beforeAll(async () => {
  n = await moNen({ goc: ['public.set_cashbook_stopped_v1', 'public.list_cashbooks_for_expense_v2', 'public.pay_period_fee', 'public._collector_thu_account'], trigger: ['guard_stopped_book'] });
  await n.batMotDuong(true);
}, 60_000);
afterAll(async () => { await n?.dong(); }, 60_000);
// Sổ đã chốt thì không mở khoá bằng tay được, nên mỗi ca dùng một sổ mới, do GIU_AB giữ.
let so;
beforeEach(async () => {
  so = (await n.mot("INSERT INTO public.accounts(organization_id,user_id,name,code) VALUES($1,$2,'Sổ thử',left(gen_random_uuid()::text,8)) RETURNING id", [CTY, CHU])).id;
  await n.pool.query(`INSERT INTO public.cashbook_possession_bindings(organization_id,cashbook_id,membership_id,possession_kind,valid_from)
    SELECT organization_id,$1,id,'CUSTODIAN','2020-01-01' FROM public.organization_memberships WHERE user_id=$2`, [so, GIU_AB]);
});

const xong = (r) => { expect(r.loi).toBeUndefined(); return r.ok; };
const dat = (id, ngung, chiXem = false) => ['SELECT public.set_cashbook_stopped_v1($1,$2,$3) r', [id, ngung, chiXem]];
const daNgung = async () => (await n.mot('SELECT stopped_at IS NOT NULL v FROM public.accounts WHERE id=$1', [so])).v;
const chot = (ngay = homNay()) => n.pool.query('UPDATE public.accounts SET lock_date=$2 WHERE id=$1', [so, ngay]);
const lapXong = async (them) => xong(await n.lap({ tien: TIEN, ...them })).id;
const nut = async (nguoi, ie) => xong(await n.bam(nguoi, lenh.thaoTac(ie)))[0];

describe('ai ngưng được, và khi nào', () => {
  it('chỉ chủ công ty của chính sổ đó; người khác nhận cùng một mã dù sổ có hay không', async () => {
    for (const [nguoi, id] of [[GIU_AB, so], [LAP, so], [NGOAI, so], [CHU, '00000000-0000-4000-8000-0000000000ff']]) {
      for (const chiXem of [true, false]) expect(await n.bam(nguoi, dat(id, true, chiXem))).toMatchObject({ ma: '42501' });
    }
    expect(await daNgung()).toBe(false);
  });

  it('chưa chốt tới khoản cuối thì chưa ngưng được; chốt rồi thì được, còn số dư chỉ báo', async () => {
    xong(await n.bam(GIU_AB, lenh.chi(await lapXong(), so)));
    const hoi = xong(await n.bam(CHU, dat(so, true, true)));
    expect(hoi).toMatchObject({ changed: false, stopped: false });
    expect(hoi.blockers).toHaveLength(1);
    expect(hoi.warnings).toHaveLength(1);
    expect(await n.bam(CHU, dat(so, true))).toMatchObject({ ma: '55000' });
    await chot(homNay(-1));
    expect(await n.bam(CHU, dat(so, true))).toMatchObject({ ma: '55000' });
    await chot();
    expect(xong(await n.bam(CHU, dat(so, true)))).toMatchObject({ changed: true, stopped: true, blockers: [] });
    expect(await daNgung()).toBe(true);
  });

  it('còn là sổ nhận tiền của toà thì phải đổi trước', async () => {
    await n.pool.query('UPDATE public.buildings SET default_account_id_tk=$1 WHERE id=$2', [so, TOA]);
    try {
      await chot();
      expect(xong(await n.bam(CHU, dat(so, true, true))).blockers).toHaveLength(1);
      expect(await n.bam(CHU, dat(so, true))).toMatchObject({ ma: '55000' });
    } finally { await n.pool.query('UPDATE public.buildings SET default_account_id_tk=NULL WHERE id=$1', [TOA]); }
  });

  it('bấm lặp không đổi gì; mỗi lần đổi thật có đúng một dòng nhật ký', async () => {
    const dem = async () => Number((await n.mot("SELECT count(*) c FROM public.authorization_audit_events WHERE event_type LIKE 'cashbook.%'")).c);
    await chot();
    const truoc = await dem();
    expect(xong(await n.bam(CHU, dat(so, true))).changed).toBe(true);
    expect(xong(await n.bam(CHU, dat(so, true)))).toMatchObject({ changed: false, stopped: true });
    expect(xong(await n.bam(CHU, dat(so, false))).changed).toBe(true);
    expect(xong(await n.bam(CHU, dat(so, false)))).toMatchObject({ changed: false, stopped: false });
    expect(await dem()).toBe(truoc + 2);
  });
});

describe('sổ đã ngưng', () => {
  const ngung = async () => { await chot(); xong(await n.bam(CHU, dat(so, true))); };

  it('không còn trong danh sách chọn sổ để chi, và không nhận tiền ra', async () => {
    const ie = await lapXong();
    await ngung();
    const c = await n.pool.connect();
    try {
      const ds = xong(await n.goi(c, GIU_AB, ['SELECT jsonb_agg(id) r FROM public.list_cashbooks_for_expense_v2()']));
      expect(ds).toContain(SO_B);
      expect(ds).not.toContain(so);
    } finally { c.release(); }
    const truoc = await n.soDu(so);
    expect(await n.bam(GIU_AB, lenh.chi(ie, so))).toMatchObject({ ma: '55000' });
    expect([await n.soDu(so), await n.butToan(ie)]).toEqual([truoc, []]);
    xong(await n.bam(GIU_AB, lenh.chi(ie, SO_B)));
  });

  it('phiếu cũ đã chi từ sổ đó: Hoàn tác, Huỷ mờ kèm lý do và máy chủ cũng từ chối, kể cả với chủ; mở lại sổ thì làm được', async () => {
    const ie = await lapXong();
    xong(await n.bam(GIU_AB, lenh.chi(ie, so)));
    const truoc = [await n.phieu(ie), await n.butToan(ie), await n.soDu(so)];
    // Ngưng thẳng, không chốt, để đo riêng tay chặn «đã ngưng» chứ không phải «đã chốt».
    await n.pool.query('UPDATE public.accounts SET stopped_at=now() WHERE id=$1', [so]);
    for (const nguoi of [GIU_AB, CHU]) {
      const k = await nut(nguoi, ie);
      expect([k.undo.allowed, k.cancel.allowed]).toEqual([false, false]);
      expect([k.undo.reason, k.cancel.reason]).toEqual([expect.stringContaining('ngưng dùng'), expect.stringContaining('ngưng dùng')]);
      expect(await n.bam(nguoi, lenh.hoanTac(ie))).toMatchObject({ ma: '55000' });
      expect(await n.bam(nguoi, lenh.huy(ie))).toMatchObject({ ma: '55000' });
    }
    expect([await n.phieu(ie), await n.butToan(ie), await n.soDu(so)]).toEqual(truoc);
    xong(await n.bam(CHU, dat(so, false)));
    xong(await n.bam(GIU_AB, lenh.hoanTac(ie)));
  });

  it('không làm sổ nhận tiền của toà, không đổi số dư đầu, ngày khoá, lưu trữ; đổi tên thì được', async () => {
    await n.pool.query('UPDATE public.accounts SET stopped_at=now() WHERE id=$1', [so]);
    for (const [cau, ts] of [['UPDATE public.buildings SET default_account_id_tt=$1 WHERE id=$2', [so, TOA]],
      ['INSERT INTO app_private.building_receiving_cashbooks(organization_id,building_id,payment_method,account_id) VALUES($3,$2,\'TK\',$1)', [so, TOA, CTY]],
      ['UPDATE public.accounts SET initial_amount=initial_amount+1 WHERE id=$1', [so]],
      ['UPDATE public.accounts SET lock_date=current_date WHERE id=$1', [so]],
      ['UPDATE public.accounts SET deleted_at=now() WHERE id=$1', [so]]]) {
      await expect(n.pool.query(cau, ts), cau).rejects.toMatchObject({ code: '55000' });
    }
    await n.pool.query("UPDATE public.accounts SET name=name WHERE id=$1", [so]);
  });

  it('bấm Chi đúng lúc chủ đang ngưng sổ: lượt Chi chờ rồi bị từ chối, không lọt khoản nào', async () => {
    const ie = await lapXong(), truoc = await n.soDu(so);
    const [kq] = await n.cungLuc(['WITH k AS (SELECT id FROM public.accounts WHERE id=$1 FOR UPDATE) UPDATE public.accounts a SET stopped_at=now() FROM k WHERE a.id=k.id', [so]],
      [[GIU_AB, lenh.chi(ie, so)]]);
    expect(kq).toMatchObject({ ma: '55000' });
    expect([await n.soDu(so), await n.butToan(ie)]).toEqual([truoc, []]);
  });
});

describe('hàm tự chọn sổ khi người bấm không chọn', () => {
  const thang = homNay().slice(0, 7);
  const dongPhi = async (loai, soChon = null) => n.bam(GIU_AB, ['SELECT public.pay_period_fee($1,$2,$3,$4,$4,p_account_id=>$5,p_attachments=>$6::jsonb) r',
    [TOA, loai, TIEN, thang, soChon, JSON.stringify([await n.anh(GIU_AB)])]]);
  const soMacDinh = async (loai) => (await n.mot('SELECT default_account_id v FROM public.building_fee_accounts WHERE building_id=$1 AND fee_category=$2', [TOA, loai])).v;

  it('ô phí cố định còn nhớ sổ đó: chủ được báo tên toà mà vẫn ngưng được; đóng phí không chọn sổ thì phiếu nằm ở Chưa chi, chọn sổ khác thì ô phí nhớ sổ mới', async () => {
    expect(xong(await dongPhi('internet', so)).posting_id).not.toBeNull();
    expect(await soMacDinh('internet')).toBe(so);
    // Sổ còn dùng thì ô phí tự lấy sổ đã nhớ và chi ngay.
    await n.pool.query("INSERT INTO public.building_fee_accounts(organization_id,building_id,fee_category,default_account_id,user_id) VALUES($1,$2,'rac',$3,$4)", [CTY, TOA, so, CHU]);
    expect(xong(await dongPhi('rac'))).toMatchObject({ account_id: so, posting_id: expect.any(String) });
    await n.pool.query("INSERT INTO public.building_fee_accounts(organization_id,building_id,fee_category,default_account_id,user_id) VALUES($1,$2,'cong_an',$3,$4)", [CTY, TOA, so, CHU]);
    await chot();
    const hoi = xong(await n.bam(CHU, dat(so, true, true)));
    expect(hoi.blockers).toEqual([]);
    expect(hoi.warnings.filter((c) => c.includes('phí cố định') && c.includes('Toà thử 11'))).toHaveLength(1);
    xong(await n.bam(CHU, dat(so, true)));

    const truoc = await n.soDu(so), kq = xong(await dongPhi('cong_an'));
    expect(kq).toMatchObject({ posting_id: null, account_id: null });
    expect(await n.phieu(kq.voucher_id)).toMatchObject({ duyet: 'UNAPPROVED', so: 'UNPOSTED', soQuy: null });
    expect([await n.soDu(so), await soMacDinh('cong_an')]).toEqual([truoc, so]); // chưa chọn sổ khác thì giữ, để mở lại sổ là dùng tiếp
    xong(await n.bam(GIU_AB, lenh.huy(kq.voucher_id)));
    expect(xong(await dongPhi('cong_an', SO_B))).toMatchObject({ account_id: SO_B, posting_id: expect.any(String) });
    expect(await soMacDinh('cong_an')).toBe(SO_B);
  });

  it('sổ «…Thu» của người bấm lúc trả phòng: ngưng thì bỏ qua', async () => {
    const tim = async () => (await n.mot('SELECT public._collector_thu_account($1) v', [GIU_AB])).v;
    await n.pool.query("UPDATE public.accounts SET name='Sổ thử Thu', user_id=$2 WHERE id=$1", [so, GIU_AB]);
    expect(await tim()).toBe(so);
    await n.pool.query('UPDATE public.accounts SET stopped_at=now() WHERE id=$1', [so]);
    expect(await tim()).toBeNull();
  });

  // Hai hàm này cần nhiều bảng ngoài nền, nên ở đây chỉ giữ điều kiện trong câu tự chọn sổ của thân hàm đang sống.
  it.each([['public.confirm_cash_handover', "AND stopped_at IS NULL AND btrim(name) LIKE '%Thu'"], ['public.pay_utility_bill', "AND stopped_at IS NULL AND btrim(name) LIKE '%Thu'"]])('%s không tự chọn sổ đã ngưng', (ham, doan) => {
    expect(thanHamSong(ham).than).toContain(doan);
  });
});
