import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { queryTestFixture, testPublicApi } from '../support/test-project-sql';
import { login, trackConsoleErrors, USERS } from './auth';
import { cleanupDemoSalaryConfig, ensureDemoSalaryConfig } from './accounting-admin';

const demo = 'dddd0000-0000-4000-8000-000000000001';
// Hôm nay chỉ liệt kê thành viên đang làm việc. Dùng cùng hồ sơ nhân sự DEMO như bài thử bảng lương trên điện thoại.
test.describe.configure({ mode: 'default' });
let addedStaff = false;
test.afterEach(async () => {
  if (!addedStaff) return;
  addedStaff = false;
  expect(await cleanupDemoSalaryConfig()).toBe(1);
});

for (const viewport of [
  { name: 'desktop', width: 1440, height: 960 },
  { name: 'mobile', width: 390, height: 844 },
]) {
  test.describe(viewport.name, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });
    test('tạo việc chung, mở lại từ danh sách và kiểm tra chỗ sửa', async ({ page }, testInfo) => {
      const { url } = testPublicApi();
      const owner = process.env.FLEET_USER_ID_CHUNHA;
      const recipient = process.env.FLEET_USER_ID_QUANLY;
      if (process.env.TEST_ENV_ONLY !== '1' || !owner || !/^[a-f0-9-]{36}$/.test(owner) || !recipient || !/^[a-f0-9-]{36}$/.test(recipient) ||
        USERS.quanly !== USERS.chunha.replace('-chunha@', '-quanly@') ||
        !/^(?:demo\.)?ci-fleet-[a-f0-9-]{36}-chunha@example\.invalid$/.test(USERS.chunha)) {
        throw new Error('Cần chủ nhà và quản lý DEMO do runner cấp riêng trên TEST.');
      }
      const title = 'Tạo tài khoản Zalo thử ' + randomUUID();
      const dayTitle = 'Chuẩn bị máy in thử ' + randomUUID();
      const where = `organization_id='${demo}' AND user_id='${owner}'`;
      const errors = trackConsoleErrors(page);
      page.on('pageerror', error => errors.push(error.message));
      addedStaff = (await ensureDemoSalaryConfig()) === 'created';
      await login(page, 'chunha');
      // Chỉ cho phép đúng một lần ghi mỗi phiếu, với hai tài khoản riêng của lượt chạy.
      const sent = new Set<string>();
      await page.route('**/rest/v1/jobs*', async route => {
        const request = route.request();
        if (request.method() !== 'POST') return route.continue();
        const row = request.postDataJSON();
        if (sent.has(row.title) || new URL(request.url()).origin !== url || row.user_id !== owner || row.organization_id !== demo ||
          ![title, dayTitle].includes(row.title) || row.assignee_id !== (row.title === dayTitle ? recipient : null) ||
          row.building_id !== null || row.room_id !== null || row.job_type_id !== null) return route.abort('blockedbyclient');
        sent.add(row.title);
        return route.continue();
      });
      const save = async (click: () => Promise<void>) => {
        const [response] = await Promise.all([
          page.waitForResponse(r => r.request().method() === 'POST' && r.url().startsWith(url + '/rest/v1/jobs?')),
          click(),
        ]);
        expect(response.status()).toBe(201);
      };
      const remove = async (name: string) => {
        if (!sent.has(name)) return;
        const filter = `${where} AND title='${name}'`;
        const removed = await queryTestFixture(`DELETE FROM public.jobs WHERE ${filter} RETURNING id`);
        expect(removed).toHaveLength(1);
        expect(await queryTestFixture(`SELECT id FROM public.jobs WHERE ${filter}`, true)).toEqual([]);
      };
      await page.goto('/my-day');
      const entry = page.getByLabel('Nhập việc nhanh');
      await page.getByRole('button', { name: /Việc chung không gắn tòa/ }).click();
      await expect(entry).toHaveValue('chung: ');
      await entry.fill('chung: ' + dayTitle);
      await page.getByLabel('Giao cho', { exact: true }).selectOption(recipient);
      await expect(page.getByText(/Phiếu công việc · Việc chung/)).toBeVisible();
      const addDay = page.getByRole('button', { name: 'Thêm việc', exact: true });
      await expect(addDay).toBeEnabled();
      await testInfo.attach('hom-nay-' + viewport.name + '.png', {
        body: await entry.locator('..').screenshot(), contentType: 'image/png',
      });
      try {
        await save(() => addDay.click());
        await expect(entry).toHaveValue('');
        const rows = await queryTestFixture(`SELECT code,assignee_id,building_id,room_id,job_type_id,
          (deadline AT TIME ZONE 'Asia/Ho_Chi_Minh')::date = (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS today
          FROM public.jobs WHERE ${where} AND title='${dayTitle}'`, true);
        expect(rows).toEqual([{ code: expect.any(String), assignee_id: recipient, building_id: null, room_id: null, job_type_id: null, today: true }]);
      } finally {
        await remove(dayTitle);
      }
      await page.goto('/tasks');
      await page.getByRole('button', { name: viewport.name === 'mobile' ? 'Thêm' : 'Thêm công việc', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: 'Việc chung', exact: true }).click();
      const content = dialog.getByRole('textbox', { name: /Nội dung việc chung/ });
      await content.fill(title);
      await expect(dialog.getByText(/không gắn với tòa hay phòng/)).toBeVisible();
      await expect(dialog.getByLabel('Loại công việc')).toHaveValue('');
      await expect(dialog.getByLabel('Hạn hoàn thành')).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
      // Chỉ thử công việc của lượt này, không thông báo cho bất kỳ người nào khác.
      await dialog.getByLabel('Người thực hiện').fill('');
      await testInfo.attach('viec-chung-' + viewport.name + '.png', {
        body: await dialog.screenshot(), contentType: 'image/png',
      });
      try {
        await save(() => dialog.getByRole('button', { name: 'Lưu', exact: true }).click());
        await expect(dialog).toBeHidden();
        const rows = await queryTestFixture(`SELECT code,building_id,room_id,job_type_id FROM public.jobs WHERE ${where} AND title='${title}'`, true);
        expect(rows).toEqual([{ code: expect.any(String), building_id: null, room_id: null, job_type_id: null }]);
        await page.reload();
        const item = page.getByText(title, { exact: true });
        await expect(item).toBeVisible();
        await item.click();
        await expect(dialog.getByText('Việc chung', { exact: true })).toBeVisible();
        await dialog.getByRole('button', { name: 'Sửa phiếu' }).click();
        const edit = dialog.filter({ has: page.getByRole('heading', { name: /sửa công việc/i }) });
        await expect(edit.getByRole('combobox').filter({ hasText: 'Việc chung' })).toBeVisible();
        await expect(edit.getByRole('combobox').filter({ hasText: 'Không gắn phòng' })).toBeDisabled();
        expect(errors).toEqual([]);
      } finally {
        await remove(title);
      }
    });
  });
}
