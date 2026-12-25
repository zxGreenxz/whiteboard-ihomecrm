import { expect, test } from '@playwright/test';
import { login, trackConsoleErrors } from './auth';

for (const role of ['chunha', 'quanly'] as const) {
  for (const phone of [false, true]) {
    const viewport = phone ? { width: 390, height: 844 } : { width: 1440, height: 900 };
    test(`Cài đặt hệ thống • ${role} • ${viewport.width}px`, async ({ page }, info) => {
      await page.setViewportSize(viewport);
      const errors = trackConsoleErrors(page);
      page.on('pageerror', error => errors.push(error.message));
      await login(page, role);
      if (phone) {
        await page.goto('/');
        await expect(page.locator('a[href="/settings/hermes"]').first()).toBeVisible();
      }
      await page.goto('/faq');
      const sidebar = page.locator('aside:visible');
      if (phone) await page.getByRole('button', { name: 'Mở menu' }).click();
      else await sidebar.hover();
      const nav = sidebar.getByRole('navigation');
      const group = (name: string) => nav.getByRole('button', { name, exact: true });
      const link = (href: string) => nav.locator(`a[href="${href}"]`);
      await group('AI').click();
      await expect(link('/settings/hermes')).toBeVisible();
      await expect(link('/settings/ai-routing')).toHaveCount(0);
      if (role === 'chunha') {
        for (const name of ['Văn phòng', 'Quản lý', 'Người dùng']) await expect(group(name)).toBeVisible();
        await expect(link('/my-day/ai?tab=settings')).toBeVisible();
        await expect(link('/settings/hermes?tab=bai-hoc')).toBeVisible();
      } else {
        await expect(link('/my-day/ai?tab=settings')).toHaveCount(0);
        await expect(link('/settings/hermes?tab=bai-hoc')).toHaveCount(0);
      }
      await link('/settings/hermes').last().scrollIntoViewIfNeeded();
      await info.attach('menu-cai-dat', { body: await sidebar.screenshot({ animations: 'disabled' }), contentType: 'image/png' });
      // Một lần Tab phải rời hẳn từng liên kết, kể cả khi có biểu tượng và nhãn bên trong.
      for (const item of await nav.locator('a[href]:visible').all()) {
        await item.focus();
        await expect(item).toBeFocused();
        await page.keyboard.press('Tab');
        expect(await item.evaluate(el => el.contains(document.activeElement))).toBe(false);
      }
      await group('Tìm cài đặt').click();
      const input = nav.getByRole('searchbox');
      await input.fill('nguon ai');
      await expect(nav.getByText('Không tìm thấy cài đặt')).toBeVisible();
      await input.fill('tro ly');
      await expect(link('/settings/hermes')).toBeVisible();
      if (role === 'chunha') {
        await input.fill('cai dat chung');
        await link('/settings/general').click();
        await expect(page.getByRole('heading', { name: 'Cài đặt chung', exact: true })).toBeVisible();
        if (phone) await expect(sidebar).toHaveCount(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      }
      expect(errors).toEqual([]);
    });
  }
}
