// Dự kiến và xem trước chốt dùng cùng dữ liệu giả trên PostgreSQL dùng một lần.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { CHU, CTY, LAP, NGOAI, id, maBam, moNen } from './mot-duong-thu-chi-nen.mjs';

vi.setConfig({ testTimeout: 30_000 });
const read = file => readFileSync('supabase/migrations/' + file, 'utf8').replaceAll('\r', '');
const month = '2026-11-01';
const [a, b, shareholder, manager, salary] = [8101,8102,8103,8104,8105].map(id);
let n;
const ok = result => { expect(result.loi).toBeUndefined(); return result.ok; };
const query = (period = month, who = null) =>
  ['SELECT public.shareholder_month_forecast_v1($1,$2,$3) r', [CTY,period,who]];
const forecast = async (period = month) => ok(await n.bam(LAP,query(period)));
const preview = async (period = month) => ok(await n.bam(CHU,[
  'SELECT public.profit_close_preview_v2($1,$2,$3) r', [CTY,period,[a,b]]]));

beforeAll(async () => {
  n = await moNen({
    goc: ['public.profit_close_state_v2','app_private.authorized_scope_v3','public.add_cycle','app_private.thu_chi_mot_duong_v1','public.shareholder_month_forecast_v1','public.landlord_ihome_profit_v1',
      'public.profit_close_preview_v2','public.profit_close_v2','public.profit_reclose_v2',
      'public.profit_unlock_v2','public.can_view_restricted_ie','public.is_admin','app_private.stamp_invoice_month_v1'],
    trigger: ['a02_ie_items_profit_lock','a02_ie_items_profit_period_lock','a10_profit_month_lock_requires_no_pending',
      'profit_close_revisions_append_only_v2','profit_close_runs_append_only_v2','house_pool_capture_revision'],
  });
  await n.batMotDuong(true);
  const rec=read('20261226132615_recurring_voucher_periods.sql');
  const pos=rec.indexOf('CREATE TABLE IF NOT EXISTS app_private.recurring_voucher_periods (');
  await n.pool.query(rec.slice(pos,rec.indexOf('\n);',pos)+3));
  await n.pool.query(read('20261126015743_gom_loi_nhuan_va_hoan_quy_dong_loat.sql').match(/DO \$replay\$[\s\S]*?\$replay\$;/)[0]);
  await n.pool.query(read('20261203163222_du_kien_loai_doanh_thu_bo_coc.sql'));
  expect((await n.mot(`SELECT md5(prosrc) digest FROM pg_proc
    WHERE oid='public.shareholder_month_forecast_v1(uuid,date,uuid)'::regprocedure`)).digest).toBe('4596f50efa9e13ba58a27f5e37e4b833');
  const migration = read('20261229170336_tach_toa_van_hanh_khoi_chot_loi_nhuan.sql');
  await n.pool.query(migration);
  await n.pool.query(migration);

  await n.pool.query(`
    INSERT INTO public.permission_definitions(key,resource,action,sensitivity,permission_domain,is_active,scope_kinds,required_dimensions)
      SELECT k,split_part(k,'.',1),split_part(k,'.',2),'ELEVATED','TENANT',true,'{ORGANIZATION}','{}'
      FROM unnest(ARRAY['shareholder_profit.view','shareholder_profit.lock','shareholder_profit.unlock',
        'reports_finance.profit_distribution','shareholder_profit.view_building_totals']) k;
    DELETE FROM public.role_permissions WHERE role_id IN (
      SELECT rb.role_id FROM public.role_bindings rb JOIN public.organization_memberships m ON m.id=rb.membership_id
      WHERE m.organization_id='${CTY}' AND m.user_id='${LAP}');
    INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect)
      SELECT m.organization_id,rb.role_id,k,'ALLOW' FROM public.role_bindings rb
      JOIN public.organization_memberships m ON m.id=rb.membership_id
      CROSS JOIN unnest(CASE WHEN m.user_id='${LAP}' THEN ARRAY['reports_finance.profit_distribution','shareholder_profit.view_building_totals']
        ELSE ARRAY['shareholder_profit.view','shareholder_profit.lock','shareholder_profit.unlock'] END) k
      WHERE m.organization_id='${CTY}' AND m.user_id IN ('${CHU}','${LAP}');
    INSERT INTO public.buildings(id,organization_id,user_id,name,province,district,ward)
      VALUES ('${a}','${CTY}','${CHU}','Nhà A','-','-','-'), ('${b}','${CTY}','${CHU}','Nhà B riêng','-','-','-');
    INSERT INTO public.shareholders(id,organization_id,user_id,auth_user_id,name)
      VALUES ('${shareholder}','${CTY}','${CHU}','${LAP}','Cổ đông thử'),
        ('${id(8110)}','${CTY}','${CHU}',NULL,'Cổ đông khác');
    INSERT INTO public.building_shareholders(building_id,shareholder_id,organization_id,user_id,percent)
      SELECT id,'${shareholder}','${CTY}','${CHU}',100 FROM public.buildings WHERE id IN ('${a}','${b}');
    INSERT INTO public.profit_managers(id,organization_id,user_id,name) VALUES ('${manager}','${CTY}','${CHU}','Điều hành');
    INSERT INTO public.profit_manager_salaries(id,organization_id,user_id,manager_id,form,basis,amount)
      VALUES ('${salary}','${CTY}','${CHU}','${manager}','FIXED','TOTAL_GROUP',2000000);
    INSERT INTO public.profit_manager_salary_buildings(organization_id,user_id,salary_id,building_id)
      SELECT '${CTY}','${CHU}','${salary}',id FROM public.buildings WHERE id IN ('${a}','${b}');
    INSERT INTO app_private.landlord_operations(building_id,organization_id,landlord_name,effective_from,created_by,updated_by)
      VALUES ('${b}','${CTY}','Chủ thử','${month}','${CHU}','${CHU}');
    INSERT INTO public.income_expenses(user_id,organization_id,building_id,type,name,voucher_date,total_amount,approval_status,approved_at,approved_by)
      SELECT '${CHU}','${CTY}',id,'INCOME','Thu thử',d,10000000,'APPROVED',now(),'${CHU}'
      FROM public.buildings CROSS JOIN unnest(ARRAY[date '2026-09-01',date '2026-10-01',date '${month}']) d WHERE id IN ('${a}','${b}');
  `);
}, 120_000);
afterAll(async () => { await n?.dong(); },60_000);

it('thiếu buildings.view vẫn loại nhà vận hành trước khi chia lương, khớp xem trước chốt', async () => {
  expect(ok(await n.bam(LAP,['SELECT public.can_access_building($1) r',[b]]))).toBe(false);
  expect(ok(await n.bam(LAP,['SELECT public.landlord_ihome_profit_v1($1,$1) r',[month]]))).toEqual([]);
  const report = await forecast();
  expect(report.houses).toMatchObject([{id:a,profit:10000000,salary:2000000,share:8000000,pool:0,mixed_salary_group:true}]);
  expect(JSON.stringify(report)).not.toContain(b);
  expect(JSON.stringify(report)).not.toContain('Nhà B riêng');
  const {buildings} = await preview();
  expect(buildings).toMatchObject([{building_id:a,management_salary:report.houses[0].salary,
    shareholder_allocated_amount:report.houses[0].share}]);
});

it('từ chối xem chéo công ty và xem thay cổ đông khác', async () => {
  expect((await n.bam(NGOAI,query())).ma).toBe('42501');
  expect((await n.bam(LAP,query(month,id(8110)))).ma).toBe('42501');
});

it('nhà ngoài phần góp vẫn tham gia nhóm trước hiệu lực, không lộ tên hoặc mã trong cả hai kỳ', async () => {
  const setShare = percent => n.pool.query(
    'UPDATE public.building_shareholders SET percent=$1 WHERE building_id=$2 AND shareholder_id=$3',[percent,b,shareholder]);
  await setShare(0);
  try {
    const before = await forecast('2026-10-01');
    const after = await forecast();
    expect(before.houses).toMatchObject([{id:a,salary:1000000,share:9000000,mixed_salary_group:false}]);
    expect(after.houses).toMatchObject([{id:a,salary:2000000,share:8000000,mixed_salary_group:true}]);
    for (const report of [before,after]) {
      expect(JSON.stringify(report)).not.toContain(b);
      expect(JSON.stringify(report)).not.toContain('Nhà B riêng');
    }
  } finally { await setShare(100); }
});

it('ngừng vận hành vẫn tách kỳ đã quyết toán, chỉ trở lại khi lần cuối là mở lại', async () => {
  const active = value => n.pool.query('UPDATE app_private.landlord_operations SET is_active=$1 WHERE building_id=$2',[value,b]);
  await n.pool.query(`INSERT INTO app_private.landlord_settlement_closes
    (building_id,organization_id,period_month,actor,action,revision,snapshot,source_hash,net_amount)
    VALUES($1,$2,$3,$4,'CLOSE',1,'{}','test',0)`,[b,CTY,month,CHU]);
  await active(false);
  try {
    expect((await forecast()).houses).toMatchObject([{id:a,salary:2000000,mixed_salary_group:true}]);
    await n.pool.query(`INSERT INTO app_private.landlord_settlement_closes
      (building_id,organization_id,period_month,actor,action,revision,reason)
      VALUES($1,$2,$3,$4,'REOPEN',2,'Thử mở lại')`,[b,CTY,month,CHU]);
    expect((await forecast()).houses).toMatchObject([a,b].map(id => ({id,salary:1000000,share:9000000,mixed_salary_group:false})));
  } finally { await active(true); }
});

it('giữ nguyên kỳ chốt trước hiệu lực khi quản lý ngừng hoạt động, bỏ cảnh báo và lương ở kỳ mới', async () => {
  const prior = '2026-09-01';
  const doc = ok(await n.bam(CHU,['SELECT public.profit_close_preview_v2($1,$2) r',[CTY,prior]]));
  ok(await n.bam(CHU,['SELECT public.profit_close_v2($1,$2,$3,$4,$5,$6) r',
    [CTY,prior,doc.source_hash,'Chốt kỳ trước khi chuyển mô hình',maBam(),[a,b]]]));
  const active = value => n.pool.query('UPDATE public.profit_managers SET is_active=$1 WHERE id=$2',[value,manager]);
  await active(false);
  try {
    expect((await forecast(prior)).houses).toMatchObject([a,b].map(id => ({
      id,locked:true,salary:1000000,share:9000000,mixed_salary_group:false,
    })));
    expect((await forecast()).houses).toMatchObject([{id:a,locked:false,salary:0,share:10000000,mixed_salary_group:false}]);
  } finally { await active(true); }
});
