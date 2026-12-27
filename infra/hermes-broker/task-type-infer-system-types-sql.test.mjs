import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setupNghiemThu, ORG, TYPE_SUA } from './task-nghiem-thu-fixture.mjs';
import { migration } from './task-action-fixture.mjs';

// D1B (supabase/migrations/20261218092556_so_nguon_viec_va_loai_viec_he_thong.sql): loại việc máy sinh TẠO MỚI để is_active = false
// (công tắc đợt chưa bật thì người dùng không thấy gì đổi). File này KHÔNG đổi mã Hermes: nó chứng minh phần đoán/khớp loại của
// task.create cho ra đúng kết quả như trước khi áp, khi danh mục có thêm sáu loại máy đang tắt. Chạy đúng thân production
// (task-nghiem-thu-fixture.mjs + 044120 + 040001 + 091500 + 145100 + V1_READ + 003100 + 014500, mỗi file hai lượt, khuôn
// task-luot16-sql) và ghim md5 các hàm giải loại với production (đọc 18/12/2026). Danh mục = danh mục loại thật của công ty
// (như task-type-infer-sql). Mọi id, tên ở đây là giả hoặc tên loại việc.
const VIRTUAL_SQL = migration('hermes_name_directory_virtual_v1');
const HOUSE_SQL = migration('hermes_write_name_resolve_house_number_v1');
const NT2_SQL = migration('hermes_task_nghiem_thu_2_v1');
const NT3_SQL = migration('hermes_task_self_assign_guard_v1');
const NT4_SQL = migration('hermes_task_given_per_room_v1');
const NT5_SQL = migration('hermes_task_room_by_job_v1');
const V1_READ = readFileSync('supabase/migrations/20261022153345_hermes_domain_tasks_assignee_v1.sql', 'utf8').replaceAll('\r\n', '\n')
  .match(/CREATE OR REPLACE FUNCTION public\.hermes_domain_read_v1\([\s\S]*?\$fn\$;/)[0];
const PROD_MD5 = {
  hermes_task_resolve_core_v1: '3ca074bbadcf365e24dfcb5e132ca919',
  hermes_task_action_prepare_v1: 'a0c37bc2ae80ac6c997ec2da37cddf62',
  hermes_write_name_resolve_core_v1: '4d1fa5e0274db7e22fff70a08d7143fa',
};
const id = n => `00000000-0000-4000-8000-${String(970 + n).padStart(12, '0')}`;
const REAL = ['checkin', 'OT', 'check', 'làm', 'thay', 'decor', 'mua', 'vesinh', 'giặt', 'vệ', '950nk', 'thông', '162nvk', 'ml'];
// Sáu loại máy tạo mới trên production («sửa», «decor» được nhận lại nên không tạo).
const MACHINE = ['Kiểm tra nhà', 'Hỏi gia hạn', 'Chốt HĐ quá hạn', 'Vệ sinh', 'Báo sale', 'Hỏi cần dọn'];
const base = { buildingName: 'Toà A', roomName: 'P101', assigneeName: 'Chủ Hai' };
const CASES = [
  { jobType: 'kiểm tra điện', content: 'Kiểm tra điện phòng 201' },
  { jobType: 'Dọn vệ sinh', content: 'Dọn vệ sinh phòng 201' },
  { content: 'Vệ sinh máy lạnh' },
  { jobType: 'Vệ sinh', content: 'Vệ sinh phòng 201' },
  { jobType: 'vệ sinh', content: 'Lau sàn hành lang' },
  { jobType: 'Kiểm tra nhà', content: 'Kiểm tra nhà định kỳ' },
  { content: 'Kiểm tra nhà định kỳ tầng 3' },
  { jobType: 'Hỏi gia hạn', content: 'Hỏi khách gia hạn hợp đồng' },
  { content: 'Hỏi khách có gia hạn không' },
  { jobType: 'Chốt HĐ quá hạn', content: 'Chốt hợp đồng quá hạn' },
  { jobType: 'Báo sale', content: 'Báo sale phòng trống' },
  { jobType: 'Hỏi cần dọn', content: 'Hỏi khách cần dọn phòng không' },
  { jobType: 'Sửa chữa', content: 'Sửa vòi nước' },
  { content: 'Trang trí phòng ban công' },
  { jobType: 'Phụ kiện', content: 'Mũ bảo hiểm cho khách' },
];
const shape = o => ({ kind: o.kind, jobType: o.preview?.jobType ?? null, guessed: o.preview?.jobTypeGuessed ?? null, field: o.field ?? null,
  why: o.why ?? null, wanted: o.wanted ?? null, candidates: (o.candidates ?? []).map(c => c.name), warnings: o.warnings ?? [] });

test('D1B: six machine job types created inactive leave Hermes type inference exactly as before (production bodies)', { timeout: 300000 }, async t => {
  const f = await setupNghiemThu(t);
  for (const sql of [VIRTUAL_SQL, HOUSE_SQL, NT2_SQL, NT3_SQL]) { await f.db.exec(sql); await f.db.exec(sql); }
  await f.db.exec(V1_READ);
  for (const sql of [NT4_SQL, NT5_SQL]) { await f.db.exec(sql); await f.db.exec(sql); }
  const { db } = f;

  await t.test('the resolver bodies under test are the ones running on production', async () => {
    for (const [name, md5] of Object.entries(PROD_MD5)) {
      const { rows } = await db.query(`SELECT md5(replace(p.prosrc, chr(13), '')) m FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='app_private' AND p.proname=$1`, [name]);
      assert.deepEqual(rows.map(r => r.m), [md5], name);
    }
  });

  // Danh mục thật: tắt loại của fixture, giữ 'sửa', thêm 14 loại còn lại.
  await db.query('UPDATE public.job_types SET is_active=(id=$1) WHERE organization_id=$2', [TYPE_SUA, ORG]);
  for (const [i, name] of REAL.entries()) await db.query('INSERT INTO public.job_types VALUES($1,$2,$3,true)', [id(i), ORG, name]);
  let n = 0;
  const outcomes = async () => {
    const out = [];
    for (const params of CASES) out.push(shape(await f.run('task.create', 'preview', ++n, { ...base, ...params })));
    return out;
  };

  const before = await outcomes();
  for (const [i, name] of MACHINE.entries()) await db.query('INSERT INTO public.job_types VALUES($1,$2,$3,false)', [id(20 + i), ORG, name]);

  await t.test('after apply (machine types present, inactive): every outcome is the same as before', async () => {
    const after = await outcomes();
    for (const [i, params] of CASES.entries()) assert.deepEqual(after[i], before[i], JSON.stringify(params));
    assert.ok(before.every(o => o.jobType === null || !MACHINE.includes(o.jobType)), JSON.stringify(before));
    // Các ca thật sự đi tới phần đoán loại (không dừng ở toà/phòng/người nhận).
    const typed = content => after[CASES.findIndex(c => c.content === content)];
    assert.deepEqual([typed('Kiểm tra điện phòng 201').jobType, typed('Dọn vệ sinh phòng 201').jobType, typed('Sửa vòi nước').jobType,
      typed('Trang trí phòng ban công').jobType], ['check', 'vesinh', 'sửa', 'decor'], JSON.stringify(after));
    assert.deepEqual([typed('Vệ sinh phòng 201').kind, typed('Vệ sinh phòng 201').jobType], ['preview', 'vesinh'], JSON.stringify(typed('Vệ sinh phòng 201')));
  });

  await t.test('control: were the machine types active, the exact names would be picked (so the test can fail)', async () => {
    await db.query('UPDATE public.job_types SET is_active=true WHERE id = ANY($1::uuid[])', [MACHINE.map((_, i) => id(20 + i))]);
    const active = await outcomes();
    const at = name => active[CASES.findIndex(c => c.jobType === name)];
    assert.equal(at('Vệ sinh').jobType, 'Vệ sinh', JSON.stringify(at('Vệ sinh')));
    assert.equal(at('Kiểm tra nhà').jobType, 'Kiểm tra nhà', JSON.stringify(at('Kiểm tra nhà')));
    assert.notDeepEqual(active, before);
  });
});
