import { expect, test, type Locator } from '@playwright/test';
import { login, trackConsoleErrors } from './auth';
import { cleanupTestInvoices, createTestInvoice } from '../support/ui-invoice-fixture';

const cancel = 'cancel_invoice_with_credit_v1';
const restore = 'restore_invoice_with_credit_v1';

test.afterEach(cleanupTestInvoices);

test('huỷ từ danh sách → hiện trong tab Đã huỷ → phục hồi (round-trip DEMO)', async ({ page }) => {
  test.setTimeout(180_000);
  const errors = trackConsoleErrors(page);
  await login(page, 'chunha');
  const invoice = await createTestInvoice(page, { month: '2098-11', rent: 200_000 });
  const original = await invoice.read();

  // Không để bộ lọc đổi trong lúc tải danh sách dẫn đến huỷ nhầm một hoá đơn khác.
  let armed: typeof cancel | typeof restore | undefined;
  let blocked = false;
  await page.route('**/rest/v1/rpc/**', route => {
    const request = route.request();
    const url = new URL(request.url());
    const rpc = url.pathname.split('/').pop();
    if (request.method() !== 'POST' || !rpc || !/(cancel|restore)_invoice/.test(rpc)) return route.continue();
    if (!armed || rpc !== armed || url.origin !== invoice.origin || request.postDataJSON()?.p_invoice_id !== invoice.id) {
      blocked = true;
      return route.abort('blockedbyclient');
    }
    armed = undefined;
    return route.continue();
  });

  await page.evaluate(({ month, number, buildingId }) => {
    sessionStorage.setItem('flt:invoices:filters', JSON.stringify({ building_id: buildingId, billing_month: month }));
    sessionStorage.setItem('flt:invoices:search', JSON.stringify(number));
  }, { month: invoice.month, number: invoice.number, buildingId: invoice.buildingId });
  await page.goto('/invoices', { waitUntil: 'domcontentloaded' });
  const row = page.locator('table tbody tr').filter({
    has: page.getByLabel('Chọn hoá đơn ' + invoice.number, { exact: true }),
  });
  const statusFilter = page.locator('button[data-ai-safe="invoices.list.invoice.status-filter"]');

  async function submit(button: Locator, action: typeof cancel | typeof restore) {
    await expect(button).toBeVisible({ timeout: 30_000 });
    const cancelling = action === cancel;
    page.once('dialog', async dialog => {
      const ok = dialog.type() === 'confirm' && (cancelling
        ? dialog.message().includes('Đã huỷ') && dialog.message().includes('phục hồi')
        : dialog.message().includes(invoice.number));
      if (ok) await dialog.accept();
      else await dialog.dismiss();
      expect(ok).toBe(true);
    });
    armed = action;
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'POST' && r.url() === invoice.origin + '/rest/v1/rpc/' + action),
      button.click(),
    ]);
    expect(response.ok()).toBe(true);
    const status = cancelling ? 'CANCELLED' : 'APPROVED';
    const receipt = await response.json();
    expect(receipt.noop).toBe(false);
    expect(receipt.invoice?.id).toBe(invoice.id);
    expect(receipt.invoice?.status).toBe(status);
    const message = (cancelling ? 'Đã huỷ hoá đơn ' : 'Đã khôi phục hoá đơn ') + invoice.number;
    await expect(page.getByText(message, { exact: true }).first()).toBeVisible();
    expect(await invoice.read()).toEqual({ ...original, status });
  }

  const cancelButton = row.locator('button.bg-red-100');
  await submit(cancelButton, cancel);
  await statusFilter.click();
  await page.getByRole('option', { name: 'Đã huỷ', exact: true }).click();
  await expect(row.getByText('Đã huỷ', { exact: true })).toBeVisible();
  await submit(row.locator('button.bg-amber-100'), restore);
  await statusFilter.click();
  await page.getByRole('option', { name: 'Đã duyệt', exact: true }).click();
  await expect(cancelButton).toBeVisible();
  await expect(row.getByText('Đã huỷ', { exact: true })).toHaveCount(0);
  expect(blocked).toBe(false);
  expect(errors.length, 'Có lỗi console khi huỷ hoặc phục hồi hoá đơn').toBe(0);
});
