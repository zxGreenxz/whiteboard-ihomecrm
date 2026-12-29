import { test, expect } from '@playwright/test';
import { login, trackConsoleErrors } from './auth';

/**
 * Đường khói Chat Zalo (org-scoped) — chạy trên org DEMO, KHÔNG ghi gì ngoài
 * thao tác UI thuần client (mở dialog, gõ ô input rồi đóng).
 *
 * Org DEMO chưa kết nối tài khoản Zalo nào → giá trị của spec này là chứng
 * minh: (1) trang dựng xong và máy chủ trả về RỖNG cho đúng org mình (không
 * dòng nào của org khác — tách bạch công ty), (2) chưa nối nick thì hộp soạn
 * tin mới nói rõ và không cho gõ số, (3) không có lỗi console app-level.
 */
test.describe('Chat Zalo — khu chat của công ty', () => {
  test('trang dựng xong, dữ liệu org DEMO rỗng, không lộ org khác', async ({ page }) => {
    const errs = trackConsoleErrors(page);
    await login(page, 'chunha');
    // Xem thẳng câu trả lời của máy chủ: màn hình còn lọc theo nick, nên danh sách trống chưa chứng minh được gì. Lượt đọc đầu chỉ
    // hỏi dòng thứ 5.000 để biết có quá dài không, công ty nào cũng ra rỗng, nên phải chờ đúng lượt đọc có tên người.
    const answered = page.waitForResponse(response => {
      const { pathname, searchParams } = new URL(response.url());
      return response.request().method() === 'GET' && pathname.endsWith('/rest/v1/zalo_conversations') && !!searchParams.get('select')?.includes('peer_name');
    });
    await page.goto('/chat-zalo');

    await expect(page.getByRole('heading', { name: 'Chat Zalo' })).toBeVisible({ timeout: 30_000 });

    // Org DEMO chưa nối nick và chưa có cuộc chat nào. Có một dòng ở đây nghĩa là RÒ RỈ CHÉO CÔNG TY.
    expect(await (await answered).json()).toEqual([]);
    const list = page.getByRole('region', { name: 'Danh sách trò chuyện' });
    await expect(list.getByText('Chưa nối nick nào')).toBeVisible({ timeout: 15_000 });
    await expect(list.getByText('Chưa có trò chuyện nào')).toBeVisible();

    expect(errs, `Console errors: ${errs.join(' | ')}`).toHaveLength(0);
  });

  test('soạn tin mới khi chưa nối nick nào: nói rõ, không có ô gõ số', async ({ page }) => {
    await login(page, 'chunha');
    await page.goto('/chat-zalo');
    await expect(page.getByRole('heading', { name: 'Chat Zalo' })).toBeVisible({ timeout: 30_000 });

    await page.getByRole('button', { name: 'Soạn tin mới' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();

    // Org DEMO chưa có nick nào đang nối → hộp phải nói rõ, không hiện ô gõ số
    await expect(
      page.getByText('Chưa có nick Zalo nào đang nối. Nối nick trước rồi quay lại đây.'),
    ).toBeVisible();
    await expect(page.getByLabel('Số điện thoại')).toHaveCount(0);

    await page.getByRole('dialog').getByRole('button', { name: 'Đóng' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
  });

  test('chip lọc Danh bạ hoạt động, không crash', async ({ page }) => {
    const errs = trackConsoleErrors(page);
    await login(page, 'chunha');
    await page.goto('/chat-zalo');
    await expect(page.getByRole('heading', { name: 'Chat Zalo' })).toBeVisible({ timeout: 30_000 });

    await page.getByRole('button', { name: 'Danh bạ', exact: true }).click();
    await expect(page.getByText('Không thấy trò chuyện nào')).toBeVisible();
    await page.getByRole('button', { name: 'Tất cả', exact: true }).click();

    expect(errs, `Console errors: ${errs.join(' | ')}`).toHaveLength(0);
  });
});
