import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { laWebTest, login, trackConsoleErrors } from './auth';
import { installCustomerAddressCatalog } from '../support/customer-address-catalog';
import { testPublicApi } from '../support/test-project-sql';

async function findWalkInCustomer(page: Page, name: string) {
  await page.getByRole('tab', { name: 'Khách vãng lai', exact: true }).click();
  await page.getByPlaceholder(/Tìm/i).first().fill(name);
  const row = page.getByRole('row').filter({ has: page.getByText(name, { exact: true }) });
  await expect(row).toHaveCount(1, { timeout: 20_000 });
  return row;
}

async function archiveFixture(page: Page, name: string, customerId: string, plate: string) {
  await page.goto('/customers');
  const row = await findWalkInCustomer(page, name);
  await row.locator('button:has(svg.lucide-pencil)').click();
  await page.waitForURL(url => url.pathname === `/customers/${customerId}/edit`);
  // The edit page mounts the form only after both the customer and vehicle reads succeed.
  await expect(page.getByLabel('Họ tên khách *')).toHaveValue(name);
  const remove = page.getByRole('button', { name: 'Xoá phương tiện' });
  await expect(remove).toHaveCount(1);
  await expect(page.getByPlaceholder('VD: 59A-12345')).toHaveValue(plate);
  await remove.click();
  await page.getByRole('button', { name: 'Lưu', exact: true }).click();
  await page.waitForURL(/\/customers\/?$/);
  const ownedRow = await findWalkInCustomer(page, name);
  await ownedRow.locator('button:has(svg.lucide-trash-2)').click();
  const confirmation = page.getByRole('alertdialog');
  await expect(confirmation).toContainText(name);
  const deleted = page.waitForResponse(res => res.request().method() === 'POST' &&
    new URL(res.url()).pathname === '/rest/v1/rpc/soft_delete_customer' &&
    res.request().postDataJSON().p_customer_id === customerId);
  await confirmation.getByRole('button', { name: 'Xoá', exact: true }).click();
  expect((await deleted).ok()).toBe(true);
  await expect(ownedRow).toHaveCount(0);
}

/**
 * Dialog "KHÁCH HÀNG" mở từ luồng chọn khách của hợp đồng (Tạo HĐ → Chọn khách
 * → Tạo mới): mục "2. THÔNG TIN XE" trước đây có nút "+ Thêm xe" chết — bấm
 * không ra dòng nào. Bài này chốt: bấm ra đủ 4 ô và xe lưu được cùng khách.
 *
 * Tự dọn: xoá KH vừa tạo (và xe theo nó) ở cuối bài. Chỉ ghi org DEMO.
 */

test('dialog KH trong luồng HĐ: thêm xe ra dòng nhập + lưu được', async ({ page }) => {
  test.setTimeout(180_000);
  const errs = trackConsoleErrors(page);
  if (!laWebTest()) throw new Error('Tạo khách kèm xe yêu cầu web TEST.');
  await installCustomerAddressCatalog(page);
  const journal = process.env.FLEET_CUSTOMER_VEHICLE_JOURNAL;
  if (!journal) throw new Error('Cần fixture khách và xe của runner TEST.');
  const {name, phone, plate, ownerId, organizationId} = JSON.parse(readFileSync(join(journal, 'scope.json'), 'utf8'));
  const demo = 'dddd0000-0000-4000-8000-000000000001';
  expect(organizationId).toBe(demo);
  expect(ownerId).toBeTruthy();
  expect(ownerId).toBe(process.env.FLEET_USER_ID_CHUNHA);
  const origin = testPublicApi().url;
  let customerId: string | undefined;
  await page.route(url => ['/rest/v1/customers','/rest/v1/vehicles'].includes(url.pathname), async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort('blockedbyclient');
    if (request.method() !== 'POST') return route.continue();
    const body = request.postDataJSON();
    if (url.pathname === '/rest/v1/customers') {
      if (body.full_name !== name || body.phone !== phone || body.organization_id !== demo || body.user_id !== ownerId ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(body.id)) {
        await route.abort('blockedbyclient');
        throw new Error('Unexpected TEST customer write');
      }
      customerId = body.id;
      writeFileSync(join(journal,'customer.'+customerId),'',{flag:'wx'});
    } else {
      const row = Array.isArray(body) && body.length === 1 ? body[0] : undefined;
      if (!customerId || row?.customer_id !== customerId || row.organization_id !== demo || row.user_id !== ownerId ||
          row.license_plate !== plate || row.vehicle_name !== 'SH Mode' || row.color !== 'Nâu' || row.vehicle_type !== 'MOTORBIKE') {
        await route.abort('blockedbyclient');
        throw new Error('Unexpected TEST vehicle write');
      }
      writeFileSync(join(journal,'vehicle.'+customerId),'',{flag:'wx'});
    }
    await route.continue();
  });

  await login(page, 'chunha');
  await page.goto('/contracts');

  // Tạo HĐ → dialog HĐ
  await page.locator('button.bg-green-500').first().click();
  const contractDialog = page.getByRole('dialog').first();
  await expect(contractDialog).toBeVisible({ timeout: 20_000 });

  // Mở bảng chọn khách rồi bấm "Tạo mới"
  await page.getByRole('button', { name: /Chọn khách|Thêm khách/ }).first().click();
  await page.getByRole('button', { name: 'Tạo mới' }).click();

  // Dialog HĐ cũng có chữ "KHÁCH HÀNG" → khoá theo dòng mô tả riêng của dialog này.
  const custDialog = page
    .getByRole('dialog')
    .filter({ hasText: 'Nhập thông tin khách hàng cho hệ thống quản lý' });
  await expect(custDialog.getByText('2. THÔNG TIN XE')).toBeVisible({ timeout: 20_000 });

  // Bấm thêm xe → phải hiện đủ 4 ô (loại/dòng/màu/biển số)
  await custDialog.getByRole('button', { name: 'Thêm phương tiện' }).click();
  await expect(custDialog.getByPlaceholder('VD: Honda Wave')).toBeVisible();
  await expect(custDialog.getByPlaceholder('VD: Đen, Trắng, Đỏ')).toBeVisible();
  await expect(custDialog.getByPlaceholder('VD: 59A-12345')).toBeVisible();
  await expect(custDialog.getByText('Loại phương tiện')).toBeVisible();

  // Điền KH + xe rồi lưu
  await custDialog.getByLabel('Họ tên khách *').fill(name);
  await custDialog.getByLabel('Số điện thoại *').fill(phone);
  await custDialog.getByPlaceholder('VD: Honda Wave').fill('SH Mode');
  await custDialog.getByPlaceholder('VD: Đen, Trắng, Đỏ').fill('Nâu');
  await custDialog.getByPlaceholder('VD: 59A-12345').fill(plate);
  await custDialog.getByRole('button', { name: 'Lưu', exact: true }).click();
  await expect(custDialog).toHaveCount(0, { timeout: 30_000 });
  if (!customerId) throw new Error('Thiếu mã khách TEST vừa tạo.');
  await page.goto('/vehicles');
  await page.getByPlaceholder(/Tìm/i).first().fill(plate);
  const vehicle = page.getByRole('row').filter({ hasText: plate }).filter({ hasText: name });
  await expect(vehicle).toHaveCount(1, { timeout: 20_000 });
  await expect(vehicle).toContainText('SH Mode');
  await expect(vehicle).toContainText('Nâu');
  await archiveFixture(page, name, customerId, plate);

  expect(errs, `console errors: ${errs.join(' | ')}`).toEqual([]);
});
