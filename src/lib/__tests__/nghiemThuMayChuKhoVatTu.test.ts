// @vitest-environment node
// Bài nghiệm thu phần máy chủ của luồng kho vật tư, viết từ đặc tả, chạy trên cấu trúc bảng, trigger và RLS thật
// (mayChuKhoVatTuThat.ts). Luật nghiệp vụ: docs/he-thong/09-kho-vat-tu.md.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { thanHamSong } from '../../../scripts/lib/than-ham-song.mjs';
import {
  CTY, CTY_KHAC, LOAI_CHI, LOAI_VIEC, MIGRATION, MON, MayChu, NGUOI, NHOM, PHONG, TOA, dongNhap, ma, maMoi, migrationSql, moMayChu,
  type Dong, type KetQua,
} from './mayChuKhoVatTuThat';

const HAM: Array<[string, boolean]> = [
  ['material_flow_inbox_v1(uuid,uuid[],uuid[],integer)', false], ['material_match_data_v1(uuid)', false],
  ['material_receive_voucher_v1(jsonb)', false], ['material_unreceive_voucher_v1(uuid,uuid)', false],
  ['material_job_answer_v1(jsonb)', false], ['material_flow_decide_v1(jsonb)', false],
  ['material_ai_save_v1(uuid,text,jsonb,text)', false], ['material_flow_settings_save_v1(uuid,date,uuid[],uuid[])', false],
  ['material_flow_settings_v1(uuid)', true],
];
const BANG_MOI = ['material_aliases', 'material_flow_reviews', 'material_flow_settings'];

let m: MayChu;
beforeAll(async () => { m = await moMayChu(); }, 60_000);
afterAll(async () => { await m?.db.close(); });

const khoa = (v: unknown) => Object.keys((v ?? {}) as Dong).sort();
const sap = (v: string[]) => [...v].sort();
const mang = (v: unknown) => (v ?? []) as Dong[];
function duoc<T>(r: KetQua<T>): T {
  if (r.loi) throw new Error(`Máy chủ từ chối ngoài mong đợi: ${r.loi.code} ${r.loi.message}`);
  return r.kq as T;
}
/** Câu báo mất dấu hoặc gom nhiều lỗi vào một câu: người dùng đọc không biết sai ở đâu. */
const MAT_DAU = /\b(khong|phieu|vat tu|chua|cong viec|so luong|hop le|cong ty|tai khoan|quyen)\b/i;
/** Bị từ chối, đúng mã nếu nêu, câu báo là tiếng Việt cho người dùng, và kho không đổi gì. */
async function biTuChoi(viec: () => Promise<KetQua<unknown>>, ma?: string | RegExp, cau?: RegExp) {
  const truoc = await m.dauKho();
  const r = await viec();
  expect(r.loi, 'phải bị từ chối').toBeTruthy();
  if (ma) expect(r.loi?.code ?? '').toMatch(ma instanceof RegExp ? ma : new RegExp(`^${ma}$`));
  expect(r.loi?.message ?? '', 'câu báo phải là tiếng Việt cho người dùng').toMatch(/[ạảãàáâậầấẩẫăắằặẳẵóòọõỏôộổỗồốơờớợởỡéèẻẹẽêếềệểễúùụủũưựữửừứíìịỉĩýỳỷỵỹđ]/i);
  if (cau) expect(r.loi?.message ?? '').toMatch(cau);
  expect(r.loi?.message ?? '', 'câu báo có chữ mất dấu').not.toMatch(MAT_DAU);
  expect((r.loi?.message ?? '').length, 'câu báo quá dài').toBeLessThanOrEqual(200);
  expect(await m.dauKho(), 'bị từ chối thì kho phải y nguyên').toBe(truoc);
  return r.loi?.message ?? '';
}
const phieuCua = (hop: Dong, id: string) => mang(hop.vouchers).find((v) => v.id === id);
const viecCua = (hop: Dong, id: string) => mang(hop.jobs).find((v) => v.id === id);
const choViec = (job_id: string, quantity: number) => ({ target: 'JOB', job_id, quantity });
const taiCho = (quantity: number) => ({ target: 'PLACE', quantity });
/** Mỗi công ty một lượt ghi kho một lúc. */
const KHOA_GHI = `material_flow_write_v1:${CTY}`;
const ngayVn = async (lech = 0) => (await m.mot<{ d: string }>("SELECT ((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date + $1::int)::text AS d", [lech])).d;

/** Phiếu nhập dựng thẳng bằng quyền chủ database (không qua hàm), để soi khoá và các trạng thái khó dựng. */
async function phieuNhapCoSan(phieu: string, xuat: string | null, { mon = MON.xa as string, mua = 1, dung = 0, them = 0 } = {}) {
  const id = maMoi();
  await m.dong('INSERT INTO public.material_purchases (id, user_id, purchase_date, organization_id, income_expense_id, voucher_total, request_id) VALUES ($1, $2, $3, $4, $5, 80000, $6)', [id, NGUOI.chu, '2027-01-05', CTY, phieu, maMoi()]);
  await m.dong('INSERT INTO public.material_purchase_items (purchase_id, material_id, quantity, unit_price, organization_id, used_usage_id, used_quantity, used_added) VALUES ($1, $2, $3::numeric, round(80000 / $3::numeric, 2), $4, $5, $6, $7)', [id, mon, mua, CTY, xuat, dung, them]);
  return id;
}

describe('Migration', () => {
  it('chạy hai lần liên tiếp đều sạch', async () => {
    const may = await moMayChu({ dungMigration: false });
    try {
      await may.db.exec(migrationSql);
      await may.db.exec(migrationSql);
    } finally { await may.db.close(); }
  }, 60_000);

  it('không đè cài đặt, bản đọc AI hay phiếu nhập khi chạy lại', async () => {
    const may = await moMayChu();
    try {
      const phieu = await may.phieu();
      duoc(await (async () => { await may.db.exec('BEGIN'); const r = await may.nhap(NGUOI.chu, await may.loiGoiNhap(phieu, [dongNhap()])); await may.db.exec('COMMIT'); return r; })());
      const truoc = await may.dauKho();
      await may.db.exec(migrationSql);
      expect(await may.dauKho()).toBe(truoc);
    } finally { await may.db.close(); }
  }, 60_000);

  it('tệp đọc được: UTF-8 không hỏng chữ, không BOM, không dòng dài quá 140 ký tự', () => {
    expect(migrationSql.charCodeAt(0)).not.toBe(0xfeff);
    expect(migrationSql).not.toMatch(/Ã[\u0080-\u00bf]|á»|áº|â€|Ä‘|Æ°/);
    // Dòng chép nguyên từ hàm đang chạy thì giữ như cũ.
    const dongCu = new Set(['replace_material_purchase_v1', 'save_job_material_usage_v1']
      .flatMap((ten) => thanHamSong(`public.${ten}`, { truoc: MIGRATION }).sql.split('\n').map((d) => d.trim())));
    const dai = migrationSql.split('\n').map((d, i) => [i + 1, dongCu.has(d.trim()) ? 0 : d.length]).filter(([, n]) => n > 140);
    expect(dai, 'dòng quá dài [số dòng, độ dài]').toEqual([]);
  });

  it('hàm ghi vật tư của màn cũ được chép nguyên từng dòng, chỉ thêm đúng một khối liền nhau', () => {
    const dong = (sql: string) => sql.replaceAll('\r', '').split('\n').map((d) => d.trimEnd());
    const cu = dong(thanHamSong('public.save_job_material_usage_v1', { truoc: MIGRATION }).sql);
    const moi = dong(thanHamSong('public.save_job_material_usage_v1').sql);
    const dau = moi.findIndex((d, i) => d !== cu[i]);
    const them = moi.length - cu.length;
    expect(moi.slice(dau, dau + them).join('\n')).toContain('UPDATE public.material_purchase_items');
    expect([...moi.slice(0, dau), ...moi.slice(dau + them)]).toEqual(cu);
  });

  it('không có câu lệnh thừa: cột mới đã có mặc định, trigger và chính sách tạo thẳng', () => {
    const goc = migrationSql.replace(/\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g, '$$$$');
    expect(goc.match(/^\s*UPDATE\s+public\.\w+/gim) ?? [], 'UPDATE trên bảng có sẵn').toEqual([]);
    expect(goc.match(/^\s*DO\b/gim) ?? [], 'khối DO').toEqual([]);
  });

  it('ba bảng mới: RLS bật, đủ trigger công ty, khách chưa đăng nhập không có quyền gì', async () => {
    for (const bang of BANG_MOI) {
      const r = await m.mot<{ rls: boolean; tg: string[]; anon: boolean; chan: string[] }>(`SELECT c.relrowsecurity AS rls,
        (SELECT array_agg(t.tgname::text ORDER BY t.tgname) FROM pg_trigger t WHERE t.tgrelid = c.oid AND NOT t.tgisinternal) AS tg,
        has_table_privilege('anon', c.oid, 'SELECT') OR has_table_privilege('anon', c.oid, 'INSERT') OR has_table_privilege('anon', c.oid, 'UPDATE')
          OR has_table_privilege('anon', c.oid, 'DELETE') OR has_table_privilege('anon', c.oid, 'TRUNCATE') AS anon,
        (SELECT array_agg(p.polname::text) FROM pg_policy p WHERE p.polrelid = c.oid AND NOT p.polpermissive) AS chan
        FROM pg_class c WHERE c.oid = $1::regclass`, [`public.${bang}`]);
      expect(r.rls, bang).toBe(true);
      expect(r.tg, bang).toEqual(expect.arrayContaining(['trg_autofill_org_strict', 'zz_khoa_organization_id']));
      expect(r.anon, `${bang}: anon`).toBe(false);
      expect(r.chan, bang).toEqual(expect.arrayContaining([`${bang}_org_boundary`, `${bang}_hide_sandbox_admin`]));
      const nn = await m.mot<{ nn: boolean }>("SELECT attnotnull AS nn FROM pg_attribute WHERE attrelid = $1::regclass AND attname = 'organization_id'", [`public.${bang}`]);
      expect(nn.nn, `${bang}.organization_id NOT NULL`).toBe(true);
    }
  });

  it.each(HAM)('%s: chỉ người đăng nhập gọi được, có search_path, đúng kiểu quyền', async (chuKy, secdef) => {
    const r = await m.mot<{ co: boolean; an: boolean; au: boolean; sv: boolean; sd: boolean; sp: boolean }>(`SELECT p.oid IS NOT NULL AS co,
      has_function_privilege('anon', p.oid, 'EXECUTE') AS an, has_function_privilege('authenticated', p.oid, 'EXECUTE') AS au,
      has_function_privilege('service_role', p.oid, 'EXECUTE') AS sv, p.prosecdef AS sd,
      EXISTS (SELECT 1 FROM unnest(p.proconfig) x WHERE x LIKE 'search_path=%') AS sp
      FROM (SELECT to_regprocedure($1) AS id) f LEFT JOIN pg_proc p ON p.oid = f.id`, [`public.${chuKy}`]);
    expect(r).toEqual({ co: true, an: false, au: true, sv: false, sd: secdef, sp: true });
  });

  it('mọi hàm material_* khác mà migration thêm cũng không mở cho khách', async () => {
    const mo = await m.dong<{ ten: string }>(`SELECT p.oid::regprocedure::text AS ten FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname LIKE 'material\\_%\\_v1' AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('service_role', p.oid, 'EXECUTE'))`);
    expect(mo).toEqual([]);
  });

  it('chỉ hàm cài đặt chạy bằng quyền chủ database; các hàm khác chịu RLS của người gọi', async () => {
    const chu = await m.dong<{ ten: string }>(`SELECT p.proname::text AS ten FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'material\\_%\\_v1' AND p.prosecdef`);
    expect(chu).toEqual([{ ten: 'material_flow_settings_v1' }]);
  });

  it('không đổi kiểu, không xoá rồi tạo lại cột nào của bảng kho đang có', async () => {
    const cot = await m.dong(`SELECT attname::text AS ten, attnum AS so, format_type(atttypid, atttypmod) AS kieu FROM pg_attribute
      WHERE attrelid = 'public.material_purchase_items'::regclass AND attname IN ('quantity', 'unit_price', 'line_total') ORDER BY attnum`);
    expect(cot).toEqual([
      { ten: 'quantity', so: 4, kieu: 'numeric(12,2)' }, { ten: 'unit_price', so: 5, kieu: 'numeric(15,2)' }, { ten: 'line_total', so: 6, kieu: 'numeric(15,2)' },
    ]);
  });

  it('replace_material_purchase_v1 được viết đủ thân: giữ từng dòng cũ, chỉ thêm đoạn chặn', () => {
    const moi = thanHamSong('public.replace_material_purchase_v1');
    const cu = thanHamSong('public.replace_material_purchase_v1', { truoc: MIGRATION });
    expect(moi.tep).toBe(MIGRATION);
    const dongMoi = moi.than.split('\n').map((d) => d.trim());
    let i = 0;
    for (const d of cu.than.split('\n').map((x) => x.trim()).filter(Boolean)) {
      const j = dongMoi.indexOf(d, i);
      expect(j, `thiếu dòng cũ: ${d}`).toBeGreaterThanOrEqual(0);
      i = j + 1;
    }
    expect(moi.than).toContain('income_expense_id');
  });

  it('màn Phiếu nhập cũ: phiếu lấy từ phiếu chi thì bị chặn, phiếu thường vẫn sửa được', () => m.ca(async () => {
    const tuPhieuChi = await phieuNhapCoSan(await m.phieu(), null);
    const thuong = maMoi();
    await m.dong('INSERT INTO public.material_purchases (id, user_id, organization_id) VALUES ($1, $2, $3)', [thuong, NGUOI.chu, CTY]);
    const goi = (id: string) => m.nhu(NGUOI.chu, 'SELECT public.replace_material_purchase_v1($1::uuid, $2::date, NULL, NULL, $3::jsonb) AS r', [id, '2027-01-05', JSON.stringify([{ material_id: MON.xa, quantity: 2, unit_price: 1000 }])]);
    await biTuChoi(() => goi(tuPhieuChi), undefined, /phiếu chi/i);
    duoc(await goi(thuong));
    expect(await m.ton(MON.xa)).toBe(3);
  }));
});

describe('Cài đặt', () => {
  const macDinh = { start_date: '2026-12-31', is_default: true, organization_id: CTY };

  it.each(['chu', 'quanLy', 'chiXem', 'sieu'] as const)('mặc định đúng với %s, kể cả người không xem được danh mục loại', (ai) => m.ca(async () => {
    const s = duoc(await m.caiDat(NGUOI[ai]));
    expect(khoa(s)).toEqual(['is_default', 'job_type_ids', 'organization_id', 'start_date', 'voucher_type_ids']);
    expect(s).toMatchObject(macDinh);
    expect(sap(s.voucher_type_ids as string[])).toEqual(sap([LOAI_CHI.dienNuoc, LOAI_CHI.dienMay]));
    expect(sap(s.job_type_ids as string[])).toEqual(sap([LOAI_VIEC.suaNuoc, LOAI_VIEC.thayDen]));
    expect(duoc(await m.hop(NGUOI[ai], { tran: 0 })).settings).toEqual(s);
  }));

  it('người ngoài công ty và người không có quyền kho không đọc được', () => m.ca(async () => {
    await biTuChoi(() => m.caiDat(NGUOI.ngoai), '42501');
    await biTuChoi(() => m.caiDat(NGUOI.khongKho), '42501');
    const khach = await m.caiDat(null);
    expect(khach.loi?.code).toBe('42501');
  }));

  it('lưu rồi thì dùng đúng bản đã lưu, bỏ mã trùng', () => m.ca(async () => {
    const s = duoc(await m.luuCaiDat(NGUOI.chu, '2026-11-01', [LOAI_CHI.khac, LOAI_CHI.khac], [LOAI_VIEC.tamTru]));
    expect(s).toEqual({ organization_id: CTY, start_date: '2026-11-01', voucher_type_ids: [LOAI_CHI.khac], job_type_ids: [LOAI_VIEC.tamTru], is_default: false });
    expect(duoc(await m.hop(NGUOI.quanLy, { tran: 0 })).settings).toEqual(s);
    expect(duoc(await m.luuCaiDat(NGUOI.chu, '2026-12-01', [], [])).start_date).toBe('2026-12-01');
  }));

  it('danh sách rỗng nghĩa là không theo dõi gì', () => m.ca(async () => {
    const phieu = await m.phieu();
    await m.viec();
    duoc(await m.luuCaiDat(NGUOI.chu, '2026-12-31', [], []));
    const hop = duoc(await m.hop(NGUOI.chu));
    expect(hop.counts).toEqual({ voucher_new: 0, voucher_waiting: 0, voucher_issue: 0, jobs: 0 });
    expect(phieuCua(duoc(await m.hop(NGUOI.chu, { phieu: [phieu] })), phieu)?.eligible).toBe(false);
  }));

  it('từ chối người không được sửa, người không xem được danh mục, và mã loại sai', () => m.ca(async () => {
    const du = [[LOAI_CHI.dienNuoc], [LOAI_VIEC.suaNuoc]] as const;
    const goi = (ai: string | null, chi: readonly string[] = du[0], viec: readonly string[] = du[1], ngay: string | null = '2027-01-01') => () => m.luuCaiDat(ai, ngay, [...chi], [...viec]);
    await biTuChoi(goi(NGUOI.chiThem), '42501');
    await biTuChoi(goi(NGUOI.chiXem), '42501');
    await biTuChoi(goi(NGUOI.quanLy), '42501', /danh mục/i);
    await biTuChoi(goi(NGUOI.ngoai), /^(42501|22023)$/);
    await biTuChoi(goi(NGUOI.chu, [LOAI_CHI.cuaCtyKhac]), '22023');
    await biTuChoi(goi(NGUOI.chu, [LOAI_CHI.thu]), '22023');
    await biTuChoi(goi(NGUOI.chu, du[0], [LOAI_VIEC.cuaCtyKhac]), '22023');
    await biTuChoi(goi(NGUOI.chu, du[0], du[1], null), '22023');
    expect(duoc(await m.caiDat(NGUOI.chu)).is_default).toBe(true);
  }));
});

describe('Danh sách «Cần ghi»: phiếu chi', () => {
  it('đủ và đúng từng khoá của hợp đồng', () => m.ca(async () => {
    const phieu = await m.phieu({ attachments: ['a.jpg'] });
    const viec = await m.viec();
    await m.xuat(viec, [[MON.sen, 1, 20_000]]);
    duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [dongNhap({ quantity: 2, source_text: 'bộ xả', use: choViec(viec, 1) })])));
    await m.dong('UPDATE public.income_expenses SET total_amount = 90000 WHERE id = $1', [phieu]);
    const hop = duoc(await m.hop(NGUOI.chu));
    expect(khoa(hop)).toEqual(['counts', 'jobs', 'settings', 'vouchers']);
    expect(khoa(hop.counts)).toEqual(['jobs', 'voucher_issue', 'voucher_new', 'voucher_waiting']);
    const p = phieuCua(hop, phieu)!;
    expect(khoa(p)).toEqual(['approval_status', 'attachments', 'building_code', 'building_id', 'building_is_virtual', 'building_name', 'code', 'created_at', 'creator_name', 'eligible', 'id', 'issue', 'jobs', 'name', 'notes', 'receipt', 'review', 'room_id', 'room_name', 'total_amount', 'type_names', 'voucher_date']);
    expect(p).toMatchObject({ voucher_date: '2027-01-05', total_amount: 90_000, building_name: 'Toà 12AB', building_code: '12ab,12 ab', building_is_virtual: false, room_name: 'G03', type_names: ['Mua đồ điện nước'], eligible: true, issue: 'AMOUNT_CHANGED', creator_name: 'Người Lập' });
    const nhap = p.receipt as Dong;
    expect(khoa(nhap)).toEqual(['code', 'created_at', 'created_by_name', 'lines', 'notes', 'outside_amount', 'purchase_date', 'purchase_id', 'vendor_name', 'voucher_total']);
    expect(nhap).toMatchObject({ purchase_date: '2027-01-05', voucher_total: 80_000, outside_amount: 0, created_by_name: 'Người Chủ' });
    expect(khoa(mang(nhap.lines)[0])).toEqual(['id', 'line_total', 'material_id', 'material_name', 'quantity', 'source_text', 'unit', 'unit_price', 'used_added', 'used_at_place', 'used_job_id', 'used_job_title', 'used_quantity']);
    expect(mang(nhap.lines)[0]).toMatchObject({ material_id: MON.xa, material_name: 'Bộ xả bồn rửa chén', unit: 'bộ', quantity: 2, unit_price: 40_000, line_total: 80_000, source_text: 'bộ xả', used_quantity: 1, used_added: 1, used_job_id: viec, used_job_title: 'thay bộ xả bồn rửa chén', used_at_place: false });
    const ungVien = mang(p.jobs)[0];
    expect(khoa(ungVien)).toEqual(['assignee_name', 'code', 'completed_at', 'id', 'near_on', 'room_id', 'room_name', 'same_room', 'status', 'title', 'type_id', 'used']);
    expect(ungVien).toMatchObject({ id: viec, near_on: '2027-01-06', same_room: true, room_name: 'G03', type_id: LOAI_VIEC.suaNuoc, assignee_name: 'Thợ Một', status: 'COMPLETED' });
    for (const u of mang(ungVien.used)) expect(khoa(u)).toEqual(['manual_quantity', 'material_id', 'material_name', 'quantity', 'unit']);
    expect(mang(ungVien.used).map((u) => [u.material_id, u.quantity]).sort()).toEqual([[MON.xa, 1], [MON.sen, 1]].sort());
  }));

  it('chỉ gồm phiếu chi đang theo dõi, từ ngày bắt đầu, chưa huỷ, chưa xoá, chưa nhập', () => m.ca(async () => {
    const dung = await m.phieu();
    const dungNgay = await m.phieu({ voucher_date: '2026-12-31', loai: [LOAI_CHI.dienMay] });
    const haiLoai = await m.phieu({ loai: [LOAI_CHI.khac, LOAI_CHI.dienNuoc] });
    await m.phieu({ voucher_date: '2026-12-30' });
    await m.phieu({ loai: [LOAI_CHI.khac] });
    await m.phieu({ type: 'INCOME', loai: [LOAI_CHI.dienNuoc] });
    await m.phieu({ approval_status: 'CANCELLED' });
    await m.phieu({ deleted: true });
    await m.phieu({ organization_id: CTY_KHAC, building_id: TOA.khac, room_id: PHONG.khac, user_id: NGUOI.ngoai, loai: [LOAI_CHI.cuaCtyKhac] });
    const hop = duoc(await m.hop(NGUOI.chu));
    expect(sap(mang(hop.vouchers).map((v) => String(v.id)))).toEqual(sap([dung, dungNgay, haiLoai]));
    expect(mang(hop.vouchers).every((v) => v.eligible === true && v.issue === null && v.receipt === null && v.review === null)).toBe(true);
    expect(hop.counts).toMatchObject({ voucher_new: 3, voucher_waiting: 0, voucher_issue: 0 });
  }));

  it('phiếu chưa chi (UNAPPROVED) vẫn được hỏi nhập kho', () => m.ca(async () => {
    const phieu = await m.phieu({ approval_status: 'UNAPPROVED' });
    expect(phieuCua(duoc(await m.hop(NGUOI.chu)), phieu)).toMatchObject({ approval_status: 'UNAPPROVED', eligible: true });
  }));

  it('quản lý không xem được danh mục vẫn thấy phiếu của toà mình, không thấy toà khác hay phiếu hạn chế', () => m.ca(async () => {
    const cuaToi = await m.phieu();
    await m.phieu({ building_id: TOA.xy, room_id: PHONG.xy302 });
    const hanChe = await m.phieu();
    await m.dong('UPDATE public.income_expenses SET has_restricted_item = true WHERE id = $1', [hanChe]);
    const hop = duoc(await m.hop(NGUOI.quanLy));
    expect(mang(hop.vouchers).map((v) => v.id)).toEqual([cuaToi]);
    expect(mang(hop.vouchers)[0]).toMatchObject({ eligible: true, type_names: [] });
    expect(hop.counts).toMatchObject({ voucher_new: 1 });
    expect(mang(duoc(await m.hop(NGUOI.quanLy, { phieu: [hanChe] })).vouchers)).toEqual([]);
  }));

  it('bỏ qua thì rời danh sách, chờ hàng về thì sang nhóm chờ', () => m.ca(async () => {
    const [a, b, c] = [await m.phieu(), await m.phieu(), await m.phieu()];
    duoc(await m.quyet(NGUOI.chu, { voucher_ids: [a], state: 'SKIP' }));
    duoc(await m.quyet(NGUOI.chu, { voucher_ids: [b], state: 'WAITING', expected_on: '2027-01-09', note: 'Shopee giao thứ bảy' }));
    const hop = duoc(await m.hop(NGUOI.chu));
    expect(sap(mang(hop.vouchers).map((v) => String(v.id)))).toEqual(sap([b, c]));
    expect(hop.counts).toMatchObject({ voucher_new: 1, voucher_waiting: 1, voucher_issue: 0 });
    const cho = phieuCua(hop, b)!.review as Dong;
    expect(khoa(cho)).toEqual(['ai', 'ai_at', 'ai_key', 'ai_model', 'decided_at', 'decided_by_name', 'draft', 'expected_on', 'note', 'state']);
    expect(cho).toMatchObject({ state: 'WAITING', expected_on: '2027-01-09', note: 'Shopee giao thứ bảy', decided_by_name: 'Người Chủ', draft: null, ai: null });
  }));

  it('đã nhập kho thì rời danh sách; bị huỷ, xoá hoặc đổi tiền sau đó thì quay lại đầu danh sách', () => m.ca(async () => {
    const moi = await m.phieu({ voucher_date: '2027-03-01' });
    const id: Record<string, string> = {};
    for (const k of ['thuong', 'huy', 'xoa', 'doiTien'] as const) {
      // Phiếu cũ, loại không còn theo dõi: vấn đề của kho thì vẫn phải hiện.
      id[k] = await m.phieu({ voucher_date: '2026-06-01', loai: [LOAI_CHI.khac] });
      duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(id[k], [dongNhap()], { purchase_date: '2026-06-01' })));
    }
    await m.dong("UPDATE public.income_expenses SET approval_status = 'CANCELLED' WHERE id = $1", [id.huy]);
    await m.dong('UPDATE public.income_expenses SET deleted_at = now() WHERE id = $1', [id.xoa]);
    await m.dong('UPDATE public.income_expenses SET total_amount = 81000 WHERE id = $1', [id.doiTien]);
    const hop = duoc(await m.hop(NGUOI.chu));
    const ds = mang(hop.vouchers).map((v) => v.id);
    expect(sap(ds.slice(0, 3) as string[])).toEqual(sap([id.huy, id.xoa, id.doiTien]));
    expect(ds.slice(3)).toEqual([moi]);
    expect(phieuCua(hop, id.huy)).toMatchObject({ issue: 'CANCELLED', eligible: false });
    expect(phieuCua(hop, id.xoa)).toMatchObject({ issue: 'CANCELLED' });
    expect(phieuCua(hop, id.doiTien)).toMatchObject({ issue: 'AMOUNT_CHANGED' });
    expect(hop.counts).toMatchObject({ voucher_new: 1, voucher_issue: 3 });
  }));

  it('mới nhất trước, cắt theo p_limit, số đếm không bị cắt; p_limit 0 chỉ đếm', () => m.ca(async () => {
    const a = await m.phieu({ voucher_date: '2027-01-01' });
    const b = await m.phieu({ voucher_date: '2027-01-03', created_at: '2027-01-03T01:00:00Z' });
    const c = await m.phieu({ voucher_date: '2027-01-03', created_at: '2027-01-03T09:00:00Z' });
    const hop = duoc(await m.hop(NGUOI.chu, { tran: 2 }));
    expect(mang(hop.vouchers).map((v) => v.id)).toEqual([c, b]);
    expect(hop.counts).toMatchObject({ voucher_new: 3 });
    expect(mang(duoc(await m.hop(NGUOI.chu)).vouchers).map((v) => v.id)).toEqual([c, b, a]);
    const dem = duoc(await m.hop(NGUOI.chu, { tran: 0 }));
    expect([dem.vouchers, dem.jobs, (dem.counts as Dong).voucher_new]).toEqual([[], [], 3]);
  }));

  it('hỏi đích danh: đúng các phiếu đó, kể cả phiếu không theo dõi, không kèm việc hay số đếm', () => m.ca(async () => {
    const khac = await m.phieu({ loai: [LOAI_CHI.khac], voucher_date: '2026-01-01' });
    const huy = await m.phieu({ approval_status: 'CANCELLED' });
    const cuaNgoai = await m.phieu({ organization_id: CTY_KHAC, building_id: TOA.khac, room_id: PHONG.khac, user_id: NGUOI.ngoai, loai: [LOAI_CHI.cuaCtyKhac] });
    await m.phieu();
    await m.viec();
    const hop = duoc(await m.hop(NGUOI.chu, { phieu: [khac, huy, cuaNgoai] }));
    expect(sap(mang(hop.vouchers).map((v) => String(v.id)))).toEqual(sap([khac, huy]));
    expect(phieuCua(hop, khac)?.eligible).toBe(false);
    expect(phieuCua(hop, huy)).toMatchObject({ approval_status: 'CANCELLED', issue: null });
    expect(hop.jobs).toEqual([]);
    expect(hop.counts).toEqual({ voucher_new: 0, voucher_waiting: 0, voucher_issue: 0, jobs: 0 });
  }));

  it('hỏi đích danh bằng danh sách rỗng thì trả rỗng, không trả cả danh sách', () => m.ca(async () => {
    await m.phieu();
    await m.viec();
    const hop = duoc(await m.hop(NGUOI.chu, { phieu: [], viec: [] }));
    expect([hop.vouchers, hop.jobs]).toEqual([[], []]);
    expect((hop.settings as Dong).organization_id).toBe(CTY);
  }));

  it('ảnh: của phiếu trước, rồi ảnh phiếu tổng, bỏ trùng, tối đa 6', () => m.ca(async () => {
    const phieu = await m.phieu({ attachments: ['a', 'b'] });
    const tong = maMoi();
    await m.dong("INSERT INTO public.income_expense_batches (id, user_id, name, type, attachments, organization_id) VALUES ($1, $2, 'Mua đồ', 'EXPENSE', $3::jsonb, $4)", [tong, NGUOI.chu, JSON.stringify(['b', 'c', 'd', 'e', 'f', 'g']), CTY]);
    await m.dong('INSERT INTO public.income_expense_batch_items (batch_id, income_expense_id, organization_id) VALUES ($1, $2, $3)', [tong, phieu, CTY]);
    expect(phieuCua(duoc(await m.hop(NGUOI.chu)), phieu)?.attachments).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  }));

  it('tên người lập lấy từ hồ sơ khi phiếu để trống; tên loại không lặp', () => m.ca(async () => {
    const phieu = await m.phieu({ creator_name: null, loai: [LOAI_CHI.dienNuoc, LOAI_CHI.dienNuoc] });
    expect(phieuCua(duoc(await m.hop(NGUOI.chu)), phieu)).toMatchObject({ creator_name: 'Người Chủ', type_names: ['Mua đồ điện nước'] });
  }));

  it('việc ứng viên: cùng toà, loại đang theo dõi, không huỷ, trong khoảng 15 ngày trước tới 10 ngày sau', () => m.ca(async () => {
    const phieu = await m.phieu({ voucher_date: '2027-01-05' });
    const xong = (ngay: string) => ({ completion_time: `${ngay}T05:00:00Z` });
    const dauKy = await m.viec(xong('2026-12-21'));
    const cuoiKy = await m.viec(xong('2027-01-15'));
    const dangLamCoHan = await m.viec({ status: 'IN_PROGRESS', completion_time: null, deadline: '2027-01-07T05:00:00Z', created_at: '2026-10-01T00:00:00Z' });
    const dangLamKhongHan = await m.viec({ status: 'IN_PROGRESS', completion_time: null, deadline: null, created_at: '2027-01-02T05:00:00Z' });
    await m.viec(xong('2026-12-20'));
    await m.viec(xong('2027-01-16'));
    await m.viec({ job_type_id: LOAI_VIEC.tamTru });
    await m.viec({ status: 'CANCELLED' });
    await m.viec({ building_id: TOA.xy, room_id: PHONG.xy302 });
    const ds = mang(phieuCua(duoc(await m.hop(NGUOI.chu)), phieu)?.jobs);
    expect(sap(ds.map((v) => String(v.id)))).toEqual(sap([dauKy, cuoiKy, dangLamCoHan, dangLamKhongHan]));
    expect(ds.find((v) => v.id === dangLamCoHan)?.near_on).toBe('2027-01-07');
    expect(ds.find((v) => v.id === dangLamKhongHan)?.near_on).toBe('2027-01-02');
    // Bảng Nhập kho tự mở ngay sau khi lập phiếu chi: hỏi đích danh một phiếu cũng phải đủ việc ứng viên.
    expect(mang(phieuCua(duoc(await m.hop(NGUOI.chu, { phieu: [phieu] })), phieu)?.jobs), 'hỏi đích danh').toEqual(ds);
  }));

  it('việc ứng viên: cùng phòng trước, rồi gần ngày nhất, tối đa 8, món đã ghi gộp theo tên', () => m.ca(async () => {
    const phieu = await m.phieu({ voucher_date: '2027-01-05' });
    const cungPhongXa = await m.viec({ completion_time: '2027-01-12T05:00:00Z' });
    const cungPhongGan = await m.viec({ completion_time: '2027-01-06T05:00:00Z' });
    const khacPhong: string[] = [];
    for (let i = 0; i < 9; i += 1) khacPhong.push(await m.viec({ room_id: PHONG.g04, completion_time: `2027-01-0${Math.min(5 + i, 9)}T05:00:00Z` }));
    await m.xuat(cungPhongGan, [[MON.xa, 1], [MON.xa, 2]]);
    const ds = mang(phieuCua(duoc(await m.hop(NGUOI.chu)), phieu)?.jobs);
    expect(ds).toHaveLength(8);
    expect(ds.slice(0, 3).map((v) => v.id)).toEqual([cungPhongGan, cungPhongXa, khacPhong[0]]);
    expect(ds.map((v) => v.same_room)).toEqual([true, true, ...Array(6).fill(false)]);
    expect(ds[0].used).toEqual([{ material_id: MON.xa, material_name: 'Bộ xả bồn rửa chén', unit: 'bộ', quantity: 3, manual_quantity: 3 }]);
  }));

  it('ngày của việc tính theo giờ Việt Nam', () => m.ca(async () => {
    const phieu = await m.phieu();
    const viec = await m.viec({ completion_time: '2027-01-05T18:30:00Z' });
    expect(mang(phieuCua(duoc(await m.hop(NGUOI.chu)), phieu)?.jobs).find((v) => v.id === viec)?.near_on).toBe('2027-01-06');
  }));

  it('mua cho kho chung thì không gợi ý việc nào', () => m.ca(async () => {
    const phieu = await m.phieu({ building_id: TOA.kho, room_id: null });
    await m.viec({ building_id: TOA.kho, room_id: null });
    expect(phieuCua(duoc(await m.hop(NGUOI.chu)), phieu)).toMatchObject({ building_is_virtual: true, jobs: [] });
  }));

  it('phiếu chờ hàng: việc tới hôm nay vẫn được gợi ý', () => m.ca(async () => {
    const ngayPhieu = await ngayVn(-40);
    const phieu = await m.phieu({ voucher_date: ngayPhieu });
    const viec = await m.viec({ completion_time: `${await ngayVn(-5)}T05:00:00Z`, created_at: `${await ngayVn(-6)}T05:00:00Z` });
    const hoi = async () => mang(phieuCua(duoc(await m.hop(NGUOI.chu, { phieu: [phieu] })), phieu)?.jobs).map((v) => v.id);
    expect(await hoi()).toEqual([]);
    duoc(await m.quyet(NGUOI.chu, { voucher_ids: [phieu], state: 'WAITING' }));
    expect(await hoi()).toEqual([viec]);
  }));

  it('số đã dùng của dòng nhập không lớn hơn số còn trong phiếu xuất', () => m.ca(async () => {
    const phieu = await m.phieu();
    const viec = await m.viec();
    duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [dongNhap({ quantity: 3, use: choViec(viec, 3) })])));
    const doc = async () => mang((phieuCua(duoc(await m.hop(NGUOI.chu, { phieu: [phieu] })), phieu)!.receipt as Dong).lines)[0];
    expect(await doc()).toMatchObject({ used_quantity: 3, used_job_id: viec });
    await m.dong('UPDATE public.material_usage_items SET quantity = 1');
    expect(await doc()).toMatchObject({ used_quantity: 1 });
    await m.dong('DELETE FROM public.material_usages WHERE job_id = $1', [viec]);
    expect(await doc()).toMatchObject({ used_quantity: 0, used_job_id: null, used_at_place: false });
  }));

  it('món đã bị bỏ khỏi việc thì dòng nhập trở về cất kho, không biến thành dùng tại phòng', () => m.ca(async () => {
    const [phieu, viec] = [await m.phieu(), await m.viec()];
    duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [dongNhap({ quantity: 3, use: choViec(viec, 3) })])));
    await m.dong('UPDATE public.material_usage_items SET material_id = $1', [MON.sen]);
    const doc = async (id: string) => mang((phieuCua(duoc(await m.hop(NGUOI.chu, { phieu: [id] })), id)!.receipt as Dong).lines)[0];
    expect(await doc(phieu)).toMatchObject({ used_quantity: 0, used_job_id: null, used_job_title: null, used_at_place: false });
    const taiPhong = await m.phieu();
    duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(taiPhong, [dongNhap({ quantity: 2, use: taiCho(2) })])));
    expect(await doc(taiPhong)).toMatchObject({ used_quantity: 2, used_at_place: true });
    await m.dong('DELETE FROM public.material_usage_items i USING public.material_usages u WHERE u.id = i.usage_id AND u.job_id IS NULL');
    expect(await doc(taiPhong)).toMatchObject({ used_quantity: 0, used_job_id: null, used_at_place: false });
  }));

  it('phần ghi tay của việc ứng viên: không kể phần của phiếu nhập khác và phần chính phiếu này đã cộng', () => m.ca(async () => {
    const [ghiTay, tuPhieuNhap, lanLon, cuaChinhPhieu] = [await m.viec(), await m.viec(), await m.viec(), await m.viec()];
    const nhapCho = async (phieu: string, viec: string, so: number) => mang(duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [dongNhap({ quantity: so, use: choViec(viec, so) })]))).used)[0].added;
    await m.xuat(ghiTay, [[MON.xa, 1], [MON.xa, 2]]);
    expect(await nhapCho(await m.phieu(), tuPhieuNhap, 2)).toBe(2);
    await m.xuat(lanLon, [[MON.xa, 1]]);
    expect(await nhapCho(await m.phieu(), lanLon, 3), 'một cái ghi tay đã nằm trong ba cái của phiếu đó').toBe(2);
    const [moi, rieng] = [await m.phieu(), await m.phieu()];
    await m.xuat(cuaChinhPhieu, [[MON.xa, 1]]);
    expect(await nhapCho(rieng, cuaChinhPhieu, 3)).toBe(2);
    const daGhi = async (phieu: string, viec: string) => mang(mang(phieuCua(duoc(await m.hop(NGUOI.chu, { phieu: [phieu] })), phieu)!.jobs).find((v) => v.id === viec)?.used).map((u) => [u.quantity, u.manual_quantity]);
    expect(await daGhi(moi, ghiTay)).toEqual([[3, 3]]);
    expect(await daGhi(moi, tuPhieuNhap)).toEqual([[2, 0]]);
    expect(await daGhi(moi, lanLon)).toEqual([[3, 0]]);
    expect(await daGhi(moi, cuaChinhPhieu)).toEqual([[3, 0]]);
    expect(await daGhi(rieng, cuaChinhPhieu), 'mở lại phiếu của chính nó: hai cái nó đã cộng không phải ghi tay').toEqual([[3, 1]]);
    // Con số này phải đúng với cách máy chủ trừ khi nhập thật.
    expect(await nhapCho(moi, lanLon, 1)).toBe(1);
  }));

  it('việc có nhiều dòng cùng món: phần của phiếu nhập khác chỉ trừ một lần', () => m.ca(async () => {
    const viec = await m.viec();
    await m.xuat(viec, [[MON.xa, 1], [MON.xa, 2]]);
    const r = duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(await m.phieu(), [dongNhap({ use: choViec(viec, 1) })])));
    expect(mang(r.used)[0]).toMatchObject({ quantity: 1, added: 0 });
    const moi = await m.phieu();
    const daGhi = (v?: Dong) => mang(v?.used).map((u) => [u.quantity, u.manual_quantity]);
    expect(daGhi(mang(phieuCua(duoc(await m.hop(NGUOI.chu, { phieu: [moi] })), moi)!.jobs)[0])).toEqual([[3, 2]]);
    expect(daGhi(viecCua(duoc(await m.hop(NGUOI.chu, { viec: [viec] })), viec))).toEqual([[3, 2]]);
  }));

  it('không có quyền kho, ở công ty khác, chưa đăng nhập: không thấy gì', () => m.ca(async () => {
    const phieu = await m.phieu();
    expect((await m.hop(NGUOI.khongKho)).loi?.code).toBe('42501');
    expect((await m.hop(null)).loi?.code).toBe('42501');
    const ngoai = await m.hop(NGUOI.ngoai, { phieu: [phieu] });
    expect(ngoai.loi ? [] : mang(ngoai.kq?.vouchers)).toEqual([]);
    expect(mang(duoc(await m.hop(NGUOI.sieu)).vouchers).map((v) => v.id)).toEqual([phieu]);
  }));
});

describe('Danh sách «Cần ghi»: công việc', () => {
  it('việc đã xong, loại đang theo dõi, chưa có vật tư, chưa trả lời; đủ khoá', () => m.ca(async () => {
    const dung = await m.viec({ completion_time: '2027-01-06T04:00:00Z' });
    const rong = await m.viec({ job_type_id: LOAI_VIEC.thayDen, completion_time: '2027-01-08T04:00:00Z' });
    await m.xuat(rong, []);
    await m.viec({ status: 'IN_PROGRESS', completion_time: null });
    await m.viec({ status: 'CANCELLED' });
    await m.viec({ job_type_id: LOAI_VIEC.tamTru });
    await m.viec({ job_type_id: null });
    await m.xuat(await m.viec(), [[MON.xa, 1]]);
    duoc(await m.quyet(NGUOI.chu, { job_ids: [await m.viec()], state: 'SKIP' }));
    const hop = duoc(await m.hop(NGUOI.chu));
    expect(mang(hop.jobs).map((v) => v.id)).toEqual([rong, dung]);
    expect((hop.counts as Dong).jobs).toBe(2);
    const v = viecCua(hop, dung)!;
    expect(khoa(v)).toEqual(['assignee_name', 'building_id', 'building_name', 'code', 'completed_at', 'eligible', 'id', 'place_used', 'review', 'room_id', 'room_name', 'status', 'title', 'type_id', 'type_name', 'used', 'voucher_ids']);
    expect(v).toMatchObject({ status: 'COMPLETED', type_id: LOAI_VIEC.suaNuoc, type_name: 'Sửa nước', eligible: true, building_name: 'Toà 12AB', room_name: 'G03', assignee_name: 'Thợ Một', review: null, used: [], voucher_ids: [], place_used: [] });
  }));

  it('mốc ngày bắt đầu tính theo giờ Việt Nam', () => m.ca(async () => {
    const vua = await m.viec({ completion_time: '2026-12-30T17:30:00Z' });
    await m.viec({ completion_time: '2026-12-30T16:30:00Z' });
    expect(mang(duoc(await m.hop(NGUOI.chu)).jobs).map((v) => v.id)).toEqual([vua]);
  }));

  it('cắt đúng p_limit, mới xong trước', () => m.ca(async () => {
    const ds: string[] = [];
    for (let i = 1; i <= 5; i += 1) ds.push(await m.viec({ completion_time: `2027-01-0${i}T04:00:00Z` }));
    const hop = duoc(await m.hop(NGUOI.chu, { tran: 2 }));
    expect(mang(hop.jobs).map((v) => v.id)).toEqual([ds[4], ds[3]]);
    expect((hop.counts as Dong).jobs).toBe(5);
  }));

  it('cùng ngày thì việc xong sau đứng trước', () => m.ca(async () => {
    const gio = ['2027-01-06T08:00:00Z', '2027-01-06T11:00:00Z', '2027-01-06T02:00:00Z', '2027-01-06T09:30:00Z'];
    const viec: Record<string, string> = {};
    for (const g of gio) viec[g] = await m.viec({ completion_time: g });
    expect(mang(duoc(await m.hop(NGUOI.chu)).jobs).map((v) => v.id)).toEqual([...gio].sort().reverse().map((g) => viec[g]));
  }));

  it('phiếu chi của phòng: đúng phòng, đúng khoảng ngày, chưa nhập, chưa bỏ qua, không xét ngày bắt đầu', () => m.ca(async () => {
    const viec = await m.viec({ completion_time: '2027-01-20T04:00:00Z' });
    const dau = await m.phieu({ voucher_date: '2026-12-21' });
    const cuoi = await m.phieu({ voucher_date: '2027-01-30' });
    const cho = await m.phieu({ voucher_date: '2027-01-18' });
    duoc(await m.quyet(NGUOI.chu, { voucher_ids: [cho], state: 'WAITING' }));
    await m.phieu({ voucher_date: '2026-12-20' });
    await m.phieu({ voucher_date: '2027-01-31' });
    await m.phieu({ room_id: PHONG.g04 });
    await m.phieu({ room_id: null });
    await m.phieu({ approval_status: 'CANCELLED' });
    await m.phieu({ loai: [LOAI_CHI.khac] });
    duoc(await m.quyet(NGUOI.chu, { voucher_ids: [await m.phieu()], state: 'SKIP' }));
    const daNhap = await m.phieu();
    duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(daNhap, [dongNhap()])));
    const hop = duoc(await m.hop(NGUOI.chu, { viec: [viec] }));
    expect(sap(viecCua(hop, viec)!.voucher_ids as string[])).toEqual(sap([dau, cuoi, cho]));
    expect(sap(mang(hop.vouchers).map((v) => String(v.id)))).toEqual(sap([dau, cuoi, cho]));
    expect(mang(hop.jobs)).toHaveLength(1);
    expect(hop.counts).toEqual({ voucher_new: 0, voucher_waiting: 0, voucher_issue: 0, jobs: 0 });
  }));

  it('việc không ghi phòng chỉ nhận phiếu cùng toà cũng không ghi phòng', () => m.ca(async () => {
    const viec = await m.viec({ room_id: null });
    const chung = await m.phieu({ room_id: null });
    await m.phieu();
    await m.phieu({ building_id: TOA.xy, room_id: null });
    expect(viecCua(duoc(await m.hop(NGUOI.chu, { viec: [viec] })), viec)?.voucher_ids).toEqual([chung]);
  }));

  it('hỏi đích danh việc không theo dõi hoặc đang làm: vẫn trả, eligible tính thật', () => m.ca(async () => {
    const tamTru = await m.viec({ job_type_id: LOAI_VIEC.tamTru });
    const dangLam = await m.viec({ status: 'IN_PROGRESS', completion_time: null });
    await m.xuat(dangLam, [[MON.xa, 1], [MON.xa, 1], [MON.sen, 2]]);
    const hop = duoc(await m.hop(NGUOI.chu, { viec: [tamTru, dangLam] }));
    expect(viecCua(hop, tamTru)?.eligible).toBe(false);
    expect(viecCua(hop, dangLam)).toMatchObject({ eligible: true, completed_at: null });
    expect(mang(viecCua(hop, dangLam)?.used).map((u) => [u.material_id, u.quantity]).sort()).toEqual([[MON.xa, 2], [MON.sen, 2]].sort());
  }));

  it('món đã dùng tại phòng mà không kèm việc được báo lại, kèm mã phiếu chi', () => m.ca(async () => {
    const viec = await m.viec({ completion_time: '2027-01-10T04:00:00Z' });
    const phieu = await m.phieu({ code: 'PC-THU-9', voucher_date: '2027-01-05' });
    duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [dongNhap({ use: taiCho(1) })])));
    await m.xuat(null, [[MON.sen, 2]], { usage_date: '2027-01-12', building_id: TOA.ab, room_id: PHONG.g03 });
    await m.xuat(null, [[MON.oCam, 1]], { usage_date: '2027-02-12', building_id: TOA.ab, room_id: PHONG.g03 });
    await m.xuat(null, [[MON.oCam, 1]], { usage_date: '2027-01-10', building_id: TOA.ab, room_id: PHONG.g04 });
    const ds = mang(viecCua(duoc(await m.hop(NGUOI.chu, { viec: [viec] })), viec)?.place_used);
    expect(ds.map((u) => [u.material_id, u.quantity, u.voucher_code]).sort()).toEqual([[MON.xa, 1, 'PC-THU-9'], [MON.sen, 2, null]].sort());
    for (const u of ds) expect(khoa(u)).toEqual(['material_id', 'material_name', 'quantity', 'unit', 'usage_date', 'voucher_code']);
  }));

  it('quản lý không xem được danh mục loại việc vẫn được hỏi, tên loại để trống', () => m.ca(async () => {
    const viec = await m.viec();
    const hop = duoc(await m.hop(NGUOI.quanLy));
    expect(viecCua(hop, viec)).toMatchObject({ eligible: true, type_id: LOAI_VIEC.suaNuoc, type_name: null });
    expect((hop.counts as Dong).jobs).toBe(1);
  }));
});

describe('Đọc nhanh khi dữ liệu nhiều', () => {
  /** 1.500 phiếu chi cũ, 500 việc cũ (300 việc đã ghi vật tư); mới: 40 phiếu chi, 30 việc. */
  async function nhieuDuLieu() {
    const id = (dau: string) => `('00000000-0000-4000-${dau}-' || lpad(g::text, 12, '0'))::uuid`;
    await m.dong(`INSERT INTO public.income_expenses (id, user_id, code, type, name, building_id, room_id, voucher_date, total_amount, organization_id)
      SELECT ${id('9000')}, $1, 'CU' || g, 'EXPENSE', 'mua đồ cũ ' || g, $2, $3, DATE '2026-02-01' + g % 300, 1000, $4 FROM generate_series(1, 1500) g`, [NGUOI.chu, TOA.ab, PHONG.g04, CTY]);
    await m.dong(`INSERT INTO public.income_expense_items (income_expense_id, income_expense_type_id, unit_price, amount, organization_id)
      SELECT ${id('9000')}, $1, 1000, 1000, $2 FROM generate_series(1, 1500) g`, [LOAI_CHI.dienNuoc, CTY]);
    await m.dong(`INSERT INTO public.jobs (id, user_id, code, title, building_id, room_id, job_type_id, status, completion_time, created_at, organization_id)
      SELECT ${id('9100')}, $1, 'VC' || g, 'sửa đồ cũ ' || g, $2, $3, $4, 'COMPLETED', TIMESTAMPTZ '2026-02-01T03:00:00Z' + (g % 300) * interval '1 day', now(), $5 FROM generate_series(1, 500) g`, [NGUOI.chu, TOA.ab, PHONG.g04, LOAI_VIEC.suaNuoc, CTY]);
    await m.dong(`INSERT INTO public.material_usages (id, user_id, code, job_id, usage_date, organization_id)
      SELECT ${id('9200')}, $1, 'XC' || g, ${id('9100')}, DATE '2026-02-01', $2 FROM generate_series(1, 300) g`, [NGUOI.chu, CTY]);
    await m.dong(`INSERT INTO public.material_usage_items (usage_id, material_id, quantity, organization_id)
      SELECT ${id('9200')}, $1, 1, $2 FROM generate_series(1, 300) g`, [MON.xa, CTY]);
    for (let i = 0; i < 40; i += 1) await m.phieu();
    for (let i = 0; i < 30; i += 1) await m.viec();
    await m.db.exec("ANALYZE; SET LOCAL track_functions = 'all'");
  }
  /** Số dòng của một bảng và số lần hỏi quyền mà một lời gọi đã dùng (thống kê trong giao dịch của Postgres). */
  async function do_(viec: () => Promise<unknown>) {
    const soi = async () => {
      const bang = await m.dong<{ ten: string; so: string }>('SELECT relname AS ten, coalesce(seq_tup_read, 0) + coalesce(idx_tup_fetch, 0) AS so FROM pg_stat_xact_user_tables');
      const quyen = await m.mot<{ so: string }>("SELECT coalesce(sum(calls), 0) AS so FROM pg_stat_xact_user_functions WHERE funcname = 'has_any_scope_v3'");
      return { ...Object.fromEntries(bang.map((b) => [b.ten, Number(b.so)])), quyen: Number(quyen.so) } as Record<string, number>;
    };
    const truoc = await soi();
    await viec();
    const sau = await soi();
    return (ten: string) => (sau[ten] ?? 0) - (truoc[ten] ?? 0);
  }

  it('đếm cho nhắc việc: không quét phiếu chi cũ, số lần hỏi quyền không theo số dòng', () => m.ca(async () => {
    await nhieuDuLieu();
    const hop = await do_(async () => expect(duoc(await m.hop(NGUOI.chu, { tran: 0 })).counts).toMatchObject({ voucher_new: 40, jobs: 30 }));
    expect(hop('income_expenses'), 'số dòng phiếu chi phải đọc').toBeLessThanOrEqual(400);
    expect(hop('jobs'), 'số dòng việc phải đọc').toBeLessThanOrEqual(1_700);
    expect(hop('quyen'), 'số lần hỏi quyền').toBeLessThanOrEqual(40);
  }), 60_000);

  it('danh sách: đọc theo tập, không lặp lại cho từng phiếu', () => m.ca(async () => {
    await nhieuDuLieu();
    const hop = await do_(async () => expect(mang(duoc(await m.hop(NGUOI.chu)).vouchers)).toHaveLength(40));
    expect(hop('income_expenses'), 'số dòng phiếu chi phải đọc').toBeLessThanOrEqual(3_000);
    expect(hop('jobs'), 'số dòng việc phải đọc').toBeLessThanOrEqual(6_000);
    expect(hop('material_usage_items'), 'số dòng phiếu xuất phải đọc').toBeLessThanOrEqual(3_000);
    expect(hop('quyen'), 'số lần hỏi quyền').toBeLessThanOrEqual(150);
  }), 60_000);
});

describe('Nhập kho từ phiếu chi', () => {
  it('một chạm: nhập, trừ cho việc, tính giá, học tên, không đụng bảng tiền và công việc', () => m.ca(async () => {
    const phieu = await m.phieu();
    const viec = await m.viec({ completion_time: '2027-01-06T18:00:00Z' });
    duoc(await m.luuAi(NGUOI.chu, phieu, 'khoa-1', { version: 1, lines: [] }));
    duoc(await m.quyet(NGUOI.chu, { job_ids: [viec], state: 'SKIP' }));
    duoc(await m.quyet(NGUOI.chu, { voucher_ids: [phieu], state: 'WAITING', expected_on: '2027-01-08', draft: { lines: [] } }));
    const dauTien = await m.dauTienVaViec();
    const p = await m.loiGoiNhap(phieu, [dongNhap({ quantity: 2, line_total: 70_000, source_text: 'Bộ  Nhấn XẢ lavabo', use: choViec(viec, 1) })], { vendor_name: 'Cửa hàng Thử', notes: 'ghi chú', outside_amount: 10_000 });
    const r = duoc(await m.nhap(NGUOI.chu, p));
    expect(khoa(r)).toEqual(['created_materials', 'line_count', 'purchase_code', 'purchase_id', 'replaced', 'replayed', 'used', 'voucher_id']);
    expect(r).toMatchObject({ voucher_id: phieu, replayed: false, replaced: false, line_count: 1, created_materials: [] });
    expect(String(r.purchase_code)).toMatch(/^MP-\d{8}-\d{4}$/);
    const nhap = await m.mot('SELECT p.*, p.purchase_date::text AS ngay FROM public.material_purchases p WHERE id = $1', [r.purchase_id]);
    expect(nhap).toMatchObject({ income_expense_id: phieu, vendor_name: 'Cửa hàng Thử', notes: 'ghi chú', request_id: p.request_id, organization_id: CTY, user_id: NGUOI.chu, ngay: '2027-01-05', code: r.purchase_code });
    expect([Number(nhap.outside_amount), Number(nhap.voucher_total), Number(nhap.total)]).toEqual([10_000, 80_000, 70_000]);
    const xuat = await m.mot('SELECT u.id, u.usage_date::text AS ngay, i.quantity, i.unit_cost_at_usage AS gia, i.material_id FROM public.material_usages u JOIN public.material_usage_items i ON i.usage_id = u.id WHERE u.job_id = $1', [viec]);
    expect([xuat.ngay, Number(xuat.quantity), Number(xuat.gia), xuat.material_id]).toEqual(['2027-01-07', 1, 35_000, MON.xa]);
    expect(r.used).toEqual([{ usage_id: xuat.id, job_id: viec, material_id: MON.xa, quantity: 1, added: 1 }]);
    expect(await m.ton(MON.xa)).toBe(1);
    expect(await m.mot('SELECT alias_norm, material_id, hits, organization_id FROM public.material_aliases')).toEqual({ alias_norm: 'bo nhan xa lavabo', material_id: MON.xa, hits: 1, organization_id: CTY });
    const so = await m.dong<Dong>('SELECT income_expense_id, job_id, state, draft, expected_on, ai_key FROM public.material_flow_reviews ORDER BY job_id NULLS FIRST');
    expect(so).toEqual([{ income_expense_id: phieu, job_id: null, state: null, draft: null, expected_on: null, ai_key: 'khoa-1' }, { income_expense_id: null, job_id: viec, state: null, draft: null, expected_on: null, ai_key: null }]);
    expect(await m.dauTienVaViec(), 'bảng tiền và công việc phải y nguyên').toBe(dauTien);
  }));

  it('việc chưa xong thì ngày xuất là ngày mua', () => m.ca(async () => {
    const viec = await m.viec({ status: 'IN_PROGRESS', completion_time: null, deadline: '2027-01-20T05:00:00Z' });
    duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(await m.phieu(), [dongNhap({ use: choViec(viec, 1) })], { purchase_date: '2027-01-04' })));
    expect(await m.mot('SELECT usage_date::text AS d FROM public.material_usages WHERE job_id = $1', [viec])).toEqual({ d: '2027-01-04' });
  }));

  it('bấm lại cùng lượt: trả đúng kết quả cũ, không ghi thêm, kể cả khi phiếu vừa đổi tiền', () => m.ca(async () => {
    const phieu = await m.phieu({ total_amount: 160_000 });
    const viec = await m.viec();
    const p = await m.loiGoiNhap(phieu, [dongNhap({ quantity: 2, use: choViec(viec, 2) }), dongNhap({ material_id: MON.sen, use: taiCho(1) })]);
    const r1 = duoc(await m.nhap(NGUOI.chu, p));
    await m.dong('UPDATE public.income_expenses SET total_amount = 170000 WHERE id = $1', [phieu]);
    const dau = await m.dauKho();
    const r2 = duoc(await m.nhap(NGUOI.chu, p));
    expect(r2).toMatchObject({ replayed: true, purchase_id: r1.purchase_id, purchase_code: r1.purchase_code, line_count: 2 });
    const theoMon = (v: unknown) => [...mang(v)].sort((a, b) => String(a.material_id).localeCompare(String(b.material_id)));
    expect(theoMon(r2.used)).toEqual(theoMon(r1.used));
    expect(await m.dauKho()).toBe(dau);
  }));

  it('phiếu đã nhập: lượt khác bị từ chối kèm mã phiếu; mã phiếu nhập cũ hoặc đã mất thì bảo tải lại', () => m.ca(async () => {
    const phieu = await m.phieu();
    const r = duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [dongNhap()])));
    const lai = await m.loiGoiNhap(phieu, [dongNhap()]);
    await biTuChoi(() => m.nhap(NGUOI.chu, lai), '23505', new RegExp(String(r.purchase_code)));
    await biTuChoi(() => m.nhap(NGUOI.chu, { ...lai, expected_purchase_id: ma(999_999) }));
    const chuaNhap = await m.loiGoiNhap(await m.phieu(), [dongNhap()], { expected_purchase_id: String(r.purchase_id) });
    await biTuChoi(() => m.nhap(NGUOI.chu, chuaNhap), undefined, /tải lại/i);
  }));

  it('tiền phải khớp: đổi tiền phiếu, thiếu hoặc dư đều bị từ chối và nói lệch bao nhiêu', () => m.ca(async () => {
    const phieu = await m.phieu();
    await biTuChoi(async () => m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [dongNhap()], { expected_total: 79_000 })), undefined, /vừa đổi/i);
    await biTuChoi(async () => m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [dongNhap({ line_total: 75_000 })])), undefined, /5[.,\s]?000/);
    await biTuChoi(async () => m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [dongNhap()], { outside_amount: 1 })));
    await biTuChoi(async () => m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [dongNhap({ line_total: 85_000 })], { outside_amount: -5_000 })), '22023');
    duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [dongNhap({ line_total: 60_000 }), dongNhap({ material_id: MON.sen, line_total: 0 })], { outside_amount: 20_000 })));
  }));

  it('giá lẻ: ba cái 100.000 đ vẫn hiện đúng 100.000 đ', () => m.ca(async () => {
    const phieu = await m.phieu({ total_amount: 100_000 });
    duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [dongNhap({ quantity: 3, line_total: 100_000 })])));
    expect(mang((phieuCua(duoc(await m.hop(NGUOI.chu, { phieu: [phieu] })), phieu)!.receipt as Dong).lines)[0]).toMatchObject({ quantity: 3, line_total: 100_000 });
  }));

  it('mua số lượng lớn giá không chia hết: mở phiếu nhập ra vẫn đúng từng đồng như trên phiếu chi', () => m.ca(async () => {
    const phieu = await m.phieu({ total_amount: 57_000 });
    duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [
      dongNhap({ quantity: 300, line_total: 50_000 }), dongNhap({ material_id: MON.sen, quantity: 0.03, line_total: 7_000 }),
    ])));
    const dong = mang((phieuCua(duoc(await m.hop(NGUOI.chu, { phieu: [phieu] })), phieu)!.receipt as Dong).lines);
    expect(dong.map((d) => Number(d.line_total))).toEqual([50_000, 7_000]);
  }));

  it('từ chối phiếu thu, phiếu huỷ, phiếu xoá, phiếu không được thấy', () => m.ca(async () => {
    const goi = (ai: string, phieu: string) => async () => m.nhap(ai, await m.loiGoiNhap(phieu, [dongNhap()]));
    await biTuChoi(goi(NGUOI.chu, await m.phieu({ type: 'INCOME' })));
    await biTuChoi(goi(NGUOI.chu, await m.phieu({ approval_status: 'CANCELLED' })), undefined, /huỷ|hủy/i);
    await biTuChoi(goi(NGUOI.chu, await m.phieu({ deleted: true })));
    await biTuChoi(goi(NGUOI.quanLy, await m.phieu({ building_id: TOA.xy, room_id: null })), 'P0002');
    await biTuChoi(goi(NGUOI.ngoai, await m.phieu()), 'P0002');
  }));

  it('quyền: chỉ xem, không quyền kho, khách đều bị chặn; siêu quản trị làm được', () => m.ca(async () => {
    const phieu = await m.phieu();
    const p = await m.loiGoiNhap(phieu, [dongNhap()]);
    await biTuChoi(() => m.nhap(NGUOI.chiXem, p), '42501');
    await biTuChoi(() => m.nhap(NGUOI.khongKho, p), '42501');
    expect((await m.nhap(null, p)).loi?.code).toBe('42501');
    duoc(await m.nhap(NGUOI.sieu, p));
  }));

  it.each<[string, Dong | Dong[], Dong?]>([
    ['không có dòng nào', []],
    ['61 dòng', Array.from({ length: 61 }, () => dongNhap({ line_total: 0 }))],
    ['số lượng 0', dongNhap({ quantity: 0 })],
    ['số lượng âm', dongNhap({ quantity: -1 })],
    ['số lượng ba số lẻ', dongNhap({ quantity: 1.234 })],
    ['số lượng quá lớn', dongNhap({ quantity: 1_000_000 })],
    ['số lượng là chữ', dongNhap({ quantity: '1' })],
    ['thiếu số lượng', dongNhap({ quantity: null })],
    ['tiền âm', [dongNhap({ line_total: -1 }), dongNhap({ line_total: 80_001 })]],
    ['thiếu tiền', dongNhap({ line_total: null })],
    ['không có món', dongNhap({ material_id: null })],
    ['mã món sai khuôn', dongNhap({ material_id: 'khong-phai-ma' })],
    ['món đã xoá', dongNhap({ material_id: MON.daXoa })],
    ['món của công ty khác', dongNhap({ material_id: MON.cuaCtyKhac })],
    ['món mới tên một chữ', dongNhap({ material_id: null, new_material: { name: 'a', unit: 'cái', category_id: null } })],
    ['món mới nhóm của công ty khác', dongNhap({ material_id: null, new_material: { name: 'Van khoá', unit: 'cái', category_id: NHOM.cuaCtyKhac } })],
    ['dùng ngay thiếu nơi', dongNhap({ use: {} })],
    ['dùng ngay sai nơi', dongNhap({ use: { target: 'KHAC', quantity: 1 } })],
    ['dùng cho việc mà thiếu mã việc', dongNhap({ use: { target: 'JOB', quantity: 1 } })],
    ['dùng ngay thiếu số', dongNhap({ use: { target: 'PLACE' } })],
    ['dùng ngay số 0', dongNhap({ use: { target: 'PLACE', quantity: 0 } })],
    ['dùng nhiều hơn mua', dongNhap({ quantity: 1, use: taiCho(2) })],
    ['thiếu ngày', dongNhap(), { purchase_date: null }],
    ['ngày quá xưa', dongNhap(), { purchase_date: '2019-12-31' }],
    ['ngày quá xa', dongNhap(), { purchase_date: '2099-01-01' }],
    ['ngày sai khuôn', dongNhap(), { purchase_date: '05/01/2027' }],
    ['thiếu mã lượt bấm', dongNhap(), { request_id: null }],
    ['mã lượt bấm sai khuôn', dongNhap(), { request_id: 'abc' }],
    ['dòng không phải danh sách', dongNhap(), { lines: { a: 1 } }],
  ])('dữ liệu sai bị từ chối bằng câu tiếng Việt, kho không đổi: %s', (_ten, dong, them = {}) => m.ca(async () => {
    const phieu = await m.phieu();
    await biTuChoi(async () => m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, Array.isArray(dong) ? dong : [dong], them)), /^(22023|P0002)$/);
  }));

  it('mỗi lỗi một câu riêng, đọc là biết sai ở đâu', () => m.ca(async () => {
    const [phieu, khoChung, daHuy] = [await m.phieu(), await m.phieu({ building_id: TOA.kho, room_id: null }), await m.phieu({ approval_status: 'CANCELLED' })];
    const viecHuy = await m.viec({ status: 'CANCELLED' });
    const cau = async (cuaPhieu: string, dong: Dong[], them: Dong = {}) => biTuChoi(async () => m.nhap(NGUOI.chu, await m.loiGoiNhap(cuaPhieu, dong, them)));
    const ds = [
      await cau(phieu, []), await cau(phieu, [dongNhap({ quantity: 0 })]), await cau(phieu, [dongNhap({ material_id: null })]),
      await cau(phieu, [dongNhap({ quantity: 1, use: taiCho(2) })]), await cau(phieu, [dongNhap({ use: choViec(viecHuy, 1) })]),
      await cau(khoChung, [dongNhap({ use: taiCho(1) })]), await cau(phieu, [dongNhap({ line_total: 70_000 })]), await cau(daHuy, [dongNhap()]),
      await cau(phieu, [dongNhap()], { purchase_date: null }), await cau(phieu, [dongNhap()], { expected_total: 1 }),
    ];
    expect(new Set(ds).size, ds.join('\n')).toBe(ds.length);
  }));

  it('các dòng trả về đúng thứ tự đã nhập', () => m.ca(async () => {
    const viec = await m.viec();
    const phieu = await m.phieu({ total_amount: 60_000 });
    const mon = [MON.oCam, MON.xa, MON.sen, MON.xa, MON.oCam, MON.sen];
    const goi = await m.loiGoiNhap(phieu, mon.map((material_id, i) => dongNhap({ material_id, line_total: 10_000, source_text: `dòng số ${i + 1}`, use: i % 2 ? choViec(viec, 1) : null })));
    duoc(await m.nhap(NGUOI.chu, goi));
    const nhap = phieuCua(duoc(await m.hop(NGUOI.chu, { phieu: [phieu] })), phieu)!.receipt as Dong;
    expect(mang(nhap.lines).map((d) => [d.source_text, d.material_id])).toEqual(mon.map((id, i) => [`dòng số ${i + 1}`, id]));
  }));

  it('hai dòng cùng tên trên chứng từ vẫn nhập được và chỉ học một lần', () => m.ca(async () => {
    const phieu = await m.phieu({ total_amount: 160_000 });
    duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [dongNhap({ source_text: 'vòi lạ' }), dongNhap({ source_text: 'Vòi  LẠ' })])));
    expect(await m.dong('SELECT alias_norm, hits FROM public.material_aliases')).toEqual([{ alias_norm: 'voi la', hits: 1 }]);
  }));

  it('đúng 60 dòng thì nhận', () => m.ca(async () => {
    const phieu = await m.phieu({ total_amount: 60_000 });
    expect(duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, Array.from({ length: 60 }, () => dongNhap({ line_total: 1_000 }))))).line_count).toBe(60);
    expect(await m.ton(MON.xa)).toBe(60);
  }));

  it('món mới: tạo một lần cho hai dòng cùng tên, trùng món có sẵn thì dùng món đó', () => m.ca(async () => {
    const moi = (name: string) => dongNhap({ material_id: null, new_material: { name, unit: 'cái', category_id: NHOM.nuoc }, line_total: 40_000 });
    const phieu = await m.phieu({ total_amount: 160_000 });
    const r = duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [moi('  Van Khoá THỬ '), moi('van khoá thử'), moi('dây  sen'), moi('Món đã xoá')])));
    const tao = mang(r.created_materials);
    expect(tao).toHaveLength(2);
    expect(tao.map((x) => x.name)).toEqual(expect.arrayContaining(['Van Khoá THỬ', 'Món đã xoá']));
    const van = await m.mot("SELECT id, organization_id, category_id, unit, on_hand FROM public.materials WHERE name = 'Van Khoá THỬ'");
    expect({ ...van, on_hand: Number(van.on_hand) }).toMatchObject({ organization_id: CTY, category_id: NHOM.nuoc, unit: 'cái', on_hand: 2 });
    expect(await m.ton(MON.sen)).toBe(1);
    expect(await m.ton(MON.daXoa)).toBe(0);
  }));

  it('việc đã ghi tay món đó thì chỉ cộng phần thiếu', () => m.ca(async () => {
    const viec = await m.viec();
    await m.xuat(viec, [[MON.xa, 1, 0]]);
    const r1 = duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(await m.phieu(), [dongNhap({ quantity: 2, use: choViec(viec, 1) })])));
    expect(mang(r1.used)[0]).toMatchObject({ quantity: 1, added: 0 });
    expect(await m.daDung(viec)).toEqual({ [MON.xa]: 1 });
    expect(await m.ton(MON.xa)).toBe(1);
    expect(Number((await m.mot<{ g: string }>('SELECT unit_cost_at_usage AS g FROM public.material_usage_items')).g), 'giá đang 0 thì lấy giá vừa mua').toBe(40_000);
  }));

  it('ghi tay nằm ở nhiều dòng cùng món vẫn tính trên tổng', () => m.ca(async () => {
    const viec = await m.viec();
    await m.xuat(viec, [[MON.xa, 1, 5_000], [MON.xa, 1, 5_000]]);
    const r = duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(await m.phieu(), [dongNhap({ quantity: 3, use: choViec(viec, 3) })])));
    expect(mang(r.used)[0]).toMatchObject({ quantity: 3, added: 1 });
    expect(await m.daDung(viec)).toEqual({ [MON.xa]: 3 });
  }));

  it('hai phiếu chi cùng mua một món cho một việc thì cộng đủ cả hai', () => m.ca(async () => {
    const viec = await m.viec();
    for (let i = 0; i < 2; i += 1) duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(await m.phieu(), [dongNhap({ use: choViec(viec, 1) })])));
    expect(await m.daDung(viec)).toEqual({ [MON.xa]: 2 });
    expect(await m.ton(MON.xa)).toBe(0);
  }));

  it('một phiếu chi cho hai việc và một phòng: mỗi nơi một phiếu xuất, mã phiếu xuất không trùng', () => m.ca(async () => {
    const [a, b] = [await m.viec(), await m.viec({ room_id: PHONG.g04, completion_time: null, status: 'IN_PROGRESS' })];
    const phieu = await m.phieu({ total_amount: 60_000 });
    const dong = [choViec(a, 1), choViec(b, 2), taiCho(1), choViec(a, 1), null].map((use) => dongNhap({ quantity: 2, line_total: 12_000, use }));
    const r = duoc(await m.nhap(NGUOI.quanLy, await m.loiGoiNhap(phieu, dong)));
    expect([await m.daDung(a), await m.daDung(b), await m.ton(MON.xa)]).toEqual([{ [MON.xa]: 2 }, { [MON.xa]: 2 }, 5]);
    const xuat = await m.dong<Dong>('SELECT code, job_id, usage_date::text AS ngay FROM public.material_usages');
    expect(xuat).toHaveLength(3);
    expect(new Set(xuat.map((x) => x.code)).size).toBe(3);
    expect(xuat.map((x) => [x.job_id, x.ngay])).toEqual(expect.arrayContaining([[a, '2027-01-06'], [b, '2027-01-05'], [null, '2027-01-05']]));
    expect(mang(r.used).map((u) => [u.job_id, u.quantity, u.added])).toEqual([[a, 2, 2], [b, 2, 2], [null, 1, 1]]);
  }));

  it('hai dòng cùng món: tổng cần không vượt tổng mua, giá xuất bình quân theo số lượng', () => m.ca(async () => {
    const viec = await m.viec();
    const phieu = await m.phieu({ total_amount: 100_000 });
    const dong = [dongNhap({ quantity: 1, line_total: 40_000, use: choViec(viec, 1) }), dongNhap({ quantity: 3, line_total: 60_000, use: choViec(viec, 3) })];
    duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, dong)));
    expect(await m.daDung(viec)).toEqual({ [MON.xa]: 4 });
    const tien = await m.mot<{ t: string }>('SELECT sum(quantity * unit_cost_at_usage) AS t FROM public.material_usage_items');
    expect(Number(tien.t)).toBe(100_000);
  }));

  it('từ chối việc đã huỷ, việc không được thấy, việc của công ty khác', () => m.ca(async () => {
    const goi = (ai: string, viec: string) => async () => m.nhap(ai, await m.loiGoiNhap(await m.phieu(), [dongNhap({ use: choViec(viec, 1) })]));
    const phaiChan = async (ai: string, viec: string) => { const r = await goi(ai, viec)(); expect(r.loi, 'phải bị từ chối').toBeTruthy(); expect(await m.dong('SELECT 1 FROM public.material_purchases')).toEqual([]); };
    await phaiChan(NGUOI.chu, await m.viec({ status: 'CANCELLED' }));
    await phaiChan(NGUOI.quanLy, await m.viec({ building_id: TOA.xy, room_id: null, assignee_id: null }));
    await phaiChan(NGUOI.chu, await m.viec({ organization_id: CTY_KHAC, building_id: TOA.khac, room_id: null, job_type_id: LOAI_VIEC.cuaCtyKhac }));
    await phaiChan(NGUOI.chu, ma(999_998));
  }));

  it('dùng tại phòng: một phiếu xuất riêng, có toà phòng, ghi chú mang mã phiếu chi', () => m.ca(async () => {
    const phieu = await m.phieu({ code: 'PC-THU-7', total_amount: 160_000 });
    const r = duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [dongNhap({ use: taiCho(1) }), dongNhap({ material_id: MON.sen, use: taiCho(1) })])));
    const xuat = await m.dong('SELECT id, job_id, building_id, room_id, notes, usage_date::text AS ngay, organization_id FROM public.material_usages');
    expect(xuat).toHaveLength(1);
    expect(xuat[0]).toMatchObject({ job_id: null, building_id: TOA.ab, room_id: PHONG.g03, ngay: '2027-01-05', organization_id: CTY });
    expect(String(xuat[0].notes)).toContain('PC-THU-7');
    expect(mang(r.used).map((u) => [u.usage_id, u.job_id, u.added])).toEqual([[xuat[0].id, null, 1], [xuat[0].id, null, 1]]);
    expect(await m.ton(MON.xa)).toBe(0);
    const nhap = phieuCua(duoc(await m.hop(NGUOI.chu, { phieu: [phieu] })), phieu)!.receipt as Dong;
    expect(mang(nhap.lines).every((d) => d.used_at_place === true && d.used_job_id === null && d.used_quantity === 1)).toBe(true);
  }));

  it('phiếu mua cho kho chung không được ghi dùng tại chỗ', () => m.ca(async () => {
    const phieu = await m.phieu({ building_id: TOA.kho, room_id: null });
    await biTuChoi(async () => m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [dongNhap({ use: taiCho(1) })])));
    duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [dongNhap()])));
  }));

  it('học tên: dùng lại thì đếm thêm, đổi món thì theo món mới, tên trùng món hoặc quá dài thì bỏ qua', () => m.ca(async () => {
    const nhap = async (them: Dong) => duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(await m.phieu(), [dongNhap(them)])));
    const ten = () => m.dong('SELECT alias_norm, material_id, hits FROM public.material_aliases ORDER BY 1');
    await nhap({ source_text: 'Bộ xả lavabo' });
    await nhap({ source_text: 'bộ  xả LAVABO' });
    expect(await ten()).toEqual([{ alias_norm: 'bo xa lavabo', material_id: MON.xa, hits: 2 }]);
    await nhap({ source_text: 'bộ xả lavabo', material_id: MON.sen });
    expect(await ten()).toEqual([{ alias_norm: 'bo xa lavabo', material_id: MON.sen, hits: 1 }]);
    await nhap({ source_text: 'BỘ XẢ bồn rửa chén' });
    await nhap({ source_text: 'x' });
    await nhap({ source_text: 'vòi nước rất dài '.repeat(30) });
    expect(await ten()).toHaveLength(1);
  }));

  it('tên từng trỏ vào món đã xoá vẫn học lại được', () => m.ca(async () => {
    await m.dong("INSERT INTO public.material_aliases (organization_id, alias_norm, alias_text, material_id, hits) VALUES ($1, 'voi la', 'vòi lạ', $2, 5)", [CTY, MON.daXoa]);
    duoc(await m.nhap(NGUOI.quanLy, await m.loiGoiNhap(await m.phieu(), [dongNhap({ material_id: MON.sen, source_text: 'Vòi lạ' })])));
    expect(await m.mot('SELECT material_id, hits FROM public.material_aliases')).toEqual({ material_id: MON.sen, hits: 1 });
    duoc(await m.nhap(NGUOI.chiThem, await m.loiGoiNhap(await m.phieu(), [dongNhap({ material_id: MON.sen, source_text: 'vòi  LẠ' })])));
    expect(await m.mot('SELECT material_id, hits FROM public.material_aliases'), 'người chỉ có quyền thêm cũng học lại được tên cũ').toEqual({ material_id: MON.sen, hits: 2 });
  }));

  it('người chỉ có quyền thêm: vẫn nhập và trừ được, kể cả khi việc đã có dòng cùng món', () => m.ca(async () => {
    const viec = await m.viec();
    await m.xuat(viec, [[MON.xa, 1, 0]]);
    const r = duoc(await m.nhap(NGUOI.chiThem, await m.loiGoiNhap(await m.phieu(), [dongNhap({ quantity: 2, use: choViec(viec, 2) })])));
    expect(mang(r.used)[0]).toMatchObject({ quantity: 2, added: 1 });
    expect(await m.daDung(viec)).toEqual({ [MON.xa]: 2 });
    expect(await m.ton(MON.xa)).toBe(0);
  }));

  it('giữ khoá ghi kho của công ty và khoá của công việc trong lúc ghi', () => m.ca(async () => {
    const [phieu, viec] = [await m.phieu(), await m.viec()];
    duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [dongNhap({ use: choViec(viec, 1) })])));
    expect(await m.dangGiuKhoa(KHOA_GHI)).toBe(true);
    expect(await m.dangGiuKhoa(`save_job_material_usage_v1:${viec}`)).toBe(true);
  }));
});

describe('Sửa phiếu đã nhập', () => {
  async function daNhap(dong: Dong[], total = 80_000) {
    const phieu = await m.phieu({ total_amount: total });
    const r = duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, dong)));
    const sua = async (ai: string, moi: Dong[], them: Dong = {}) => m.nhap(ai, await m.loiGoiNhap(phieu, moi, { expected_purchase_id: r.purchase_id, ...them }));
    return { phieu, r, sua };
  }

  it('từ dùng cho việc sang cất kho: trả lại món, giữ mã phiếu nhập', () => m.ca(async () => {
    const viec = await m.viec();
    const { r, sua } = await daNhap([dongNhap({ quantity: 2, use: choViec(viec, 2) })]);
    const r2 = duoc(await sua(NGUOI.chu, [dongNhap({ quantity: 3 })], { vendor_name: 'Chỗ khác' }));
    expect(r2).toMatchObject({ replaced: true, replayed: false, purchase_id: r.purchase_id, purchase_code: r.purchase_code });
    expect(await m.daDung(viec)).toEqual({});
    expect(await m.dong('SELECT 1 FROM public.material_usages')).toEqual([]);
    expect(await m.ton(MON.xa)).toBe(3);
    expect(await m.dong('SELECT vendor_name FROM public.material_purchases')).toEqual([{ vendor_name: 'Chỗ khác' }]);
  }));

  it('chuyển từ việc này sang việc khác', () => m.ca(async () => {
    const [a, b] = [await m.viec(), await m.viec()];
    const { sua } = await daNhap([dongNhap({ use: choViec(a, 1) })]);
    duoc(await sua(NGUOI.chu, [dongNhap({ use: choViec(b, 1) })]));
    expect([await m.daDung(a), await m.daDung(b), await m.ton(MON.xa)]).toEqual([{}, { [MON.xa]: 1 }, 0]);
  }));

  it('sửa y nguyên thì mọi số giữ y nguyên', () => m.ca(async () => {
    const viec = await m.viec();
    await m.xuat(viec, [[MON.xa, 1, 7_000], [MON.sen, 1, 9_000]]);
    const dong = [dongNhap({ quantity: 4, use: choViec(viec, 3) })];
    const { sua } = await daNhap(dong);
    const truoc = [await m.daDung(viec), await m.ton(MON.xa), await m.ton(MON.sen)];
    expect(truoc).toEqual([{ [MON.xa]: 3, [MON.sen]: 1 }, 1, -1]);
    for (let i = 0; i < 2; i += 1) duoc(await sua(NGUOI.chu, dong));
    expect([await m.daDung(viec), await m.ton(MON.xa), await m.ton(MON.sen)]).toEqual(truoc);
  }));

  it('chỉ trả lại phần đã cộng, giữ món ghi tay và món khác trong phiếu xuất', () => m.ca(async () => {
    const viec = await m.viec();
    await m.xuat(viec, [[MON.xa, 1, 0], [MON.sen, 2, 0]]);
    const { sua } = await daNhap([dongNhap({ quantity: 3, use: choViec(viec, 3) })]);
    expect(await m.daDung(viec)).toEqual({ [MON.xa]: 3, [MON.sen]: 2 });
    duoc(await sua(NGUOI.chu, [dongNhap({ quantity: 3 })]));
    expect(await m.daDung(viec)).toEqual({ [MON.xa]: 1, [MON.sen]: 2 });
  }));

  it('người dùng đã tự bỏ món đó khỏi việc: sửa vẫn được, không trừ nhầm', () => m.ca(async () => {
    const viec = await m.viec();
    const { sua } = await daNhap([dongNhap({ use: choViec(viec, 1) })]);
    duoc(await m.nhu(NGUOI.chu, "SELECT public.save_job_material_usage_v1($1::uuid, '2027-01-06', NULL, $2::jsonb)", [viec, JSON.stringify([{ material_id: MON.sen, quantity: 1, unit_cost_at_usage: 0 }])]));
    duoc(await sua(NGUOI.chu, [dongNhap({ quantity: 2 })]));
    expect([await m.daDung(viec), await m.ton(MON.xa)]).toEqual([{ [MON.sen]: 1 }, 2]);
  }));

  it('đổi món: món cũ được trả, món mới được trừ', () => m.ca(async () => {
    const viec = await m.viec();
    const { sua } = await daNhap([dongNhap({ use: choViec(viec, 1) })]);
    duoc(await sua(NGUOI.chu, [dongNhap({ material_id: MON.sen, use: choViec(viec, 1) })]));
    expect([await m.daDung(viec), await m.ton(MON.xa), await m.ton(MON.sen)]).toEqual([{ [MON.sen]: 1 }, 0, 0]);
  }));

  it('dùng tại chỗ sửa lại thì không để hai phiếu xuất có món', () => m.ca(async () => {
    const { phieu, sua } = await daNhap([dongNhap({ use: taiCho(1) })]);
    duoc(await sua(NGUOI.chu, [dongNhap({ quantity: 2, use: taiCho(2) })]));
    expect(await m.dong('SELECT i.quantity::int AS so FROM public.material_usage_items i')).toEqual([{ so: 2 }]);
    expect(await m.dong('SELECT 1 FROM public.material_usages')).toHaveLength(1);
    expect(await m.ton(MON.xa)).toBe(0);
    expect(mang((phieuCua(duoc(await m.hop(NGUOI.chu, { phieu: [phieu] })), phieu)!.receipt as Dong).lines)[0]).toMatchObject({ used_at_place: true, used_quantity: 2 });
  }));

  it('người sửa được mà không xoá được vẫn sửa được phiếu nhập', () => m.ca(async () => {
    const viec = await m.viec();
    const { sua } = await daNhap([dongNhap({ use: choViec(viec, 1) })]);
    duoc(await sua(NGUOI.quanLy, [dongNhap({ quantity: 5 })]));
    expect([await m.daDung(viec), await m.ton(MON.xa)]).toEqual([{}, 5]);
    expect(viecCua(duoc(await m.hop(NGUOI.quanLy)), viec), 'việc hết món thì được hỏi lại').toBeTruthy();
  }));

  it('người chỉ thêm được thì không sửa được phiếu đã nhập', () => m.ca(async () => {
    const { sua } = await daNhap([dongNhap()]);
    await biTuChoi(() => sua(NGUOI.chiThem, [dongNhap({ quantity: 9 })]), '42501');
  }));

  it('lượt sửa hỏng thì mọi thứ như trước khi sửa', () => m.ca(async () => {
    const viec = await m.viec();
    const { sua } = await daNhap([dongNhap({ quantity: 2, use: choViec(viec, 2) })]);
    await biTuChoi(() => sua(NGUOI.chu, [dongNhap({ material_id: MON.cuaCtyKhac })]));
    await biTuChoi(() => sua(NGUOI.chu, [dongNhap({ use: choViec(viec, 5) })]));
  }));

  it('khoá cả việc đang nhận từ bản cũ', () => m.ca(async () => {
    const [phieu, viecCu] = [await m.phieu(), await m.viec()];
    const nhap = await phieuNhapCoSan(phieu, await m.xuat(viecCu, [[MON.xa, 1, 80_000]]), { dung: 1, them: 1 });
    duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [dongNhap()], { expected_purchase_id: nhap })));
    expect(await m.dangGiuKhoa(`save_job_material_usage_v1:${viecCu}`)).toBe(true);
    expect([await m.daDung(viecCu), await m.ton(MON.xa)]).toEqual([{}, 1]);
  }));

  it('phiếu đổi tiền: sửa lại xong thì hết cảnh báo', () => m.ca(async () => {
    const { phieu, sua } = await daNhap([dongNhap()]);
    await m.dong('UPDATE public.income_expenses SET total_amount = 90000 WHERE id = $1', [phieu]);
    expect(phieuCua(duoc(await m.hop(NGUOI.chu)), phieu)?.issue).toBe('AMOUNT_CHANGED');
    duoc(await sua(NGUOI.chu, [dongNhap({ line_total: 90_000 })]));
    expect(phieuCua(duoc(await m.hop(NGUOI.chu, { phieu: [phieu] })), phieu)).toMatchObject({ issue: null });
  }));
});

describe('Gỡ khỏi kho', () => {
  it('trả lại đúng như trước khi nhập, phiếu chi quay về danh sách', () => m.ca(async () => {
    const [phieu, viec] = [await m.phieu({ total_amount: 160_000 }), await m.viec()];
    await m.xuat(viec, [[MON.sen, 1, 0]]);
    const truoc = [await m.daDung(viec), await m.ton(MON.xa), await m.ton(MON.sen)];
    const r = duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [dongNhap({ quantity: 3, use: choViec(viec, 2) }), dongNhap({ material_id: MON.sen, use: taiCho(1) })])));
    const g = duoc(await m.go(NGUOI.chu, phieu, String(r.purchase_id)));
    expect(g).toEqual({ voucher_id: phieu, purchase_id: r.purchase_id, usage_removed: 3 });
    expect([await m.daDung(viec), await m.ton(MON.xa), await m.ton(MON.sen)]).toEqual(truoc);
    expect(await m.dong('SELECT 1 FROM public.material_purchases')).toEqual([]);
    expect(await m.dong('SELECT 1 FROM public.material_usages')).toHaveLength(1);
    expect(phieuCua(duoc(await m.hop(NGUOI.chu)), phieu)).toMatchObject({ receipt: null, issue: null });
  }));

  it.each([['huỷ', "approval_status = 'CANCELLED'"], ['xoá', 'deleted_at = now()']])('gỡ được khi phiếu chi đã bị %s', (_ten, sua) => m.ca(async () => {
    const phieu = await m.phieu();
    const r = duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [dongNhap()])));
    await m.dong(`UPDATE public.income_expenses SET ${sua} WHERE id = $1`, [phieu]);
    duoc(await m.go(NGUOI.chu, phieu, String(r.purchase_id)));
    expect(await m.ton(MON.xa)).toBe(0);
    expect(duoc(await m.hop(NGUOI.chu)).counts).toMatchObject({ voucher_issue: 0 });
  }));

  it('không trừ quá số còn: người dùng đã bớt hoặc đã bỏ món', () => m.ca(async () => {
    const [phieu, viec] = [await m.phieu(), await m.viec()];
    const r = duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [dongNhap({ quantity: 3, use: choViec(viec, 3) })])));
    await m.dong('UPDATE public.material_usage_items SET quantity = 1');
    expect(duoc(await m.go(NGUOI.chu, phieu, String(r.purchase_id))).usage_removed).toBe(1);
    expect([await m.daDung(viec), await m.ton(MON.xa)]).toEqual([{}, 0]);
  }));

  it('phần đã cộng nằm rải nhiều dòng cùng món vẫn gỡ đủ, và khoá việc trước khi gỡ', () => m.ca(async () => {
    const [phieu, viec] = [await m.phieu(), await m.viec()];
    const nhap = await phieuNhapCoSan(phieu, await m.xuat(viec, [[MON.xa, 1, 0], [MON.xa, 2, 0]]), { mua: 2, dung: 2, them: 2 });
    duoc(await m.go(NGUOI.chu, phieu, nhap));
    expect(await m.daDung(viec)).toEqual({ [MON.xa]: 1 });
    expect(await m.dangGiuKhoa(`save_job_material_usage_v1:${viec}`)).toBe(true);
    expect(await m.dangGiuKhoa(KHOA_GHI)).toBe(true);
  }));

  it('từ chối khi không có quyền xoá, sai phiếu nhập, chưa nhập', () => m.ca(async () => {
    const [phieu, viec, khac] = [await m.phieu(), await m.viec(), await m.phieu()];
    const r = duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(phieu, [dongNhap({ use: choViec(viec, 1) })])));
    for (const ai of [NGUOI.quanLy, NGUOI.chiThem, NGUOI.chiXem, NGUOI.khongKho]) await biTuChoi(() => m.go(ai, phieu, String(r.purchase_id)), '42501');
    await biTuChoi(() => m.go(NGUOI.chu, phieu, ma(999_997)));
    await biTuChoi(() => m.go(NGUOI.chu, khac, String(r.purchase_id)));
    await biTuChoi(() => m.go(NGUOI.ngoai, phieu, String(r.purchase_id)));
  }));
});

describe('Trả lời vật tư cho công việc', () => {
  it('chỉ chọn món trong kho: máy chủ lấy giá vốn, gộp món trùng, bỏ dấu «không dùng»', () => m.ca(async () => {
    const viec = await m.viec({ completion_time: '2027-01-06T18:00:00Z' });
    duoc(await m.quyet(NGUOI.chu, { job_ids: [viec], state: 'SKIP' }));
    duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(await m.phieu(), [dongNhap({ quantity: 4 })])));
    const r = duoc(await m.traLoiViec(NGUOI.chu, { job_id: viec, lines: [{ material_id: MON.xa, quantity: 1 }, { material_id: MON.xa, quantity: 1 }], receive: [] }));
    expect(khoa(r)).toEqual(['job_id', 'lines', 'received', 'usage_id']);
    expect(r).toMatchObject({ job_id: viec, received: [], lines: [{ material_id: MON.xa, quantity: 2, unit_cost_at_usage: 20_000 }] });
    expect(khoa(mang(r.lines)[0])).toEqual(['material_id', 'quantity', 'unit_cost_at_usage']);
    expect(await m.mot('SELECT id, usage_date::text AS d FROM public.material_usages')).toEqual({ id: r.usage_id, d: '2027-01-07' });
    expect(await m.dong('SELECT state FROM public.material_flow_reviews WHERE job_id = $1', [viec])).toEqual([{ state: null }]);
    expect(await m.ton(MON.xa)).toBe(2);
  }));

  it('việc chưa xong thì ngày xuất là hôm nay giờ Việt Nam', () => m.ca(async () => {
    const viec = await m.viec({ status: 'IN_PROGRESS', completion_time: null });
    duoc(await m.traLoiViec(NGUOI.chu, { job_id: viec, lines: [{ material_id: MON.xa, quantity: 1 }], receive: [] }));
    expect((await m.mot<{ d: string }>('SELECT usage_date::text AS d FROM public.material_usages')).d).toBe(await ngayVn());
  }));

  it('kèm nhập kho cùng lượt: món mới tự vào bộ vật tư, dòng cất kho và dùng tại phòng vẫn được', () => m.ca(async () => {
    const [phieu, viec] = [await m.phieu({ total_amount: 200_000 }), await m.viec()];
    const nhap = await m.loiGoiNhap(phieu, [
      dongNhap({ use: choViec(viec, 1) }),
      dongNhap({ material_id: null, new_material: { name: 'Van khoá', unit: 'cái', category_id: null }, line_total: 60_000, use: choViec(viec, 1) }),
      dongNhap({ material_id: MON.sen, quantity: 2, line_total: 40_000 }),
      dongNhap({ material_id: MON.oCam, line_total: 20_000, use: taiCho(1) }),
    ]);
    const goi = { job_id: viec, lines: [{ material_id: MON.xa, quantity: 1 }], receive: [nhap] };
    const r = duoc(await m.traLoiViec(NGUOI.chu, goi));
    const van = String(mang((mang(r.received)[0]).created_materials)[0].id);
    expect(await m.daDung(viec)).toEqual({ [MON.xa]: 1, [van]: 1 });
    expect(sap(mang(r.lines).map((d) => String(d.material_id)))).toEqual(sap([MON.xa, van]));
    expect([await m.ton(MON.xa), await m.ton(van), await m.ton(MON.sen), await m.ton(MON.oCam)]).toEqual([0, 0, 2, 0]);
    const lai = duoc(await m.traLoiViec(NGUOI.chu, goi));
    expect(mang(lai.received)[0]).toMatchObject({ replayed: true });
    expect(await m.daDung(viec)).toEqual({ [MON.xa]: 1, [van]: 1 });
    expect([await m.ton(MON.xa), await m.ton(van)]).toEqual([0, 0]);
  }));

  it('bộ gửi lên là bộ đầy đủ: bỏ món không còn trong bộ, giữ ngày, ghi chú và giá cũ', () => m.ca(async () => {
    const viec = await m.viec();
    await m.xuat(viec, [[MON.xa, 1, 12_345], [MON.sen, 1, 0]], { usage_date: '2027-01-02', notes: 'ghi tay' });
    const r = duoc(await m.traLoiViec(NGUOI.chu, { job_id: viec, lines: [{ material_id: MON.xa, quantity: 3 }], receive: [] }));
    expect(r.lines).toEqual([{ material_id: MON.xa, quantity: 3, unit_cost_at_usage: 12_345 }]);
    expect(await m.mot('SELECT usage_date::text AS d, notes FROM public.material_usages')).toEqual({ d: '2027-01-02', notes: 'ghi tay' });
  }));

  it('từ chối bộ rỗng, dòng nhập trỏ sang việc khác, quá 10 phiếu, món sai; không để lại gì', () => m.ca(async () => {
    const [phieu, viec, viecKhac] = [await m.phieu(), await m.viec(), await m.viec()];
    await biTuChoi(() => m.traLoiViec(NGUOI.chu, { job_id: viec, lines: [], receive: [] }), undefined, /Không dùng vật tư/i);
    const chiCat = await m.loiGoiNhap(phieu, [dongNhap()]);
    await biTuChoi(() => m.traLoiViec(NGUOI.chu, { job_id: viec, lines: [], receive: [chiCat] }), undefined, /Không dùng vật tư/i);
    const sai = await m.loiGoiNhap(phieu, [dongNhap({ use: choViec(viecKhac, 1) })]);
    await biTuChoi(() => m.traLoiViec(NGUOI.chu, { job_id: viec, lines: [{ material_id: MON.sen, quantity: 1 }], receive: [sai] }));
    await biTuChoi(() => m.traLoiViec(NGUOI.chu, { job_id: viec, lines: [{ material_id: MON.sen, quantity: 1 }], receive: Array.from({ length: 11 }, () => chiCat) }), '22023');
    await biTuChoi(() => m.traLoiViec(NGUOI.chu, { job_id: viec, lines: [{ material_id: MON.cuaCtyKhac, quantity: 1 }], receive: [] }));
    await biTuChoi(() => m.traLoiViec(NGUOI.chu, { job_id: viec, lines: [{ material_id: MON.sen, quantity: 0 }], receive: [] }), '22023');
    await biTuChoi(() => m.traLoiViec(NGUOI.chu, { job_id: viec, lines: [{ material_id: MON.sen, quantity: 1.234 }], receive: [] }), '22023');
    await biTuChoi(() => m.traLoiViec(NGUOI.chu, { job_id: viec, lines: [{ material_id: MON.sen }], receive: [] }), '22023');
    await biTuChoi(() => m.traLoiViec(NGUOI.chu, { job_id: 'x', lines: [{ material_id: MON.sen, quantity: 1 }], receive: [] }), '22023');
    await biTuChoi(() => m.traLoiViec(NGUOI.chiXem, { job_id: viec, lines: [{ material_id: MON.sen, quantity: 1 }], receive: [] }), '42501');
  }));

  it('không ghi được cho việc đã huỷ, việc không được thấy', () => m.ca(async () => {
    const goi = (ai: string, viec: string) => m.traLoiViec(ai, { job_id: viec, lines: [{ material_id: MON.xa, quantity: 1 }], receive: [] });
    const huy = await m.viec({ status: 'CANCELLED' });
    const toaKhac = await m.viec({ building_id: TOA.xy, room_id: null, assignee_id: null });
    expect((await goi(NGUOI.chu, huy)).loi).toBeTruthy();
    expect((await goi(NGUOI.quanLy, toaKhac)).loi).toBeTruthy();
    expect((await goi(NGUOI.ngoai, toaKhac)).loi).toBeTruthy();
    expect(await m.dong('SELECT 1 FROM public.material_usages')).toEqual([]);
  }));

  it('người chỉ có quyền thêm: nhập kho và trừ cho việc trong một chạm', () => m.ca(async () => {
    const [phieu, viec] = [await m.phieu(), await m.viec()];
    const nhap = await m.loiGoiNhap(phieu, [dongNhap({ use: choViec(viec, 1) })]);
    const r = duoc(await m.traLoiViec(NGUOI.chiThem, { job_id: viec, lines: [{ material_id: MON.xa, quantity: 1 }], receive: [nhap] }));
    expect(r.lines).toEqual([{ material_id: MON.xa, quantity: 1, unit_cost_at_usage: 80_000 }]);
    expect([await m.daDung(viec), await m.ton(MON.xa)]).toEqual([{ [MON.xa]: 1 }, 0]);
  }));

  it('nhập kèm nhiều phiếu chi mà chỉ giữ một khoá ghi kho', () => m.ca(async () => {
    const viec = await m.viec();
    const phieu = [await m.phieu(), await m.phieu()];
    const receive: Dong[] = [];
    for (const p of [...phieu].reverse()) receive.push(await m.loiGoiNhap(p, [dongNhap({ use: choViec(viec, 1) })]));
    duoc(await m.traLoiViec(NGUOI.chu, { job_id: viec, lines: [{ material_id: MON.xa, quantity: 2 }], receive }));
    expect(await m.dangGiuKhoa(KHOA_GHI)).toBe(true);
    expect(await m.daDung(viec)).toEqual({ [MON.xa]: 2 });
  }));

  it('gỡ phiếu nhập sau khi đã trả lời: việc trở lại như chưa có phần của phiếu đó', () => m.ca(async () => {
    const [phieu, viec] = [await m.phieu(), await m.viec()];
    const nhap = await m.loiGoiNhap(phieu, [dongNhap({ use: choViec(viec, 1) })]);
    const r = duoc(await m.traLoiViec(NGUOI.chu, { job_id: viec, lines: [{ material_id: MON.xa, quantity: 1 }, { material_id: MON.sen, quantity: 1 }], receive: [nhap] }));
    duoc(await m.go(NGUOI.chu, phieu, String(mang(r.received)[0].purchase_id)));
    expect([await m.daDung(viec), await m.ton(MON.xa)]).toEqual([{ [MON.sen]: 1 }, 0]);
  }));
});

describe('Quyết định «bỏ qua», «chờ hàng về»', () => {
  it('ghi, đổi, trả lại danh sách; giữ bản AI; mã trùng tính một', () => m.ca(async () => {
    const [a, b] = [await m.phieu(), await m.phieu()];
    duoc(await m.luuAi(NGUOI.chu, a, 'k', { version: 1 }));
    expect(duoc(await m.quyet(NGUOI.chu, { voucher_ids: [a, b, a], state: 'SKIP', note: 'máy giặt' }))).toEqual({ changed: 2 });
    expect(duoc(await m.hop(NGUOI.chu)).counts).toMatchObject({ voucher_new: 0 });
    duoc(await m.quyet(NGUOI.chu, { voucher_ids: [a], job_ids: null, state: null, draft: null, expected_on: null, note: null }));
    expect(phieuCua(duoc(await m.hop(NGUOI.chu)), a)?.review).toMatchObject({ state: null, ai_key: 'k', ai: { version: 1 } });
    expect(await m.dangGiuKhoa(KHOA_GHI), 'cùng khoá với hàm nhập').toBe(true);
  }));

  it('giữ bản nháp khi chờ hàng về', () => m.ca(async () => {
    const phieu = await m.phieu();
    const draft = { lines: [{ key: 'd1', quantity: 5 }], outside_amount: 0 };
    duoc(await m.quyet(NGUOI.quanLy, { voucher_ids: [phieu], state: 'WAITING', draft }));
    expect(phieuCua(duoc(await m.hop(NGUOI.quanLy)), phieu)?.review).toMatchObject({ state: 'WAITING', draft, decided_by_name: 'Người Quản Lý' });
  }));

  it('từ chối: phiếu đã nhập, việc đã có vật tư, việc «chờ hàng», nháp cho nhiều phiếu, mã không thấy, thiếu quyền', () => m.ca(async () => {
    const [daNhap, moi, viec, coDo] = [await m.phieu(), await m.phieu(), await m.viec(), await m.viec()];
    duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(daNhap, [dongNhap()])));
    await m.xuat(coDo, [[MON.xa, 1]]);
    const cuaNgoai = await m.phieu({ organization_id: CTY_KHAC, building_id: TOA.khac, room_id: null, user_id: NGUOI.ngoai, loai: [LOAI_CHI.cuaCtyKhac] });
    const q = (p: Dong, ai: string = NGUOI.chu) => () => m.quyet(ai, p);
    await biTuChoi(q({ voucher_ids: [daNhap], state: 'SKIP' }));
    await biTuChoi(q({ voucher_ids: [daNhap], state: 'WAITING' }));
    await biTuChoi(q({ job_ids: [coDo], state: 'SKIP' }));
    await biTuChoi(q({ job_ids: [viec], state: 'WAITING' }), '22023');
    await biTuChoi(q({ voucher_ids: [moi], job_ids: [viec], state: 'SKIP' }), '22023');
    await biTuChoi(q({ state: 'SKIP' }), '22023');
    await biTuChoi(q({ voucher_ids: [], state: 'SKIP' }), '22023');
    await biTuChoi(q({ voucher_ids: [moi], state: 'XONG' }), '22023');
    await biTuChoi(q({ voucher_ids: ['abc'], state: 'SKIP' }), '22023');
    await biTuChoi(q({ voucher_ids: [moi, await m.phieu()], state: 'WAITING', draft: { lines: [] } }), '22023');
    await biTuChoi(q({ voucher_ids: [moi], state: 'WAITING', draft: { a: 'x'.repeat(41_000) } }), '22023');
    await biTuChoi(q({ voucher_ids: Array.from({ length: 201 }, (_, i) => ma(700_000 + i)), state: 'SKIP' }), '22023');
    await biTuChoi(q({ voucher_ids: [moi, cuaNgoai], state: 'SKIP' }));
    await biTuChoi(q({ voucher_ids: [moi], state: 'SKIP' }, NGUOI.chiXem), '42501');
    await biTuChoi(q({ voucher_ids: [moi], state: 'SKIP' }, NGUOI.khongKho), '42501');
    duoc(await m.quyet(NGUOI.chiThem, { job_ids: [viec], state: 'SKIP' }));
  }));

  it('việc chỉ còn đầu phiếu xuất rỗng thì vẫn trả lời «không dùng vật tư» được, và khoá việc trong lúc ghi', () => m.ca(async () => {
    const viec = await m.viec();
    await m.xuat(viec, []);
    expect(duoc(await m.quyet(NGUOI.chu, { job_ids: [viec, viec], state: 'SKIP' }))).toEqual({ changed: 1 });
    expect(await m.dangGiuKhoa(`save_job_material_usage_v1:${viec}`)).toBe(true);
    expect(await m.dangGiuKhoa(KHOA_GHI)).toBe(true);
  }));

  it('người không thấy phiếu chi thì không đọc được quyết định của phiếu đó', () => m.ca(async () => {
    const phieu = await m.phieu({ building_id: TOA.xy, room_id: null });
    duoc(await m.quyet(NGUOI.chu, { voucher_ids: [phieu], state: 'SKIP', note: 'riêng' }));
    expect(duoc(await m.nhu(NGUOI.quanLy, 'SELECT 1 FROM public.material_flow_reviews'))).toEqual([]);
    expect(duoc(await m.nhu(NGUOI.chu, 'SELECT note FROM public.material_flow_reviews'))).toEqual([{ note: 'riêng' }]);
    expect(duoc(await m.nhu(NGUOI.ngoai, 'SELECT 1 FROM public.material_flow_reviews'))).toEqual([]);
  }));
});

describe('Từng lớp chặn đứng được một mình', () => {
  // Siêu quản trị thấy mọi công ty nên RLS không che giúp: phép so công ty trong hàm phải tự chặn.
  it('việc và món của công ty khác không ghép được vào phiếu chi của công ty này', () => m.ca(async () => {
    const viecNgoai = await m.viec({ organization_id: CTY_KHAC, building_id: TOA.khac, room_id: null, job_type_id: LOAI_VIEC.cuaCtyKhac });
    const phieu = await m.phieu();
    await biTuChoi(async () => m.nhap(NGUOI.sieu, await m.loiGoiNhap(phieu, [dongNhap({ use: choViec(viecNgoai, 1) })])), 'P0002', /công việc/i);
    await biTuChoi(() => m.traLoiViec(NGUOI.sieu, { job_id: viecNgoai, lines: [{ material_id: MON.xa, quantity: 1 }], receive: [] }), 'P0002', /danh mục/i);
  }));

  it('phiếu thu không lọt vào danh sách, vào việc cùng phòng hay vào quyết định', () => m.ca(async () => {
    const [thu, viec] = [await m.phieu({ type: 'INCOME' }), await m.viec()];
    expect(duoc(await m.hop(NGUOI.chu, { phieu: [thu] })).vouchers).toEqual([]);
    expect(viecCua(duoc(await m.hop(NGUOI.chu, { viec: [viec] })), viec)?.voucher_ids).toEqual([]);
    await biTuChoi(() => m.quyet(NGUOI.chu, { voucher_ids: [thu], state: 'SKIP' }), 'P0002');
  }));

  it('thiếu quyền thì hàm nói ngay thiếu quyền gì, không đợi tới lúc ghi bảng', () => m.ca(async () => {
    const p = await m.loiGoiNhap(await m.phieu(), [dongNhap()]);
    await biTuChoi(() => m.nhap(NGUOI.chiXem, p), '42501', /chưa có quyền nhập kho vật tư/);
    await biTuChoi(() => m.luuCaiDat(NGUOI.chiThem, '2027-01-01', [LOAI_CHI.dienNuoc], [LOAI_VIEC.suaNuoc]), '42501', /chưa có quyền đổi cài đặt kho/);
  }));
});

describe('Lưu bản đọc AI', () => {
  it('lưu, đọc lại, lưu đè; không đổi quyết định đang có', () => m.ca(async () => {
    const phieu = await m.phieu();
    duoc(await m.quyet(NGUOI.chu, { voucher_ids: [phieu], state: 'WAITING' }));
    expect(duoc(await m.luuAi(NGUOI.quanLy, phieu, 'khoa-1', { version: 1, lines: [] }))).toEqual({ saved: true });
    duoc(await m.luuAi(NGUOI.chiThem, phieu, 'khoa-2', { version: 1, lines: [{ text: 'bộ xả' }] }, 'mo-hinh-b'));
    const so = phieuCua(duoc(await m.hop(NGUOI.chu)), phieu)!.review as Dong;
    expect(so).toMatchObject({ state: 'WAITING', ai_key: 'khoa-2', ai_model: 'mo-hinh-b', ai: { version: 1, lines: [{ text: 'bộ xả' }] } });
    expect(so.ai_at).toBeTruthy();
  }));

  it('từ chối: không phải object, quá 20 KB, khoá rỗng hoặc quá dài, phiếu thu, phiếu không thấy, người chỉ xem', () => m.ca(async () => {
    const phieu = await m.phieu();
    const ok = { version: 1 };
    await biTuChoi(() => m.luuAi(NGUOI.chu, phieu, 'k', [1]), '22023');
    await biTuChoi(() => m.luuAi(NGUOI.chu, phieu, 'k', null), '22023');
    await biTuChoi(() => m.luuAi(NGUOI.chu, phieu, 'k', { a: 'x'.repeat(21_000) }), '22023');
    await biTuChoi(() => m.luuAi(NGUOI.chu, phieu, '', ok), '22023');
    await biTuChoi(() => m.luuAi(NGUOI.chu, phieu, 'k'.repeat(201), ok), '22023');
    await biTuChoi(async () => m.luuAi(NGUOI.chu, await m.phieu({ type: 'INCOME' }), 'k', ok));
    await biTuChoi(async () => m.luuAi(NGUOI.quanLy, await m.phieu({ building_id: TOA.xy, room_id: null }), 'k', ok), 'P0002');
    await biTuChoi(() => m.luuAi(NGUOI.chiXem, phieu, 'k', ok), '42501');
  }));
});

describe('Danh mục để so khớp', () => {
  it('món còn dùng của công ty, giá mua gần nhất bỏ qua đơn giá 0, tên đã học', () => m.ca(async () => {
    duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(await m.phieu(), [dongNhap({ quantity: 2, source_text: 'xả chậu' })], { purchase_date: '2027-01-02' })));
    duoc(await m.nhap(NGUOI.chu, await m.loiGoiNhap(await m.phieu({ total_amount: 0 }), [dongNhap({ line_total: 0 })], { purchase_date: '2027-01-08' })));
    const d = duoc(await m.danhMuc(NGUOI.quanLy));
    expect(khoa(d)).toEqual(['aliases', 'categories', 'job_history', 'materials']);
    expect(sap(mang(d.materials).map((x) => String(x.id)))).toEqual(sap([MON.xa, MON.sen, MON.oCam]));
    const xa = mang(d.materials).find((x) => x.id === MON.xa)!;
    expect(khoa(xa)).toEqual(['avg_unit_cost', 'category_id', 'category_name', 'code', 'id', 'last_purchase_on', 'last_unit_price', 'name', 'on_hand', 'unit']);
    expect(xa).toMatchObject({ name: 'Bộ xả bồn rửa chén', unit: 'bộ', category_name: 'Đồ nước', on_hand: 3, last_unit_price: 40_000 });
    expect(mang(d.materials).find((x) => x.id === MON.oCam)).toMatchObject({ last_unit_price: null, last_purchase_on: null, category_id: null, category_name: null });
    expect(d.aliases).toEqual([{ alias_norm: 'xa chau', material_id: MON.xa, hits: 1 }]);
    expect(d.categories).toEqual([{ id: NHOM.nuoc, name: 'Đồ nước' }]);
  }));

  it('lịch sử việc: gộp theo món, có cả việc trả lời «không dùng vật tư»', () => m.ca(async () => {
    const [coDo, khongDo] = [await m.viec({ title: 'thay dây sen' }), await m.viec({ title: 'thông cống', completion_time: '2027-01-08T20:00:00Z' })];
    await m.xuat(coDo, [[MON.sen, 1], [MON.sen, 1], [MON.xa, 1]], { usage_date: '2027-01-06' });
    await m.xuat(null, [[MON.oCam, 1]]);
    duoc(await m.quyet(NGUOI.chu, { job_ids: [khongDo], state: 'SKIP' }));
    const ls = mang(duoc(await m.danhMuc(NGUOI.chu)).job_history);
    expect(ls.map((v) => v.title)).toEqual(expect.arrayContaining(['thay dây sen', 'thông cống']));
    expect(ls).toHaveLength(2);
    const a = ls.find((v) => v.title === 'thay dây sen')!;
    expect(khoa(a)).toEqual(['items', 'title', 'type_id', 'used_on']);
    expect(a).toMatchObject({ type_id: LOAI_VIEC.suaNuoc, used_on: '2027-01-06' });
    expect(mang(a.items).map((x) => [x.material_id, x.quantity]).sort()).toEqual([[MON.sen, 2], [MON.xa, 1]].sort());
    expect(ls.find((v) => v.title === 'thông cống')).toMatchObject({ items: [], used_on: '2027-01-09' });
  }));

  it('lịch sử việc: hai việc trùng tên, cùng ngày vẫn là hai việc', () => m.ca(async () => {
    for (const room_id of [PHONG.g03, PHONG.g04]) await m.xuat(await m.viec({ title: 'thay vòi xịt', room_id }), [[MON.sen, 1]], { usage_date: '2027-01-06' });
    const ls = mang(duoc(await m.danhMuc(NGUOI.chu)).job_history);
    expect(ls.map((v) => mang(v.items).map((x) => [x.material_id, x.quantity]))).toEqual([[[MON.sen, 1]], [[MON.sen, 1]]]);
  }));

  it('không có quyền kho thì bị chặn; công ty khác không lộ gì', () => m.ca(async () => {
    expect((await m.danhMuc(NGUOI.khongKho)).loi?.code).toBe('42501');
    expect((await m.danhMuc(null)).loi?.code).toBe('42501');
    const ngoai = await m.danhMuc(NGUOI.ngoai);
    expect(ngoai.loi ? [] : mang(ngoai.kq?.materials)).toEqual([]);
  }));
});
