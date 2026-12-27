import { test, expect, type Request } from '@playwright/test';
import { USERS, login } from './auth';
import { isContractListRead, listReadRows, readRpcAllowlist, uiPreferenceFakeBody } from '../support/read-rpc-allowlist';

const TEST_HOST = 'hzulujxgonszuleqticb.supabase.co';
const DEMO_ORG = 'dddd0000-0000-4000-8000-000000000001';
// Readers needed by login landing, shell, list and contract detail (shared module).
// No assertions against dashboard money; no writer RPC is forwarded.
const READ_RPC = readRpcAllowlist('dashboard', 'contracts');
type CreditPermissions = {
  __superadmin?: boolean;
  excess_amounts?: { view?: boolean | { org_wide: boolean; building_ids: string[] } };
};
const isId = (value: unknown): value is string => typeof value === 'string'
  && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const deletionKnown = (value: unknown) => value === null
  || (typeof value === 'string' && Number.isFinite(Date.parse(value)));

test('TEST DEMO: returned contract mobile status loads from existing readers without writes', async ({ page, context }, testInfo) => {
  expect(process.env.FLEET_BASE_URL).toBe('http://127.0.0.1:5197');
  await page.setViewportSize({ width: 390, height: 844 });
  await context.addInitScript(org => localStorage.setItem('ihomecrm.selectedOrganizationId', org), DEMO_ORG);
  const blocked: string[] = [];
  const returnedIds = new Set<string>();
  const creditReads: Request[] = [];
  let creditContract: Promise<string | null> | undefined;
  const errors: string[] = [];
  let observedTest = false;
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const block = async () => { blocked.push(`${method} ${url.hostname}${url.pathname}`); await route.abort('blockedbyclient'); };
    if (url.hostname.endsWith('.supabase.co')) {
      if (url.hostname !== TEST_HOST) return block();
      observedTest = true;
      if (url.pathname.startsWith('/functions/')) return block();
      if (url.pathname === '/rest/v1/rpc/get_customer_credit_balance_v1' && !['POST', 'OPTIONS'].includes(method)) return block();
      if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return route.continue();
      if (url.pathname === '/auth/v1/token' && method === 'POST') {
        const grant = url.searchParams.get('grant_type');
        const body = request.postDataJSON();
        if (grant === 'refresh_token' || (grant === 'password' && body.email === USERS.chunha)) {
          return route.continue();
        }
      }
      const rpc = url.pathname.match(/^\/rest\/v1\/rpc\/([^/]+)$/)?.[1];
      if (rpc === 'set_my_ui_preference' && method === 'POST') {
        // App ghi nhớ công ty đã chọn lên hồ sơ; trả lời giả để lượt chỉ-đọc không ghi vào TEST.
        const fake = uiPreferenceFakeBody(request, DEMO_ORG);
        return fake ? route.fulfill({ status: 200, contentType: 'application/json', body: fake }) : block();
      }
      // ContractInfoTab → CustomerCreditRefund đọc số dư riêng hợp đồng đang mở.
      // Chỉ cho đúng hợp đồng đã thanh lý thuộc DEMO trong danh sách vừa nhận.
      if (rpc === 'get_customer_credit_balance_v1' && readRpcAllowlist('invoices').has(rpc) && method === 'POST') {
        const body = request.postDataJSON();
        const id = body?.p_contract_id;
        if (!returnedIds.has(id) || Object.keys(body).length !== 1 ||
          page.url() !== process.env.FLEET_BASE_URL + '/contracts/' + id) return block();
        creditReads.push(request);
        // A forbidden attempt fails the test even though it never reaches TEST.
        if ((await creditContract) !== id) return block();
        return route.continue();
      }
      if (rpc && READ_RPC.has(rpc) && method === 'POST') {
        const body = request.postDataJSON();
        if (body?.p_organization_id && body.p_organization_id !== DEMO_ORG) return block();
        if (body?.p_org && body.p_org !== DEMO_ORG) return block();
        return route.continue();
      }
      return block();
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) return block();
    return route.continue();
  });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await login(page, 'chunha');
  const [permissionResponse] = await Promise.all([
    page.waitForResponse(response => {
      const url = new URL(response.url()), request = response.request();
      return url.origin === `https://${TEST_HOST}` && url.pathname === '/rest/v1/rpc/get_my_permissions_v2'
        && request.method() === 'POST' && request.postDataJSON()?.p_org === DEMO_ORG
        && new URL(page.url()).pathname === '/contracts';
    }),
    page.goto('/contracts'),
  ]);
  expect(permissionResponse.status()).toBe(200);
  const permissions: CreditPermissions = await permissionResponse.json();
  expect(!!permissions && typeof permissions === 'object' && !Array.isArray(permissions)).toBe(true);
  const returned = page.waitForResponse(response => new URL(response.url()).hostname === TEST_HOST
    && isContractListRead(response.request(), { stat: 'TERMINATED' }));
  await page.getByRole('button', { name: /Đã thanh lý/ }).click();
  const result = await returned;
  expect(result.ok()).toBe(true);
  const records = await listReadRows(result);
  test.skip(records.length === 0, 'TEST DEMO không có hợp đồng TERMINATED có sẵn; không seed giao dịch.');
  for (const row of records) {
    if (row.organization_id === DEMO_ORG && row.status === 'TERMINATED' && typeof row.id === 'string') returnedIds.add(row.id);
  }
  await expect(page.locator('.rowlist .ctr').first()).toBeVisible();
  // Mobile sorts the list by building and room. Bind the detail to the clicked route
  // and the returned DEMO rows, never to the first row in the server's ordering.
  creditContract = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.origin === `https://${TEST_HOST}` && url.pathname === '/rest/v1/contracts'
      && response.request().method() === 'GET' && url.searchParams.get('id') === 'eq.' + new URL(page.url()).pathname.split('/').at(-1)
      && !!url.searchParams.get('select')?.includes('room:rooms');
  }).then(async response => {
    expect(response.status()).toBe(200);
    const params = new URL(response.url()).searchParams;
    const id = new URL(page.url()).pathname.split('/').at(-1)!;
    expect(isId(id) && returnedIds.has(id) && page.url() === process.env.FLEET_BASE_URL + '/contracts/' + id).toBe(true);
    expect(params.get('id') === 'eq.' + id).toBe(true);
    // Check the embedded columns even when RLS returns a null relation.
    const select = (params.get('select') ?? '').replace(/\s/g, '');
    const building = /building:buildings[^(]*\(([^()]*)\)/;
    const roomFields = select.replace(building, '').match(/room:rooms[^(]*\(([^()]*)\)/)?.[1].split(',');
    expect(roomFields).toEqual(expect.arrayContaining(['id', 'building_id', 'deleted_at']));
    expect(select.match(building)?.[1].split(',')).toEqual(expect.arrayContaining(['id', 'organization_id', 'deleted_at']));

    const contract = await response.json();
    expect(contract.id === id && contract.organization_id === DEMO_ORG && contract.status === 'TERMINATED').toBe(true);
    expect(deletionKnown(contract.deleted_at)).toBe(true);
    expect(contract.room_id === null || isId(contract.room_id)).toBe(true);
    expect(contract.room_id === records.find(row => row.id === id)?.room_id).toBe(true);
    const room = contract.room;
    if (room === null) return null;
    expect(isId(room?.id) && room.id === contract.room_id && isId(room.building_id)).toBe(true);
    expect(deletionKnown(room.deleted_at)).toBe(true);
    const site = room.building;
    if (site === null) return null;
    expect(site?.id === room.building_id && site.organization_id === DEMO_ORG).toBe(true);
    expect(deletionKnown(site.deleted_at)).toBe(true);
    if (contract.deleted_at !== null || room.deleted_at !== null || site.deleted_at !== null) return null;

    const view = permissions.excess_amounts?.view;
    const allowed = permissions.__superadmin === true || view === true || (view && typeof view === 'object'
      && (view.org_wide === true || (Array.isArray(view.building_ids) && view.building_ids.includes(site.id))));
    return allowed ? id : null;
  });
  const [expectedCredit] = await Promise.all([creditContract, page.locator('.rowlist .ctr').first().click()]);
  await expect(page).toHaveURL(/\/contracts\/[0-9a-f-]+$/);
  const status = page.getByRole('region', { name: 'Trạng thái sau trả phòng', exact: true });
  await expect(status).toBeVisible();
  await expect(status.getByRole('status')).toHaveCount(0, { timeout: 30_000 });
  await expect(status.getByRole('alert')).toHaveCount(0);
  await expect(status.getByText('Khách đã trả phòng', { exact: true })).toBeVisible();
  await expect(status).toContainText(/Chưa chốt quyết toán|Không còn khoản nào treo|Nợ hoá đơn|Chưa hoàn khách|Thiếu cọc|Phiếu .* chờ xử lý/);
  if (await status.getByText('Chưa chốt quyết toán', { exact: true }).count()) {
    await expect(status.getByText('Không còn khoản nào treo', { exact: true })).toHaveCount(0);
  }
  expect(await page.evaluate(() => localStorage.getItem('ihomecrm.selectedOrganizationId'))).toBe(DEMO_ORG);
  await status.screenshot({ path: testInfo.outputPath('mobile-return-status-loaded.png') });
  await page.screenshot({ path: testInfo.outputPath('mobile-return-detail-loaded.png') });
  if (expectedCredit === null) expect(creditReads.length, 'Archived, missing or unauthorized credit scope').toBe(0);
  else await expect.poll(() => creditReads.length, { message: 'Missing credit read for eligible contract' }).toBeGreaterThan(0);
  for (const request of creditReads) {
    const response = await request.response();
    expect(response?.status(), 'Customer credit must return HTTP 200').toBe(200);
    expect(await response?.finished()).toBeNull();
    expect(request.failure()).toBeNull();
  }
  expect(observedTest).toBe(true);
  expect(blocked).toEqual([]);
  expect(errors).toEqual([]);
});
