import { expect, test, type Page } from '@playwright/test';
import { login, trackConsoleErrors } from './auth';
import { queryTestFixture, testPublicApi } from '../support/test-project-sql';
import { ciFixtureId } from '../support/financial-browser-room';
import { uuidLiteral } from '../../scripts/lib/v5-collection-harness.mjs';

// A dedicated TEST tenant owns both postings and retains their reversal history.
test('invoice partial collection -> Thu tiền contract form completes the same invoice', async ({ page }) => {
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
  await expect(dialog.locator('#amount')).toHaveValue(/^2[.,]?000[.,]?000$/);
  const second = collectResponse(page);
  await dialog.getByRole('button', { name: 'Ghi nhận thanh toán', exact: true }).click();
  await assertResponse(second);
  expect(await state(fixture.id)).toMatchObject({ paid_amount: 5239000, remaining_amount: 0, status: 'PAID', active: 2 });
  expect(errors, `Browser errors: ${errors.join(' | ')}`).toEqual([]);
});
