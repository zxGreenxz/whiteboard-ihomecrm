import { expect, test, type Page } from '@playwright/test';

import { login, trackConsoleErrors } from './auth';

/**
 * Ngân sách request của Trung tâm mạng — ĐO chứ không đoán.
 *
 * Án lệ production 04/08/2026: tài khoản chủ nhìn thấy 36 toà thuộc 3 tổ chức;
 * 17 toà của tổ chức TEST chưa có dòng `network_site_settings` nên
 * `network_center_get_building_v1` trả HTTP 200 với `settings` toàn null. Client
 * coi trạng thái RỖNG đó là lỗi hợp đồng, `listFleet()` ném lỗi cho cả hạm đội
 * và React Query nhân request lên: đo được 4 × list_fleet + 144 × get_building
 * trong 25 giây, mọi response 200, không một console error nào.
 *
 * Chạy với runner Chromium trên Greenx TEST. Runner xác nhận sổ thiết bị trước khi mở trang.
 */

const RPC_PATTERN = /\/rest\/v1\/rpc\/(network_center_[a-z0-9_]+)/;
const SETTLE_MS = Number(process.env.FLEET_NC_SETTLE_MS || 25_000);

type Counts = Record<string, number>;

function countRpcCalls(page: Page, detailVisits?: Map<string, number>): Counts {
  const counts: Counts = {};
  page.on('request', (request) => {
    if (request.method() !== 'POST') return;
    const match = request.url().match(RPC_PATTERN);
    if (!match) return;
    counts[match[1]] = (counts[match[1]] ?? 0) + 1;
    if (detailVisits && match[1] === 'network_center_get_building_v1') {
      const building = request.postDataJSON()?.p_building_id;
      if (typeof building === 'string') detailVisits.set(building, (detailVisits.get(building) ?? 0) + 1);
    }
  });
  return counts;
}

async function visibleSite(page: Page, candidates: string | undefined) {
  if (!candidates) throw new Error('Runner chưa cung cấp dữ liệu tòa trên Greenx TEST.');
  const links = page.locator('.nc-building-link');
  await expect(links.first()).toBeVisible();
  const paths = await links.evaluateAll(rows => rows.map(row => row.getAttribute('href')));
  const path = candidates.split(',').map(id => `/network-center/buildings/${id}`).find(item => paths.includes(item));
  if (!path) throw new Error('Tài khoản TEST không thấy tòa có dữ liệu cần kiểm trong danh sách mạng.');
  return page.locator(`.nc-building-link[href="${path}"]`);
}

test.describe('Network Center request budget', () => {
  test('Greenx TEST, chủ nhà: trạng thái rỗng bình tĩnh, request có trần', async ({ page }) => {
    const consoleErrors = trackConsoleErrors(page);
    await login(page, 'testchu');
    const counts = countRpcCalls(page);

    await page.goto('/network-center');
    await page.waitForTimeout(SETTLE_MS);
    const summary = JSON.stringify(counts);
    console.log(`[greenx-owner] rpc counts ${summary}`);
    console.log(`[greenx-owner] console errors ${JSON.stringify(consoleErrors)}`);

    await expect(
      page.getByRole('heading', { name: 'Không tải được toà nhà' }),
      `vẫn thấy thẻ lỗi; rpc=${summary}`,
    ).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Bảng điều hành mạng' })).toBeVisible();
    const fleetRows = await page.locator('.nc-building-link').count();
    console.log(`[greenx-owner] fleet rows ${fleetRows}`);
    expect(fleetRows).toBeGreaterThan(0);

    // Toà CHƯA provisioning: trạng thái rỗng bình tĩnh, không phải thẻ đỏ.
    await (await visibleSite(page, process.env.FLEET_NC_EMPTY_SITES)).click();
    await page.getByRole('tab', { name: 'Cài đặt', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Không tải được toà nhà' })).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Chưa cấu hình Network Center' })).toBeVisible();
    await expect(page.getByLabel('Chu kỳ kiểm tra (giây)')).toHaveCount(0);
    console.log('[greenx-owner] toà chưa provisioning: hiện "Chưa cấu hình Network Center"');
    await page.waitForTimeout(3_000);

    const afterSummary = JSON.stringify(counts);
    console.log(`[greenx-owner] rpc counts (kể cả trang toà nhà) ${afterSummary}`);
    expect(counts.network_center_list_fleet_v1 ?? 0, afterSummary).toBeLessThanOrEqual(4);
    expect(counts.network_center_get_building_v1 ?? 0, afterSummary).toBeLessThanOrEqual(60);
    expect(consoleErrors, `console errors: ${consoleErrors.join(' | ')}`).toEqual([]);
  });

  test('Greenx TEST, quản lý: cổng mạng đã thu thập, request có trần', async ({ page }) => {
    const consoleErrors = trackConsoleErrors(page);
    await login(page, 'testquanly');
    const detailVisits = new Map<string, number>();
    const counts = countRpcCalls(page, detailVisits);

    await page.goto('/network-center');
    await page.waitForTimeout(SETTLE_MS);
    console.log(`[greenx-manager] rpc counts ${JSON.stringify(counts)}`);
    console.log(`[greenx-manager] console errors ${JSON.stringify(consoleErrors)}`);

    await expect(page.getByRole('heading', { name: 'Không tải được toà nhà' })).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Bảng điều hành mạng' })).toBeVisible();

    // The Greenx fleet contains more buildings than the original four-site fixture.
    // One initial detail per visible site is sufficient; opening a single building has its own ceiling.
    const visibleBuildings = await page.locator('.nc-building-link').count();
    const initialDetails = counts.network_center_get_building_v1 ?? 0;
    expect(initialDetails).toBeGreaterThan(0);
    expect(detailVisits.size).toBe(initialDetails);
    expect(initialDetails).toBeLessThanOrEqual(visibleBuildings);
    await (await visibleSite(page, process.env.FLEET_NC_MONITORED_SITES)).click();
    await expect(page.getByRole('heading', { name: 'Không tải được toà nhà' })).toBeHidden();
    await expect(page.locator('.nc-building-subtitle').first()).toBeVisible();

    const tabList = page.getByRole('tablist', { name: 'Khu chức năng toà nhà' });
    await tabList.getByRole('tab', { name: 'Cổng giao tiếp', exact: true }).click();
    const interfaceRows = page.getByRole('tabpanel', { name: 'Cổng giao tiếp' }).locator('tbody tr');
    await expect(interfaceRows.first()).toBeVisible();
    console.log(`[greenx-manager] interface rows ${await interfaceRows.count()}`);

    await tabList.getByRole('tab', { name: 'Thay đổi', exact: true }).click();
    await expect(page.getByRole('tab', { name: 'Thay đổi', exact: true })).toHaveAttribute('aria-selected', 'true');

    await tabList.getByRole('tab', { name: 'Cài đặt', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Chưa cấu hình Network Center' })).toBeHidden();
    await expect(page.getByLabel('Chu kỳ kiểm tra (giây)')).toBeVisible();
    await page.waitForTimeout(3_000);

    const summary = JSON.stringify(counts);
    console.log(`[greenx-manager] rpc counts (kể cả trang toà nhà) ${summary}`);
    expect(counts.network_center_list_fleet_v1 ?? 0, summary).toBeLessThanOrEqual(4);
    expect((counts.network_center_get_building_v1 ?? 0) - initialDetails, summary).toBeLessThanOrEqual(2);
    expect(consoleErrors, `console errors: ${consoleErrors.join(' | ')}`).toEqual([]);
  });
});
