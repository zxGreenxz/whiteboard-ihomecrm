import { expect, test, type Page } from '@playwright/test';
import { laWebTest, login, trackConsoleErrors } from './auth';

interface ScopeRoom { id: string; building: string; buildingName: string; name: string }
interface ScopeFixture { org: string; maker: string; book: string; bookName: string; deposit: string; ordinary: string; rooms: ScopeRoom[] }
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

function target() {
  const web = new URL(process.env.FLEET_BASE_URL ?? '');
  const local = process.env.FLEET_DISPOSABLE_DEPOSIT_API;
  if (local) {
    const api = new URL(local);
    expect([web.hostname, api.hostname]).toEqual(['127.0.0.1', '127.0.0.1']);
    return { web: web.origin, api: api.origin };
  }
  expect(laWebTest()).toBe(true);
  expect(process.env.TEST_ENV_ONLY).toBe('1');
  expect(process.env.TEST_SUPABASE_REF).toBe('hzulujxgonszuleqticb');
  return { web: web.origin, api: 'https://hzulujxgonszuleqticb.supabase.co' };
}

async function openForm(page: Page) {
  const f: ScopeFixture = JSON.parse(process.env.FLEET_DEPOSIT_BUILDING_SCOPE ?? '{}');
  expect(f.org).toMatch(uuid);
  expect(f.maker).toBe(process.env.FLEET_USER_ID_DEPOSIT_MAKER);
  expect(f.book).toMatch(uuid);
  expect(f.rooms).toHaveLength(4);
  const { web, api } = target();
  const errors = trackConsoleErrors(page);
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const u = new URL(route.request().url());
    if (/^\/(auth|rest|storage|functions)\/v1\//.test(u.pathname) && u.origin !== api) return route.abort();
    if (!['GET', 'HEAD', 'OPTIONS'].includes(route.request().method()) && u.origin !== web && u.origin !== api) return route.abort();
    return route.continue();
  });
  await page.addInitScript(org => localStorage.setItem('ihomecrm.selectedOrganizationId', org), f.org);
  await login(page, 'quanly');
  await page.goto('/income-expense');
  await page.getByRole('button', { name: 'Thêm phiếu' }).click();
  await page.getByRole('menuitem', { name: 'Thêm phiếu lẻ' }).click();
  const form = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Thêm phiếu thu/chi', exact: false }) });
  await expect(form).toBeVisible();
  return { f, form, api, errors };
}

type Form = Awaited<ReturnType<typeof openForm>>['form'];
async function choose(page: Page, form: Form, label: RegExp, option: string) {
  await form.getByRole('combobox', { name: label }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

async function addItem(page: Page, form: Form, name: string) {
  await form.getByRole('button', { name: 'Thêm hạng mục' }).click();
  await page.getByRole('checkbox', { name, exact: true }).click();
  await page.getByRole('button', { name: 'Xác nhận', exact: true }).click();
}

for (const [index, label] of [[1, 'chỉ có quyền lập phiếu xuyên tòa'], [2, 'chỉ có quyền xem tòa']] as const) {
  test('Chặn thu cọc khi ' + label, async ({ page }) => {
    const { f, form, errors, api } = await openForm(page);
    const room = f.rooms[index];
    await choose(page, form, /^Tòa nhà/, room.buildingName);
    await choose(page, form, /^Phòng/, room.name);
    await choose(page, form, /^Sổ quỹ/, f.bookName);
    await form.getByRole('textbox', { name: /Tên phiếu thu/ }).fill('Cọc từ chối ' + f.org);
    await form.getByRole('textbox', { name: 'Người gửi' }).fill('Khách thử phạm vi');
    const writes: string[] = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (request.method() === 'POST' && /\/rpc\/(create_deposit_income_v1|create_income_expense_v1|ie_compat_insert_v2)$/.test(path)) writes.push(path);
    });
    const permission = index === 2 ? page.waitForResponse(response => response.url() === api + '/rest/v1/rpc/can_create_deposit_income_v1'
      && response.request().postDataJSON()?.p_building_id === room.building
      && response.request().postDataJSON()?.p_account_id === f.book) : undefined;
    await addItem(page, form, f.deposit);
    await form.getByRole('textbox', { name: 'Số tiền' }).first().fill('150000');
    if (permission) {
      const decision = await permission;
      expect(decision.status()).toBe(200);
      expect(await decision.json()).toBe(false);
    }
    const issue = form.getByRole('alert').filter({ hasText: 'Bạn cần quyền xem tòa và lập phiếu tại tòa này để thu cọc' });
    await expect(issue).toBeVisible();
    await expect(form.getByRole('button', { name: 'Lưu', exact: true })).toBeDisabled();
    await form.getByRole('combobox', { name: /^Tòa nhà/ }).click();
    await expect(page.getByRole('option', { name: f.rooms[0].buildingName, exact: true })).toBeVisible();
    await expect(page.getByRole('option', { name: f.rooms[1].buildingName, exact: true })).toHaveCount(0);
    await expect(page.getByRole('option', { name: f.rooms[2].buildingName, exact: true })).toBeVisible();
    await expect(page.getByRole('option', { name: f.rooms[3].buildingName, exact: true })).toBeVisible();
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
}

for (const scenario of [
  { title: 'Thu cọc ở tòa được xem và được lập phiếu', roomIndex: 0, deposit: true, prefix: 'Cọc ', amount: 150000 },
  { title: 'Thu thường ở tòa chỉ có quyền lập phiếu xuyên tòa', roomIndex: 1, deposit: false, prefix: 'Thu thường ', amount: 100000 },
  { title: 'Thu cọc qua quyền xem và lập tại tòa không được phân công trực tiếp', roomIndex: 3, deposit: true, prefix: 'Cọc qua quyền ', amount: 175000 },
]) {
  test(scenario.title, async ({ page }) => {
    const { f, form, api, errors } = await openForm(page);
    const { roomIndex, deposit, prefix, amount } = scenario;
    const room = f.rooms[roomIndex];
    const name = prefix + f.org;
    await choose(page, form, /^Tòa nhà/, room.buildingName);
    await choose(page, form, /^Phòng/, room.name);
    await choose(page, form, /^Sổ quỹ/, f.bookName);
    await form.getByRole('textbox', { name: /Tên phiếu thu/ }).fill(name);
    const permission = deposit ? page.waitForResponse(response => response.url() === api + '/rest/v1/rpc/can_create_deposit_income_v1'
      && response.request().postDataJSON()?.p_building_id === room.building
      && response.request().postDataJSON()?.p_account_id === f.book) : undefined;
    await addItem(page, form, deposit ? f.deposit : f.ordinary);
    if (permission) {
      const decision = await permission;
      expect(decision.status()).toBe(200);
      expect(await decision.json()).toBe(true);
    }
    await form.getByRole('textbox', { name: 'Số tiền' }).first().fill(String(amount));
    await form.getByRole('textbox', { name: 'Người gửi' }).fill('Khách thử phạm vi');
    if (deposit) await expect(form.getByText('Phiếu này mở lượt giữ chỗ mới.', { exact: false })).toBeVisible();
    const pending = page.waitForResponse(response => {
      const path = new URL(response.url());
      const writer = deposit ? path.pathname === '/rest/v1/rpc/create_deposit_income_v1'
        : /^\/rest\/v1\/rpc\/(create_income_expense_v1|ie_compat_insert_v2)$/.test(path.pathname);
      return path.origin === api && writer && response.request().method() === 'POST' && (deposit || response.ok());
    });
    await form.getByRole('button', { name: 'Lưu', exact: true }).click();
    const result = await pending;
    expect(result.status()).toBe(200);
    if (deposit) {
      const args = result.request().postDataJSON();
      expect(args).toMatchObject({ p_organization_id: f.org, p_row: { room_id: room.id, building_id: room.building, account_id: f.book } });
      const receipt = await result.json();
      expect(receipt.id).toMatch(uuid);
      expect(receipt.reservation_id).toMatch(uuid);
      expect(receipt.approval_status).toBe('APPROVED');
    }
    await expect(form).toBeHidden();
    expect(errors).toEqual([]);
  });
}
