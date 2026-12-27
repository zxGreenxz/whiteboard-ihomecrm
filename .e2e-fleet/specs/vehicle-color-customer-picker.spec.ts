import { test, expect, type Response } from '@playwright/test';
import { login, trackConsoleErrors } from './auth';
import { installCustomerAddressCatalog } from '../support/customer-address-catalog';
import { testPublicApi } from '../support/test-project-sql';

// Chỉ nhập thử màu và kiểm tra bộ lọc khách. Bài customer-vehicles-inline-edit kiểm lưu và mở lại.
test('customer form: hàng xe inline có ô Màu xe', async ({ page }) => {
  const errs = trackConsoleErrors(page);
  await installCustomerAddressCatalog(page);
  await login(page, 'chunha');
  await page.goto('/customers');

  // Nút "Thêm" trên toolbar chỉ có icon → khoá theo class nút xanh.
  await page.locator('button.bg-green-600').first().click();

  const addVehicle = page.getByRole('button', { name: 'Thêm phương tiện' });
  await expect(addVehicle).toBeVisible({ timeout: 20_000 });
  await addVehicle.click();

  // 4 ô trên một hàng: loại, tên dòng xe, MÀU XE, biển số
  await expect(page.getByText('Màu xe', { exact: true })).toBeVisible();
  const color = page.getByPlaceholder('VD: Đen, Trắng, Đỏ');
  await expect(color).toBeVisible();
  await color.fill('Xanh rêu');
  await expect(color).toHaveValue('Xanh rêu');

  await expect(page.getByPlaceholder('VD: Honda Wave')).toBeVisible();
  await expect(page.getByPlaceholder('VD: 59A-12345')).toBeVisible();

  expect(errs.length, 'Có lỗi console khi nhập màu xe').toBe(0);
});

test('vehicle dialog: ô khách hàng lọc được + auto lọc theo toà/phòng', async ({ page }) => {
  const { url } = testPublicApi();
  const demo = 'dddd0000-0000-4000-8000-000000000001';
  const errs = trackConsoleErrors(page);
  await page.addInitScript(org => localStorage.setItem('ihomecrm.selectedOrganizationId', org), demo);
  await login(page, 'chunha');

  // Chỉ dùng dữ liệu giao diện vừa đọc với quyền của chính người kiểm.
  const lists = new Map<string, Response>();
  const key = (building = '', room = '') => building + '/' + room;
  page.on('response', response => {
    const endpoint = new URL(response.url());
    const request = response.request();
    if (endpoint.origin !== url || !response.ok()) return;
    const q = endpoint.searchParams;
    if (request.method() === 'GET' && endpoint.pathname === '/rest/v1/buildings' && q.get('is_virtual') === 'eq.false' &&
        q.get('select')?.includes('rooms:rooms(count)')) {
      lists.set('buildings', response);
    } else if (request.method() === 'GET' && endpoint.pathname === '/rest/v1/rooms' &&
        !q.has('building_id') && q.get('select')?.includes('building:buildings(')) {
      lists.set('rooms', response);
    } else if (request.method() === 'POST' && endpoint.pathname === '/rest/v1/rpc/customer_list_v1') {
      const args = request.postDataJSON();
      if (args.p_organization_id === demo && args.p_limit === 1000 && !args.p_offset && !args.p_search &&
          args.p_include_location === true && !args.p_status && !args.p_kind &&
          (!args.p_building_ids || args.p_building_ids.length === 1)) {
        lists.set(key(args.p_building_ids?.[0], args.p_room_id), response);
      }
    }
  });
  async function read<T>(name: string): Promise<T> {
    await expect.poll(() => lists.has(name), { timeout: 20_000, message: 'Thiếu dữ liệu DEMO đúng phạm vi bộ chọn' }).toBe(true);
    return lists.get(name)!.json();
  }

  await page.goto('/vehicles');
  await page.getByRole('button', { name: 'Thêm phương tiện', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Đăng ký phương tiện mới')).toBeVisible({ timeout: 20_000 });
  const customerTrigger = dialog.getByLabel('Khách hàng');
  const empty = 'Không có khách trong toà/phòng này';
  type Customer = { id: string; current_building_id?: string; current_room_name?: string };
  type Place = { id: string; name: string; organization_id: string; deleted_at: string | null };

  // cmdk giữ mã của từng lựa chọn trong data-value. Chờ khớp cả tập mã,
  // tránh đọc trúng danh sách cũ khi đang tải. Không in tên, SĐT hay ID.
  async function checkPicker(scope: string) {
    const { rows, total } = await read<{ rows: Customer[]; total: number }>(scope);
    expect(rows.length).toBe(Math.min(total, 1000));
    const expected = new Set(['__none__', ...rows.map(c => c.id)]);
    if (total > rows.length) expected.add('__truncated__');
    if (scope !== key() && !rows.length) expected.add('__empty__');
    await customerTrigger.click();
    await expect.poll(async () => {
      const values = await page.getByRole('option').evaluateAll(options => options.map(o => o.getAttribute('data-value')));
      return values.length === expected.size && new Set(values).size === expected.size &&
        values.every(id => id !== null && expected.has(id));
    }, { timeout: 20_000, message: 'Danh sách khách hiển thị khác bộ lọc DEMO' }).toBe(true);
    if (scope !== key() && !rows.length) await expect(page.getByText(empty, { exact: true })).toBeVisible();
    return rows;
  }

  const all = await checkPicker(key());
  expect(all.length).toBeGreaterThan(0);
  const search = page.getByPlaceholder('Gõ tên hoặc SĐT để tìm...');
  await expect(search).toBeVisible();
  await search.fill('zzzz-khong-ton-tai');
  await expect(page.getByText('Không tìm thấy khách hàng')).toBeVisible();
  await page.keyboard.press('Escape');

  const buildings = (await read<(Place & { is_virtual: boolean })[]>('buildings'))
    .filter(b => b.organization_id === demo && !b.deleted_at && !b.is_virtual);
  const rooms = (await read<(Place & { building_id: string })[]>('rooms'))
    .filter(r => r.organization_id === demo && !r.deleted_at && buildings.some(b => b.id === r.building_id));
  // Ưu tiên phòng có khách lưu trú trong toà chỉ chiếm một phần danh sách.
  const occupied = rooms.find(r => all.some(c => c.current_building_id === r.building_id &&
    c.current_room_name === r.name) && all.some(c => c.current_building_id !== r.building_id));
  const room = occupied ?? rooms.find(r => all.some(c => c.current_building_id !== r.building_id)) ?? rooms[0];
  if (!room) throw new Error('Chưa có cặp toà và phòng DEMO để kiểm bộ lọc.');
  const building = buildings.find(b => b.id === room.building_id)!;
  await dialog.getByLabel('Toà nhà').click();
  await page.getByRole('option', { name: building.name, exact: true }).click();
  await expect(dialog.getByRole('button', { name: /Đang lọc theo toà nhà/ })).toBeVisible();
  const byBuilding = await checkPicker(key(building.id));
  expect(byBuilding.length).toBeLessThan(all.length);
  if (all.length < 1000) expect(byBuilding.every(c => all.some(a => a.id === c.id))).toBe(true);
  await page.keyboard.press('Escape');

  await dialog.getByLabel('Phòng').click();
  await page.getByRole('option', { name: room.name, exact: true }).click();
  await expect(dialog.getByRole('button', { name: /Đang lọc theo phòng/ })).toBeVisible();
  const byRoom = await checkPicker(key(building.id, room.id));
  expect(byRoom.every(c => byBuilding.some(b => b.id === c.id))).toBe(true);
  if (occupied) expect(byRoom.some(c => c.current_building_id === building.id && c.current_room_name === room.name)).toBe(true);
  await page.keyboard.press('Escape');

  await dialog.getByRole('button', { name: /xem tất cả/ }).click();
  const restored = await checkPicker(key());
  expect(restored.length === all.length && restored.every(c => all.some(a => a.id === c.id))).toBe(true);
  await page.keyboard.press('Escape');
  expect(errs.length, 'Có lỗi console khi lọc khách').toBe(0);
});
