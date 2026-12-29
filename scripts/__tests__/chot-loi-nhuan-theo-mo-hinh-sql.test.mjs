// Chạy các hàm chốt thật ở PostgreSQL dùng một lần. Mỗi ca có nhà riêng.
import { readFileSync } from 'node:fs';
import { beforeAll, afterAll, expect, it, vi } from 'vitest';
import { CHU, CTY, NGOAI, LOAI_CHI, id, maBam, moNen } from './mot-duong-thu-chi-nen.mjs';

vi.setConfig({ testTimeout: 30_000 });
const read = file => readFileSync('supabase/migrations/' + file, 'utf8').replaceAll('\r', '');
const sql = read('20261229170336_tach_toa_van_hanh_khoi_chot_loi_nhuan.sql');
const month = '2026-12-01';
let n;
let seq = 6400;
const next = () => id(++seq);
const ok = r => { expect(r.loi).toBeUndefined(); return r.ok; };
const house = async () => {
  const b = next();
  await n.pool.query("INSERT INTO public.buildings(id,organization_id,user_id,name,province,district,ward) VALUES($1,$2,$3,$4,'-','-','-')", [b, CTY, CHU, 'Nhà thử ' + seq]);
  return b;
};
const setup = (b, since = month) => n.pool.query(`INSERT INTO app_private.landlord_operations
  (building_id,organization_id,landlord_name,effective_from,created_by,updated_by) VALUES($1,$2,'Chủ thử',$3,$4,$4)`, [b,CTY,since,CHU]);
const preview = async (ids = null, period = month) => ok(await n.bam(CHU, [
  'SELECT public.profit_close_preview_v2($1,$2,$3) r', [CTY,period,ids]]));
const close = (ids, hash, adjustments=[], key=maBam(), reclose=false) => n.bam(CHU, [
  `SELECT public.${reclose ? 'profit_reclose_v2' : 'profit_close_v2'}($1,$2,$3,$4,$5,$6,$7::jsonb) r`,
  [CTY,month,hash,'Thử chốt theo nhà',key,ids,JSON.stringify(adjustments)]]);
const balance = async b => (await n.pool.query(`SELECT status, unallocated_profit::int amount,
  unallocated_disposition decision FROM public.profit_monthly WHERE building_id=$1 AND period_month=$2`,[b,month])).rows;

beforeAll(async () => {
  n = await moNen({
    goc: ['public.profit_close_preview_v2','public.profit_close_v2','public.profit_reclose_v2',
      'public.profit_unlock_v2','public.can_view_restricted_ie','public.is_admin','app_private.stamp_invoice_month_v1'],
    trigger: ['a02_ie_items_profit_lock','a02_ie_items_profit_period_lock','a10_profit_month_lock_requires_no_pending',
      'profit_close_revisions_append_only_v2','profit_close_runs_append_only_v2','house_pool_capture_revision'],
  });
  await n.pool.query(`
    INSERT INTO public.permission_definitions(key,resource,action,sensitivity,permission_domain,is_active,scope_kinds,required_dimensions)
      SELECT 'shareholder_profit.'||k,'shareholder_profit',k,'ELEVATED','TENANT',true,'{ORGANIZATION}','{}' FROM unnest(ARRAY['view','lock','unlock']) k;
    INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect)
      SELECT organization_id,id,'shareholder_profit.'||k,'ALLOW' FROM public.organization_roles, unnest(ARRAY['view','lock','unlock']) k WHERE organization_id='${CTY}' AND system_key='TENANT_OWNER';`);
  await n.batMotDuong(true);
  // Các bảng vận hành chưa thuộc cây phụ thuộc của bản chốt cũ.
  const ops = read('20261021083438_quyet_toan_van_hanh_chu_nha.sql');
  for (const table of ['landlord_operations','landlord_settlement_closes']) {
    const i = ops.indexOf('CREATE TABLE IF NOT EXISTS app_private.' + table + ' (');
    await n.pool.query(ops.slice(i,ops.indexOf('\n);',i)+3));
  }
  await n.pool.query(read('20261126015743_gom_loi_nhuan_va_hoan_quy_dong_loat.sql').match(/DO \$replay\$[\s\S]*?\$replay\$;/)[0]);
  await n.pool.query(sql);
  await n.pool.query(sql);
}, 120_000);
afterAll(async () => { await n?.dong(); },60_000);

it('tách theo kỳ, chỉ xét lần quyết toán gần nhất và giữ nguyên ranh giới quyền', async () => {
  const a=await house(), b=await house();
  await setup(b);
  expect((await preview([a,b],'2026-11-01')).buildings).toHaveLength(2);
  const doc=await preview([a,b]);
  expect(doc.buildings.map(x=>x.building_id)).toEqual([a]);
  expect(doc.settlement_buildings).toMatchObject([{building_id:b,closed:false}]);
  expect((await preview([b])).buildings).toEqual([]);
  expect((await n.bam(NGOAI,['SELECT public.profit_close_preview_v2($1,$2,$3) r',[CTY,month,[b]]])).loi).toBeTruthy();
  await n.pool.query(`INSERT INTO app_private.landlord_settlement_closes
    (building_id,organization_id,period_month,actor,action,revision,snapshot,source_hash,net_amount)
    VALUES($1,$2,$3,$4,'CLOSE',1,'{}','test',0)`,[b,CTY,month,CHU]);
  await n.pool.query('UPDATE app_private.landlord_operations SET is_active=false WHERE building_id=$1',[b]);
  expect((await preview([b])).settlement_buildings).toMatchObject([{building_id:b,closed:true}]);
  await n.pool.query(`INSERT INTO app_private.landlord_settlement_closes
    (building_id,organization_id,period_month,actor,action,revision,reason) VALUES($1,$2,$3,$4,'REOPEN',2,'Kiểm tra lại')`,[b,CTY,month,CHU]);
  expect((await preview([b])).settlement_buildings).toEqual([]);
});

it('không ghi một phần, từ chối nguồn cũ và đổi cấu hình hồi tố',async()=>{
  const a=await house(), b=await house();
  const old=await preview();
  await setup(b);
  expect((await close([a,b],old.source_hash)).loi).toBeTruthy();
  const fresh=await preview();
  expect((await close([a,b],fresh.source_hash)).loi).toMatch(/Preview did not cover/);
  expect(await balance(a)).toEqual([]);
  expect(await balance(b)).toEqual([]);
  ok(await close([a],fresh.source_hash));
  await expect(setup(a)).rejects.toThrow(/đã chốt lợi nhuận/);
  await setup(a,'2027-01-01');
});

it('tự giữ lại có dấu, gửi lại không nhân đôi, chốt lại thay số và mở khoá về nháp', async()=>{
  const a=await house();
  const adjust = amount => [{building_id:a,adjustment_amount:amount,adjustment_reason:'Kiểm tra chốt tháng'}];
  const key=maBam(), doc=await preview();
  const first=ok(await close([a],doc.source_hash,adjust(250),key));
  expect(first.buildings[0].unallocated_disposition).toBe('RETAINED_EARNINGS');
  const again=ok(await close([a],doc.source_hash,adjust(250),key));
  expect(again.idempotent_replay).toBe(true);
  expect(again.buildings).toEqual(first.buildings);
  expect(await balance(a)).toEqual([{status:'LOCKED',decision:'RETAINED_EARNINGS',amount:250}]);
  ok(await close([a],(await preview()).source_hash,adjust(-50),maBam(),true));
  expect(await balance(a)).toEqual([{status:'LOCKED',decision:'RETAINED_EARNINGS',amount:-50}]);
  ok(await n.bam(CHU,["SELECT public.profit_unlock_v2($1,$2,'Kiểm tra mở chốt',$3,$4) r",[CTY,month,maBam(),[a]]]));
  expect((await balance(a))[0].status).toBe('DRAFT');
  expect((await close([a],(await preview()).source_hash,[{...adjust(100)[0],unallocated_disposition:'CARRY_FORWARD'}])).loi).toBeTruthy();
  expect((await balance(a))[0].status).toBe('DRAFT');
});

it('góp theo nhà nằm trong tổng tỷ lệ, không trừ lại khi tính phần giữ lại', async () => {
  const a=await house(), first=next(), second=next(), other=next();
  for (const [who, pct] of [[first,44],[second,44],[other,11]]) {
    await n.pool.query("INSERT INTO public.shareholders(id,organization_id,user_id,name) VALUES ($1,$2,$3,$4)",[who,CTY,CHU,'Người '+who]);
    await n.pool.query("INSERT INTO public.building_shareholders(building_id,shareholder_id,organization_id,user_id,percent) VALUES ($1,$2,$3,$4,$5)",[a,who,CTY,CHU,pct]);
  }
  await n.pool.query(`INSERT INTO app_private.house_pool_rules
    (organization_id,building_id,first_shareholder,second_shareholder,share_percent,retained_percent,from_month,automatic_from,activated_by)
    VALUES ($1,$2,$3,$4,44,1,$5,$5,$6)`,[CTY,a,first,second,month,CHU]);
  const adj=[{building_id:a,adjustment_amount:1000000,adjustment_reason:'Thử chia theo tỷ lệ'}];
  const doc=ok(await n.bam(CHU,['SELECT public.profit_close_preview_v2($1,$2,$3,$4::jsonb) r',[CTY,month,[a],JSON.stringify(adj)]]));
  expect(doc.buildings[0]).toMatchObject({house_pool_percent:88,shareholder_percent_total:11,
    house_pool_amount:880000,shareholder_allocated_amount:110000,unallocated_profit:10000});
});

it('hiện đúng phiếu bị chặn, tách chi chưa chi theo kỳ và rà lại ở lúc ghi',async()=>{
  const a=await house();
  ok(await n.lap({toa:a,ngay:'2026-12-19',ky:[month,'2026-12-31'],tien:200000}));
  expect((await preview([a])).blocking_vouchers).toEqual([]);
  const ie=next();
  await n.pool.query(`INSERT INTO public.income_expenses(id,user_id,organization_id,building_id,type,name,voucher_date,total_amount,approval_status,review_state,attachments)
    VALUES($1,$2,$3,$4,'EXPENSE','Chi cần rà','2027-01-02',120000,'UNAPPROVED','CHANGES_REQUESTED',$5)`,
    [ie,CHU,CTY,a,JSON.stringify([await n.anh()])]);
  await n.pool.query(`INSERT INTO public.income_expense_items(organization_id,income_expense_id,income_expense_type_id,description,quantity,unit_price,amount,start_date,end_date)
    VALUES($1,$2,$3,'Chi tháng trước',1,120000,120000,$4,'2026-12-31')`,[CTY,ie,LOAI_CHI,month]);
  expect((await preview([a])).blocking_vouchers).toMatchObject([{building_id:a,type:'EXPENSE'}]);
  expect((await close([a],(await preview()).source_hash)).loi).toMatch(/chờ duyệt/);
  expect(await balance(a)).toEqual([]);
});
