import { test, expect, Page } from '@playwright/test';
import { login, trackConsoleErrors } from './auth';

const RPC = (name: string) => new RegExp(`/rest/v1/rpc/${name}\\b`);

// Từ 20261125133852, danh sách lập phiếu có thể thấy tòa qua all_buildings,
// nhưng giữ chỗ và nhận cọc còn đòi can_access_building (buildings.view).
// Phòng thuộc riêng lượt TEST và không có hợp đồng. Sau khi hủy, runner kiểm số dư và trạng thái phòng.
/** Bắt apikey + token user hiện hành từ một request thật của app tới PostgREST. */
async function captureSupabaseAuth(page: Page) {
  const req = await page.waitForRequest((r) => /\/rest\/v1\//.test(r.url()), { timeout: 30_000 });
  const h = req.headers();
  return {
    base: new URL(req.url()).origin,
    apikey: h['apikey'],
    auth: h['authorization'],
  };
}

for (const role of ['quanly2','chunha'] as const) {
test(role==='quanly2' ? 'all_buildings không vượt quyền xem tòa khi giữ chỗ' : 'chủ nhà thu cọc và giải phóng cùng phòng', async ({ page }) => {
  const errs = trackConsoleErrors(page);
  await login(page,role);
  const nav = page.goto('/income-expense');
  const sb = await captureSupabaseAuth(page);
  await nav;
  const hidden = await fetch(sb.base + '/rest/v1/buildings?select=id&name=eq.' + encodeURIComponent('DEMO Toà D'),
    { headers: { apikey: sb.apikey, Authorization: sb.auth,'Accept-Profile':'public' } });
  expect(hidden.status).toBe(200);
  expect(await hidden.json(),'Phạm vi xem tòa của đúng vai').toHaveLength(role==='quanly2'?0:1);
  const writes:string[]=[];
  page.on('request',r=>{
    if (/\/rpc\/(?:create_deposit_income_v1|create_income_expense_v1|ie_compat_insert(?:_keyed)?_v[12])\b/.test(r.url()) && r.method()==='POST') writes.push(r.url().split('/').pop()!);
  });

  await page.getByRole('button', { name: 'Thêm phiếu' }).click();
  await page.getByRole('menuitem', { name: 'Thêm phiếu lẻ' }).click();
  await expect(page.getByRole('heading', { name: /THÊM PHIẾU THU\/CHI/i })).toBeVisible();

  await page.getByRole('combobox', { name: 'Tòa nhà *' }).click();
  await page.getByRole('option', { name: 'DEMO Toà D' }).click();
  await page.getByRole('combobox', { name: 'Sổ quỹ *' }).click();
  await page.getByRole('option', { name: /DEMO Quỹ tiền mặt/i }).click();

  const voucherName = `E2E deposit allbuildings ${Date.now()}`;
  await page.getByRole('textbox', { name: /Tên phiếu thu/i }).fill(voucherName);

  await page.getByRole('button', { name: 'Thêm hạng mục' }).click();
  await page.getByRole('checkbox', { name: /^Tiền cọc$/i }).first().click();
  await page.getByRole('button', { name: 'Xác nhận' }).click();
  // Phiếu có hạng mục Tiền cọc bắt buộc chọn phòng (07/10/2026, depositRoomRule.ts).
  await page.getByRole('combobox', { name: 'Phòng *' }).click();
  const roomId = process.env.FLEET_CI_ROOM_ID;
  expect(roomId, 'Chỉ dùng phòng do runner TEST tạo riêng').toBeTruthy();
  const [hold] = await Promise.all([
    page.waitForResponse(r=>RPC('get_deposit_income_hold_v1').test(r.url()) && r.request().method()==='POST'),
    page.getByRole('option', {name: 'E2E-fin-' + roomId, exact:true}).click(),
  ]);
  expect(hold.request().postDataJSON().p_room_id).toBe(roomId);
  if (role==='quanly2') {
    expect(hold.status()).toBe(403);
    expect((await hold.json()).code).toBe('42501');
    await page.getByRole('textbox', {name:'Người gửi'}).fill('Người gửi DEMO');
    await page.getByRole('textbox', { name: 'Số tiền' }).first().fill('150000');
    await page.getByRole('button', { name: /^Lưu$/ }).last().click();
    await expect(page.getByText('Chưa tải được đợt giữ chỗ của phòng.',{exact:true})).toBeVisible();
    expect(writes).toEqual([]);
    expect(errs).toEqual([]);
    return;
  }
  expect(hold.status()).toBe(200);
  await expect(page.getByText('Phiếu này mở lượt giữ chỗ mới.',{exact:false})).toBeVisible();
  await page.getByRole('textbox', {name:'Người gửi'}).fill('Người gửi DEMO');
  await page.getByRole('button', {name:'Sau ngày phiếu 4 ngày'}).click();
  await page.getByRole('textbox', { name: 'Số tiền' }).first().fill('150000');

  const [resp] = await Promise.all([
    page.waitForResponse((r) => RPC('create_deposit_income_v1').test(r.url()) && r.request().method() === 'POST', { timeout: 30_000 }),
    page.getByRole('button', { name: /^Lưu$/ }).last().click(),
  ]);
  expect(resp.status(), 'Phiếu cọc phải đi qua create_deposit_income_v1').toBe(200);
  const row = (await resp.json()) as {id:string; approval_status: string; reservation_id: string};
  expect(row.id).toBeTruthy();
  try {
    expect(row.approval_status, 'phiếu thu cọc phải tự duyệt ngay').toBe('APPROVED');
    expect(writes).toEqual(['create_deposit_income_v1']);
    expect(row.reservation_id, 'phải mở một lượt giữ chỗ').toBeTruthy();
    expect(errs, `console: ${errs.join(' | ')}`).toEqual([]);
  } finally {
    const cleanup = await fetch(sb.base + '/rest/v1/rpc/cancel_income_voucher_v1', {
      method:'POST',headers:{apikey:sb.apikey, Authorization:sb.auth, 'Content-Profile':'public', 'Content-Type':'application/json'},
      body: JSON.stringify({p_voucher:row.id,p_reason:'E2E cleanup voucher'}),
    });
    expect(cleanup.status, 'Huỷ phiếu thu cọc do chính tài khoản TEST tạo').toBe(200);
    expect((await cleanup.json()).id).toBe(row.id);
    // The room fixture also verifies the room is free and all posting lines net to zero.
  }
});
}
