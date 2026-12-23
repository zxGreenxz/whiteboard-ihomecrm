import { expect, test } from '@playwright/test';
import { login, trackConsoleErrors } from './auth';

for (const role of ['chunha', 'quanly'] as const) {
  for (const phone of [false, true]) {
    const viewport = phone ? { width: 390, height: 844 } : { width: 1440, height: 900 };
    test(`Trang chủ ${role} ${viewport.width}px và dấu trang /dashboard`, async ({ page }, info) => {
      await page.setViewportSize(viewport);
      const errors = trackConsoleErrors(page);
      page.on('pageerror', (error) => errors.push(error.message));
      // Tài khoản DEMO mới sẽ hiện hướng dẫn. Giả lập cờ đã xem để không ghi cài đặt khi đóng.
      if (!phone) {
        await page.route('**/rest/v1/settings?*', async (route) => {
          const request = route.request();
          const key = new URL(request.url()).searchParams.get('key');
          if (request.method() === 'GET' && key === 'eq.onboarding_completed') {
            await route.fulfill({ json: [{ value: true }] });
          } else {
            await route.continue();
          }
        });
      }
      await login(page, role);

      const board = phone
        ? page.locator('header.crm-mobile-bar').getByText('Bảng chính', { exact: true })
        : page.getByRole('heading', { name: 'Bảng chính', exact: true });
      const openBoard = page.locator('a[href="/bang-chinh"]:visible').first();
      const bell = phone
        ? page.locator('a[href="/notifications"]')
        : page.locator('button[aria-label="Thông báo"][aria-haspopup="menu"]');
      const checkHome = async () => {
        await expect(page).toHaveURL((url) => url.pathname === '/' && !url.search && !url.hash);
        await expect(openBoard).toBeVisible();
        if (!phone) await expect(board).toBeVisible();
        // Launcher chỉ có chuông khi được xem thông báo. Chuông sidebar độc lập với mục menu.
        if (phone && role === 'quanly') await expect(bell).toHaveCount(0);
        else await expect(bell).toBeVisible();
        await expect(page.getByText('Bảng tin', { exact: true })).toHaveCount(0);
        await expect(page.locator('a[href^="/dashboard"]')).toHaveCount(0);
      };

      await page.goto('/');
      await checkHome();
      if (!phone) {
        await expect(page.locator('.bc-figure').first()).toBeVisible();
        await expect(page.locator('.bc-loading')).toHaveCount(0);
      }
      await info.attach('trang-chu', {
        body: await page.screenshot({ animations: 'disabled' }),
        contentType: 'image/png',
      });
      if (phone && role === 'chunha') {
        await bell.click();
        await expect(page.getByRole('heading', { name: 'Bản tin', exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'Về trang chủ' }).click();
        await checkHome();
      } else if (!phone) {
        await bell.click();
        await expect(page.getByLabel('Cài đặt thông báo', { exact: true })).toBeVisible();
        await page.keyboard.press('Escape');
      }
      await openBoard.click();
      await expect(page).toHaveURL((url) => url.pathname === '/bang-chinh');
      await expect(board).toBeVisible();
      await page.goto('/dashboard?building=old#chart');
      await checkHome();
      await page.goBack();
      await expect(page).toHaveURL((url) => url.pathname === '/bang-chinh');
      await expect(board).toBeVisible();
      expect(errors).toEqual([]);
    });
  }
}
