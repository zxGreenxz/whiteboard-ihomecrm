import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { laWebTest, login, trackConsoleErrors } from './auth';

const live = { timeout: 8_000 };
const input = (page: Page) => page.getByRole('textbox', { name: 'Nội dung', exact: true });
const item = (page: Page, text: string) => page.getByTestId('box-item').filter({ hasText: text });

async function openBox(page: Page) {
  const loaded = page.waitForResponse(r => r.url().endsWith('/rpc/personal_box_items_v1') && r.request().method() === 'POST');
  await page.goto('/luu-tru');
  expect((await loaded).ok()).toBe(true);
  await expect(page.getByTestId('box-feed').getByLabel('Đang tải')).toHaveCount(0);
  await expect(input(page)).toBeVisible();
}

async function connect(page: Page) {
  const state = { joined: false, changes: 0, errors: trackConsoleErrors(page) };
  page.on('pageerror', error => state.errors.push(error.message));
  // Chỉ đếm tín hiệu đến từ socket TEST, không lưu khung tin hoặc mã người dùng.
  page.on('websocket', socket => {
    if (new URL(socket.url()).hostname !== process.env.TEST_SUPABASE_REF + '.supabase.co') return;
    socket.on('framereceived', ({ payload }) => {
      const frame = payload.toString();
      if (!frame.includes('personal-box-')) return;
      if (frame.includes('phx_reply') && frame.includes('"ok"')) state.joined = true;
      if (frame.includes('changed')) state.changes++;
    });
  });
  await login(page, 'testchu');
  await openBox(page);
  await expect.poll(() => state.joined, live).toBe(true);
  return state;
}

async function remove(page: Page, text: string) {
  await item(page, text).getByRole('button', { name: 'Xoá' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Xoá' }).click();
  await expect(item(page, text)).toHaveCount(0, live);
}

test('Lưu trữ đồng bộ hai chiều giữa máy tính và điện thoại cùng nick', async ({ page, browser, baseURL }, info) => {
  expect(baseURL).toBe('http://127.0.0.1:5197');
  expect(process.env.TEST_ENV_ONLY).toBe('1');
  expect(laWebTest()).toBe(true);
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true });
  const phone = await context.newPage();
  const id = randomUUID();
  const file = 'kiem-tra.txt';
  const first = 'Từ điện thoại ' + id;
  const second = 'Từ máy tính ' + id;
  let needsCleanup = false;
  try {
    const [desktop, mobile] = await Promise.all([connect(page), connect(phone)]);
    await input(page).fill(second);
    await input(phone).fill(first);
    await phone.getByTestId('box-file-input').setInputFiles({ name: file, mimeType: 'text/plain', buffer: Buffer.from(id) });
    needsCleanup = true;
    const sentFile = Date.now();
    await phone.getByRole('button', { name: 'Gửi', exact: true }).click();
    await expect(item(page, first).getByRole('link', { name: 'Tải ' + file })).toBeVisible(live);
    const fileMs = Date.now() - sentFile;
    await expect(input(page)).toHaveValue(second);
    expect(desktop.changes).toBeGreaterThan(0);
    await info.attach('desktop', { body: await item(page, first).screenshot(), contentType: 'image/png' });

    const sentText = Date.now();
    await page.getByRole('button', { name: 'Gửi', exact: true }).click();
    await expect(item(phone, second)).toBeVisible(live);
    await info.attach('delivery-ms', { body: JSON.stringify({ fileMs, textMs: Date.now() - sentText }), contentType: 'application/json' });
    expect(mobile.changes).toBeGreaterThan(0);
    await info.attach('mobile', { body: await item(phone, second).screenshot(), contentType: 'image/png' });

    await item(page, first).getByRole('button', { name: 'Chia sẻ' }).click();
    await expect(page.getByTestId('box-share-dialog')).toBeVisible(live);
    const shared = item(phone, first).getByRole('button', { name: /Đang chia sẻ/ });
    await expect(shared).toBeVisible(live);
    await shared.click();
    await phone.getByRole('button', { name: 'Ngừng chia sẻ' }).click();
    await expect(page.getByTestId('box-share-dialog')).toHaveCount(0, live);
    await expect(item(page, first).getByRole('button', { name: 'Chia sẻ', exact: true })).toBeVisible(live);

    await remove(page, first);
    await expect(item(phone, first)).toHaveCount(0, live);
    await remove(phone, second);
    await expect(item(page, second)).toHaveCount(0, live);
    needsCleanup = false;
    expect([...desktop.errors, ...mobile.errors]).toEqual([]);
  } finally {
    try {
      if (needsCleanup) {
        // Bỏ tệp nếu đã tải xong nhưng chưa tạo được mục. Đọc lại để dọn cả khi đồng bộ hỏng.
        const discard = phone.getByRole('button', { name: 'Bỏ ' + file });
        if (await discard.isVisible()) await discard.click();
        await openBox(page);
        for (const text of [first, second]) if (await item(page, text).count()) await remove(page, text);
      }
    } finally {
      await context.close();
    }
  }
});
