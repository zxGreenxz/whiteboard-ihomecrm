import { test, expect } from '@playwright/test';
import { ciFixtureId } from '../support/financial-browser-room';
import { login, trackConsoleErrors } from './auth';

// Tòa ảo thuộc tổ chức DEMO riêng, do runner TEST cấp. Đối chiếu với chính dữ liệu ứng dụng tải.
test('loc-thu-chi-chon-duoc-toa-ao', async ({ page }) => {
  const org = ciFixtureId('FLEET_CI_FINANCE_ORG_ID');
  const building = ciFixtureId('FLEET_CI_ACCOUNTING_BUILDING');
  const errs = trackConsoleErrors(page);

  await login(page, 'chunha');
  const [response] = await Promise.all([
    page.waitForResponse(r => {
      const url = new URL(r.url());
      return r.request().method() === 'GET' && url.origin === 'https://' + process.env.TEST_SUPABASE_REF + '.supabase.co'
        && url.pathname === '/rest/v1/buildings' && !url.searchParams.has('is_virtual')
        && url.searchParams.get('select')?.includes('area_links:area_buildings') === true;
    }, { timeout: 30_000 }),
    page.goto('/income-expense', { waitUntil: 'domcontentloaded' }),
  ]);
  expect(response.status()).toBe(200);
  const rows = await response.json() as {id: string; name: string; organization_id: string; is_virtual: boolean}[];
  expect(rows.filter(r => r.name === 'Chung (Demo)')).toMatchObject([{
    id: building, organization_id: org, is_virtual: true,
  }]);

  const oLoc = page.getByRole('combobox', { name: 'Chọn toà nhà' }).first();
  await expect(oLoc).toBeVisible({ timeout: 20_000 });
  await oLoc.click();

  await page.getByPlaceholder('Tìm toà nhà...').fill('Chung');
  await expect(page.getByRole('option', { name: 'Chung (Demo)', exact: true })).toBeVisible({
    timeout: 15_000,
  });

  // Chọn thật để chắc bộ lọc nhận giá trị, không chỉ hiện trong danh sách.
  await page.getByRole('option', { name: 'Chung (Demo)', exact: true }).click();
  await expect(oLoc).toContainText('Chung (Demo)');

  expect(errs, `console: ${errs.join(' | ')}`).toEqual([]);
});
