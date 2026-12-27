import { readFileSync, readdirSync } from 'node:fs';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { mauVaCua, thanHamSong } from '../lib/than-ham-song.mjs';
import { CHU, CTY, GIU_A, GIU_AB, LAP, LOAI_CHI, NGOAI, SO_A, SO_B, TOA, TOA_KHAC, homNay, id, lenh, maBam, moNen } from './mot-duong-thu-chi-nen.mjs';

vi.setConfig({ testTimeout: 30_000 });
const migrations = ['collaboration_cashbook_permissions', 'authorize_voucher_creation_by_building', 'authorize_fee_vouchers_by_building']
  .map(name => readdirSync('supabase/migrations').find(file => file.endsWith('_' + name + '.sql')));
const sql = migrations.map(file => readFileSync('supabase/migrations/' + file, 'utf8').replaceAll('\r', ''));
const patches = sql.flatMap(mauVaCua);
const [TV_A, VAI_A, TV_LAP, VAI_LAP, TOA_B, PV_B, HAN_CHE] = [1020,1021,1030,1031,71,72,73].map(id);
const xong = r => { expect(r.loi).toBeUndefined(); return r.ok; };
let n;
beforeAll(async () => {
  n = await moNen({ goc: patches.map(p => p.ten) });
  const c = await n.pool.connect();
  try {
    // Chạy chính các bản vá từ thân trước A, cả lần đầu và khi chạy lại.
    for (const { ten } of patches) await c.query(thanHamSong(ten, { truoc: migrations[0] }).sql.replace(/^CREATE FUNCTION/i, 'CREATE OR REPLACE FUNCTION'));
    await c.query('GRANT SELECT, INSERT, UPDATE, DELETE ON public.roles,public.staff_assignments TO authenticated,anon');
    for (const file of sql) { await c.query(file); await c.query(file); }
  } finally { c.release(); }
  await n.batMotDuong(true);
  await n.pool.query(`
    INSERT INTO app_private.server_feature_flags(feature_key,domain,risk_class,mode,reason,commit_sha,migration_sha256,maintenance_window_id,approval_reference)
      VALUES('special_fee.generate.v1','income_expense','MONEY','ON','thử','phi',repeat('a',64),'phi','phi')
      ON CONFLICT (feature_key) DO UPDATE SET mode='ON',commit_sha='phi',migration_sha256=repeat('a',64),maintenance_window_id='phi',approval_reference='phi';`);
  await n.pool.query(`
    INSERT INTO public.buildings(id,organization_id,user_id,name,province,district,ward) VALUES('${TOA_B}','${CTY}','${CHU}','Toà thứ hai','-','-','-');
    INSERT INTO public.authorization_scopes(id,organization_id,scope_type,building_id) VALUES('${PV_B}','${CTY}','BUILDING','${TOA_B}');
    INSERT INTO public.income_expense_types(id,organization_id,user_id,name,type,is_restricted)
      VALUES('${HAN_CHE}','${CTY}','${CHU}','Chi riêng','expense',true);
  `);
}, 90000);
afterAll(async () => { await n?.dong(); }, 60000);

const count = async () => (await n.mot('SELECT count(*)::int c FROM public.income_expenses')).c;
const compat = (actor, building = TOA, type = LOAI_CHI) => n.bam(actor, ['SELECT public.ie_compat_insert_v2($1,$2) r', [
  JSON.stringify({ organization_id: CTY, building_id: building, user_id: NGOAI, name: 'Chi định kỳ', type: 'EXPENSE',
    voucher_date: homNay(), code: maBam(), total_amount: 350000 }),
  JSON.stringify([{ organization_id: CTY, income_expense_type_id: type, quantity: 1, unit_price: 350000, amount: 350000 }]),
]]);
async function withDeny(member, permission, scope, run) {
  const { id: override } = await n.mot(`INSERT INTO public.member_permission_overrides(organization_id,membership_id,permission_key,effect,scope_mode)
    VALUES ($1,$2,$3,'DENY',$4) RETURNING id`, [CTY, member, 'income_expenses.' + permission, scope ? 'SCOPED' : 'ORGANIZATION']);
  await n.pool.query(`INSERT INTO public.member_override_scopes(organization_id,override_id,scope_id)
    SELECT $1::uuid,$2::uuid,id FROM public.authorization_scopes WHERE organization_id=$1
    AND (CASE WHEN $3::uuid IS NULL THEN scope_type='ORGANIZATION' ELSE id=$3 END) LIMIT 1`, [CTY,override,scope]);
  try { await run(); } finally {
    await n.pool.query('DELETE FROM public.member_override_scopes WHERE override_id=$1', [override]);
    await n.pool.query('DELETE FROM public.member_permission_overrides WHERE id=$1', [override]);
  }
}

it('không còn ghi được hai bảng cũ, quyền đọc vẫn có', async () => {
  for (const name of ['roles', 'staff_assignments']) {
    expect(await n.bam(GIU_A, [`DELETE FROM public.${name} WHERE false RETURNING 1 r`])).toMatchObject({ ma: '42501' });
    xong(await n.bam(GIU_A, [`SELECT count(*) r FROM public.${name}`]));
  }
});

it('người được giao và chủ không cần dòng bảng cũ đều lập được, phiếu ở Chưa chi', async () => {
  for (const nguoi of [GIU_A, GIU_AB, CHU]) {
    const ie = xong(await n.lap({ nguoi, tien: 200000 })).id;
    expect(await n.phieu(ie)).toMatchObject({ duyet: 'UNAPPROVED', so: 'UNPOSTED' });
  }
});

it('đường tương thích ghi tên người đăng nhập, không nhận tên gửi lên', async () => {
  const ie = xong(await compat(GIU_A)).id;
  expect((await n.mot('SELECT user_id FROM public.income_expenses WHERE id=$1', [ie])).user_id).toBe(GIU_A);
});

it('lệnh Cấm thắng bảng cũ, không ảnh hưởng việc chi từ sổ đang giữ', async () => {
  const ie = xong(await n.lap({ tien: 150000 })).id, old = await count();
  await withDeny(TV_A, 'create', null, async () => {
    expect(await n.lap({ nguoi: GIU_A })).toMatchObject({ ma: '42501' });
    expect(await compat(GIU_A)).toMatchObject({ ma: '42501' });
    for (const sql of [
      "SELECT public.pay_period_fee($1,'dien',500000,'2026-07','2026-07') r",
      "SELECT public.pay_utility_bill($1,'ELECTRIC',500000,'2026-07') r",
    ]) {
      expect(await n.bam(GIU_A, [sql, [TOA]])).toMatchObject({ ma: '42501', loi: 'Không có quyền tạo phiếu thu/chi cho toà này' });
    }
    expect(await count()).toBe(old);
    await n.pool.query("SELECT app_private.assert_cashbook_access_v2($1,$2,'CUSTODIAN',$3)", [CTY,SO_A,TV_A]);
    xong(await n.bam(GIU_A, lenh.chi(ie, SO_A)));
    expect((await n.phieu(ie)).so).toBe('POSTED');
  });
  xong(await n.lap({ nguoi: GIU_A }));
});

it('cấm riêng một toà, toà còn lại vẫn lập được', () => withDeny(TV_LAP, 'create', PV_B, async () => {
  expect(await compat(LAP, TOA_B)).toMatchObject({ ma: '42501' });
  xong(await compat(LAP));
}));

it('không cho đường tương thích tạo hạng mục hạn chế, phiếu thiếu toà hay khác công ty', async () => {
  const old = await count();
  expect(await compat(GIU_A, TOA, HAN_CHE)).toMatchObject({ ma: '42501', loi: 'Không có quyền tạo hạng mục thu/chi hạn chế' });
  for (const call of [compat(GIU_A, null), compat(GIU_A, TOA_KHAC), compat(NGOAI)]) {
    expect(await call).toMatchObject({ ma: '42501' });
  }
  expect(await count()).toBe(old);
});

it('trợ lý chỉ lập hạng mục hạn chế đúng toà được giao dù bảng cũ cho phép cả công ty', async () => {
  const c = await n.pool.connect();
  const marker = maBam();
  try {
    await c.query('BEGIN');
    await c.query(`
      UPDATE public.staff_assignments SET permissions='{"income_expenses":{"restricted_create":true}}'
        WHERE organization_id='${CTY}' AND staff_id='${LAP}';
      INSERT INTO public.permission_definitions(key,resource,action,sensitivity,permission_domain,is_active,scope_kinds,required_dimensions)
        VALUES ('income_expenses.restricted_create','income_expenses','restricted_create','MANAGE','TENANT',true,'{ORGANIZATION,BUILDING}','{BUILDING}') ON CONFLICT DO NOTHING;
      INSERT INTO public.authorization_scopes(id,organization_id,scope_type,building_id) VALUES('${id(75)}','${CTY}','BUILDING','${TOA}');
      INSERT INTO public.organization_roles(id,organization_id,name,is_system,status) VALUES('${id(76)}','${CTY}','Quyền hạn chế tại A',false,'ACTIVE');
      INSERT INTO public.role_bindings(id,organization_id,membership_id,role_id,valid_from) VALUES('${id(77)}','${CTY}','${TV_LAP}','${id(76)}','2020-01-01');
      INSERT INTO public.role_binding_scopes(organization_id,role_binding_id,scope_id) VALUES('${CTY}','${id(77)}','${id(75)}');
      INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect) VALUES('${CTY}','${id(76)}','income_expenses.restricted_create','ALLOW');
      INSERT INTO app_private.copilot_ie_writer_capabilities_v1(capability_key,enabled)
        VALUES ('income_expense_draft_v1',true) ON CONFLICT (capability_key) DO UPDATE SET enabled=true;
    `);
    await c.query("SELECT set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: LAP, role: 'authenticated' })]);
    const draft = async building => {
      await c.query(`INSERT INTO app_private.copilot_ie_writer_context_v1(transaction_id,actor_id,organization_id,context_name,marker_digest)
        VALUES (pg_current_xact_id()::text,$1,$2,'copilot_execute_income_expense_v1',extensions.digest(convert_to($3,'UTF8'),'sha256'))`, [LAP, CTY, marker]);
      await c.query('SET LOCAL ROLE authenticated');
      const { rows: [{ r }] } = await c.query('SELECT public.ie_compat_insert_v2($1,$2) r', [
        JSON.stringify({ organization_id: CTY, building_id: building, name: 'Trợ lý lập', type: 'EXPENSE',
          voucher_date: homNay(), code: maBam(), total_amount: 350000, copilot_draft_marker: marker }),
        JSON.stringify([{ income_expense_type_id: HAN_CHE, quantity: 1, unit_price: 350000, amount: 350000 }]),
      ]);
      await c.query('RESET ROLE');
      return r;
    };
    expect((await draft(TOA)).id).toBeTruthy();
    expect((await c.query("SELECT 1 FROM app_private.copilot_ie_writer_context_v1 WHERE transaction_id=pg_current_xact_id()::text")).rowCount).toBe(0);
    await expect(draft(TOA_B)).rejects.toMatchObject({ code: '42501', message: 'Không có quyền tạo hạng mục thu/chi hạn chế' });
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
});

it('quyền mọi toà cần một nơi được lập và không vượt lệnh cấm tại toà đích', async () => {
  const q = () => n.mot("SELECT app_private.authorize_income_expense_on_building($1,$2,'create',$3) AS ok", [LAP,CTY,TOA_B]);
  const scoped = id(75), template = id(76), grant = id(77);
  await n.pool.query(`
    INSERT INTO public.authorization_scopes(id,organization_id,scope_type,building_id) VALUES('${scoped}','${CTY}','BUILDING','${TOA}');
    INSERT INTO public.organization_roles(id,organization_id,name,is_system,status) VALUES('${template}','${CTY}','Phụ trách một nơi',false,'ACTIVE');
    INSERT INTO public.role_bindings(id,organization_id,membership_id,role_id,valid_from) VALUES('${grant}','${CTY}','${TV_LAP}','${template}','2020-01-01');
    INSERT INTO public.role_binding_scopes(organization_id,role_binding_id,scope_id) VALUES('${CTY}','${grant}','${scoped}');
    UPDATE public.role_permissions SET permission_key='income_expenses.all_buildings'
      WHERE role_id='${VAI_LAP}' AND permission_key='income_expenses.create';
  `);
  try {
    expect(await q()).toEqual({ ok: false });
    await n.pool.query("INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect) VALUES($1,$2,'income_expenses.create','ALLOW')", [CTY,template]);
    expect(await q()).toEqual({ ok: true });
    await withDeny(TV_LAP, 'create', PV_B, async () => { expect(await q()).toEqual({ ok: false }); });
  } finally {
    await n.pool.query(`
      DELETE FROM public.role_permissions WHERE role_id='${template}';
      DELETE FROM public.role_binding_scopes WHERE role_binding_id='${grant}';
      DELETE FROM public.role_bindings WHERE id='${grant}';
      DELETE FROM public.organization_roles WHERE id='${template}';
      UPDATE public.role_permissions SET permission_key='income_expenses.create' WHERE role_id='${VAI_LAP}' AND permission_key='income_expenses.all_buildings';
      DELETE FROM public.authorization_scopes WHERE id='${scoped}';
    `);
  }
});

it('thu hồi tư cách thì cả đường chính và đường tương thích từ chối', async () => {
  await n.pool.query("UPDATE public.organization_memberships SET status='SUSPENDED' WHERE id=$1", [TV_A]);
  try {
    expect(await n.lap({ nguoi: GIU_A })).toMatchObject({ ma: '42501' });
    expect(await compat(GIU_A)).toMatchObject({ ma: '42501' });
  } finally { await n.pool.query("UPDATE public.organization_memberships SET status='ACTIVE' WHERE id=$1", [TV_A]); }
});

it('quyền làm hộ theo đúng hai khoá cho phép, giữ nguyên khi đổi tên và giữ quyền riêng', async () => {
  const [company, inherited, holder, reader, holderBinding, readerBinding, scopeA, scopeB] =
    [81, 82, 83, 84, 85, 86, 87, 88].map(id);
  await n.pool.query(`
    INSERT INTO public.permission_definitions(key,resource,action,sensitivity,permission_domain,is_active,scope_kinds,required_dimensions)
      SELECT k,'users',split_part(k,'.',2),'MANAGE','TENANT',true,'{ORGANIZATION}','{}' FROM unnest(ARRAY['users.edit','users.view']) k ON CONFLICT DO NOTHING;
    INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect)
      SELECT '${CTY}', '${id(1001)}', k, 'ALLOW' FROM unnest(ARRAY['users.edit','users.view']) k;
    INSERT INTO public.organization_roles(id,organization_id,name,is_system,status) VALUES
      ('${company}','${CTY}','Vai làm hộ',false,'ACTIVE'),
      ('${holder}','${CTY}','Vai sổ',false,'ACTIVE'),
      ('${reader}','${CTY}','Vai đọc',false,'ACTIVE');
    INSERT INTO app_private.manager_collaboration_roles(organization_id,source_role_id,company_role_id,cashbook_role_id,cashbook_reader_role_id)
      VALUES('${CTY}','${VAI_A}','${company}','${holder}','${reader}');
    INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect)
      SELECT '${CTY}', '${company}', k, 'ALLOW' FROM unnest(ARRAY['income_expenses.create','income_expenses.view']) k;
    INSERT INTO public.permission_definitions(key,resource,action,sensitivity,permission_domain,is_active,scope_kinds,required_dimensions)
      SELECT k,'cashbooks',split_part(k,'.',2),'MANAGE','TENANT',true,'{CASHBOOK}','{CASHBOOK}'
      FROM unnest(ARRAY['cashbooks.view','cashbooks.post','cashbooks.close_confirm']) k ON CONFLICT DO NOTHING;
    INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect) VALUES
      ('${CTY}','${holder}','cashbooks.post','ALLOW'),('${CTY}','${holder}','cashbooks.view','ALLOW'),
      ('${CTY}','${holder}','cashbooks.close_confirm','ALLOW'),
      ('${CTY}','${reader}','cashbooks.view','ALLOW');
    INSERT INTO public.authorization_scopes(id,organization_id,scope_type,cashbook_id) VALUES
      ('${scopeA}','${CTY}','CASHBOOK','${SO_A}'),('${scopeB}','${CTY}','CASHBOOK','${SO_B}');
    INSERT INTO public.role_bindings(id,organization_id,membership_id,role_id,valid_from,inherited_from_binding_id)
      VALUES('${inherited}','${CTY}','${TV_A}','${company}','2020-01-01','${id(1022)}'),
        ('${holderBinding}','${CTY}','${TV_A}','${holder}','2020-01-01','${id(1022)}'),
        ('${readerBinding}','${CTY}','${TV_A}','${reader}','2020-01-01','${id(1022)}');
    INSERT INTO public.role_binding_scopes(organization_id,role_binding_id,scope_id)
      SELECT '${CTY}','${inherited}',id FROM public.authorization_scopes WHERE organization_id='${CTY}' AND scope_type='ORGANIZATION' LIMIT 1;
    INSERT INTO public.role_binding_scopes(organization_id,role_binding_id,scope_id) VALUES
      ('${CTY}','${holderBinding}','${scopeA}'),('${CTY}','${readerBinding}','${scopeB}');
  `);
  const list = async () => (await n.pool.query('SELECT permission_key FROM public.role_permissions WHERE role_id=$1 ORDER BY 1', [company]))
    .rows.map(r => r.permission_key);
  const create = 'income_expenses.create', all = 'income_expenses.all_buildings', view = 'income_expenses.view';
  const original = (await n.pool.query('SELECT permission_key,effect FROM public.role_permissions WHERE role_id=$1', [VAI_A])).rows;
  const save = async permissions => xong(await n.bam(CHU, [
    "SELECT public.upsert_organization_role_v1($1,'Vai đổi tên',$2,$3,'Thử quyền lập') r",
    [VAI_A, permissions ? JSON.stringify(permissions) : null, (await n.mot('SELECT version FROM public.organization_roles WHERE id=$1', [VAI_A])).version],
  ]));
  const orgScope = (await n.mot("SELECT id FROM public.authorization_scopes WHERE organization_id=$1 AND scope_type='ORGANIZATION'", [CTY])).id;
  const inheritedKey = (permissionKey, scope) => ({ sourceRoleId: VAI_A, permissionKey, scopeIds: [scope] });
  for (let round = 0; round < 2; round++) {
    const read = xong(await n.bam(CHU, ['SELECT public.get_member_authorization_v1($1) r', [TV_A]]));
    expect(read.collaborationPermissions).toEqual([
      inheritedKey('cashbooks.close_confirm',scopeA), inheritedKey('cashbooks.post',scopeA),
      inheritedKey('cashbooks.view',scopeA), inheritedKey('cashbooks.view',scopeB),
      inheritedKey(create,orgScope), inheritedKey(view,orgScope),
    ]);
    expect(read.roleBindings.map(x => x.roleId)).toEqual([VAI_A]);
  }
  await save(null);
  expect(await list()).toEqual([create, view]);
  await save(original.filter(x => x.permission_key !== create));
  expect(await list()).toEqual([view]);
  await save([...original,{ permission_key: all, effect: 'ALLOW' }]);
  expect(await list()).toEqual([all,create,view]);
  await save(original.map(x => x.permission_key === create ? { ...x, effect: 'DENY' } : x));
  expect(await list()).toEqual([view]);
  await save(original);
  expect(await list()).toEqual([create,view]);
});

it('lùi B và C hai lượt, chủ vẫn đóng phí đủ 20 toà và không mở lại quyền ghi bảng cũ', async () => {
  const revert = readFileSync('scripts/tests/revert-voucher-creation-by-building.sql', 'utf8');
  const pins = [...sql.slice(1).join('\n').matchAll(/^    \('([^']+)', '([0-9a-f]{32})'/gm)];
  expect(pins).toHaveLength(6);
  const c = await n.pool.connect();
  try {
    await c.query('BEGIN');
    for (let i = 0; i < 2; i++) {
      await c.query(revert);
      for (const [, fn, previous] of pins) {
        const { rows } = await c.query("SELECT md5(replace(prosrc,chr(13),'')) AS hash FROM pg_proc WHERE oid=$1::regprocedure", [fn]);
        expect(rows[0].hash, fn).toBe(previous);
      }
    }
    expect((await c.query("SELECT has_table_privilege('authenticated','public.roles','UPDATE') AS allowed")).rows[0].allowed).toBe(false);
    const buildings = [TOA, TOA_B, ...Array.from({ length: 18 }, (_, i) => id(800 + i))];
    await c.query(`INSERT INTO public.buildings(id,organization_id,user_id,name,province,district,ward)
      SELECT b,$1,$2,'Toà phí '||b::text,'-','-','-' FROM unnest($3::uuid[]) b`, [CTY, CHU, buildings.slice(2)]);
    await c.query("SELECT set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: CHU, role: 'authenticated' })]);
    await c.query('SET LOCAL ROLE authenticated');
    for (const building of buildings) {
      await c.query("SELECT public.pay_period_fee($1,'internet',120000,$2,$2)", [building, homNay().slice(0, 7)]);
    }
    await c.query('RESET ROLE');
    const { rows } = await c.query(`SELECT count(DISTINCT building_id)::int AS n FROM public.income_expenses
      WHERE organization_id=$1 AND building_id=ANY($2) AND total_amount=120000 AND deleted_at IS NULL`, [CTY, buildings]);
    expect(rows[0].n).toBe(20);
    for (const file of sql.slice(1)) { await c.query(file); await c.query(file); }
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
});

it('đóng phí song song tại hai toà không nâng khoá công ty giữa chừng', async () => {
  const month = homNay().slice(0, 7);
  const request = building => ["SELECT public.pay_period_fee($1,'internet',120000,$2,$2) r", [building,month]];
  const results = await n.cungLuc(['SELECT id FROM public.organizations WHERE id=$1 FOR UPDATE', [CTY]],
    [[GIU_A, request(TOA)], [GIU_AB, request(TOA_B)]]);
  results.forEach(xong);
});

it('sinh phí ba toà, bỏ riêng toà bị Cấm và trả tên để hiện lên web', async () => {
  const third = id(91), period = homNay().slice(0,7);
  await n.pool.query(`
    INSERT INTO public.buildings(id,organization_id,user_id,name,province,district,ward)
      VALUES('${third}','${CTY}','${CHU}','Toà thứ ba','-','-','-');
    INSERT INTO public.building_fee_accounts(building_id, fee_category, default_amount, user_id)
      SELECT b.id, 'rac', 50000, '${CHU}' FROM public.buildings b WHERE b.organization_id='${CTY}';`);
  await withDeny(TV_LAP, 'create', PV_B, async () => {
    const result = xong(await n.bam(LAP, ['SELECT public.generate_special_fees_v1($1,$2,$3) r', [period, [TOA,TOA_B,third], maBam()]]));
    expect(result).toMatchObject({ created: 2, skippedBuildings: ['Toà thứ hai'] });
    expect((await n.mot('SELECT count(*)::int c FROM public.income_expenses WHERE id=ANY($1) AND building_id=$2',
      [result.voucherIds, TOA_B])).c).toBe(0);
  });
});

it('phí quản lý cần thêm quyền hạn chế, khi sinh cả lô vẫn tạo đúng phí khác', async () => {
  const period = homNay().slice(0,7);
  await n.pool.query(`INSERT INTO public.building_fee_accounts(building_id,fee_category,default_amount,user_id)
    VALUES($1,'quan_ly',90000,$2),($1,'ve_sinh',100000,$2)`, [TOA,CHU]);
  await withDeny(TV_LAP, 'restricted_create', null, async () => {
    const request = ["SELECT public.pay_period_fee($1,'quan_ly',90000,$2,$2) r",[TOA,period]];
    expect(await n.bam(LAP, request)).toMatchObject({ ma:'42501',loi:'Không có quyền tạo hạng mục thu/chi hạn chế' });
    const result=xong(await n.bam(LAP,['SELECT public.generate_special_fees_v1($1,$2,$3) r',[period,[TOA],maBam()]]));
    expect(result).toMatchObject({ created: 1, skippedBuildings: [`Toà thử ${TOA.slice(-2)}`] });
    expect((await n.mot('SELECT total_amount::int n FROM public.income_expenses WHERE id=ANY($1)',
      [result.voucherIds])).n).toBe(100000);
  });
});

it.each(['đường chính', 'đường tương thích'])('hai người lập phiếu thu đồng thời qua %s và đường tương thích', async (first) => {
  const kind=id(first==='đường chính' ? 101 : 102);
  await n.pool.query(`INSERT INTO public.income_expense_types(id,organization_id,user_id,name,type)
    VALUES ($1,$2,$3,$4,'income')`,[kind,CTY,CHU,'Thu thử '+first]);
  const day=homNay(-1), amount=178000;
  const line={ income_expense_type_id:kind,quantity:1,unit_price:amount,start_date:day,end_date:day };
  const main=[`SELECT to_jsonb(public.create_income_expense_v1('INCOME','Thu thử',$1,NULL,NULL,NULL,NULL,NULL,NULL,$2,$3::jsonb,true,NULL,$4,$5::jsonb,$6)) r`,
    [TOA,SO_A,JSON.stringify([await n.anh(GIU_AB)]),day,JSON.stringify([line]),maBam()]];
  const legacy=actor=>['SELECT public.ie_compat_insert_v2($1,$2) r',[JSON.stringify({
    organization_id:CTY,building_id:TOA,user_id:actor,name:'Thu tại toà',type:'INCOME',
    account_id:SO_A,voucher_date:day,code:maBam(),total_amount:amount,
  }),JSON.stringify([{...line,organization_id:CTY,amount}])]];
  const before = await count();
  const results = await n.cungLuc(['SELECT id FROM public.organizations WHERE id=$1 FOR UPDATE',[CTY]],
    [[GIU_AB,first==='đường chính' ? main : legacy(GIU_AB)],[GIU_A,legacy(GIU_A)]]);
  expect(results.map(r => r.ma)).not.toContain('40P01');
  const vouchers=results.map(xong);
  expect(await count()).toBe(before+2);
  expect(new Set(vouchers.map(x=>x.id)).size).toBe(2);
  for (const item of vouchers) expect(await n.phieu(item.id)).toMatchObject({duyet:'APPROVED',soQuy:SO_A});
});
