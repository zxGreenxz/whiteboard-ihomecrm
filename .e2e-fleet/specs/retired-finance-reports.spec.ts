import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { login, trackConsoleErrors } from './auth';

/**
 * Ba báo cáo Trung tâm tài chính, Phân tích tài chính, Tài khoản theo ngày đã gỡ 22/12/2026.
 * Chỉ đọc: menu không còn mục cũ, đường dẫn cũ chuyển đúng nơi, báo cáo còn lại vẫn mở.
 * Thay cho `business-performance.spec.ts`. Ma trận quyền nằm ở `retiredFinanceReports.test.tsx`.
 */
const PROFIT = '/reports/finance/profit-distribution';
const CASH_FLOW = '/reports/finance/cash-flow';
const OLD_ANALYSIS = ['/reports/finance/business-performance', '/reports/finance/analysis', '/report/finance/analysis'];
const OLD_CASHBOOK = ['/reports/finance/daily-cashbook', '/reports/finance/cash-book', '/report/finance/cashbook', '/cash-book'];
const REMAINING = [CASH_FLOW, PROFIT, '/reports/finance/payment-schedule', '/reports/finance/overpayment',
  '/reports/finance/deposits', '/reports/finance/ban-giao', '/reports/finance/thu-ban-giao'];
const OLD_LINK = OLD_ANALYSIS.concat(OLD_CASHBOOK).map((path) => `a[href^="${path}"]`).join(', ');

const pathname = (page: Page) => new URL(page.url()).pathname;
const shot = async (page: Page, info: TestInfo, name: string) =>
  info.attach(name, { body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png' });

async function expectReportOpen(page: Page, path: string) {
  await expect.poll(() => pathname(page), { message: `${path} phải ở lại đúng trang` }).toBe(path);
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await expect(page.locator('#root')).toContainText(/\S[\s\S]{40,}/);
  await expect(page.getByText(/Không tải được quyền|Chưa (tải|mở) được trang|^404$/)).toHaveCount(0);
  // Thiếu quyền thì trang chỉ bị đẩy về «/» sau khi đọc xong quyền, nên phải so lại đường dẫn.
  expect(pathname(page), `${path} bị chuyển đi sau khi tải quyền`).toBe(path);
}

for (const [device, viewport] of [['máy tính', { width: 1440, height: 900 }], ['điện thoại', { width: 390, height: 844 }]] as const) {
  test(`${device}: menu, đường dẫn cũ và bảy báo cáo còn lại`, async ({ page }, info) => {
    test.setTimeout(240_000);
    await page.setViewportSize(viewport);
    const errors = trackConsoleErrors(page);
    await login(page, 'chunha');

    await page.goto('/reports/finance');
    await expect(page.getByText('7 loại báo cáo')).toBeVisible();
    for (const path of REMAINING) await expect(page.locator(`main a[href="${path}"]`)).toHaveCount(1);
    await expect(page.locator(OLD_LINK)).toHaveCount(0);
    await shot(page, info, `trang-bao-cao-${viewport.width}`);

    // Nhóm menu đóng ở trang tổng hợp và không dựng mục con, nên phải mở rồi mới kiểm vắng mục cũ.
    if (device === 'điện thoại') await page.getByRole('button', { name: 'Mở menu' }).click();
    await page.getByRole('button', { name: 'Báo cáo tài chính' }).click();
    const menu = page.getByRole('navigation').filter({ has: page.locator(`a[href="${CASH_FLOW}"]`) });
    await expect(menu.locator(`a[href="${PROFIT}"]`)).toBeVisible();
    await expect(page.locator(OLD_LINK)).toHaveCount(0);
    await menu.locator('a[href="/reports/finance/deposits"]').scrollIntoViewIfNeeded();
    await shot(page, info, `menu-${viewport.width}`);

    for (const path of OLD_ANALYSIS) {
      await page.goto(path);
      await expect.poll(() => pathname(page), { message: path }).toBe(PROFIT);
    }
    for (const path of OLD_CASHBOOK) {
      await page.goto(path);
      await expect.poll(() => pathname(page), { message: path }).toBe(CASH_FLOW);
    }
    for (const path of REMAINING) {
      await page.goto(path);
      await expectReportOpen(page, path);
      await shot(page, info, `${path.split('/').pop()}-${viewport.width}`);
    }
    expect(errors, `Lỗi console: ${errors.join(' | ')}`).toHaveLength(0);
  });
}

test('quản lý toà mở đường dẫn cũ không kẹt ở trang đã gỡ', async ({ page }, info) => {
  await login(page, 'quanly');
  for (const path of [OLD_ANALYSIS[0]!, OLD_ANALYSIS[1]!, OLD_CASHBOOK[0]!]) {
    await page.goto(path);
    await expect.poll(() => pathname(page), { message: path }).not.toBe(path);
    expect([PROFIT, CASH_FLOW, '/', '/my-day']).toContain(pathname(page));
    info.annotations.push({ type: 'đích', description: `${path} → ${pathname(page)}` });
  }
});
