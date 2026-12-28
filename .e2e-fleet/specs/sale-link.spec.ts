import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Trang link cho sale (/r/:token): danh sách phòng, DS TỔNG, xem phòng và khoá nút quay lại.
 * Chạy trên máy: FLEET_BASE_URL=http://localhost:8080 npx playwright test specs/sale-link.spec.ts
 */
const OUT = path.resolve(process.cwd(), '../.playwright-out');

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    // Ảnh phòng nằm ở kho production, bản dựng TEST cấm tải từ kho đó: không phải lỗi của trang.
    const noise = /net::ERR_|Failed to load resource|ERR_BLOCKED|^Loading the image 'https:\/\/(img|storage)\.chillhome\.io\.vn\//i;
    if (message.type() === 'error' && !noise.test(message.text())) errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(String(error)));
  return errors;
}

/** Mở danh sách, trả số phòng ghi ở đầu trang. */
async function openList(page: Page, token: string): Promise<number> {
  await page.goto(`/r/${token}`);
  const heading = page.getByRole('heading', { level: 1, name: /^Còn \d+ phòng$/ });
  await expect(heading).toBeVisible({ timeout: 45_000 });
  const rooms = Number(/\d+/.exec(await heading.innerText())?.[0]);
  await expect(page.getByRole('article')).toHaveCount(rooms);
  expect(rooms).toBeGreaterThan(0);
  return rooms;
}

const listPicture = (page: Page) => page.getByRole('img', { name: /^Bảng \d+ phòng trống/ });
const widthOf = async (page: Page) => (await listPicture(page).boundingBox())!.width;

for (const token of ['demo', 'dsphongtrong']) {
  test(`/r/${token}: DS TỔNG vẽ đủ phòng và tải được về máy tính`, async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    const errors = trackConsoleErrors(page);
    const rooms = await openList(page, token);

    await page.getByRole('button', { name: 'DS TỔNG' }).click();
    await expect(listPicture(page)).toBeVisible();
    await expect(listPicture(page)).toHaveAttribute('alt', new RegExp(`^Bảng ${rooms} phòng trống`));

    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 30_000 }),
      page.getByRole('button', { name: 'Lưu ảnh DS TỔNG' }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/^danh-sach-phong-trong-\d{8}\.png$/);
    fs.mkdirSync(OUT, { recursive: true });
    const file = path.join(OUT, `${token}-${download.suggestedFilename()}`);
    await download.saveAs(file);

    const png = fs.readFileSync(file);
    // Dấu đầu tệp PNG; bề ngang, bề cao đọc từ khối IHDR.
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
    expect(width).toBe(1534 * 2); // bảng 7 cột, máy tính xuất gấp đôi cho nét
    expect(height).toBeGreaterThan(300);

    // Hộp báo lỗi chung của ứng dụng không được nổi lên trước mặt người ngoài.
    expect(await page.locator('[data-sonner-toast]').allInnerTexts()).toEqual([]);
    expect(errors, errors.join(' | ')).toEqual([]);
  });
}

test.describe('điện thoại', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('danh sách vừa màn hình, nút đủ to để bấm', async ({ page }) => {
    const errors = trackConsoleErrors(page);
    const rooms = await openList(page, 'dsphongtrong');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(`Còn ${rooms}P`);

    // Khung trang cắt phần tràn nên không đo được bằng bề rộng trang: soi mép phải của từng phần tử, trừ hàng nút lọc vuốt ngang.
    const cut = await page.locator('.sl-head *:visible, .sl-list *:visible, .sl-bar *:visible').evaluateAll((parts) => parts
      .filter((part) => !part.closest('.sl-filters') && part.getBoundingClientRect().right > window.innerWidth + 1).map((part) => part.outerHTML.slice(0, 80)));
    expect(cut).toEqual([]);
    const small = await page.locator('.sl button:visible, .sl a:visible').evaluateAll((buttons) => buttons
      .map((button) => ({ name: button.textContent, box: button.getBoundingClientRect() }))
      .filter(({ box }) => box.height < 43.5 || box.width < 43.5).map(({ name }) => name));
    expect(small).toEqual([]);
    expect(errors, errors.join(' | ')).toEqual([]);
  });

  test('nút quay lại chỉ đóng thứ đang mở, ở danh sách thì hỏi trước khi thoát', async ({ page }) => {
    await openList(page, 'dsphongtrong');
    const address = page.url();
    await page.getByRole('button', { name: /^Xem Phòng / }).first().tap();
    const room = page.getByRole('dialog', { name: /^Phòng / });
    await expect(room).toBeVisible();
    expect(new URL(page.url()).searchParams.get('phong')).toBeTruthy();

    await page.goBack();
    await expect(room).toHaveCount(0);
    await page.goBack();
    const ask = page.getByRole('alertdialog', { name: 'Bạn muốn thoát trang này?' });
    await expect(ask).toBeVisible();
    expect(page.url()).toBe(address);
    await ask.getByRole('button', { name: 'Ở lại' }).tap();
    await expect(ask).toHaveCount(0);
    await page.goBack();
    await expect(ask).toBeVisible();
  });

  test('DS TỔNG: phóng ra, quay lại không làm mất ảnh đang phóng, thu nhỏ về cỡ thường', async ({ page }) => {
    await openList(page, 'dsphongtrong');
    await page.getByRole('button', { name: 'DS TỔNG' }).tap();
    await expect(listPicture(page)).toBeVisible();
    await expect(page.getByText('Phóng ra để xem rõ')).toBeVisible();
    const usual = await widthOf(page);
    expect(usual).toBeLessThanOrEqual(390);

    await page.getByRole('button', { name: 'Phóng ra' }).tap();
    await expect(page.getByText('Kéo qua lại để xem')).toBeVisible();
    await expect.poll(() => widthOf(page)).toBeGreaterThan(usual * 2);
    await page.goBack();
    await expect(page.getByText('Ảnh vẫn mở. Bấm ✕ để đóng.')).toBeVisible();
    await expect(listPicture(page)).toBeVisible();

    await page.getByRole('button', { name: 'Thu nhỏ lại' }).tap();
    await expect.poll(async () => Math.abs(await widthOf(page) - usual)).toBeLessThan(1);
    await page.goBack();
    await expect(listPicture(page)).toHaveCount(0);
    await expect(page.getByRole('article').first()).toBeVisible();
  });
});
