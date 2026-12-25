import { expect, test } from '@playwright/test';
import { login, trackConsoleErrors } from './auth';

// TEST đăng nhập thật. Dữ liệu Zalo hoàn toàn giả, không mở hội thoại để tránh gửi "đã xem".
const id = (n: number) => '30000000-0000-4000-8000-' + String(n).padStart(12, '0');
const accounts = ['Nick Mẫu A', 'Nick Mẫu B'].map((name, i) => ({
  id: id(i + 1), name, status: 'connected', kind: 'personal',
}));
const labels = accounts.map(account => ({ account_id: account.id, label_id: 7, name: 'Tòa Mẫu' }));
const contact = { account_id: id(1), label_ids: [7], thread_type: 'user', work_building: 'Tòa Mẫu' };
const conversations = [
  { ...contact, id: id(11), peer_name: 'Đã nhắn', last_message_at: '2026-12-01T09:00:00Z' },
  { ...contact, id: id(12), peer_name: 'Tên gốc', work_alias: 'Đông - 103 - Tòa Mẫu' },
  { ...contact, id: id(13), peer_name: 'Nhóm thông báo', thread_type: 'group', work_building: null },
  { ...contact, id: id(14), peer_name: 'Liên hệ B', account_id: id(2), work_building: null },
];

for (const width of [390, 1366]) {
  test(`Danh bạ và phân loại đúng nick ở ${width}px, kể cả người chưa nhắn và nhóm`, async ({ page }) => {
    await login(page, 'chunha');
    const errors = trackConsoleErrors(page);
    page.on('pageerror', e => errors.push(e.message));
    await page.setViewportSize({ width, height: 844 });
    await page.route(/\/rest\/v1\/zalo_(accounts|conversations|labels|messages)\?/, async route => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith('/zalo_accounts')) return route.fulfill({ json: accounts });
      if (url.pathname.endsWith('/zalo_messages')) return route.fulfill({ json: [] });
      const offset = Number(url.searchParams.get('offset') || 0);
      const after = url.searchParams.get('id')?.replace(/^gt\./, '') ?? '';
      // Giả lập max_rows=2 dù client yêu cầu 1.000 dòng. Phải đọc tiếp theo ID.
      const rows = url.pathname.endsWith('/zalo_labels') ? labels : conversations.filter(row => row.id > after);
      const json = rows.slice(offset, offset + 2);
      return route.fulfill({
        json,
        headers: {
          'access-control-expose-headers': 'content-range',
          'content-range': (json.length ? `${offset}-${offset + json.length - 1}` : '*') + '/' + rows.length,
        },
      });
    });
    await page.goto('/chat-zalo');
    const list = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Hội thoại', exact: true }) }).last();
    const chip = (name: string) => list.getByRole('button', { name, exact: true });
    const search = list.getByRole('textbox', { name: 'Tìm tên, SĐT, phòng, tòa' });
    await chip('Danh bạ').click();
    await expect(list.getByText('3/4')).toBeVisible();
    await expect(list.getByText('Đã nhắn')).toBeVisible();
    await expect(list.getByText('Đông - 103 - Tòa Mẫu')).toBeVisible();
    await expect(list.getByText('Liên hệ B')).toBeVisible();
    await expect(list.getByText('Nhóm thông báo')).toHaveCount(0);
    await chip('Nhóm sale').click();
    await search.fill('Từ khóa cũ');
    await chip('Phân loại').click();
    await expect(page.getByRole('button', { name: /Tòa Mẫu.*Nick Mẫu B.*1/ })).toBeVisible();
    await page.getByRole('button', { name: /Tòa Mẫu.*Nick Mẫu A.*3/ }).click();
    await expect(search).toHaveValue('');
    await expect(list.getByText('3/4')).toBeVisible();
    await expect(list.getByText('Nhóm thông báo')).toBeVisible();
    await expect(list.getByText('Liên hệ B')).toHaveCount(0);
    await search.fill('toa mau 103 dong');
    await expect(list.getByText('1/4')).toBeVisible();
    await search.fill('ten goc');
    await expect(list.getByText('Đông - 103 - Tòa Mẫu')).toBeVisible();
    await chip('Khách trọ').click();
    await expect(list.getByText('2/4')).toBeVisible();
    await chip('Danh bạ').click();
    await list.getByRole('button', { name: /Tất cả tài khoản Zalo/ }).click();
    await page.getByTitle('Chỉ xem tài khoản này').filter({ hasText: 'Nick Mẫu B' }).click();
    await expect(list.getByText('1/1')).toBeVisible();
    await expect(list.getByText('Liên hệ B')).toBeVisible();
    await chip('Phân loại').click();
    await expect(page.getByRole('button', { name: /Tòa Mẫu.*Nick Mẫu B.*1/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Tòa Mẫu.*Nick Mẫu A/ })).toHaveCount(0);
    expect(errors).toHaveLength(0);
  });
}
