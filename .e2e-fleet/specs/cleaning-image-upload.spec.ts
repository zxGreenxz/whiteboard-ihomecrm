import { expect, test } from '@playwright/test';
import { trackConsoleErrors } from './auth';

const job = { id: '10000000-0000-4000-8000-000000000001', building: 'TEST', room: '301', due: null };
const path = job.id + '/20000000-0000-4000-8000-000000000002.jpg';

for (const width of [390, 1280]) {
  test('vệ sinh ' + width + 'px giữ ảnh khi mất phản hồi, không gửi lặp lệnh hoàn tất', async ({ page }, info) => {
    const errors = trackConsoleErrors(page);
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize({ width, height: 844 });
    const commands: string[] = [];
    const uploads: Buffer[] = [];
    await page.route('**/rest/v1/rpc/crew_work_v1*', r => {
      const body = r.request().postDataJSON();
      if (body.p_action === 'list') return r.fulfill({ json: [job] });
      if (body.p_action === 'upcoming') return r.fulfill({ json: [] });
      commands.push(body.p_action + '/' + body.p_path);
      return r.fulfill({ json: {} }); // mất biên nhận sau khi đã gửi lệnh
    });
    await page.route('**/functions/v1/cleaning-portal-upload*', r => {
      uploads.push(r.request().postDataBuffer()!);
      return r.fulfill({ json: uploads.length === 1 ? {} : { path } });
    });
    await page.goto('/vs#' + 'a'.repeat(72));
    await expect(page.getByText('Phòng 301', { exact: true }).first()).toBeVisible();
    const png = await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 3024;
      c.height = 4032;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#08796f';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.fillStyle = 'white';
      ctx.font = 'bold 300px sans-serif';
      ctx.fillText('TEST 301', 480, 2100);
      return c.toDataURL().split(',')[1];
    });
    await page.getByLabel(width === 390 ? 'Máy ảnh' : 'Thư viện ảnh').setInputFiles({
      name: 'phong.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64'),
    });
    const send = async () => {
      await page.getByRole('button', { name: 'Xác nhận đã dọn' }).click();
      await page.getByRole('button', { name: 'Đồng ý gửi' }).click();
    };
    await send();
    await expect(page.getByRole('alert')).toContainText('Chưa tải xong');
    await expect(page.getByAltText('Ảnh phòng đã dọn')).toBeVisible();
    expect(commands).toHaveLength(0);
    expect(uploads).toHaveLength(1);
    expect(uploads[0].subarray(0, 3).toString('hex')).toBe('ffd8ff');
    expect(uploads[0].length).toBeLessThan(420 * 1024);
    await page.reload();
    await expect(page.getByAltText('Ảnh phòng đã dọn')).toBeVisible();
    expect(uploads).toHaveLength(1);
    expect(commands).toHaveLength(0);
    await send();
    await expect(page.getByRole('alert')).toContainText('Kiểm tra với quản lý');
    await expect(page.getByAltText('Ảnh phòng đã dọn')).toBeVisible();
    expect(commands).toEqual(['finish/' + path]);
    expect(uploads).toHaveLength(2);
    await page.reload();
    await expect(page.getByText(/Kiểm tra với quản lý/)).toBeVisible();
    expect(uploads).toHaveLength(2);
    expect(commands).toEqual(['finish/' + path]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('giu-anh.png'), fullPage: true });
    expect(errors).toEqual([]);
  });
}
