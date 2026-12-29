import { expect, test, type Page } from '@playwright/test';
import { laWebTest, login, trackConsoleErrors } from './auth';

type Reading = {
  building_id: string; building_name: string;
  room_id: string; room_name: string;
  meter_type: string; meter_code: string;
  settlement_month: string; reading_code: string; status: string; consumption: number;
};

const labels: Record<string, string> = { ELECTRICITY: 'Điện', WATER: 'Nước', GAS: 'Gas' };

async function choose(page: Page, filter: string, option: string) {
  await page.getByRole('combobox', { name: filter, exact: true }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

async function listAfter(page: Page, action: () => Promise<unknown>, matches: (params: URLSearchParams) => boolean) {
  const [response] = await Promise.all([
    page.waitForResponse(r => {
      const url = new URL(r.url());
      return r.request().method() === 'GET' && url.origin === 'https://hzulujxgonszuleqticb.supabase.co'
        && url.pathname === '/rest/v1/meter_readings_detailed' && url.searchParams.get('select') === '*'
        && matches(url.searchParams);
    }),
    action(),
  ]);
  expect(response.ok()).toBe(true);
  return await response.json() as Reading[];
}

async function expectSummary(page: Page, readings: Reading[], type: string) {
  const card = (label: string) => page.getByText(label, { exact: true }).locator('../..').locator(':scope > div').last();
  const approved = readings.filter(r => r.status === 'APPROVED').length;
  await expect(card('Chỉ số đã duyệt')).toHaveText(String(approved));
  await expect(card('Chỉ số chưa duyệt')).toHaveText(String(readings.length - approved));
  const total = readings.reduce((sum, r) => sum + r.consumption, 0).toLocaleString('vi-VN');
  await expect(card('Tổng tiêu thụ ' + labels[type].toLowerCase())).toHaveText(total + (type === 'ELECTRICITY' ? ' kWh' : ' m³'));
}

for (const role of ['testchu', 'testquanly'] as const) {
  test(`Ghi chỉ số · ${role} · chọn phòng phải loại các dòng của phòng khác cả sau F5 và khi đổi màn hình`, async ({ page }) => {
    expect(laWebTest()).toBe(true);
    const errors = trackConsoleErrors(page);
    await login(page, role);
    await page.goto('/meter-readings');
    const month = page.getByLabel('Tháng chốt', { exact: true });
    const codes = page.locator('main tbody tr td:nth-child(2) span');

    // Không phụ thuộc tháng hiện tại, tên toà hay mã phòng của một lần đồng bộ TEST.
    const all = await listAfter(page, () => month.fill(''), p => !p.has('settlement_month'));
    const sample = all.find(r => r.room_name && r.building_name && labels[r.meter_type] && all.some(other =>
      other.building_id === r.building_id && other.meter_type === r.meter_type
      && other.settlement_month === r.settlement_month && other.room_id !== r.room_id));
    if (!sample) throw new Error('Cần dữ liệu TEST của ít nhất hai phòng cùng toà, loại và kỳ.');
    const period = sample.settlement_month;
    await choose(page, 'Tòa nhà', sample.building_name);
    await choose(page, 'Loại công tơ', labels[sample.meter_type]);
    const before = await listAfter(page, () => month.fill(period), p =>
      p.get('building_id') === 'eq.' + sample.building_id && p.get('meter_type') === 'eq.' + sample.meter_type
      && p.get('settlement_month') === 'eq.' + period && !p.has('room_id'));
    await expect(codes).toHaveText(before.map(r => r.reading_code));
    const expected = before.filter(r => r.room_id === sample.room_id);
    expect(expected.length).toBeGreaterThan(0);
    expect(expected.length).toBeLessThan(before.length);

    await page.locator('main tbody tr').first().getByRole('checkbox').click();
    await expect(page.getByText('Đã chọn 1 mục')).toBeVisible();
    const after = await listAfter(page, () => choose(page, 'Phòng', sample.room_name.trim()),
      p => p.get('room_id') === 'in.(' + sample.room_id + ')');
    expect(after.map(r => r.reading_code)).toEqual(expected.map(r => r.reading_code));
    await expect(codes).toHaveText(expected.map(r => r.reading_code));
    await expectSummary(page, expected, sample.meter_type);
    await expect(page.getByText('Đã chọn 1 mục')).toHaveCount(0);
    await listAfter(page, () => choose(page, 'Trạng thái', sample.status === 'APPROVED' ? 'Đã duyệt' : 'Chưa duyệt'),
      p => p.get('status') === 'eq.' + sample.status);
    const matching = expected.filter(r => r.status === sample.status);
    await expect(codes).toHaveText(matching.map(r => r.reading_code));
    await expectSummary(page, matching, sample.meter_type);
    await page.reload();
    await expect(codes).toHaveText(matching.map(r => r.reading_code));
    await expect(page.getByRole('combobox', { name: 'Phòng', exact: true })).toHaveText(sample.room_name.trim());

    await page.setViewportSize({ width: 375, height: 812 });
    const phoneMonth = page.getByLabel('Tháng', { exact: true });
    await expect(phoneMonth).toHaveValue(period);
    await expect(phoneMonth.locator('option:checked')).toHaveText(period.split('-').reverse().join('/'));
    const clipped = await phoneMonth.evaluate(async (select: HTMLSelectElement) => {
      await document.fonts.ready;
      const style = getComputedStyle(select);
      const ctx = document.createElement('canvas').getContext('2d')!;
      ctx.font = [style.fontWeight, style.fontSize, style.fontFamily].join(' ');
      const available = select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      return ctx.measureText(select.selectedOptions[0].text).width > available;
    });
    expect(clipped, 'Ô chọn tháng phải hiện đủ năm ở chiều rộng 375 px').toBe(false);
    await expect(page.getByLabel('Phòng', { exact: true })).toHaveValue(sample.room_name.trim());
    await expect(page.getByLabel('Loại công tơ', { exact: true })).toHaveValue(sample.meter_type);
    await expect(page.locator('.mtr-room')).toHaveText(matching.map(r => r.room_name));
    await page.getByRole('button', { name: 'Tất cả', exact: true }).click();
    await page.getByLabel('Phòng', { exact: true }).selectOption('');
    // Điện thoại hiển thị 30 dòng, máy tính 20. Đối chiếu toàn bộ phần giao.
    await expect.poll(async () => (await page.locator('.mtr-room').allTextContents()).slice(0, before.length))
      .toEqual(before.map(r => r.room_name));
    expect(errors).toEqual([]);
  });
}
