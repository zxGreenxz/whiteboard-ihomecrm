import { expect, test, type Page } from '@playwright/test';

import {
  parseNetworkCenterBuilding,
  parseNetworkCenterFleet,
  parseNetworkFleetDetails,
  NETWORK_CENTER_FLEET_BATCH_SIZE,
  type NetworkCenterFleetItemDto,
} from '../../src/lib/network-center/dto';
import { credentials, trackConsoleErrors, type UserKey } from './auth';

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
 * Chạy:
 *   cd .e2e-fleet && FLEET_MAIN_EMAIL=… FLEET_MAIN_PASS=… FLEET_PASS_CHUNHA=… \
 *     npx playwright test specs/network-center-request-budget.spec.ts
 */

const RPC_PATTERN = /\/rest\/v1\/rpc\/(network_center_[a-z0-9_]+)/;
const SETTLE_MS = Number(process.env.FLEET_NC_SETTLE_MS || 25_000);

const FLEET_RPC = 'network_center_list_fleet_v1';
const DETAIL_RPC = 'network_center_get_building_v1';
const BATCH_RPC = 'network_center_fleet_details_v1';
const BUDGET = { 'real-org': 60, 'demo-org': 12 } as const;
type Account = keyof typeof BUDGET;

// Dùng đúng dữ liệu mà trang đọc được sau đăng nhập. Không gọi RPC phụ,
// không in ID, tên toà, thông tin router hoặc nội dung lệnh ra nhật ký.
function observeRpc(page: Page, account: Account) {
  const counts: Record<string, number> = {};
  let fleet: NetworkCenterFleetItemDto[] = [];
  const details = new Map<string, { ports: number; polling: number | null | undefined; reads: number }>();
  const requested = new Set<string>();
  let detailReads = 0;
  const pending: Promise<void>[] = [];
  let invalid = 0;
  page.on('request', (request) => {
    if (request.method() !== 'POST') return;
    const match = request.url().match(RPC_PATTERN);
    if (!match) return;
    counts[match[1]] = (counts[match[1]] ?? 0) + 1;
    if (match[1] !== BATCH_RPC && match[1] !== DETAIL_RPC) return;
    try {
      const body = request.postDataJSON();
      const ids: unknown = match[1] === BATCH_RPC ? body.p_building_ids : [body.p_building_id];
      if (!Array.isArray(ids) || !ids.length || ids.length > NETWORK_CENTER_FLEET_BATCH_SIZE ||
        ids.some(id => typeof id !== 'string') || new Set(ids).size !== ids.length) { invalid++; return; }
      detailReads += ids.length;
      for (const id of ids) requested.add(id);
    } catch { invalid++; }
  });
  page.on('response', (response) => {
    if (response.request().method() !== 'POST') return;
    const rpc = response.url().match(RPC_PATTERN)?.[1];
    if (rpc !== FLEET_RPC && rpc !== DETAIL_RPC && rpc !== BATCH_RPC) return;
    if (!response.ok()) { invalid++; return; }
    pending.push(response.json().then((value) => {
      if (rpc === FLEET_RPC) {
        fleet = parseNetworkCenterFleet(value).items;
        return;
      }
      if (rpc === BATCH_RPC) {
        // Bản gọn có cổng nhưng chưa có settings. Chỉ bản đầy đủ mới xác nhận được toà chưa cấu hình.
        const ids: string[] = response.request().postDataJSON().p_building_ids;
        const rows = parseNetworkFleetDetails(value, ids);
        if (rows.size !== ids.length) { invalid++; return; }
        for (const [id, row] of rows) {
          if (!row) { invalid++; continue; }
          const prior = details.get(id);
          details.set(id, { ports: row.interfaces.length, polling: prior?.polling, reads: (prior?.reads ?? 0) + 1 });
        }
        return;
      }
      // Hợp đồng RPC chỉ chấp nhận settings đủ trường hoặc cả sáu trường null.
      const site = parseNetworkCenterBuilding(value);
      if (site.buildingId !== response.request().postDataJSON().p_building_id) { invalid++; return; }
      const prior = details.get(site.buildingId);
      details.set(site.buildingId, {
        ports: site.interfaces.length,
        polling: site.settings?.pollingSeconds ?? null,
        reads: (prior?.reads ?? 0) + 1,
      });
    }).catch(() => { invalid++; }));
  });
  async function checkpoint(stage: string, initial = false) {
    await Promise.all(pending.splice(0));
    const summary = JSON.stringify(counts);
    console.log(`[${account}] ${stage} rpc=${summary} fleet=${fleet.length}`);
    expect(invalid, 'RPC hạm đội hoặc chi tiết lỗi HTTP hoặc sai hợp đồng').toBe(0);
    expect(counts[FLEET_RPC] ?? 0, summary).toBeGreaterThan(0);
    if (!initial) expect(detailReads, summary).toBeGreaterThan(0);
    expect(counts[FLEET_RPC], summary).toBeLessThanOrEqual(4);
    // Một lô N toà vẫn tính đủ N lượt đọc khi đối chiếu trần cũ.
    expect((counts[DETAIL_RPC] ?? 0) + (counts[BATCH_RPC] ?? 0), summary).toBeLessThanOrEqual(BUDGET[account]);
    expect(detailReads, summary).toBeLessThanOrEqual(BUDGET[account]);
    await expect(page.getByRole('heading', { name: 'Không tải được toà nhà' })).toBeHidden();
    return fleet;
  }
  function detailState(id: string) {
    if (invalid > 0) return 'RPC lỗi hoặc sai hợp đồng';
    if (details.has(id)) return 'Đã đọc';
    return requested.has(id) ? 'Đã gửi nhưng chưa có chi tiết' : 'Chưa gửi yêu cầu cho hàng này';
  }
  return { checkpoint, details, requested, detailState };
}

type Monitor = ReturnType<typeof observeRpc>;

async function openFleet(page: Page, monitor: Monitor) {
  await page.goto('/network-center');
  await page.waitForTimeout(SETTLE_MS);
  await expect(page.getByRole('heading', { name: 'Bảng điều hành mạng' })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Chưa tải được chi tiết/ })).toBeHidden();
  const fleet = await monitor.checkpoint('danh sách', true);
  expect(fleet.length, 'Tài khoản phải xem được ít nhất một toà').toBeGreaterThan(0);
  const links = page.locator('.nc-building-link:visible, .nc-card-link:visible');
  await expect(links).toHaveCount(fleet.length);
  // Hạm đội chỉ đọc chi tiết khi có router, sự cố mở hoặc bảo trì.
  const required = fleet.filter(site => site.routerId || site.openIncidents > 0 || site.maintenanceActive);
  // FleetTable theo dõi cả hàng, không theo dõi riêng liên kết bên trong.
  // Tìm lại bằng mã toà tại thời điểm cuộn. Không gọi thêm RPC hoặc in mã toà.
  for (const site of required) {
    if (monitor.details.has(site.buildingId)) continue;
    const position = await links.evaluateAll((nodes, id) => {
      const link = nodes.find(node => node.getAttribute('href') === '/network-center/buildings/' + id);
      const row = link?.closest('[data-building-id]');
      if (!link || !row || row.getAttribute('data-building-id') !== id) return 'Không có hàng khớp liên kết';
      row.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      const rect = link.getBoundingClientRect();
      return rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth
        ? 'Trong khung nhìn' : 'Liên kết nằm ngoài khung nhìn';
    }, site.buildingId);
    expect(position).toBe('Trong khung nhìn');
    await expect.poll(() => monitor.detailState(site.buildingId)).toBe('Đã đọc');
  }
  await monitor.checkpoint('đã cuộn đủ danh sách');
  await expect(page.getByRole('heading', { name: /Chưa tải được chi tiết/ })).toBeHidden();
  expect(required.every(site => monitor.requested.has(site.buildingId) && monitor.details.has(site.buildingId))).toBe(true);
  expect(monitor.requested.size, 'Không yêu cầu thêm toà ngoài phạm vi hiển thị').toBe(required.length);
  expect(monitor.details.size, 'Không gọi chi tiết ngoài phạm vi cần hiển thị').toBe(required.length);
  return { fleet, links };
}

async function selectTab(page: Page, name: string) {
  const tab = page.getByRole('tablist', { name: 'Khu chức năng toà nhà' })
    .getByRole('tab', { name, exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  const panel = page.getByRole('tabpanel', { name, exact: true });
  await expect(panel.getByRole('heading', { name, exact: true })).toBeVisible();
  return panel;
}

async function checkPorts(page: Page, monitor: Monitor, id: string, requirePorts: boolean) {
  await expect(page.getByText('Không gian toà nhà / dữ liệu trực tiếp', { exact: true })).toBeVisible();
  await expect(page.locator('.nc-building-subtitle')).toContainText('RouterOS');
  const panel = await selectTab(page, 'Cổng giao tiếp');
  const table = panel.getByRole('table', { name: 'Trạng thái và lưu lượng từng cổng MikroTik' });
  await monitor.checkpoint('cổng giao tiếp');
  const detail = monitor.details.get(id);
  if (!detail || detail.polling === undefined || detail.reads < 2) throw new Error('Thiếu lượt đọc chi tiết sau khi chọn toà');
  // DEMO có thể chỉ có cấu hình. Ca real-org bắt buộc kiểm bảng có dữ liệu.
  if (requirePorts) expect(detail.ports, 'Cần có cổng MikroTik thật').toBeGreaterThan(0);
  if (detail.ports > 0) {
    await expect(table).toBeVisible();
    if (detail.ports > 32) await panel.getByRole('button', { name: 'Xem tất cả', exact: true }).first().click();
    await expect(table.locator('tbody tr')).toHaveCount(detail.ports);
  } else {
    await expect(panel.getByText('Chưa có dữ liệu cổng giao tiếp.', { exact: true })).toBeVisible();
    await expect(table).toHaveCount(0);
  }
  console.log(`[network-center] số cổng hiển thị khớp RPC: ${detail.ports}`);
  return detail;
}

async function loginWith(page: Page, email: string, pass: string) {
  const response = await page.goto('/login', { waitUntil: 'domcontentloaded' });
  expect(response?.ok(), 'Không tải được trang đăng nhập').toBe(true);
  await page.getByRole('textbox', { name: 'Tài Khoản' }).fill(email);
  await page.getByRole('textbox', { name: 'Mật khẩu' }).fill(pass);
  await page.getByRole('button', { name: 'Đăng nhập' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { waitUntil: 'domcontentloaded', timeout: 45_000 });
}

function mainCredentials(): { email: string; pass: string } {
  const email = process.env.FLEET_MAIN_EMAIL;
  const pass = process.env.FLEET_MAIN_PASS;
  if (!email || !pass) {
    throw new Error(
      'Thiếu FLEET_MAIN_EMAIL / FLEET_MAIN_PASS cho tài khoản tổ chức thật. '
      + 'Giá trị nằm ở CLAUDE.local.md — KHÔNG commit vào repo.',
    );
  }
  return { email, pass };
}

function demoCredentials(who: UserKey = 'chunha') {
  return credentials(who);
}

test.describe('Network Center request budget', () => {
  test('tổ chức thật: trạng thái rỗng, cổng có dữ liệu và request có trần', async ({ page }) => {
    const { email, pass } = mainCredentials();
    const consoleErrors = trackConsoleErrors(page);
    await loginWith(page, email, pass);
    const monitor = observeRpc(page, 'real-org');
    const { fleet, links } = await openFleet(page, monitor);

    // Khi không có router, sự cố hay bảo trì, danh sách không đọc chi tiết.
    // OFF chỉ là ứng viên; sau khi mở phải xác minh cả RPC lẫn trạng thái UI.
    const empty = fleet.find(site => monitor.details.get(site.buildingId)?.polling === null)
      ?? fleet.find(site => site.rolloutState === 'OFF' && !monitor.details.has(site.buildingId));
    if (!empty) throw new Error('Thiếu toà chưa cấu hình trong phạm vi tài khoản chính');
    const live = fleet.find(site => site.routerId && (monitor.details.get(site.buildingId)?.ports ?? 0) > 0);
    if (!live) throw new Error('Thiếu toà có cổng MikroTik trong phạm vi tài khoản chính');

    // Theo link nội bộ để kiểm cùng phiên mà không tải lại toàn bộ danh sách.
    const paths = await links.evaluateAll(nodes => nodes.map(node => node.getAttribute('href')));
    const index = paths.indexOf(`/network-center/buildings/${live.buildingId}`);
    expect(index, 'Toà có cổng phải có liên kết trên màn danh sách').toBeGreaterThanOrEqual(0);
    await links.nth(index).click();
    await expect.poll(() => new URL(page.url()).pathname.endsWith('/' + live.buildingId)).toBe(true);
    await checkPorts(page, monitor, live.buildingId, true);

    await page.goto(`/network-center/buildings/${empty.buildingId}?tab=settings`);
    const settings = page.getByRole('tabpanel', { name: 'Cài đặt', exact: true });
    await expect(settings.getByRole('heading', { name: 'Chưa cấu hình Network Center' })).toBeVisible();
    await expect(page.getByLabel('Chu kỳ kiểm tra (giây)')).toHaveCount(0);
    await page.waitForTimeout(3_000);
    await monitor.checkpoint('sau khi mở cài đặt trống');
    expect(monitor.details.get(empty.buildingId)?.polling, 'RPC phải có settings toàn null').toBeNull();
    expect(consoleErrors.length, 'Không có lỗi console').toBe(0);
  });

  test('tổ chức DEMO: đối chiếu cổng, thay đổi, cài đặt và trần request', async ({ page }) => {
    const { email, pass } = demoCredentials();
    const consoleErrors = trackConsoleErrors(page);
    await loginWith(page, email, pass);
    const monitor = observeRpc(page, 'demo-org');
    const { fleet } = await openFleet(page, monitor);
    // Tải settings khi mở toà. Sau đó vẫn phải đối chiếu cấu hình đầy đủ và chu kỳ trên UI.
    const configured = fleet.filter(site => site.routerId && monitor.details.get(site.buildingId)?.polling !== null);
    const site = configured.find(item => (monitor.details.get(item.buildingId)?.ports ?? 0) > 0) ?? configured[0];
    if (!site) throw new Error('Thiếu toà DEMO có router và cài đặt trong phạm vi tài khoản');

    await page.goto(`/network-center/buildings/${site.buildingId}`);
    const detail = await checkPorts(page, monitor, site.buildingId, false);
    const changes = await selectTab(page, 'Thay đổi');
    await expect(changes.getByText(/^\d+ lần thực hiện$/)).toBeVisible();
    const settings = await selectTab(page, 'Cài đặt');
    await expect(page.getByRole('heading', { name: 'Chưa cấu hình Network Center' })).toBeHidden();
    const polling = settings.getByLabel('Chu kỳ kiểm tra (giây)');
    await expect(polling).toBeVisible();
    expect(detail.polling).not.toBeNull();
    await expect(polling).toHaveValue(String(detail.polling));
    await page.waitForTimeout(3_000);
    await monitor.checkpoint('sau khi mở cài đặt DEMO');
    expect(consoleErrors.length, 'Không có lỗi console').toBe(0);
  });
});
