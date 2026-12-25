// Migration 20261225082405 chạy hai lượt trên PostgreSQL thật (PGlite): tài sản bàn giao dính liền với hợp đồng.
// Nền dựng ở tai-san-theo-hop-dong-nen.mjs. Mỗi ca tự lập phòng, khách, hợp đồng riêng nên không dọn giữa các ca.
// Không đo được ở đây: hai phiên thật chờ nhau (PGlite chỉ có một phiên) và thân thật của ba hàm hợp đồng lúc chạy
// (scripts/tests/test-tai-san-theo-hop-dong-live.sql chạy chúng trên TEST).
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { thanHamSong } from '../lib/than-ham-song.mjs';
import { BA_HAM, BB_CU, CHU, CTY, CTY_KHAC, DEMO, HD_CU, HOM_NAY, HOM_NAY_NGOAI, MIGRATION, NGHI, NGOAI, NV, PHONG_CU, QUAN_TRI, TOA_A, TOA_B, TOA_NGOAI, dungNen, id, ngay } from './tai-san-theo-hop-dong-nen.mjs';

const ANH = 'https://anh.example.test/storage/v1/object/public/income-expense-attachments/thu/ban.jpg';
const MOI_QUYEN = ['buildings.view', 'contracts.create', 'contracts.handover', 'contracts.transfer', 'contracts.terminate', 'assets.create', 'assets.edit'];
let db, so = 1000;
beforeAll(async () => { db = await dungNen(); }, 60_000);
afterAll(() => db?.close());
beforeEach(async () => {
  await db.exec('DELETE FROM thu.quyen');
  for (const [nguoi, toa] of [[CHU, TOA_A], [CHU, TOA_B], [NGOAI, TOA_NGOAI]]) await cap(nguoi, toa, MOI_QUYEN);
});

const maMoi = () => id(++so);
const nhieu = async (sql, p = []) => (await db.query(sql, p)).rows;
const mot = async (sql, p) => (await nhieu(sql, p))[0];
const cap = (nguoi, toa, khoa) => db.query('INSERT INTO thu.quyen SELECT $1, $2, unnest($3::text[])', [nguoi, toa, khoa]);
/** Chạy `viec` như một người đang đăng nhập web. */
async function la(nguoi, viec, vai = 'authenticated') {
  await db.exec(`SELECT set_config('request.jwt.claim.sub', '${nguoi ?? ''}', false); SET ROLE ${vai}`);
  try { return await viec(); } finally { await db.exec(`RESET ROLE; SELECT set_config('request.jwt.claim.sub', '', false)`); }
}
const tuChoi = (viec, code, cau) => expect(viec, cau).rejects.toMatchObject({ code, message: expect.stringContaining(cau) });

/** Phòng trống có khách chờ và vài món đồ ({ name, quantity, condition, … }). */
async function phongMoi({ toa = TOA_A, do: mon = [] } = {}) {
  const phong = maMoi(), khach = maMoi(), cty = toa === TOA_NGOAI ? CTY_KHAC : CTY;
  await db.query('INSERT INTO public.rooms(id, organization_id, building_id, name, rent_price, deposit_amount) VALUES ($1, $2, $3, $4, 1, 0)', [phong, cty, toa, `P${so}`]);
  await db.query(`INSERT INTO public.customers(id, organization_id, user_id, full_name, phone) VALUES ($1, $2, $3, $4, '0900000000')`, [khach, cty, CHU, `Khách ${so}`]);
  const ids = [];
  for (const m of mon) {
    ids.push(maMoi());
    await db.query(`INSERT INTO public.assets(id, organization_id, user_id, building_id, room_id, name, quantity, condition, deleted_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [ids.at(-1), cty, CHU, toa, phong, m.name, m.quantity ?? 1, m.condition ?? 'GOOD', m.xoa ?? null]);
  }
  return { phong, khach, ten: `P${so - ids.length}`, tenKhach: `Khách ${so - ids.length}`, mon: ids };
}
/** Tạo hợp đồng qua create_contract_v2; `them` là khoá cấp ngoài (assets, asset_photos). */
const taoHopDong = (p, { tu = HOM_NAY, nguoi = CHU, them = {}, khach = [{ customer_id: p.khach, is_representative: true }] } = {}) => la(nguoi, async () =>
  (await mot('SELECT public.create_contract_v2($1::jsonb, $2) r', [JSON.stringify({ contract: { room_id: p.phong, start_date: tu }, customers: khach, ...them }), maMoi()])).r.contract.id);
/** Phòng mới kèm hợp đồng đang ở, chưa có biên bản nào. */
async function dangO(o = {}) { const p = await phongMoi(o); return { ...p, id: await taoHopDong(p, o) }; }
const doiTrangThai = (hd, trangThai) => db.query('UPDATE public.contracts SET status = $2 WHERE id = $1', [hd.id, trangThai]);
const BAN = [{ name: 'Bàn', quantity: 1 }];
/** record_asset_handover_v1, mặc định là biên bản nhận phòng hợp lệ. */
const lap = (hd, { nguoi = CHU, cty = CTY, hopDong = hd.id, phong = hd.phong, loai = 'CHECK_IN', on = HOM_NAY, mon = BAN, ma = maMoi(), anh = [], ghiChu = null } = {}) => la(nguoi, async () =>
  (await mot('SELECT public.record_asset_handover_v1($1, $2, $3, $4, $5, $6::jsonb, $7, $8::jsonb, $9) r',
    [cty, hopDong, phong, loai, on, JSON.stringify(mon), ma, JSON.stringify(anh), ghiChu])).r);
const huy = (bb, { nguoi = CHU, cty = CTY, lyDo = 'lập nhầm' } = {}) => la(nguoi, async () => (await mot('SELECT public.void_asset_handover_v1($1, $2, $3) r', [cty, bb, lyDo])).r);
const bienBan = (hd) => nhieu('SELECT h.*, h.handover_date::text AS ngay_bb FROM public.asset_handovers h WHERE contract_id = $1 ORDER BY id', [hd]);
const kho = async (phong) => (await nhieu(`SELECT name || ' ' || quantity || ' ' || condition || CASE WHEN deleted_at IS NULL THEN '' ELSE ' đã xoá' END m FROM public.assets WHERE room_id = $1 ORDER BY 1`, [phong])).map((r) => r.m);
const dem = async (bang, dieuKien = 'true') => (await mot(`SELECT count(*)::int n FROM ${bang} WHERE ${dieuKien}`)).n;
const hoSoTra = async (hd, trangThai = 'PENDING') => {
  const ma = maMoi();
  await db.query(`INSERT INTO public.contract_exit_cases(id, organization_id, building_id, contract_id, room_at_handover_id, actual_move_out_on, initial_kind, current_kind, settlement_mode, state,
    party_snapshot, physical_actor, physical_idempotency_key, physical_payload_hash)
    SELECT $1, r.organization_id, r.building_id, $2, r.id, $4, 'NATURAL_EXPIRY', 'NATURAL_EXPIRY', 'DEFERRED', $5, '{}', $6, 'thu-' || r.id, 'x' FROM public.rooms r WHERE r.id = $3`,
  [ma, hd.id, hd.phong, HOM_NAY, trangThai, CHU]);
  await doiTrangThai(hd, 'TERMINATED');
  return ma;
};
const chuyenPhong = async (hd, sang, { trangThai = 'COMPLETED', on = HOM_NAY, tu = hd.phong } = {}) => {
  const ma = maMoi();
  // Dòng ghi sau có giờ ghi SỚM hơn, để ngày chuyển phòng là thứ quyết định lần gần nhất.
  await db.query(`INSERT INTO public.contract_transfers(id, organization_id, user_id, contract_id, transfer_type, status, old_room_id, new_room_id, transfer_date, created_at)
    VALUES ($1, $2, $3, $4, 'ROOM_CHANGE', $5, $6, $7, $8, timestamptz '2030-01-01' - ${so} * interval '1 second')`, [ma, CTY, CHU, hd.id, trangThai, tu, sang, on]);
  await db.query('UPDATE public.contracts SET room_id = $2 WHERE id = $1', [hd.id, sang]);
  return ma;
};

describe('cài đặt', () => {
  test('dòng có sẵn được gắn phòng của hợp đồng; chạy lại không gỡ khoá, không nhân đôi trigger', async () => {
    const dong = await nhieu('SELECT * FROM public.asset_handovers WHERE contract_id = $1 ORDER BY id', [HD_CU]);
    expect(dong.map((d) => d.id)).toEqual(BB_CU);
    for (const d of dong) expect(d).toMatchObject({ room_id: PHONG_CU, building_id: TOA_A, room_name: 'Phòng cũ', building_name: 'Toà A', photos: [], voided_at: null });
    const trigger = await nhieu(`SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgfoid::regprocedure::text LIKE 'app_private.%asset_handover%' ORDER BY 1`);
    expect(trigger.map((t) => t.tgname)).toEqual(['trg_fill_asset_handover', 'trg_guard_asset_handover', 'void_asset_handover_on_exit_cancel']);
  });

  test('chạy lại sau khi khách đã chuyển phòng: biên bản cũ giữ phòng cũ', async () => {
    const hd = await dangO(), bb = await lap(hd);
    await chuyenPhong(hd, (await phongMoi({ toa: TOA_B })).phong);
    await db.exec(MIGRATION);
    expect(await bienBan(hd.id)).toMatchObject([{ id: bb.id, room_id: hd.phong, building_id: TOA_A }]);
  });

  test('mốc vá có đúng một chỗ trong thân thật của ba hàm, và chỉ thêm đúng mẩu của mình', async () => {
    const them = [
      ['  -- CONTRACT_ASSETS_V1\n  PERFORM app_private.record_contract_assets_on_create_v1(v_org,v_contract_id,v_room_id,v_start_date,p_payload);\n'],
      [`/* CONTRACT_ASSETS_V1 */ IF v_terms ? 'assets' THEN v_payload:=v_payload||jsonb_build_object('assets',v_terms->'assets'); END IF;\n      `],
      [`,'assets')`, `  /* CONTRACT_ASSETS_V1 */ IF p_payload ? 'assets' THEN PERFORM app_private.asset_handover_items_v1(p_payload->'assets','AGREED'); END IF;\n`],
    ];
    await db.exec('BEGIN; SET LOCAL check_function_bodies = off');
    try {
      const goc = BA_HAM.map((t) => thanHamSong(t));
      for (const g of goc) await db.exec(g.sql);
      await db.exec(MIGRATION);
      await db.exec(MIGRATION);
      for (const [i, g] of goc.entries()) {
        let moi = (await mot(`SELECT p.prosrc FROM pg_proc p WHERE p.oid = to_regproc($1)`, [g.ten])).prosrc;
        expect(moi.split('CONTRACT_ASSETS_V1'), g.ten).toHaveLength(2);
        for (const m of them[i]) { expect(moi.split(m), g.ten).toHaveLength(2); moi = moi.replace(m, () => (m.endsWith(')') ? ')' : '')); }
        expect(moi, g.ten).toBe(g.than);
      }
      // Tên khách trên biên bản đọc từ contract_customers, nên phải ghi biên bản sau khi đã ghi khách.
      const tao = goc[0].than;
      expect(tao.lastIndexOf('INSERT INTO public.contract_customers')).toBeGreaterThan(0);
      expect(tao.lastIndexOf('INSERT INTO public.contract_customers')).toBeLessThan(tao.indexOf('  v_response := jsonb_build_object('));
    } finally { await db.exec('ROLLBACK'); }
  });

  test('đặt lại DEMO: biên bản đứng trước hợp đồng, xoá theo cấu hình không vướng khoá ngoại', async () => {
    expect((await nhieu('SELECT seq, tbl FROM public.demo_reset_tables ORDER BY seq')).map((r) => `${r.seq} ${r.tbl}`)).toEqual(['185 asset_handovers', '190 contracts', '700 rooms']);
    await db.exec(`BEGIN; CREATE TEMP TABLE _du ON COMMIT DROP AS SELECT '${DEMO}'::uuid AS id`);
    try {
      // Vòng xoá của demo_reset().
      await db.exec(`DO $$ DECLARE r record; BEGIN FOR r IN SELECT * FROM public.demo_reset_tables ORDER BY seq LOOP
        EXECUTE format('DELETE FROM public.%I WHERE %s', r.tbl, r.predicate); END LOOP; END $$`);
      expect(await dem('public.contracts', `id = '${HD_CU}'`)).toBe(0);
    } finally { await db.exec('ROLLBACK'); }
  });

  test('chỉ người đăng nhập gọi được hai hàm mở; bảng chỉ đọc từ web', async () => {
    const ham = await nhieu(`SELECT p.oid::regprocedure::text ten, r, has_function_privilege(r, p.oid, 'EXECUTE') goi, p.prosecdef, pg_get_userbyid(p.proowner) chu, p.proconfig::text cau_hinh
      FROM pg_proc p, unnest(ARRAY['anon','authenticated','service_role']) r WHERE p.proname ~ 'asset_handover|contract_assets_on_create'`);
    expect(new Set(ham.map((h) => h.ten)).size).toBe(9);
    expect(ham.filter((h) => h.goi).map((h) => `${h.r} ${h.ten.split('(')[0]}`).sort()).toEqual(['authenticated record_asset_handover_v1', 'authenticated void_asset_handover_v1']);
    for (const h of ham) { expect(h.chu, h.ten).toBe('postgres'); expect(h.cau_hinh, h.ten).toContain('search_path=pg_catalog'); }
    const { rows } = await db.query(`SELECT r, array_agg(q ORDER BY q) FILTER (WHERE has_table_privilege(r, 'public.asset_handovers', q)) co
      FROM unnest(ARRAY['anon','authenticated']) r, unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) q GROUP BY r ORDER BY r`);
    expect(rows).toEqual([{ r: 'anon', co: null }, { r: 'authenticated', co: ['SELECT'] }]);
  });
});

describe('tạo hợp đồng', () => {
  test.each([['hôm nay', 0], ['bắt đầu từ hôm trước', -3]])('%s: ghi biên bản nhận phòng và kho theo đúng danh sách', async (_, lech) => {
    const p = await phongMoi({ do: [{ name: 'Tủ lạnh' }, { name: 'Giường' }, { name: 'Quạt', quantity: 4 }] });
    const phu = await phongMoi();
    const hd = await taoHopDong(p, { tu: ngay(lech), khach: [{ customer_id: phu.khach, is_representative: false }, { customer_id: p.khach, is_representative: true }],
      them: { asset_photos: [ANH], assets: [
        { asset_id: p.mon[0].toUpperCase(), name: ' Tủ lạnh ', quantity: 1, unit: 'cái', condition: 'FAIR', note: ' trầy cửa ' },
        { asset_id: null, name: ' giường ', quantity: 2 },
        { asset_id: '', name: 'Rèm cửa', quantity: 3, unit: ' bộ ', condition: 'NEW', note: 'mới mua' }] } });
    const [bb, ...them] = await bienBan(hd);
    expect(them).toEqual([]);
    const rem = await mot(`SELECT * FROM public.assets WHERE room_id = $1 AND name = 'Rèm cửa'`, [p.phong]);
    expect(rem).toMatchObject({ organization_id: CTY, building_id: TOA_A, user_id: CHU, description: 'mới mua' });
    expect(bb).toMatchObject({ type: 'CHECK_IN', ngay_bb: ngay(lech), organization_id: CTY, user_id: CHU, room_id: p.phong, building_id: TOA_A, room_name: p.ten, building_name: 'Toà A',
      customer_name: p.tenKhach, actor_name: 'Chủ A', photos: [ANH], notes: null, transfer_id: null, exit_case_id: null, request_id: null, voided_at: null });
    expect(bb.items).toEqual({ version: 1, items: [
      { asset_id: p.mon[0], name: 'Tủ lạnh', quantity: 1, unit: 'cái', condition: 'FAIR', note: 'trầy cửa' },
      { asset_id: p.mon[1], name: 'giường', quantity: 2, unit: 'cái', condition: 'GOOD', note: '' },
      { asset_id: rem.id, name: 'Rèm cửa', quantity: 3, unit: 'bộ', condition: 'NEW', note: 'mới mua' }] });
    // Món không có trong danh sách giữ nguyên.
    expect(await kho(p.phong)).toEqual(['Giường 2 GOOD', 'Quạt 4 GOOD', 'Rèm cửa 3 NEW', 'Tủ lạnh 1 FAIR']);
  });

  test('bắt đầu ngày mai: chỉ ghi danh sách theo hợp đồng, kho không đổi', async () => {
    const p = await phongMoi({ do: [{ name: 'Tủ lạnh' }, { name: 'Giường' }] });
    const hd = await taoHopDong(p, { tu: ngay(1), them: { asset_photos: null, assets: [{ asset_id: p.mon[0], name: 'Tủ lạnh', quantity: 5, condition: 'POOR' }, { name: 'Giường', quantity: 2 }, { name: 'Rèm', quantity: 1 }] } });
    const [bb] = await bienBan(hd);
    expect(bb).toMatchObject({ type: 'AGREED', ngay_bb: ngay(1), room_id: p.phong, photos: [] });
    expect(bb.items.items.map((m) => m.asset_id)).toEqual([p.mon[0], null, null]);
    expect(await kho(p.phong)).toEqual(['Giường 1 GOOD', 'Tủ lạnh 1 GOOD']);
  });

  test('hôm nay tính theo công ty của hợp đồng', async () => {
    const p = await phongMoi({ toa: TOA_NGOAI });
    const hd = await taoHopDong(p, { nguoi: NGOAI, tu: HOM_NAY_NGOAI, them: { assets: BAN } });
    expect((await bienBan(hd))[0]).toMatchObject({ type: 'CHECK_IN', organization_id: CTY_KHAC });
  });

  test('không có danh sách thì vẫn tạo được hợp đồng, không sinh dòng nào', async () => {
    for (const them of [{}, { assets: null }, { assets: [] }, { assets: [], asset_photos: [] }, { asset_photos: [ANH] }]) {
      const p = await phongMoi({ do: [{ name: 'Tủ lạnh' }] });
      const hd = await taoHopDong(p, { them });
      expect(await dem('public.contracts', `id = '${hd}'`), JSON.stringify(them)).toBe(1);
      expect(await bienBan(hd), JSON.stringify(them)).toEqual([]);
      expect(await kho(p.phong)).toEqual(['Tủ lạnh 1 GOOD']);
    }
  });

  test('danh sách có dòng sai hoặc ảnh sai thì cả hợp đồng không được ghi', async () => {
    const p = await phongMoi({ do: [{ name: 'Tủ lạnh' }] });
    for (const [them, cau] of [[{ assets: [...BAN, { name: ' ', quantity: 1 }] }, 'dòng 2: cần tên'], [{ assets: {} }, 'Danh sách tài sản không hợp lệ'],
      [{ assets: BAN, asset_photos: ['https://anh.example.test/khac/a.jpg'] }, 'Ảnh bàn giao phải tải lên']]) await tuChoi(taoHopDong(p, { them }), '22023', cau);
    expect(await dem('public.contracts', `room_id = '${p.phong}'`)).toBe(0);
    expect(await kho(p.phong)).toEqual(['Tủ lạnh 1 GOOD']);
  });
});

describe('ký từ bản nháp', () => {
  const luu = (p, them, ma = maMoi()) => la(CHU, async () => (await mot(`SELECT public.save_contract_draft($1, $2, $3, $4::jsonb, NULL, $5, NULL, $6) r`, [CTY, TOA_A, p.phong,
    JSON.stringify({ form: { room_id: p.phong, start_date: HOM_NAY }, customers: [{ id: p.khach, is_representative: true }], services: [], use_custom_services: false, ...them }), ma, maMoi()])).r.id);
  const ky = (nhap) => la(CHU, async () => (await mot(`SELECT public.sign_and_checkin_contract_draft_v1($1, $2, 1, $3, '', $4, $5, true, true, '{}', '{}') r`, [CTY, nhap, maMoi(), maMoi(), HOM_NAY])).r.contract.id);

  test('nháp giữ danh sách, ký thì thành biên bản nhận phòng', async () => {
    const p = await phongMoi({ do: [{ name: 'Tủ lạnh' }] });
    const nhap = await luu(p, { assets: [{ asset_id: p.mon[0], name: 'Tủ lạnh', quantity: 2 }] });
    expect(await kho(p.phong)).toEqual(['Tủ lạnh 1 GOOD']);
    const [bb] = await bienBan(await ky(nhap));
    expect(bb).toMatchObject({ type: 'CHECK_IN', ngay_bb: HOM_NAY, items: { items: [{ asset_id: p.mon[0], quantity: 2 }] } });
    expect(await kho(p.phong)).toEqual(['Tủ lạnh 2 GOOD']);
  });
  test('nháp cũ hoặc nháp có danh sách trống vẫn ký được', async () => {
    for (const them of [{}, { assets: [] }, { editor_state: {} }]) expect(await bienBan(await ky(await luu(await phongMoi(), them)))).toEqual([]);
  });
  test('nháp có món sai không lưu được; khoá lạ vẫn bị từ chối', async () => {
    const p = await phongMoi(), ma = maMoi();
    await tuChoi(luu(p, { assets: [{ name: '', quantity: 1 }] }, ma), '22023', 'dòng 1: cần tên');
    await tuChoi(luu(p, { assets: [{ name: 'Bàn', quantity: 1, result: 'MISSING' }] }, ma), '22023', 'chỉ biên bản trả phòng');
    await tuChoi(luu(p, { tai_san: BAN }, ma), '22023', 'Thông tin nháp không hợp lệ');
    expect(await dem('thu.nhap', `id = '${ma}'`)).toBe(0);
  });
});

describe('kho tài sản của phòng khi nhận phòng', () => {
  test('món gõ tay nối vào món cùng tên đang có, mỗi món một dòng, không nối vào món đã xoá', async () => {
    const hd = await dangO({ do: [{ name: ' Ghế ' }, { name: 'Đèn', quantity: 7, xoa: '2030-01-01' }, { name: 'Bàn' }] });
    const bb = await lap(hd, { mon: [{ name: 'ghế', quantity: 2 }, { name: 'GHẾ', quantity: 5 }, { name: 'Đèn', quantity: 1 }, { asset_id: hd.mon[2], name: 'Bàn', quantity: 1 }, { name: 'bàn', quantity: 3 }] });
    const ma = bb.items.items.map((m) => m.asset_id);
    expect(new Set(ma).size).toBe(5);
    expect([ma[0], ma[3]]).toEqual([hd.mon[0], hd.mon[2]]);
    expect(ma).not.toContain(hd.mon[1]);
    expect((await kho(hd.phong)).sort()).toEqual([' Ghế  2 GOOD', 'Bàn 1 GOOD', 'Đèn 1 GOOD', 'Đèn 7 GOOD đã xoá', 'GHẾ 5 GOOD', 'bàn 3 GOOD'].sort());
  });

  test('món ở phòng khác hoặc đã xoá: ghi vào biên bản được, kho không đổi theo', async () => {
    const khac = await phongMoi({ do: [{ name: 'Tủ' }] }), hd = await dangO({ do: [{ name: 'Đèn', xoa: '2030-01-01' }] });
    const bb = await lap(hd, { mon: [{ asset_id: khac.mon[0], name: 'Tủ', quantity: 9, condition: 'BROKEN' }, { asset_id: hd.mon[0], name: 'Đèn', quantity: 9 }] });
    expect(bb.items.items.map((m) => m.asset_id)).toEqual([khac.mon[0], hd.mon[0]]);
    expect([...(await kho(khac.phong)), ...(await kho(hd.phong))]).toEqual(['Tủ 1 GOOD', 'Đèn 1 GOOD đã xoá']);
  });

  test('món của công ty khác bị từ chối', async () => {
    const ngoai = await phongMoi({ toa: TOA_NGOAI, do: [{ name: 'Tủ' }] }), hd = await dangO();
    for (const ma of [ngoai.mon[0], maMoi()]) await tuChoi(lap(hd, { mon: [{ asset_id: ma, name: 'Tủ', quantity: 9 }] }), '22023', '«Tủ» không thuộc công ty này');
    expect(await kho(ngoai.phong)).toEqual(['Tủ 1 GOOD']);
  });

  test.each([
    ['không có quyền tài sản', [], ['Giường 1 GOOD'], [true, false]],
    ['chỉ được sửa tài sản', ['assets.edit'], ['Giường 2 POOR'], [true, false]],
    ['chỉ được thêm tài sản', ['assets.create'], ['Giường 1 GOOD', 'Rèm 1 NEW'], [true, true]],
  ])('%s: biên bản vẫn lưu, kho chỉ đổi phần được phép', async (_, quyen, khoSau, coMa) => {
    await cap(NV, TOA_A, ['contracts.create', ...quyen]);
    await cap(NV, TOA_B, ['assets.create', 'assets.edit']); // quyền ở toà khác không tính
    const mon = [{ name: 'giường', quantity: 2, condition: 'POOR' }, { name: 'Rèm', quantity: 1, condition: 'NEW' }];
    const p = await phongMoi({ do: [{ name: 'Giường' }] });
    const [bb] = await bienBan(await taoHopDong(p, { nguoi: NV, them: { assets: mon } }));
    expect(bb).toMatchObject({ user_id: NV, actor_name: 'Nhân viên A' });
    expect(bb.items.items.map((m) => [m.name, m.quantity, m.asset_id !== null])).toEqual([['giường', 2, coMa[0]], ['Rèm', 1, coMa[1]]]);
    expect(await kho(p.phong)).toEqual(khoSau);
  });
});

describe('ai được lập và huỷ biên bản', () => {
  test('mỗi loại biên bản cần đúng quyền hợp đồng ở đúng toà', async () => {
    const dang = await dangO(), daTra = await dangO();
    await doiTrangThai(daTra, 'TERMINATED');
    await cap(NV, TOA_B, MOI_QUYEN);
    const nhan = () => lap(dang, { nguoi: NV }), tra = () => lap(daTra, { nguoi: NV, loai: 'CHECK_OUT' });
    for (const [khoa, duocNhan, duocTra] of [[null, false, false], ['contracts.view', false, false], ['assets.create', false, false], ['assets.edit', false, false], ['buildings.view', false, false],
      ['contracts.create', true, false], ['contracts.terminate', false, true], ['contracts.handover', true, true], ['contracts.transfer', true, true]]) {
      await db.query('DELETE FROM thu.quyen WHERE user_id = $1 AND building_id = $2', [NV, TOA_A]);
      if (khoa) await cap(NV, TOA_A, [khoa]);
      for (const [duoc, viec] of [[duocNhan, nhan], [duocTra, tra]]) {
        if (duoc) expect(await viec(), khoa).toMatchObject({ user_id: NV });
        else await tuChoi(viec(), '42501', 'không có quyền lập biên bản tài sản');
      }
    }
    expect(await dem('public.asset_handovers', `contract_id IN ('${dang.id}', '${daTra.id}')`)).toBe(6);
  });

  test('huỷ biên bản cần quyền bàn giao ở toà ghi trên biên bản', async () => {
    const hd = await dangO(), bb = await lap(hd);
    await cap(NV, TOA_A, MOI_QUYEN.filter((k) => k !== 'contracts.handover'));
    await cap(NV, TOA_B, MOI_QUYEN);
    await tuChoi(huy(bb.id, { nguoi: NV }), '42501', 'không có quyền huỷ biên bản tài sản');
    await cap(NV, TOA_A, ['contracts.handover']);
    expect(await huy(bb.id, { nguoi: NV })).toMatchObject({ voided_by: NV });
  });

  test('người ngoài công ty, người đã nghỉ, người chưa đăng nhập: không lập, không huỷ, dù còn sót quyền ở toà', async () => {
    const hd = await dangO(), bb = await lap(hd);
    for (const nguoi of [NGOAI, NGHI]) await cap(nguoi, TOA_A, MOI_QUYEN);
    for (const nguoi of [NGOAI, NGHI, null]) {
      await tuChoi(lap(hd, { nguoi }), '42501', 'Không có quyền ở công ty này');
      await tuChoi(huy(bb.id, { nguoi }), '42501', 'Không có quyền ở công ty này');
      expect(await la(nguoi, () => dem('public.asset_handovers', `organization_id = '${CTY}'`))).toBe(0);
    }
    await tuChoi(la(CHU, () => mot('SELECT public.record_asset_handover_v1(NULL, $1, $2, $3, $4, $5, $6)', [hd.id, hd.phong, 'CHECK_IN', HOM_NAY, '[]', maMoi()])), '42501', 'Không có quyền ở công ty này');
    // Khai công ty của mình nhưng trỏ sang phòng, hợp đồng, biên bản của công ty kia.
    const nha = await dangO({ toa: TOA_NGOAI, nguoi: NGOAI });
    await tuChoi(lap(hd, { nguoi: NGOAI, cty: CTY_KHAC }), '42501', 'Không tìm thấy phòng');
    await tuChoi(lap(hd, { nguoi: NGOAI, cty: CTY_KHAC, phong: nha.phong }), '42501', 'Không tìm thấy hợp đồng');
    await tuChoi(huy(bb.id, { nguoi: NGOAI, cty: CTY_KHAC }), '42501', 'Không tìm thấy biên bản');
    expect((await bienBan(hd.id)).map((b) => b.voided_at)).toEqual([null]);
  });

  test('chỉ người xem được toà trên biên bản mới đọc được', async () => {
    const hd = await dangO(), bb = await lap(hd), doc = (nguoi) => la(nguoi, () => dem('public.asset_handovers', `id = '${bb.id}'`));
    await cap(NV, TOA_B, MOI_QUYEN);
    expect([await doc(CHU), await doc(NV), await doc(QUAN_TRI)]).toEqual([1, 0, 1]);
    await cap(NV, TOA_A, ['buildings.view']);
    expect(await doc(NV)).toBe(1);
  });

  test('web không chèn, sửa, xoá thẳng được, kể cả quản trị hệ thống', async () => {
    const hd = await dangO(), bb = await lap(hd);
    for (const nguoi of [CHU, QUAN_TRI]) {
      for (const lenh of [`INSERT INTO public.asset_handovers(contract_id, type, handover_date, items) VALUES ('${hd.id}', 'CHECK_IN', '${HOM_NAY}', '{}')`,
        `UPDATE public.asset_handovers SET notes = 'x' WHERE id = '${bb.id}'`, `DELETE FROM public.asset_handovers WHERE id = '${bb.id}'`]) {
        await tuChoi(la(nguoi, () => db.exec(lenh)), '42501', 'permission denied for table asset_handovers');
      }
    }
    await tuChoi(la(null, () => dem('public.asset_handovers'), 'anon'), '42501', 'permission denied for table asset_handovers');
    expect(await bienBan(hd.id)).toHaveLength(1);
  });
});

describe('phòng, ngày, trạng thái hợp đồng', () => {
  test('phòng phải có thật và là phòng của hợp đồng; hợp đồng đã xoá thì không lập được', async () => {
    const hd = await dangO(), khac = await phongMoi();
    await tuChoi(lap(hd, { phong: maMoi() }), '42501', 'Không tìm thấy phòng');
    for (const loai of ['CHECK_IN', 'CHECK_OUT']) await tuChoi(lap(hd, { phong: khac.phong, loai }), '22023', 'không phải phòng của hợp đồng');
    await tuChoi(lap(hd, { hopDong: maMoi() }), '42501', 'Không tìm thấy hợp đồng');
    await db.query('UPDATE public.contracts SET deleted_at = now() WHERE id = $1', [hd.id]);
    await tuChoi(lap(hd), '42501', 'Không tìm thấy hợp đồng');
  });

  test('thiếu thông tin hoặc loại lạ thì bị từ chối', async () => {
    const hd = await dangO();
    for (const thieu of [{ hopDong: null }, { phong: null }, { ma: null }, { on: null }, { loai: null }, { loai: 'KHAC' }, { ghiChu: 'x'.repeat(2001) }]) await tuChoi(lap(hd, thieu), '22023', 'Thông tin biên bản tài sản không hợp lệ');
    expect(await lap(hd, { ghiChu: ` ${'x'.repeat(1998)} ` })).toMatchObject({ notes: 'x'.repeat(1998) });
    expect(await lap(hd, { ghiChu: '  ' })).toMatchObject({ notes: null });
  });

  test('không nhận ngày ở tương lai hoặc quá mười năm trước', async () => {
    const hd = await dangO(), daTra = await dangO();
    await doiTrangThai(daTra, 'TERMINATED');
    for (const lech of [1, -3661]) {
      await tuChoi(lap(hd, { on: ngay(lech) }), '22023', 'Ngày bàn giao không được ở tương lai');
      await tuChoi(lap(daTra, { on: ngay(lech), loai: 'CHECK_OUT' }), '22023', 'Ngày bàn giao không được ở tương lai');
    }
    expect((await lap(hd, { on: ngay(-3660) })).handover_date).toBe(ngay(-3660));
  });

  test('danh sách theo hợp đồng chỉ lập khi chưa tới ngày nhận phòng, đúng ngày bắt đầu', async () => {
    const sau = await dangO({ tu: ngay(5) }), nay = await dangO();
    expect(await lap(sau, { loai: 'AGREED', on: ngay(5) })).toMatchObject({ type: 'AGREED', handover_date: ngay(5) });
    await tuChoi(lap(sau, { loai: 'AGREED', on: HOM_NAY }), '22023', 'Đã tới ngày nhận phòng');
    await tuChoi(lap(nay, { loai: 'AGREED' }), '22023', 'Đã tới ngày nhận phòng');
    expect(await kho(sau.phong)).toEqual([]);
  });

  test('biên bản nhận chỉ cho hợp đồng còn hiệu lực, biên bản trả chỉ khi khách đã trả phòng', async () => {
    const hd = await dangO();
    for (const [trangThai, nhan, tra] of [['DRAFT', 'Hợp đồng chưa ký', 'Hợp đồng chưa ký'], ['ACTIVE', null, 'Khách còn đang thuê phòng này'], ['EXTENDED', null, 'Khách còn đang thuê phòng này'],
      ['TERMINATED', 'Hợp đồng đã kết thúc', null], ['TRANSFERRED', 'Hợp đồng đã kết thúc', null], ['EXPIRED', 'Hợp đồng đã kết thúc', null]]) {
      await doiTrangThai(hd, trangThai);
      for (const [loai, cau] of [['CHECK_IN', nhan], ['CHECK_OUT', tra]]) {
        if (cau) await tuChoi(lap(hd, { loai }), '55000', cau); else expect(await lap(hd, { loai }), trangThai).toMatchObject({ type: loai });
      }
    }
    await tuChoi(lap(hd, { loai: 'AGREED' }), '55000', 'Hợp đồng đã kết thúc');
  });
});

describe('danh sách món', () => {
  test('dòng sai báo đúng số dòng và lý do', async () => {
    const hd = await dangO();
    const sai = [[{ quantity: 1 }, 'cần tên'], [{ name: '  ', quantity: 1 }, 'cần tên'], [{ name: 'x'.repeat(201), quantity: 1 }, 'tối đa 200 ký tự'], [{ name: 'Bàn' }, 'cần số lượng'], [{ name: 'Bàn', quantity: '2' }, 'cần số lượng'],
      ...[0, -1, 1.5, 10_000].map((quantity) => [{ name: 'Bàn', quantity }, 'số nguyên từ 1 tới 9999']), [{ name: 'Bàn', quantity: 1, condition: 'OLD' }, 'tình trạng không hợp lệ'],
      [{ name: 'Bàn', quantity: 1, unit: 'x'.repeat(31) }, 'quá dài'], [{ name: 'Bàn', quantity: 1, note: 'x'.repeat(501) }, 'quá dài'], [{ name: 'Bàn', quantity: 1, asset_id: 'abc' }, 'mã tài sản không hợp lệ'],
      [{ name: 'Bàn', quantity: 1, gia: 5 }, 'không hợp lệ'], ['Bàn', 'không hợp lệ'], [{ name: 'Bàn', quantity: 1, result: 'DAMAGED' }, 'chỉ biên bản trả phòng']];
    for (const [dong, cau] of sai) {
      await tuChoi(lap(hd, { mon: [...BAN, dong] }), '22023', cau);
      await tuChoi(lap(hd, { mon: [...BAN, dong] }), '22023', 'Tài sản dòng 2');
    }
    for (const [mon, cau] of [[[], 'đang trống'], [null, 'không hợp lệ'], [{}, 'không hợp lệ'], [Array(201).fill(BAN[0]), 'tối đa 200 dòng']]) await tuChoi(lap(hd, { mon }), '22023', cau);
    expect(await bienBan(hd.id)).toEqual([]);
  });

  test('một món không ghi hai lần, dù viết hoa viết thường khác nhau', async () => {
    const hd = await dangO({ do: [{ name: 'Tủ' }] }), ma = 'abcdef00-0000-4000-8000-000000000001';
    await db.query('UPDATE public.assets SET id = $2 WHERE id = $1', [hd.mon[0], ma]);
    await tuChoi(lap(hd, { mon: [{ asset_id: ma, name: 'Tủ', quantity: 1 }, { asset_id: ma.toUpperCase(), name: 'Tủ', quantity: 1 }] }), '22023', 'dòng 2: «Tủ» đã có ở dòng trên');
    // Tra lịch sử theo món dựa vào mã viết thường.
    expect((await lap(hd, { mon: [{ asset_id: ma.toUpperCase(), name: 'Tủ', quantity: 1 }] })).items.items[0].asset_id).toBe(ma);
  });

  test('trả phòng: ghi đủ, hư, mất kèm số lượng; kho không đổi', async () => {
    const hd = await dangO({ do: [{ name: 'Ghế', quantity: 4 }] });
    await doiTrangThai(hd, 'TERMINATED');
    const mon = (them) => [{ asset_id: hd.mon[0], name: 'Ghế', quantity: 4, condition: 'BROKEN', ...them }];
    for (const [them, result, affected_quantity] of [[{}, 'OK', 0], [{ result: 'OK', affected_quantity: 3 }, 'OK', 0], [{ result: 'DAMAGED' }, 'DAMAGED', 4], [{ result: 'DAMAGED', affected_quantity: null }, 'DAMAGED', 4],
      [{ result: 'MISSING', affected_quantity: 1 }, 'MISSING', 1], [{ result: 'MISSING', affected_quantity: 4 }, 'MISSING', 4]]) {
      const bb = await lap(hd, { loai: 'CHECK_OUT', mon: [...mon(them), { name: 'Gương', quantity: 1 }] });
      expect(bb.items.items).toEqual([{ asset_id: hd.mon[0], name: 'Ghế', quantity: 4, unit: 'cái', condition: 'BROKEN', note: '', result, affected_quantity },
        { asset_id: null, name: 'Gương', quantity: 1, unit: 'cái', condition: 'GOOD', note: '', result: 'OK', affected_quantity: 0 }]);
    }
    for (const [them, cau] of [[{ result: 'LOST' }, 'phải là đủ, hư hoặc mất'], [{ result: 'MISSING', affected_quantity: '1' }, 'không hợp lệ'], ...[0, 5, 1.5].map((n) => [{ result: 'DAMAGED', affected_quantity: n }, 'phải từ 1 tới 4'])]) {
      await tuChoi(lap(hd, { loai: 'CHECK_OUT', mon: mon(them) }), '22023', cau);
    }
    expect(await kho(hd.phong)).toEqual(['Ghế 4 GOOD']);
  });

  test('ảnh phải nằm trong kho ảnh của web, tối đa 30 tấm', async () => {
    const hd = await dangO();
    for (const anh of [['https://anh.example.test/khac/a.jpg'], [`${ANH}?token=x`], [`${ANH}#x`], ['javascript:alert(1)//income-expense-attachments/a.jpg'], [ANH, 5], [`${ANH}${'x'.repeat(600)}`]]) {
      await tuChoi(lap(hd, { anh }), '22023', 'Ảnh bàn giao phải tải lên từ web');
    }
    await tuChoi(lap(hd, { anh: Array(31).fill(ANH) }), '22023', 'tối đa 30 ảnh');
    await tuChoi(lap(hd, { anh: {} }), '22023', 'Danh sách ảnh không hợp lệ');
    expect(await lap(hd, { anh: null })).toMatchObject({ photos: [] });
    expect((await lap(hd, { anh: Array(30).fill(ANH) })).photos).toHaveLength(30);
  });
});

describe('bấm lại, sửa, huỷ', () => {
  test('bấm lại cùng mã cùng nội dung trả đúng biên bản cũ, kể cả khi hợp đồng đã kết thúc', async () => {
    const hd = await dangO(), ma = maMoi(), o = { ma, mon: BAN, anh: [ANH], ghiChu: ' giao đủ ' };
    const lan1 = await lap(hd, o);
    expect(lan1).toMatchObject({ request_id: ma, notes: 'giao đủ' });
    expect(lan1).not.toHaveProperty('request_hash');
    expect(await lap(hd, o)).toEqual(lan1);
    await doiTrangThai(hd, 'TERMINATED');
    expect(await lap(hd, o)).toEqual(lan1);
    expect(await bienBan(hd.id)).toHaveLength(1);
    expect(await kho(hd.phong)).toEqual(['Bàn 1 GOOD']);
  });

  test('khoá hợp đồng trước khi tra mã, để hai lần bấm cùng lúc phải xếp hàng', async () => {
    const hd = await dangO(), ma = maMoi();
    await lap(hd, { ma });
    await db.exec('BEGIN');
    try {
      await lap(hd, { ma }); // bấm lại, không ghi gì: dòng hợp đồng bị khoá chỉ có thể do chính hàm này
      expect(await mot('SELECT xmax = pg_current_xact_id()::xid khoa FROM public.contracts WHERE id = $1', [hd.id])).toEqual({ khoa: true });
    } finally { await db.exec('ROLLBACK'); }
  });

  test('cùng mã mà khác nội dung hoặc khác người thì bị từ chối', async () => {
    const hd = await dangO(), khac = await dangO(), ma = maMoi();
    await cap(NV, TOA_A, MOI_QUYEN);
    await lap(hd, { ma });
    for (const doi of [{ mon: [{ name: 'Bàn', quantity: 2 }] }, { anh: [ANH] }, { ghiChu: 'x' }, { on: ngay(-1) }, { loai: 'CHECK_OUT' }, { nguoi: NV }]) await tuChoi(lap(hd, { ma, ...doi }), '23505', 'Mã yêu cầu đã dùng cho biên bản khác');
    await tuChoi(lap(khac, { ma }), '23505', 'Mã yêu cầu đã dùng cho biên bản khác');
    // Chốt cuối khi hai phiên cùng lọt qua bước tra mã.
    await tuChoi(db.query(`INSERT INTO public.asset_handovers(organization_id, user_id, contract_id, type, handover_date, items, request_id) VALUES ($1, $2, $3, 'CHECK_IN', $4, '{}', $5)`, [CTY, CHU, khac.id, HOM_NAY, ma]), '23505', 'asset_handovers_request_id_key');
    expect((await bienBan(hd.id)).map((b) => [b.items.items[0].quantity, b.notes, b.user_id])).toEqual([[1, null, CHU]]);
    expect(await bienBan(khac.id)).toEqual([]);
  });

  test('biên bản là bản chụp: đổi tên phòng, tên khách, đồ trong kho thì biên bản cũ không đổi', async () => {
    const hd = await dangO({ do: [{ name: 'Tủ' }] });
    await lap(hd, { mon: [{ asset_id: hd.mon[0], name: 'Tủ', quantity: 1 }] });
    const truoc = await bienBan(hd.id);
    await db.exec(`UPDATE public.rooms SET name = 'Tên khác' WHERE id = '${hd.phong}'; UPDATE public.customers SET full_name = 'Tên khác' WHERE id = '${hd.khach}';
      UPDATE public.assets SET name = 'Tủ mới', condition = 'BROKEN' WHERE id = '${hd.mon[0]}'`);
    expect(await bienBan(hd.id)).toEqual(truoc);
  });

  test('đã ghi thì không sửa được, kể cả từ hàm nội bộ', async () => {
    const hd = await dangO(), bb = await lap(hd);
    const sua = (dat) => db.query(`UPDATE public.asset_handovers SET ${dat} WHERE id = $1`, [bb.id]);
    for (const dat of [`notes = 'x'`, `items = '{}'`, `room_name = 'x'`, `handover_date = handover_date - 1`, `type = 'CHECK_OUT'`, `photos = '["x"]'`, `user_id = '${NV}'`, `voided_at = NULL`,
      `voided_at = now(), void_reason = 'x', notes = 'x'`]) await tuChoi(sua(dat), '42501', 'đã ghi thì không sửa được');
    await tuChoi(sua('voided_at = now()'), '23514', 'asset_handovers_void_check');
    expect(await bienBan(hd.id)).toMatchObject([{ notes: null, voided_at: null }]);
  });

  test('huỷ cần lý do, chỉ một lần; bấm huỷ lại giữ người và lý do đầu', async () => {
    const hd = await dangO(), bb = await lap(hd);
    await cap(NV, TOA_A, ['contracts.handover']);
    for (const lyDo of [null, '  ', 'x'.repeat(501)]) await tuChoi(huy(bb.id, { lyDo }), '22023', 'Cần ghi lý do huỷ biên bản');
    const lan1 = await huy(bb.id, { lyDo: ' ghi nhầm phòng ' });
    expect(lan1).toMatchObject({ id: bb.id, void_reason: 'ghi nhầm phòng', voided_by: CHU, voided_at: expect.any(String) });
    expect(lan1).not.toHaveProperty('request_hash');
    expect(await huy(bb.id, { nguoi: NV, lyDo: 'khác' })).toEqual(lan1);
    for (const dat of ['voided_at = NULL, voided_by = NULL, void_reason = NULL', `void_reason = 'khác'`]) {
      await tuChoi(db.query(`UPDATE public.asset_handovers SET ${dat} WHERE id = $1`, [bb.id]), '42501', 'đã ghi thì không sửa được');
    }
    await tuChoi(huy(maMoi()), '42501', 'Không tìm thấy biên bản');
  });
});

describe('chuyển phòng, trả phòng, huỷ trả phòng', () => {
  test('chuyển phòng: trả ở phòng cũ, nhận ở phòng mới, mỗi toà chỉ thấy phần của mình', async () => {
    const hd = await dangO(), moi = await phongMoi({ toa: TOA_B });
    const vao = await lap(hd);
    await tuChoi(lap(hd, { phong: moi.phong }), '22023', 'không phải phòng của hợp đồng');
    const cho = await chuyenPhong(hd, moi.phong, { trangThai: 'APPROVED' });
    await tuChoi(lap(hd, { loai: 'CHECK_OUT' }), '22023', 'không phải phòng của hợp đồng');
    await db.query(`UPDATE public.contract_transfers SET status = 'COMPLETED' WHERE id = $1`, [cho]);
    const ra = await lap(hd, { loai: 'CHECK_OUT' }), nhan = await lap(hd, { phong: moi.phong });
    expect(ra).toMatchObject({ transfer_id: cho, exit_case_id: null, room_id: hd.phong, building_id: TOA_A, room_name: hd.ten });
    expect(nhan).toMatchObject({ transfer_id: cho, exit_case_id: null, room_id: moi.phong, building_id: TOA_B, building_name: 'Toà B' });
    expect(vao.transfer_id).toBeNull();
    for (const [ai, loai] of [[hd, 'CHECK_IN'], [await dangO(), 'CHECK_OUT']]) await tuChoi(lap(ai, { phong: hd.phong, loai }), '22023', 'không phải phòng của hợp đồng');
    await tuChoi(lap(hd, { phong: moi.phong, loai: 'CHECK_OUT' }), '55000', 'Khách còn đang thuê phòng này');
    await cap(NV, TOA_A, ['buildings.view']);
    expect((await la(NV, () => bienBan(hd.id))).map((b) => b.id)).toEqual([vao.id, ra.id].sort());
  });

  test('biên bản nối vào lần chuyển phòng gần nhất; đổi người thuê không tính là chuyển phòng', async () => {
    const hd = await dangO(), b = await phongMoi(), c = await phongMoi();
    const lan1 = await chuyenPhong(hd, b.phong, { on: ngay(-20) });
    await chuyenPhong(hd, b.phong, { on: ngay(-15), tu: b.phong });
    expect((await lap(hd, { phong: b.phong })).transfer_id).toBe(lan1);
    const lan3 = await chuyenPhong(hd, hd.phong, { on: ngay(-10), tu: b.phong });
    const lan4 = await chuyenPhong(hd, c.phong, { on: ngay(-5) });
    expect((await lap(hd, { loai: 'CHECK_OUT' })).transfer_id).toBe(lan4);
    expect((await lap(hd, { phong: b.phong, loai: 'CHECK_OUT' })).transfer_id).toBe(lan3);
    await tuChoi(lap(hd, { phong: b.phong }), '22023', 'không phải phòng của hợp đồng');
  });

  test('trả phòng: nối hồ sơ trả phòng còn hiệu lực của chính hợp đồng', async () => {
    const hd = await dangO(), daHuy = await dangO();
    const ma = await hoSoTra(hd);
    await hoSoTra(daHuy, 'CANCELLED');
    expect(await lap(hd, { loai: 'CHECK_OUT' })).toMatchObject({ exit_case_id: ma, transfer_id: null });
    expect(await lap(daHuy, { loai: 'CHECK_OUT' })).toMatchObject({ exit_case_id: null });
    const khachSau = { ...hd, id: await taoHopDong(hd) };
    await doiTrangThai(khachSau, 'TERMINATED');
    expect(await lap(khachSau, { loai: 'CHECK_OUT' })).toMatchObject({ exit_case_id: null });
  });

  test('huỷ trả phòng nhầm: chỉ biên bản trả của hồ sơ đó bị huỷ, trả lại trạng thái phòng không vỡ', async () => {
    const hd = await dangO(), khac = await dangO();
    const vao = await lap(hd), [ma] = [await hoSoTra(hd), await hoSoTra(khac)];
    const cu = await lap(hd, { loai: 'CHECK_OUT' }), dung = await lap(hd, { loai: 'CHECK_OUT' });
    await huy(cu.id, { lyDo: 'đếm sai' });
    await lap(khac, { loai: 'CHECK_OUT' });
    const soPhong = (await mot('SELECT total_rooms n FROM public.buildings WHERE id = $1', [TOA_A])).n;
    // cancel_contract_exit_case_v1 chạy với search_path rỗng, đúng thứ tự này.
    await la(CHU, () => db.exec(`SET search_path = ''; UPDATE public.contract_exit_cases SET state = 'CANCELLED' WHERE id = '${ma}'; DELETE FROM public.contract_exit_cases WHERE id = '${ma}';
      UPDATE public.rooms SET status = 'AVAILABLE' WHERE id = '${hd.phong}'; RESET search_path`), 'postgres');
    const sau = new Map((await bienBan(hd.id)).map((b) => [b.id, b]));
    expect([vao, cu, dung].map(({ id: b }) => sau.get(b).void_reason)).toEqual([null, 'đếm sai', 'Huỷ thanh lý nhầm']);
    expect(sau.get(dung.id)).toMatchObject({ exit_case_id: ma, voided_by: CHU, voided_at: expect.any(Date) });
    expect((await bienBan(khac.id)).map((b) => b.voided_at)).toEqual([null]);
    expect(await mot('SELECT total_rooms n FROM public.buildings WHERE id = $1', [TOA_A])).toEqual({ n: soPhong });
  });
});

describe('dòng của trợ lý Hermes và tra lịch sử', () => {
  const hermes = (hd, cty = CTY) => mot(`INSERT INTO public.asset_handovers(organization_id, user_id, contract_id, type, handover_date, items)
    VALUES ($1, $2, $3, 'CHECK_IN', $4, to_jsonb('{"items":["1 bàn"]}'::text)) RETURNING *`, [cty, CHU, hd.id, HOM_NAY]);

  test('chèn 6 cột: phòng, toà, tên khách, người làm tự điền; sai công ty thì bị chặn', async () => {
    const hd = await dangO();
    expect(await hermes(hd)).toMatchObject({ room_id: hd.phong, building_id: TOA_A, room_name: hd.ten, building_name: 'Toà A', customer_name: hd.tenKhach, actor_name: 'Chủ A', photos: [], items: '{"items":["1 bàn"]}' });
    await tuChoi(hermes(hd, CTY_KHAC), '22023', 'không khớp phòng của hợp đồng');
    await db.query('DELETE FROM public.contract_customers WHERE contract_id = $1', [hd.id]);
    expect(await hermes(hd)).toMatchObject({ customer_name: null, room_id: hd.phong });
  });

  test('tra mọi biên bản của một món bằng items @>, đi qua chỉ mục, không vướng dòng Hermes', async () => {
    const hd = await dangO({ do: [{ name: 'Tủ' }, { name: 'Bàn' }] });
    const tu = { asset_id: hd.mon[0], name: 'Tủ', quantity: 1 };
    const vao = await lap(hd, { mon: [{ name: 'Đèn', quantity: 1 }, tu] });
    await lap(hd, { mon: [{ asset_id: hd.mon[1], name: 'Bàn', quantity: 1 }] });
    await hermes(hd);
    await doiTrangThai(hd, 'TERMINATED');
    const ra = await lap(hd, { loai: 'CHECK_OUT', mon: [tu] });
    const hoi = `SELECT id FROM public.asset_handovers WHERE items @> '{"items":[{"asset_id":"${hd.mon[0]}"}]}' ORDER BY id`;
    expect((await la(CHU, () => nhieu(hoi))).map((r) => r.id)).toEqual([vao.id, ra.id].sort());
    await db.exec('SET enable_seqscan = off');
    try { expect(JSON.stringify(await nhieu(`EXPLAIN ${hoi}`))).toContain('asset_handovers_items_idx'); } finally { await db.exec('RESET enable_seqscan'); }
  });
});
