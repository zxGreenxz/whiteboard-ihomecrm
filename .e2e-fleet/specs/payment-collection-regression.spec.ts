import { expect, test, type Page } from '@playwright/test';
import { login, trackConsoleErrors } from './auth';
import { queryTestFixture, testPublicApi } from '../support/test-project-sql';
import { ciFixtureId } from '../support/financial-browser-room';
import { uuidLiteral } from '../../scripts/lib/v5-collection-harness.mjs';

// A dedicated TEST tenant owns both postings and retains their reversal history.
test('invoice partial collection -> Thu tiền keypad completes the same invoice', async ({ page }) => {
  test.setTimeout(240_000);
  const org = ciFixtureId('FLEET_CI_FINANCE_ORG_ID');
  const fixture = JSON.parse(process.env.FLEET_KEYPAD_INVOICE ?? '{}') as {
    org: string; id: string; building: string; month: string; room: string; marker: string;
  };
  expect(fixture.org).toBe(org);
  expect(fixture.building).toBe(process.env.FLEET_CI_ACCOUNTING_BUILDING);
  expect(fixture.month).toMatch(/^\d{4}-(0[1-9]|1[0-2])$/);
  const fixtureInvoiceId = fixture.id, marker = fixture.marker;
  const projectRef = new URL(testPublicApi().url).hostname.split('.')[0];
  const errors = trackConsoleErrors(page);
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/rest/v1/rpc/record_invoice_collection_v5', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const request = route.request();
    if (new URL(request.url()).origin !== `https://${projectRef}.supabase.co` || request.postDataJSON().p_invoice_id !== fixtureInvoiceId) {
      errors.push('Blocked collection outside exact fixture scope');
      return route.abort('blockedbyclient');
    }
    await route.continue();
  });
  const observedRefs = new Set<string>();
  page.on('request', request => {
    const match = /^https:\/\/([a-z0-9]+)\.supabase\.co\//.exec(request.url());
    if (match) observedRefs.add(match[1]);
  });
  const state = async (id: string) => (await queryTestFixture(`SELECT i.paid_amount::integer AS paid_amount,
    i.remaining_amount::integer AS remaining_amount, i.status, (SELECT count(*)::integer FROM public.invoice_payment_collections c
    WHERE c.invoice_id=i.id AND c.organization_id=i.organization_id AND c.status='ACTIVE') AS active
    FROM public.invoices i WHERE i.id=${uuidLiteral(id)} AND i.organization_id=${uuidLiteral(org)}`,true))[0];
  const collectResponse = (currentPage: Page) => currentPage.waitForResponse(response =>
    response.request().method() === 'POST' && /\/rpc\/record_invoice_collection_v5\b/.test(response.url()), { timeout: 45_000 });
  const ids = new Set<string>();
  const assertResponse = async (pending: ReturnType<typeof collectResponse>) => {
    const response = await pending;
    expect(response.status()).toBe(200);
    const body = await response.json();
    expect(body.invoice_id).toBe(fixtureInvoiceId);
    expect(body.collection_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(ids.has(body.collection_id)).toBe(false);
    ids.add(body.collection_id);
  };
  await login(page, 'chunha');
  expect([...observedRefs]).toEqual([projectRef]);
  expect(await state(fixtureInvoiceId)).toMatchObject({ paid_amount: 0, remaining_amount: 5239000, active: 0 });
  // Giả lập hai phản hồi chỉ đọc trong tab này. Giữ nguyên cờ của dự án TEST.
  // Hai lần ghi thật và dọn phiếu dưới đây vẫn dùng duy nhất hợp đồng của fixture.
  await test.step('Xem phần chia khi bấm ở tờ mới, không gửi lệnh thu', async () => {
    const flagRead = '**/rest/v1/rpc/get_contract_collection_flags_v1';
    const debtRead = '**/rest/v1/rpc/contract_collection_debts_v1';
    const write = '**/rest/v1/rpc/record_invoice_collection_v5';
    const [year, month] = fixture.month.split('-').map(Number);
    const previous = (month === 1 ? year - 1 : year) + '-' + String(month === 1 ? 12 : month - 1).padStart(2, '0');
    const [row] = await queryTestFixture(`SELECT contract_id FROM public.invoices
      WHERE id=${uuidLiteral(fixture.id)} AND organization_id=${uuidLiteral(org)}`, true);
    expect(row.contract_id).toBeTruthy();
    let writes = 0;
    const guard = async (route: import('@playwright/test').Route) => { writes++; await route.abort(); };
    await page.route(write, guard);
    await page.route(flagRead, route => route.fulfill({ json: [{ organization_id: org, enabled: true }] }));
    await page.route(debtRead, route => route.fulfill({ json: [
      { contract_id: row.contract_id, invoice_id: '00000000-0000-4000-8000-000000000091',
        billing_month: previous, outstanding: 1800000, paid_amount: 0, total_amount: 1800000, deposit_remaining: 320000 },
      { contract_id: row.contract_id, invoice_id: fixture.id, billing_month: fixture.month,
        outstanding: 5239000, paid_amount: 0, total_amount: 5239000, deposit_remaining: 0 },
    ] }));
    try {
      await page.goto(`/invoices/${fixture.id}`);
      await expect(page.getByText(/trong đó tiền cọc 320.000 đ/).first()).toBeVisible();
      await page.getByRole('button', { name: 'Ghi nhận thanh toán', exact: true }).click();
      const preview = page.getByRole('dialog').filter({ hasText: 'Trừ tháng cũ trước' });
      await preview.locator('#amount').fill('2000000');
      await expect(preview.getByRole('cell', { name: '1.800.000 đ', exact: true })).toBeVisible();
      await expect(preview.getByRole('cell', { name: '200.000 đ', exact: true })).toBeVisible();
      await expect(preview.getByRole('cell', { name: '5.039.000 đ', exact: true })).toBeVisible();
      expect(writes).toBe(0);
    } finally {
      await page.unroute(flagRead);
      await page.unroute(debtRead);
      await page.unroute(write, guard);
    }
  });
  await page.goto(`/invoices/${fixture.id}`);
  await page.getByRole('button', { name: 'Ghi nhận thanh toán', exact: true }).click();
  const dialog = page.getByRole('dialog').filter({
    has: page.getByRole('heading', { name: 'Ghi nhận thanh toán', exact: true }),
  });
  await expect(dialog.getByText('Sổ quỹ nhận *', { exact: true })).toBeHidden();
  await dialog.locator('#amount').fill('3239000');
  await dialog.locator('#notes').fill(marker);
  const first = collectResponse(page);
  await dialog.getByRole('button', { name: 'Ghi nhận thanh toán', exact: true }).click();
  await assertResponse(first);
  await expect(dialog).toBeHidden();
  expect(await state(fixture.id)).toMatchObject({ paid_amount: 3239000, remaining_amount: 2000000, active: 1 });

  await page.evaluate(({ building, billingMonth }) => {
    sessionStorage.setItem('flt:thu-tien:buildingId', JSON.stringify(building));
    sessionStorage.setItem('flt:thu-tien:month', JSON.stringify(billingMonth));
    sessionStorage.setItem('flt:thu-tien:time', JSON.stringify('all'));
    sessionStorage.setItem('flt:thu-tien:status', JSON.stringify('all'));
  }, { building: fixture.building, billingMonth: fixture.month });
  // Keep the signed-in CRM session while moving between its two collection
  // screens. The desktop invoice page exposes Thu tiền in its Finance sidebar.
  const sidebar = page.locator('aside:visible');
  await sidebar.hover();
  await sidebar.getByRole('link', { name: 'Thu tiền', exact: true }).click();
  await expect(page).toHaveURL(/\/thu-tien$/);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.hdr-period input[type="month"]')).toHaveValue(fixture.month);
  const cell = page.locator('.icell').filter({ has: page.getByText(fixture.room, { exact: true }) });
  await expect(cell).toHaveCount(1);
  await cell.getByRole('button', { name: 'THU', exact: true }).click();
  await expect(page.locator('.kp-amt')).toContainText('2.000.000');
  const second = collectResponse(page);
  await page.getByRole('button', { name: /^Thu đủ 2tr$/ }).click();
  await assertResponse(second);
  expect(await state(fixture.id)).toMatchObject({ paid_amount: 5239000, remaining_amount: 0, status: 'PAID', active: 2 });
  expect(errors, `Browser errors: ${errors.join(' | ')}`).toEqual([]);
});
