// Nguồn X đã được trả qua Y. Dùng PostgreSQL riêng, dữ liệu giả và một giao dịch cho từng lần bấm.
import { readFileSync, readdirSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { CTE_STABLE_FN_LOCKS } from '../lib/stable-fn-locks-sql.mjs';
import { mauVaCua, thanHamSong } from '../lib/than-ham-song.mjs';
import { CHU, CTY, GIU_A, SO_A, TOA, homNay, id, maBam, md5, moNen } from './mot-duong-thu-chi-nen.mjs';

const files = readdirSync('supabase/migrations');
const file = files.find(f => f.endsWith('_mo_lai_no_khi_hoan_sau_tang.sql'));
const read = f => readFileSync('supabase/migrations/' + f, 'utf8').replaceAll('\r', '');
const migration = read(file);
const [patch] = mauVaCua(migration);
const fn = 'app_private.reopen_invoice_sources_v1';
const previous = thanHamSong(fn, { truoc: file });
const live = thanHamSong(fn);
const rent = 700_000, delta = 300_000;
let n;
const query = (sql, params) => n.pool.query(sql, params);
const rpc = async (actor, sql, params) => {
  const r = await n.bam(actor, [sql, params]);
  if (r.ma) throw new Error(`${r.ma} ${r.loi}\n${sql}`);
  return r.ok;
};

beforeAll(async () => {
  n = await moNen({
    goc: [fn, 'public.record_invoice_collection_v5', 'public.reverse_invoice_collection_v5', 'public.adjust_invoice_v2',
      'public.cancel_invoice_with_credit_v1', 'public.create_invoice_with_credit_v1',
      'public.terminate_contract_forfeit_with_credit_v1', 'public.reverse_contract_forfeit_v1', 'app_private.contract_open_debt_v1',
      'app_private.current_uid_v1', 'app_private.profit_month_locked_v1', 'app_private.can_edit_invoice_building_v1',
      'app_private.meter_capture_assert_invoice_facts_v1', 'app_private.allocate_finance_collection_components_v1'],
    duTrigger: ['public.invoices', 'public.invoice_items', 'public.payments', 'public.invoice_payment_collections',
      'public.invoice_payment_tenders', 'public.invoice_payment_allocations', 'public.income_expenses', 'public.income_expense_items',
      'public.contracts', 'public.contract_terminations', 'public.contract_exit_cases', 'app_private.termination_forfeit_authorizations'],
  });
  // moNen bỏ qua CREATE OR REPLACE TRIGGER. Nạp đúng khai báo AFTER UPDATE từ migration gốc.
  const base = read(files.find(f => f.endsWith('_contract_receipt_foundation.sql')));
  await query(base.match(/CREATE OR REPLACE TRIGGER reopen_invoice_sources AFTER UPDATE ON public\.invoices[^;]+;/)[0]);
  await query(base.match(/INSERT INTO app_private\.server_feature_flags\([^;]+;/)[0]);
  const electric = read(files.find(f => f.endsWith('_dien_chuyen_phong.sql')));
  await query(electric.match(/CREATE TABLE IF NOT EXISTS app_private\.room_transfer_electric_enforcement[^]*?ON CONFLICT DO NOTHING;/)[0]);
  await query(read(files.find(f => f.endsWith('_bat_chot_dien_chuyen_phong.sql'))));
  await n.batMotDuong(true);
  await query(`
    INSERT INTO public.permission_definitions(key,resource,action,sensitivity,permission_domain,is_active,scope_kinds,required_dimensions)
      SELECT k,split_part(k,'.',1),split_part(k,'.',2),'MANAGE','TENANT',true,'{ORGANIZATION,AREA,BUILDING,CASHBOOK}','{}'
        FROM unnest(ARRAY['thu_tien.collect','thu_tien.undo','invoices.record_payment','invoices.create','invoices.edit','invoices.cancel',
          'invoices.delete','excess_amounts.view','contracts.view','contracts.edit','contracts.terminate']) k ON CONFLICT DO NOTHING;
    INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect)
      SELECT '${CTY}',r,key,'ALLOW' FROM unnest(ARRAY['${id(1001)}','${id(1021)}']::uuid[]) r,public.permission_definitions
        WHERE resource IN ('thu_tien','invoices','contracts','excess_amounts') AND key<>'thu_tien.undo';
    UPDATE public.organization_memberships SET activated_at='2020-01-01' WHERE organization_id='${CTY}' AND user_id='${CHU}';
    INSERT INTO app_private.personal_cash_books(organization_id,membership_id,account_id) VALUES('${CTY}','${id(1020)}','${SO_A}');
    INSERT INTO public.organization_invoice_settings(organization_id,auto_approve_invoice) VALUES('${CTY}',true);
    INSERT INTO public.income_expense_types(id,organization_id,user_id,name,type,is_deposit) VALUES
      ('${id(44)}','${CTY}','${CHU}','Thu tiền hoá đơn','income',false),('${id(45)}','${CTY}','${CHU}','Tiền phòng','income',false),
      ('${id(46)}','${CTY}','${CHU}','Tiền Cọc','income',true),('${id(47)}','${CTY}','${CHU}','Tiền khách trả thừa','income',false);
    INSERT INTO public.accounts(id,organization_id,user_id,code,name,is_virtual)
      VALUES('${id(133)}','${CTY}','${CHU}','SO133','Cấn trừ thanh lý (nội bộ)',true);
    INSERT INTO app_private.server_feature_flags(feature_key,domain,risk_class,mode,reason,commit_sha,migration_sha256,maintenance_window_id,approval_reference)
      SELECT k,'invoice','MONEY','ON','thử','thu',repeat('a',64),'thu','thu' FROM unnest(ARRAY['invoice.collection.v5',
        'invoice.collection.reverse.v5','customer.credit.reverse.v1','customer.credit.apply.v1','invoice.create.v1','invoice.cancel.v1']) k
      ON CONFLICT (feature_key) DO UPDATE SET mode='ON',commit_sha='thu',migration_sha256=repeat('a',64),maintenance_window_id='thu',approval_reference='thu';`);

  await query(`REVOKE ALL ON FUNCTION ${fn}() FROM PUBLIC,anon,authenticated,service_role`);
  expect(await n.mot("SELECT mode FROM app_private.server_feature_flags WHERE feature_key='thu_tien.no_o_to_cu.v1'")).toEqual({ mode: 'OFF' });
}, 120_000);
afterAll(async () => {
  try { if (n) expect(n.loiNuot).toEqual([]); }
  finally { await n?.dong(); }
}, 60_000);

// Lùi riêng phép thử nâng cấp. Các ca hồi quy dùng định nghĩa mới nhất, kể cả khi có bản vá sau.
const definition = `SELECT oid,proowner,proconfig,proacl,prosecdef,provolatile,md5(replace(prosrc,chr(13),'')) body
  FROM pg_proc WHERE oid='${fn}()'::regprocedure`;
it('áp nguyên migration hai lượt từ thân liền trước, giữ chủ sở hữu, quyền và đường tìm kiếm', async () => {
  const c = await n.pool.connect();
  const inspect = () => c.query(definition).then(r => r.rows[0]);
  try {
    await c.query('BEGIN');
    await c.query('SET LOCAL check_function_bodies=on');
    await c.query(previous.sql);
    const before = await inspect();
    expect(before).toMatchObject({ body: patch.md5Cu, provolatile: 'v', prosecdef: true });
    for (let i = 0; i < 2; i++) {
      await c.query(migration);
      expect(await inspect()).toEqual({ ...before, body: patch.md5Moi });
    }
  } finally { await c.query('ROLLBACK'); c.release(); }
  expect((await n.mot(definition)).body).toBe(md5(live.than));
});

const grouped = async () => (await n.mot('SELECT app_private.collect_by_contract_enabled_v1($1) on_off', [CTY])).on_off;
const toggle = on => query(`UPDATE app_private.server_feature_flags SET mode=$1,commit_sha='thu',migration_sha256=repeat('a',64),
  maintenance_window_id='thu',approval_reference='thu' WHERE feature_key='thu_tien.no_o_to_cu.v1'`, [on ? 'ON' : 'OFF']);
const status = i => n.mot(`SELECT status,paid_amount::int paid,remaining_amount::int due FROM public.invoices WHERE id=$1`, [i]);
const observe = `SELECT status,paid_amount::int paid,total_amount::int total,adjustment_revision,updated_at::text,xmin::text
  FROM public.invoices WHERE id=$1`;
const debt = async c => (await n.mot('SELECT app_private.contract_open_debt_v1($1,$2)::int due', [CTY,c])).due;
const paid = amount => ({ status: 'PAID', paid: amount, due: 0 });
const unpaid = amount => ({ status: 'APPROVED', paid: 0, due: amount });
const partial = (amount, due) => ({ status: 'PARTIAL_PAID', paid: amount, due });

async function collect(i, amount) {
  const tenders = [{ payment_method: 'TM', account_id: SO_A, gross_amount: amount }];
  return rpc(GIU_A, "SELECT public.record_invoice_collection_v5($1,$2,$3::jsonb,'REJECT',false,NULL,NULL,$4,$5) r",
    [i, homNay(), JSON.stringify(tenders), (await status(i)).paid, maBam()]);
}
const undo = 'SELECT public.reverse_invoice_collection_v5($1,$2,$3,$4) r';
const reverse = (receipt, key = maBam()) => rpc(GIU_A, undo,
  [receipt.collection_id, homNay(), 'Thu nhầm phòng', key]);
const cancel = i => rpc(GIU_A, 'SELECT public.cancel_invoice_with_credit_v1($1,$2) r', [i, maBam()]);

function line(amount) {
  return { type: 'RENT', description: 'Tiền phòng', accounting_class: 'REVENUE', quantity: 1, coefficient: 1, unit_price: amount, amount, sort_order: 0 };
}
async function adjust(i, amount) {
  const row = await n.mot(`SELECT t.id, i.adjustment_revision v, i.paid_amount p, i.updated_at::text u
    FROM public.invoices i JOIN public.invoice_items t ON t.invoice_id=i.id WHERE i.id=$1`, [i]);
  return rpc(CHU, `SELECT to_jsonb(public.adjust_invoice_v2(p_invoice_id=>$1,p_after_items=>$2::jsonb,p_discount_amount=>0,
    p_reason=>'Sửa giá phòng',p_expected_revision=>$3,p_expected_paid_amount=>$4,p_expected_updated_at=>$5,p_idempotency_key=>$6)) r`,
    [i, JSON.stringify([{ id: row.id, ...line(amount) }]), row.v, row.p, row.u, maBam()]);
}

let seq = 0;
async function fixture({ chain = false, expired = false, deposit = 0, direct = 0 } = {}) {
  expect(await grouped()).toBe(false);
  const k = ++seq, contract = id(6000 + k), room = id(7000 + k), tenant = id(8000 + k);
  await query('INSERT INTO public.rooms(id,organization_id,building_id,name,rent_price,deposit_amount) VALUES($1,$2,$3,$4,$5,$6)',
    [room, CTY, TOA, 'Phòng thử ' + k, rent, deposit]);
  await query('INSERT INTO public.tenants(id,organization_id,user_id,full_name,phone) VALUES($1,$2,$3,$4,$5)',
    [tenant, CTY, CHU, 'Khách thử ' + k, '090000' + String(k).padStart(4, '0')]);
  await query(`INSERT INTO public.contracts(id,organization_id,user_id,tenant_id,room_id,contract_number,status,signed_date,start_date,end_date,rent_price,total_deposit)
    VALUES($1,$2,$3,$4,$5,$6,'ACTIVE',$7,$7,$8,$9,$10)`, [contract, CTY, CHU, tenant, room, 'HD-' + k, homNay(-120), homNay(240), rent, deposit]);
  if (deposit) {
    const day = homNay(-2);
    await rpc(GIU_A, `SELECT to_jsonb(public.create_income_expense_v1('INCOME','Thu cọc thử',$1,$2,$3,$4,'Khách thử',NULL,NULL,$5,'[]'::jsonb,false,NULL,$6,$7::jsonb,$8)) r`,
      [TOA, room, tenant, contract, SO_A, day, JSON.stringify([{ income_expense_type_id: id(46), quantity: 1, unit_price: deposit, start_date: day, end_date: day }]), maBam()]);
  }
  const [year, month] = homNay().split('-').map(Number);
  async function issue(offset, source) {
    const billing = new Date(Date.UTC(year, month - 1 + offset, 1)).toISOString().slice(0, 7);
    const amount = source ? (await status(source)).due : 0;
    const origin = source ? [{ type: 'invoice', id: source, amount }] : [];
    const result = await rpc(GIU_A, `SELECT public.create_invoice_v1(p_contract_id=>$1,p_building_id=>$2,p_room_id=>$3,p_billing_month=>$4,
      p_issue_date=>$5,p_due_date=>$6,p_kind=>'MONTHLY',p_subtotal=>$7,p_discount_amount=>0,p_total_amount=>$8,p_previous_debt=>$9,
      p_items=>$10::jsonb,p_idempotency_key=>$11,p_previous_debt_sources=>$12::jsonb) r`,
      [contract, TOA, room, billing, homNay(-7), homNay(!offset && expired ? -2 : 15), rent, rent + amount, amount,
        JSON.stringify([line(rent)]), maBam(), JSON.stringify(origin)]);
    return result.invoice_id;
  }
  const w = chain ? await issue(-2) : null;
  const x = await issue(-1, w);
  if (direct) await collect(x, direct);
  const y = await issue(0, x);
  const total = (chain ? 3 : 2) * rent - direct;
  expect(await status(y)).toEqual(unpaid(total));
  return { contract, x, y, w, total, start: await n.soDu(SO_A) };
}

async function increase({ w, x, y, total }, on = false) {
  const source = w ? 2 * rent : rent;
  const receipt = await collect(y, total);
  expect(await status(x)).toEqual(paid(source));
  expect(await status(y)).toEqual(paid(total));
  await adjust(y, rent + delta);
  expect(await status(y)).toEqual(partial(total, delta));
  expect(await status(x)).toEqual(on ? unpaid(rent) : paid(source));
  return receipt;
}

it('thu đủ, tăng rồi hoàn và huỷ Y giữ đúng nợ X trên hợp đồng', async () => {
  const f = await fixture(), { contract, x, y, start, total } = f;
  const receipt = await increase(f);
  expect(receipt.parts).toBeUndefined();
  expect(receipt).toMatchObject({ credit_amount: 0, rounding_amount: 0, applied_amount: total });
  expect(await n.soDu(SO_A) - start).toBe(total);
  const key = maBam();
  await reverse(receipt, key);
  expect(await status(x), 'Nợ X phải mở sau hoàn').toEqual(unpaid(rent));
  expect(await status(y)).toEqual(unpaid(total + delta));
  expect(await debt(contract)).toBe(total + delta);
  expect(await n.soDu(SO_A)).toBe(start);
  await reverse(receipt, key);
  await cancel(y);
  expect((await status(y)).status).toBe('CANCELLED');
  expect(await status(x)).toEqual(unpaid(rent));
  expect(await debt(contract)).toBe(rent);
  expect(await n.soDu(SO_A)).toBe(start);
});

it('giảm dưới số đã thu bị từ chối 55000, giữ nguyên X và Y', async () => {
  const f = await fixture();
  await increase(f);
  const before = await Promise.all([f.x, f.y].map(i => n.mot(observe, [i])));
  await expect(adjust(f.y, rent - delta)).rejects.toThrow(/55000 .*thấp hơn tiền đã phân bổ/);
  expect(await Promise.all([f.x, f.y].map(i => n.mot(observe, [i])))).toEqual(before);
  expect(await status(f.y)).toEqual(partial(f.total, delta));
  expect(await n.soDu(SO_A) - f.start).toBe(f.total);
});

it('giảm Y về đúng số đã thu thì Y đủ, X vẫn đã trả', async () => {
  const f = await fixture();
  await increase(f);
  await adjust(f.y, rent);
  expect(await status(f.y)).toEqual(paid(f.total));
  expect(await status(f.x)).toEqual(paid(rent));
  expect(await n.soDu(SO_A) - f.start).toBe(f.total);
});

it('bỏ cọc và lùi bỏ cọc giữ tiền đã thu ở Y và giữ X đã trả', async () => {
  const deposit = 500_000;
  const f = await fixture({ deposit }), { contract, x, y, total } = f;
  await increase(f);
  const before = await n.mot(observe, [x]);
  const result = await rpc(CHU, "SELECT public.terminate_contract_forfeit_with_credit_v1($1,$2,'[]',$3) r",
    [contract, homNay(), maBam()]);
  expect(result.termination.kept_paid_amount).toBe(total);
  expect(await status(y)).toEqual({ status: 'CANCELLED', paid: total, due: 0 });
  expect(await n.mot(observe, [x]), 'Bỏ cọc phải giữ nguyên X').toEqual(before);
  const { id: snapshot } = await n.mot('SELECT id FROM app_private.contract_forfeit_snapshots WHERE contract_id=$1 AND reversed_at IS NULL', [contract]);
  const back = await rpc(CHU, "SELECT public.reverse_contract_forfeit_v1($1,'Khách ở lại',$2,false) r", [contract, `undo:${snapshot}:${maBam()}`]);
  expect(back.deposit).toBe(deposit);
  expect(await status(y)).toEqual(partial(total, delta));
  expect(await n.mot(observe, [x]), 'Lùi bỏ cọc phải giữ nguyên X').toEqual(before);
  expect(await n.soDu(SO_A) - f.start).toBe(total);
});

it('chuỗi W ← X ← Y mở cả hai nguồn khi hoàn Y sau tăng', async () => {
  const f = await fixture({ chain: true });
  const receipt = await increase(f);
  expect(await status(f.w)).toEqual(paid(rent));
  await reverse(receipt);
  expect(await status(f.x)).toEqual(unpaid(2 * rent));
  expect(await status(f.w)).toEqual(unpaid(rent));
  expect(await status(f.y)).toEqual(unpaid(f.total + delta));
});

it.each(['trước', 'sau'])('%s vá, bật thu theo hợp đồng sau khi chép nợ thì X mở ngay lúc tăng Y', async when => {
  const f = await fixture();
  await toggle(true);
  try {
    if (when === 'trước') await query(previous.sql);
    expect(await grouped()).toBe(true);
    const receipt = await increase(f, true);
    expect(receipt.parts).toMatchObject([{ invoice_id: f.y, applied_amount: f.total }]);
    await reverse(receipt);
    expect(await status(f.x)).toEqual(unpaid(rent));
    expect(await status(f.y)).toEqual(unpaid(f.total + delta));
    expect(await n.soDu(SO_A)).toBe(f.start);
  } finally {
    if (when === 'trước') await query(live.sql);
    await toggle(false);
  }
});

it('tiền giảm khi Y vẫn PAID không ghi lại X, kể cả thời điểm cập nhật', async () => {
  const { x, y, total } = await fixture();
  await collect(y, total);
  expect(await status(x)).toEqual(paid(rent));
  expect(await status(y)).toEqual(paid(total));
  // Mô phỏng đầu vào của trigger trong giao dịch lùi. RPC không cho giảm dưới số đã thu.
  const c = await n.pool.connect();
  const snapshot = () => c.query(observe, [x]).then(r => r.rows[0]);
  try {
    await c.query('BEGIN');
    const before = await snapshot();
    const changed = await c.query(`UPDATE public.invoices SET total_amount=total_amount-$2,paid_amount=paid_amount-$2
      WHERE id=$1 RETURNING status,paid_amount::int paid`, [y, delta]);
    expect(changed.rows).toEqual([{ status: 'PAID', paid: total - delta }]);
    expect(await snapshot(), 'X phải giữ nguyên khi Y vẫn PAID').toEqual(before);
  } finally { await c.query('ROLLBACK'); c.release(); }
});

it('hai lần thu rồi tăng, hoàn lần sau phải mở X dù Y vẫn thu một phần', async () => {
  const { x, y, total, start } = await fixture();
  await collect(y, delta);
  const last = await collect(y, total - delta);
  await adjust(y, rent + delta);
  expect(await status(x)).toEqual(paid(rent));
  expect(await status(y)).toEqual(partial(total, delta));
  await reverse(last);
  expect(await status(x)).toEqual(unpaid(rent));
  expect(await status(y)).toEqual(partial(delta, total));
  expect(await n.soDu(SO_A) - start).toBe(delta);
});

it('hoàn sau tăng và đã quá hạn thì Y về OVERDUE và X mở lại', async () => {
  const f = await fixture({ expired: true });
  await reverse(await increase(f));
  expect(await status(f.x)).toEqual(unpaid(rent));
  expect(await status(f.y)).toEqual({ ...unpaid(f.total + delta), status: 'OVERDUE' });
  await expect(cancel(f.y)).rejects.toThrow(/P0001 .*trạng thái/);
  expect(await debt(f.contract)).toBe(f.total + delta);
});

it('X đã thu một phần ở chính nó chỉ mở lại phần chép qua Y', async () => {
  const f = await fixture({ direct: delta });
  await reverse(await increase(f));
  expect(await status(f.x)).toEqual(partial(delta, rent - delta));
  await cancel(f.y);
  expect(await debt(f.contract)).toBe(rent - delta);
});

it('Y chưa thu đủ thì hoàn không ghi lại X đang mở', async () => {
  const { x, y, total } = await fixture();
  const r = await collect(y, delta);
  expect(await status(x)).toEqual(unpaid(rent));
  const before = await n.mot(observe, [x]);
  await reverse(r);
  expect(await n.mot(observe, [x]), 'Không ghi lại nguồn chưa tất toán').toEqual(before);
  expect(await status(y)).toEqual(unpaid(total));
});

it('thu đủ và hoàn khi không tăng Y vẫn mở lại X như trước', async () => {
  const { x, y, total } = await fixture();
  const r = await collect(y, total);
  expect(await status(x)).toEqual(paid(rent));
  await reverse(r);
  expect(await status(x)).toEqual(unpaid(rent));
  expect(await status(y)).toEqual(unpaid(total));
});

it('thu nốt sau tăng giữ cả hai tờ đã trả, không cộng thêm nợ', async () => {
  const f = await fixture();
  await increase(f);
  await collect(f.y, delta);
  expect(await status(f.x)).toEqual(paid(rent));
  expect(await status(f.y)).toEqual(paid(f.total + delta));
  expect(await debt(f.contract)).toBe(0);
  expect(await n.soDu(SO_A) - f.start).toBe(f.total + delta);
});

it('X tự thu đủ thì hoàn Y không làm mất khoản đã thu ở X', async () => {
  const { x, y, total } = await fixture();
  await collect(x, rent);
  const r = await collect(y, delta);
  await reverse(r);
  expect(await status(x)).toEqual(paid(rent));
  expect(await status(y)).toEqual(unpaid(total));
});

it('hai phiên hoàn cùng mã sau tăng chỉ đảo một lần và mở X', async () => {
  const f = await fixture();
  const receipt = await increase(f);
  const action = [GIU_A, [undo, [receipt.collection_id, homNay(), 'Thu nhầm phòng', maBam()]]];
  const [a, b] = await n.cungLuc(['SELECT 1 FROM public.invoices WHERE id=$1 FOR UPDATE', [f.y]], [action, action]);
  expect(a.ok).toMatchObject({ status: 'REVERSED' });
  expect(b).toEqual(a);
  expect(await status(f.x)).toEqual(unpaid(rent));
  expect(await n.soDu(SO_A)).toBe(f.start);
});

it('bản vá từ chối thân lạ, neo sai và dấu sau sai, không để lại thay đổi', async () => {
  const c = await n.pool.connect();
  const reject = async (initial, sql, pattern) => {
    await c.query('BEGIN');
    try {
      await c.query(initial);
      await expect(c.query(sql)).rejects.toMatchObject({ code: '55000', message: expect.stringMatching(pattern) });
    } finally { await c.query('ROLLBACK'); }
  };
  try {
    await reject(previous.sql.replace(previous.than, () => previous.than + ' '), migration, /thân hàm đã đổi/);
    await reject(previous.sql, migration.replace(patch.cap[0][0], 'NEO_SAI'), /Đoạn neo/);
    await reject(previous.sql, migration.replace(patch.md5Moi, '0'.repeat(32)), /sau khi vá không khớp/);
    await reject(`ALTER FUNCTION ${fn}() STABLE`, migration, /VOLATILE/);
  } finally { c.release(); }
  expect((await n.mot(definition)).body).toBe(md5(live.than));
});

it('hàm mở nợ và hàm tính lại đều được phép lấy khoá dòng', async () => {
  const { rows } = await query(`${CTE_STABLE_FN_LOCKS}
    SELECT DISTINCT f.nm, f.vol FROM closure c JOIN fns f USING (oid)
    WHERE c.via='recompute_invoice_for_id' AND f.nm IN ('reopen_invoice_sources_v1','recompute_invoice_for_id')`);
  expect(rows).toHaveLength(2);
  expect(rows.every(r => r.vol === 'v')).toBe(true);
});
