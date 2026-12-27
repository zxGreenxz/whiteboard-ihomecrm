import { randomUUID } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import { login, trackConsoleErrors, USERS } from './auth';
import { testPublicApi } from '../support/test-project-sql';
import { installCustomerAddressCatalog } from '../support/customer-address-catalog';

const demo = 'dddd0000-0000-4000-8000-000000000001';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const cleanups = new WeakMap<Page, () => Promise<void>>();
test.afterEach(async ({ page }) => { await cleanups.get(page)?.(); });

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Chưa xác nhận đúng khách và xe DEMO của lượt này.');
}

// No service key. Use the signed-in DEMO owner's own session for cleanup,
// including after a test timeout between saving the customer and the vehicles.
async function setup(page: Page, name: string, phone: string, plate1: string, plate2: string) {
  const { url, key } = testPublicApi();
  check(USERS.chunha === 'demo.chunha@username.ihomecrm.local' ||
    /^(?:demo\.)?ci-fleet-[a-f0-9-]{36}-chunha@example\.invalid$/.test(USERS.chunha));
  await installCustomerAddressCatalog(page);
  await page.addInitScript(org => localStorage.setItem('ihomecrm.selectedOrganizationId', org), demo);
  const [loginResponse] = await Promise.all([
    page.waitForResponse(r => {
      const endpoint = new URL(r.url());
      return endpoint.origin === url && endpoint.pathname === '/auth/v1/token' &&
        endpoint.searchParams.get('grant_type') === 'password' && r.request().method() === 'POST' && r.ok();
    }, { timeout: 60_000 }),
    login(page, 'chunha'),
  ]);
  const session = await loginResponse.json();
  const owner = session.user?.id;
  check(uuid.test(owner) && session.user.email === USERS.chunha && session.access_token &&
    (!process.env.FLEET_ATTESTED_TEST_SHA || owner === process.env.FLEET_USER_ID_CHUNHA));
  const headers = { apikey: key, authorization: 'Bearer ' + session.access_token,
    'Accept-Profile': 'public', 'Content-Profile': 'public' };
  const api = url + '/rest/v1/';
  const expected = (v: Record<string, unknown>) => v.vehicle_type === 'MOTORBIKE' && (
    (v.license_plate === plate1 && v.vehicle_name === 'Honda Wave' && ['Đỏ', 'Vàng cam'].includes(String(v.color))) ||
    (v.license_plate === plate2 && v.vehicle_name === 'Yamaha Sirius' && v.color === 'Trắng'));
  const ids = new Map<string, string>();
  const sent = new Set<string>();
  const startedAt = Date.now();
  let customerId: string | undefined;
  let busy = 0, closing = false, rejected = false;

  await page.route(u => ['/rest/v1/customers', '/rest/v1/vehicles', '/rest/v1/rpc/soft_delete_customer'].includes(u.pathname), async route => {
    const request = route.request();
    const endpoint = new URL(request.url());
    const method = request.method();
    if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return route.continue();
    busy++;
    try {
      const auth = await request.allHeaders();
      check(!closing && endpoint.origin === url && auth.authorization === headers.authorization &&
        auth.apikey === key && !auth.prefer?.includes('resolution='));
      const body = request.postDataJSON();
      const id = endpoint.searchParams.get('id');
      const customers = endpoint.pathname === '/rest/v1/customers';
      const vehicles = endpoint.pathname === '/rest/v1/vehicles';
      if (customers && method === 'POST') {
        check(body.full_name === name && body.phone === phone && body.organization_id === demo && body.user_id === owner &&
          body.status_v2 === 'WALK_IN' && uuid.test(body.id) && (!customerId || customerId === body.id));
        customerId = body.id;
      } else if (vehicles && method === 'POST') {
        const v = Array.isArray(body) && body.length === 1 && body[0];
        check(customerId && v && v.customer_id === customerId && v.organization_id === demo && v.user_id === owner && expected(v));
        sent.add(v.license_plate);
      } else if (customers && method === 'PATCH') {
        check(customerId && id === 'eq.' + customerId && body.full_name === name && body.phone === phone);
      } else if (vehicles && method === 'PATCH') {
        const vehicle = [...ids.keys()].find(v => id === 'eq.' + v || id === 'in.(' + v + ')');
        check(vehicle && ((Object.keys(body).length === 1 && typeof body.deleted_at === 'string') ||
          (expected(body) && body.license_plate === ids.get(vehicle))));
      } else {
        check(!vehicles && !customers && method === 'POST' && customerId && body.p_customer_id === customerId);
      }
      const response = await route.fetch({ maxRedirects: 0, timeout: 30_000 });
      if (vehicles && method === 'POST' && response.ok()) {
        const added = await response.json();
        check(Array.isArray(added) && added.length === 1 && uuid.test(added[0].id));
        ids.set(added[0].id, body[0].license_plate);
      }
      await route.fulfill({ response });
    } catch {
      rejected = true;
      await route.abort('blockedbyclient').catch(() => undefined);
    } finally { busy--; }
  });

  cleanups.set(page, async () => {
    closing = true;
    await expect.poll(() => busy, { timeout: 35_000 }).toBe(0);
    if (customerId) {
      const scope = '&organization_id=eq.' + demo + '&deleted_at=is.null';
      const get = async (query: string): Promise<Record<string, unknown>[]> => {
        const res = await page.request.get(api + query + scope, { headers, maxRedirects: 0 });
        check(res.ok());
        const rows = await res.json();
        check(Array.isArray(rows));
        return rows;
      };
      const customers = 'customers?select=id,full_name,phone,user_id,status_v2,created_at&id=eq.' + customerId;
      const vehicles = 'vehicles?select=id,created_at,vehicle_type,vehicle_name,color,license_plate,user_id,contract_id,room_id,building_id,tenant_id,parking_fee&customer_id=eq.' + customerId;
      const [people, cars] = await Promise.all([get(customers), get(vehicles)]);
      const recent = (value: unknown) => Date.parse(String(value)) >= startedAt - 120_000 &&
        Date.parse(String(value)) <= Date.now() + 120_000;
      check((!people.length && !cars.length) || (people.length === 1 && recent(people[0].created_at) && people[0].full_name === name &&
        people[0].phone === phone && people[0].user_id === owner && people[0].status_v2 === 'WALK_IN'));
      check(cars.length <= 2 && new Set(cars.map(v => v.license_plate)).size === cars.length);
      for (const v of cars) {
        check(typeof v.id === 'string' && uuid.test(v.id) && v.user_id === owner && expected(v) && recent(v.created_at) &&
          sent.has(String(v.license_plate)) && (!ids.has(v.id) || ids.get(v.id) === v.license_plate) &&
          ![...ids].some(([id, plate]) => plate === v.license_plate && id !== v.id) &&
          !v.contract_id && !v.room_id && !v.building_id && !v.tenant_id && Number(v.parking_fee ?? 0) === 0);
      }
      for (const v of cars) {
        const filter = 'vehicles?id=eq.' + v.id + '&user_id=eq.' + owner + '&customer_id=eq.' + customerId +
          '&license_plate=eq.' + encodeURIComponent(String(v.license_plate)) + scope;
        const cleared = await page.request.patch(api + filter + '&contract_id=is.null&building_id=is.null&room_id=is.null&tenant_id=is.null', {
          headers, data: { deleted_at: new Date().toISOString() }, maxRedirects: 0,
        });
        check(cleared.ok());
      }
      check(!(await get(vehicles)).length);
      if (people.length) {
        const deleted = await page.request.post(api + 'rpc/soft_delete_customer', {
          headers, data: { p_customer_id: customerId }, maxRedirects: 0,
        });
        check(deleted.ok());
      }
      check(!(await get(customers)).length && !(await get(vehicles)).length);
      // A successful UI round trip must never rely on this recovery path.
      if (test.info().status === 'passed') check(!people.length && !cars.length);
    }
    check(!rejected);
  });
  return () => { check(customerId); return customerId; };
}

async function findWalkIn(page: Page, name: string) {
  await page.getByRole('tab', { name: 'Khách vãng lai', exact: true }).click();
  await page.getByPlaceholder('Tìm kiếm khách hàng...').fill(name);
  const row = page.getByRole('row').filter({ has: page.getByText(name, { exact: true }) });
  await expect(row).toHaveCount(1, { timeout: 20_000 });
  return row;
}
async function openEdit(page: Page, name: string, id: string) {
  await page.goto('/customers', { waitUntil: 'domcontentloaded' });
  const row = await findWalkIn(page, name);
  await row.locator('button:has(svg.lucide-pencil)').click();
  await page.waitForURL(u => u.pathname === '/customers/' + id + '/edit', { timeout: 20_000 });
  await expect(page.getByLabel('Họ tên khách *')).toHaveValue(name);
}

test('form KH: sửa / thêm / xoá xe inline ở chế độ Sửa', async ({ page }) => {
  test.setTimeout(180_000);
  const errs = trackConsoleErrors(page);
  const stamp = Date.now().toString().slice(-8);
  const name = `[E2E-VEH] KH ${stamp} ${randomUUID().slice(0, 8)}`;
  const plate1 = `59X-${stamp.slice(-5)}`;
  const plate2 = `59Y-${stamp.slice(-5)}`;

  const customerId = await setup(page, name, `09${stamp}`, plate1, plate2);

  // --- Tạo KH kèm 1 xe ---
  await page.goto('/customers', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('tab', { name: 'Khách vãng lai', exact: true })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('ihomecrm.selectedOrganizationId'))).toBe(demo);
  await page.locator('button.bg-green-600:has(svg.lucide-plus)').click();
  await page.waitForURL(/\/customers\/new$/);
  await page.getByPlaceholder('Nhập họ tên').fill(name);
  await page.getByPlaceholder('Nhập số điện thoại').fill(`09${stamp}`);
  await page.getByRole('button', { name: 'Thêm phương tiện' }).click();
  await page.getByPlaceholder('VD: Honda Wave').fill('Honda Wave');
  await page.getByPlaceholder('VD: Đen, Trắng, Đỏ').fill('Đỏ');
  await page.getByPlaceholder('VD: 59A-12345').fill(plate1);
  await page.getByRole('button', { name: 'Lưu', exact: true }).click();
  await page.waitForURL(/\/customers$/, { timeout: 30_000 });

  // --- Mở lại Sửa: xe cũ phải load lên đúng dữ liệu ---
  await openEdit(page, name, customerId());
  await expect(page.getByPlaceholder('VD: Honda Wave').first()).toHaveValue('Honda Wave', {
    timeout: 20_000,
  });
  await expect(page.getByPlaceholder('VD: Đen, Trắng, Đỏ').first()).toHaveValue('Đỏ');
  await expect(page.getByPlaceholder('VD: 59A-12345').first()).toHaveValue(plate1);

  // --- Sửa màu xe cũ + thêm 1 xe mới ---
  await page.getByPlaceholder('VD: Đen, Trắng, Đỏ').first().fill('Vàng cam');
  await page.getByRole('button', { name: 'Thêm phương tiện' }).click();
  await page.getByPlaceholder('VD: Honda Wave').nth(1).fill('Yamaha Sirius');
  await page.getByPlaceholder('VD: Đen, Trắng, Đỏ').nth(1).fill('Trắng');
  await page.getByPlaceholder('VD: 59A-12345').nth(1).fill(plate2);
  await page.getByRole('button', { name: 'Lưu', exact: true }).click();
  await page.waitForURL(/\/customers$/, { timeout: 30_000 });

  // Trang Phương tiện: xe cũ đổi màu, xe mới xuất hiện
  await page.goto('/vehicles', { waitUntil: 'domcontentloaded' });
  await page.getByPlaceholder('Tìm theo biển số, tên xe, khách hàng...').fill(name);
  await expect(page.getByText(plate1).first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('Vàng cam').first()).toBeVisible();
  await expect(page.getByText(plate2).first()).toBeVisible();
  await expect(page.getByText('Yamaha Sirius').first()).toBeVisible();

  // --- Gỡ 1 xe khỏi form ⇒ đúng xe đó bị xoá, xe kia còn nguyên ---
  await openEdit(page, name, customerId());
  const plateInputs = page.getByPlaceholder('VD: 59A-12345');
  await expect(plateInputs).toHaveCount(2, { timeout: 20_000 });
  // Danh sách xếp mới-nhất-trước, đừng giả định dòng đầu là xe nào.
  const removed = await plateInputs.first().inputValue();
  const kept = await plateInputs.nth(1).inputValue();
  expect([removed, kept].sort()).toEqual([plate1, plate2].sort());

  await page.getByRole('button', { name: 'Xoá phương tiện' }).first().click();
  await expect(plateInputs).toHaveCount(1);
  await page.getByRole('button', { name: 'Lưu', exact: true }).click();
  await page.waitForURL(/\/customers$/, { timeout: 30_000 });

  await page.goto('/vehicles', { waitUntil: 'domcontentloaded' });
  await page.getByPlaceholder('Tìm theo biển số, tên xe, khách hàng...').fill(name);
  await expect(page.getByText(kept).first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(removed)).toHaveCount(0);

  // --- Dọn: gỡ nốt xe còn lại rồi xoá KH ---
  await openEdit(page, name, customerId());
  await page.getByRole('button', { name: 'Xoá phương tiện' }).first().click();
  await page.getByRole('button', { name: 'Lưu', exact: true }).click();
  await page.waitForURL(/\/customers$/, { timeout: 30_000 });

  const owned = await findWalkIn(page, name);
  await owned.locator('button:has(svg.lucide-trash2)').click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText(name);
  const response = page.waitForResponse(r => r.request().method() === 'POST' &&
    new URL(r.url()).pathname === '/rest/v1/rpc/soft_delete_customer' &&
    r.request().postDataJSON().p_customer_id === customerId());
  await dialog.getByRole('button', { name: 'Xoá', exact: true }).click();
  expect((await response).ok()).toBe(true);
  await expect(owned).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByText(name, { exact: true })).toHaveCount(0, { timeout: 20_000 });

  expect(errs, `console errors: ${errs.join(' | ')}`).toEqual([]);
});
