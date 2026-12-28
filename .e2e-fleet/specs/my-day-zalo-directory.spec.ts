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
  { ...contact, id: id(12), peer_name: 'Tên gốc', work_alias: 'Đông - 103 - 12AB', work_building: '12AB' },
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
    // TEST không chạy chương trình giữ phiên Zalo nên trang báo đúng là mọi nick mất kết nối: giả nhịp tim của nó.
    await page.route('**/rest/v1/rpc/zalo_worker_status_v1', route =>
      route.fulfill({ json: { online: true, heartbeat_at: new Date().toISOString(), seconds_since: 5 } }));
    const opened: string[] = [];
    page.on('request', request => { if (/\/rpc\/zalo_(mark_read|send_seen)/.test(request.url())) opened.push(request.url()); });
    await page.goto('/chat-zalo');
    const list = page.getByRole('region', { name: 'Danh sách trò chuyện' });
    const chip = (name: string) => list.getByRole('button', { name, exact: true });
    const row = (name: string) => list.getByRole('button').filter({ has: page.getByText(name, { exact: true }) });
    const count = (text: string) => expect(list.getByRole('status')).toHaveText(text);
    const search = list.getByRole('textbox', { name: 'Tìm trò chuyện' });
    const label = (nick: string) => page.getByRole('dialog', { name: 'Phân loại' }).getByRole('button', { name: new RegExp(`^Tòa Mẫu\\s*${nick}`) });
    await chip('Danh bạ').click();
    await count('3 trong 4 cuộc chat');
    await expect(row('Đã nhắn')).toBeVisible();
    // Tên gợi nhớ ghi đủ phòng và toà thì tách thành tên và thẻ.
    await expect(row('Đông')).toContainText('103 - 12AB');
    await expect(row('Liên hệ B')).toBeVisible();
    await expect(row('Nhóm thông báo')).toHaveCount(0);
    await chip('Nhóm sale').click();
    await search.fill('Từ khóa cũ');
    await chip('Phân loại').click();
    await expect(label('Nick Mẫu B')).toContainText('1');
    await expect(label('Nick Mẫu A')).toContainText('3');
    await label('Nick Mẫu A').click();
    await expect(search).toHaveValue('');
    await count('3 trong 4 cuộc chat');
    await expect(row('Nhóm thông báo')).toBeVisible();
    await expect(row('Liên hệ B')).toHaveCount(0);
    await search.fill('12ab 103 dong');
    await count('1 trong 4 cuộc chat');
    await search.fill('ten goc');
    await expect(row('Đông')).toBeVisible();
    await chip('Khách trọ').click();
    await count('2 trong 4 cuộc chat');
    await list.getByRole('button', { name: /2 nick đang nối/ }).click();
    await page.getByRole('button', { name: 'Việc với nick Nick Mẫu B' }).click();
    await page.getByRole('button', { name: 'Chỉ xem nick này' }).click();
    await chip('Danh bạ').click();
    await count('1 trong 1 cuộc chat');
    await expect(row('Liên hệ B')).toBeVisible();
    await chip('Phân loại').click();
    await expect(page.getByRole('dialog', { name: 'Phân loại' }).getByRole('button', { name: /^Tòa Mẫu/ })).toHaveCount(1);
    expect(opened, 'chưa bấm vào ai thì không được báo đã xem').toEqual([]);
    expect(errors).toHaveLength(0);
  });
}
