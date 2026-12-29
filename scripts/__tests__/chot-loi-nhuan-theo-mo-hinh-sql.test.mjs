// Chạy các hàm chốt thật ở PostgreSQL dùng một lần. Mỗi ca có nhà riêng.
import { readFileSync } from 'node:fs';
import { beforeAll, afterAll, expect, it, vi } from 'vitest';
import { CHU, CTY, CTY_KHAC, NGOAI, LOAI_CHI, id, maBam, moNen } from './mot-duong-thu-chi-nen.mjs';

vi.setConfig({ testTimeout: 30_000 });
const read = file => readFileSync('supabase/migrations/' + file, 'utf8').replaceAll('\r', '');
const sql = read('20261229170336_tach_toa_van_hanh_khoi_chot_loi_nhuan.sql');
const month = '2026-12-01';
let n;
let seq = 6400;
let legacy;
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
const state = async () => ok(await n.bam(CHU,['SELECT public.profit_close_state_v2($1,$2) r',[CTY,month]]));
const balance = async b => (await n.pool.query(`SELECT status, unallocated_profit::int amount,
  unallocated_disposition decision FROM public.profit_monthly WHERE building_id=$1 AND period_month=$2`,[b,month])).rows;

beforeAll(async () => {
  n = await moNen({
    goc: ['public.profit_close_state_v2','app_private.authorized_scope_v3','public.add_cycle','app_private.thu_chi_mot_duong_v1','public.profit_close_preview_v2','public.profit_close_v2','public.profit_reclose_v2',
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
  const rec=read('20261226132615_recurring_voucher_periods.sql');
  const pos=rec.indexOf('CREATE TABLE IF NOT EXISTS app_private.recurring_voucher_periods (');
  await n.pool.query(rec.slice(pos,rec.indexOf('\n);',pos)+3));
  await n.pool.query(read('20261126015743_gom_loi_nhuan_va_hoan_quy_dong_loat.sql').match(/DO \$replay\$[\s\S]*?\$replay\$;/)[0]);
  // Lệnh Dự kiến có trong schema đích nhưng ngoài cây phụ thuộc của luồng ghi.
  const raw=read('20261127085824_du_kien_doanh_thu_co_dong.sql');
  const start=raw.indexOf('CREATE OR REPLACE FUNCTION public.shareholder_month_forecast_v1(');
  const fn=raw.slice(start,raw.indexOf('$body$;',start)+7)
    .replace("'locked',s.snapshot IS NOT NULL,", "'locked',s.snapshot IS NOT NULL,'contributes_to_pool',s.first_shareholder IS NOT NULL,");
  await n.pool.query(fn);
  legacy=await house();
  ok(await close([legacy],(await preview()).source_hash));
  await setup(legacy);
  await n.pool.query(sql);
  await n.pool.query(sql);
}, 120_000);
it('dò phiếu định kỳ bị sót dù lịch đã chuyển tháng, chỉ trong kỳ và nhà chốt', async () => {
  const a = await house();
  const parent={id:next()};
  await n.pool.query(`INSERT INTO public.income_expenses(id,user_id,organization_id,building_id,type,name,voucher_date,total_amount,approval_status,attachments,
    repeat_cycle,repeat_count,repeat_next_date,repeat_infinity)
    VALUES($1,$2,$3,$4,'EXPENSE','Định kỳ','2025-01-18',200000,'APPROVED',$5,'MONTH',2,'2025-03-18',false)`,
    [parent.id,CHU,CTY,a,JSON.stringify([await n.anh()])]);
  // Cùng tài khoản được xem phiếu hạn chế ở công ty khác, chỉ xem thường ở đây.
  await n.pool.query(`
    INSERT INTO public.permission_definitions(key,resource,action,sensitivity,permission_domain,is_active,scope_kinds,required_dimensions)
      VALUES('income_expenses.restricted_view','income_expenses','restricted_view','ELEVATED','TENANT',true,'{ORGANIZATION}','{}') ON CONFLICT DO NOTHING;
    INSERT INTO public.organization_memberships(id,organization_id,user_id,member_type,status,valid_from)
      VALUES('${id(6701)}','${CTY_KHAC}','${CHU}','STAFF','ACTIVE','2020-01-01');
    INSERT INTO public.role_bindings(id,organization_id,membership_id,role_id,valid_from)
      VALUES('${id(6702)}','${CTY_KHAC}','${id(6701)}','${id(2001)}','2020-01-01');
    INSERT INTO public.role_binding_scopes(organization_id,role_binding_id,scope_id)
      SELECT '${CTY_KHAC}','${id(6702)}',id FROM public.authorization_scopes WHERE organization_id='${CTY_KHAC}' AND scope_type='ORGANIZATION' LIMIT 1;
    INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect)
      VALUES('${CTY_KHAC}','${id(2001)}','income_expenses.restricted_view','ALLOW') ON CONFLICT DO NOTHING;`);
  expect(ok(await n.bam(CHU,['SELECT public.can_view_restricted_ie() r',[]]))).toBe(true);
  expect((await preview([a],'2025-02-01')).recurring_expenses).toBeNull();
  await n.pool.query('INSERT INTO public.super_admins(user_id) VALUES($1)',[CHU]);
  try {
    expect((await preview([a],'2025-02-01')).recurring_expenses).toEqual([
      {building_id:a,parent_id:parent.id,due_date:'2025-02-18',child_id:null},
    ]);
    expect((await preview([a],'2025-04-01')).recurring_expenses).toEqual([]);
    expect((await preview([await house()],'2025-02-01')).recurring_expenses).toEqual([]);
  } finally {
    await n.pool.query('DELETE FROM public.super_admins WHERE user_id=$1',[CHU]);
  }
});

afterAll(async () => { await n?.dong(); },60_000);

it('giữ bản cũ đã khoá, chặn quyết toán chồng và cấm mở chốt chung nhà vận hành',async()=>{
  await expect(n.pool.query(`INSERT INTO app_private.landlord_settlement_closes
    (building_id,organization_id,period_month,actor,action,revision,snapshot,source_hash,net_amount)
    VALUES($1,$2,$3,$4,'CLOSE',1,'{}','test',0)`,[legacy,CTY,month,CHU])).rejects.toThrow(/Đã có bản chốt/);
  expect((await n.bam(CHU,["SELECT public.profit_unlock_v2($1,$2,'Thử mở bản cũ',$3,$4) r",[CTY,month,maBam(),[legacy]]])).loi)
    .toMatch(/Quyết toán vận hành/);
  expect((await balance(legacy))[0].status).toBe('LOCKED');
  await n.pool.query('UPDATE public.buildings SET deleted_at=now() WHERE id=$1',[legacy]);
  expect((await state()).rows.find(row=>row.building_id===legacy).is_settlement).toBe(true);
});

it('hai lần chốt lại cùng bản chỉ ghi một lần, kể cả khi thu chi không đổi',async()=>{
  const a=await house();
  const adj=amount=>[{building_id:a,adjustment_amount:amount,adjustment_reason:'Sửa số sau chốt'}];
  const doc=await preview(), key=maBam();
  const first=ok(await close([a],doc.source_hash,adj(1000),key));
  const hash=(await preview()).source_hash;
  const prior=(await state()).state_hash;
  const results=await n.cungLuc(
    ["SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))",[CTY,month]],
    [1200,-500].map(v=>[CHU,['SELECT public.profit_reclose_v2($1,$2,$3,$4,$5,$6,$7::jsonb) r',
      [CTY,month,hash,'Thử chốt theo nhà',maBam(),[a],JSON.stringify(adj(v))]]]),
  );
  expect(results.filter(r=>r.ma==='PT409')).toHaveLength(1);
  const unlock=code=>n.bam(CHU,["SELECT public.profit_unlock_v2($1,$2,'Thử mở bản cũ',$3,$4,$5) r",[CTY,month,maBam(),[a],'state:'+code]]);
  expect((await unlock(prior)).ma).toBe('PT409');
  expect(results.filter(r=>!r.loi)).toHaveLength(1);
  expect(results.find(r=>r.loi)?.loi).toMatch(/PROFIT_SOURCE_CONFLICT/);
  const amount=(await balance(a))[0].amount;
  expect([1200,-500]).toContain(amount);
  expect(ok(await close([a],doc.source_hash,adj(1000),key)).buildings).toEqual(first.buildings);
  expect((await balance(a))[0].amount).toBe(amount);
  const history=await n.pool.query(`SELECT current_snapshot->'profit_monthly' AS pm FROM public.profit_close_revisions
    WHERE building_id=$1 AND period_month=$2 ORDER BY revision_number`,[a,month]);
  expect(history.rows.map(r=>r.pm.unallocated_profit)).toEqual([1000,amount]);
  const now=await state();
  expect(now.rows.find(row=>row.building_id===a).is_settlement).toBe(false);
  ok(await unlock(now.state_hash));
  expect(history.rows[1].pm.unallocated_disposition).toBe('RETAINED_EARNINGS');
});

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
  const manager=next(), salary=next();
  await n.pool.query("INSERT INTO public.profit_managers(id,organization_id,user_id,name) VALUES ($1,$2,$3,'Điều hành')",[manager,CTY,CHU]);
  await n.pool.query(`INSERT INTO public.profit_manager_salaries(id,organization_id,user_id,manager_id,form,basis,amount)
    VALUES ($1,$2,$3,$4,'FIXED','TOTAL_GROUP',200000)`,[salary,CTY,CHU,manager]);
  await n.pool.query("INSERT INTO public.profit_manager_salary_buildings(organization_id,user_id,salary_id,building_id) VALUES($1,$2,$3,$4)",[CTY,CHU,salary,a]);
  const adj=[{building_id:a,adjustment_amount:1200000,adjustment_reason:'Thử chia theo tỷ lệ'}];
  const doc=ok(await n.bam(CHU,['SELECT public.profit_close_preview_v2($1,$2,$3,$4::jsonb) r',[CTY,month,[a],JSON.stringify(adj)]]));
  expect(doc.buildings[0]).toMatchObject({management_salary:200000,house_pool_percent:88,shareholder_percent_total:11,
    house_pool_amount:880000,shareholder_allocated_amount:110000,unallocated_profit:10000});
  const saved=ok(await close([a],(await preview()).source_hash,adj));
  expect(saved.totals).toMatchObject({house_pool_amount:880000,shareholder_allocated_amount:110000,unallocated_profit:10000});
  expect((await balance(a))[0]).toMatchObject({amount:10000,decision:'RETAINED_EARNINGS'});
  const rev=await n.pool.query("SELECT current_snapshot->'profit_monthly' AS pm FROM public.profit_close_revisions WHERE building_id=$1",[a]);
  expect(rev.rows[0].pm).toMatchObject({management_salary:200000,house_pool_amount:880000,unallocated_profit:10000});
  const result=ok(await close([a],(await preview()).source_hash,[{...adj[0],adjustment_amount:2200000}],maBam(),true));
  expect(result.totals).toMatchObject({management_salary:200000,house_pool_amount:1760000,shareholder_allocated_amount:220000,unallocated_profit:20000});
  expect((await balance(a))[0].amount).toBe(20000);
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
