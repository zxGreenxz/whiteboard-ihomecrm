// Kiểm tra nhà — bằng chứng VỊ TRÍ không được để phát hiện muộn.
//
// Ca thật 27/07/2026 (toà 158PVC): 7/7 ảnh có geofence_status='gps_denied' vì
// nhân viên đứng trong nhà, GPS chính xác cao timeout 15s mà mỗi lần mở camera
// lại bắt lại từ đầu. Mọi mục checklist ✓ nhưng bấm Hoàn tất thì báo "Cần ≥1 ảnh
// trong bán kính toà" — và KHÔNG còn mục nào để bấm chụp nữa (ngõ cụt).
//
// Spec này chạy trên dev server local (FLEET_BASE_URL=http://localhost:8080) vì
// bản vá chưa lên prod. RPC ghi đều bị mock → KHÔNG đụng dữ liệu org nào.
import { expect, test, type Locator, type Page, type Request, type Route } from '@playwright/test';
import { credentials, trackConsoleErrors } from './auth';

const APP_URL = (process.env.FLEET_BASE_URL || 'http://localhost:8080').replace(/\/$/, '');
const RPC = (name: string) => `**/rest/v1/rpc/${name}*`;

// Camera giả của Chromium + tự chấp nhận prompt quyền camera.
test.use({
  viewport: { width: 390, height: 844 },
  launchOptions: async ({ launchOptions }, use) => {
    await use({
      ...launchOptions,
      args: [...(launchOptions.args ?? []), '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
    });
  },
});

const BUILDING_ID = '10000000-0000-4000-8000-000000000001';
const BUILDING = { name: '158PVC-TEST', lat: 10.845786, lng: 106.649803 };

const summary = {
  today: { date: '2026-07-27', status: 'none', tick_source: null },
  attend: { n_chuan: 27, day_rate: 222_222, ticked_days: 12, tam_tinh: 2_666_664, budget: 6_000_000 },
  streak: { current: 3, best: 8, breaks_no_leave: 0, shields_free_left: 2, shields_reserve_left: 1, banked: [], next: null },
  pending_checks: [],
  leave: { quota: 1, used: 0, left: 1 },
  stage: 'shadow_coverage',
};

const missions = [
  {
    building_id: BUILDING_ID,
    building_name: BUILDING.name,
    cluster_id: null,
    latitude: BUILDING.lat,
    longitude: BUILDING.lng,
    street_address: '158 Phan Văn Trị',
    ward: 'Phường 1',
    district: 'Gò Vấp',
    province: 'TP. Hồ Chí Minh',
    public_map_url: null,
    last_touch_date: '2026-07-20',
    last_full_date: '2026-07-18',
    days_since_touch: 7,
    days_since_full: 9,
    vacant_rooms: 2,
    rooms_total: 12,
    expiring_contracts: 0,
    open_jobs: 0,
    score: 10,
    priority_bucket: 0,
    // Màn Hôm nay (DayBoard) chỉ hiện nút «Bắt đầu FULL» cho toà FULL bắt buộc.
    priority_label: 'mandatory_full',
    touch_sla_days: 4,
    full_interval_days: 7,
    checked_today: false,
    last_full_by_name: 'Demo Quản lý',
    color: 'red',
    reason: '9 ngày chưa FULL · 7 ngày chưa ghé',
  },
];

const session = {
  session_id: '20000000-0000-4000-8000-000000000001',
  type: 'FULL',
  status: 'open',
  session_date: '2026-07-27',
  checklist: [
    { key: 'tu_dien', label: 'Tủ điện tổng / CB', required: true, done: false },
    { key: 'pccc', label: 'PCCC — bình + lối thoát', required: true, done: false },
  ],
  reqs: { rooms: 12, size_idx: 1, photos_min: 5, dwell_min_seconds: 600 },
  photos_count: 0,
  dwell_seconds: 0,
  started_at: new Date().toISOString(),
  slot_counts: {},
};

// Bản dựng thử của fleet chỉ cho gọi TEST (CSP connect-src), còn production cho hai dịch vụ đổi
// toạ độ → địa chỉ in lên ảnh; app đã tự bỏ qua khi không gọi được, nên lỗi CSP đó không phải lỗi app.
const GEOCODER = /photon\.komoot\.io|nominatim\.openstreetmap\.org/;
const appErrors = (errors: string[]) => errors.filter((e) => !GEOCODER.test(e));

async function fulfillJson(route: Route, value: unknown) {
  await route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify(value) });
}

async function loginAt(page: Page, who: 'quanly' | 'sysadmin' = 'quanly') {
  const user = credentials(who);
  const response = await page.goto(`${APP_URL}/login`, { waitUntil: 'domcontentloaded' });
  if (!response?.ok()) throw new Error(`Trang đăng nhập chưa tải được (HTTP ${response?.status() ?? 'n/a'}).`);
  await page.getByRole('textbox', { name: 'Tài Khoản' }).fill(user.email);
  await page.getByRole('textbox', { name: 'Mật khẩu' }).fill(user.pass);
  await page.getByRole('button', { name: 'Đăng nhập' }).click();
  await page.waitForURL((url) => url.origin === new URL(APP_URL).origin && !url.pathname.startsWith('/login'), {
    waitUntil: 'domcontentloaded', timeout: 45_000,
  });
}

/** Mock toàn bộ đường ghi của phiên kiểm tra; `geo` = kết quả server chấm ảnh. */
async function mockInspection(page: Page, geo: 'ok' | 'gps_denied' | 'out_of_range') {
  await page.route(RPC('get_my_day_summary'), (r) => fulfillJson(r, summary));
  // Lịch cùng ngày với dữ liệu giả. Một ngày nghỉ sẽ ẩn tuyến sau khi tải lịch xong.
  await page.route(RPC('vn_workdays'), (r) => fulfillJson(r, [summary.today.date]));
  await page.route(RPC('v5_route_candidates_self'), (r) => fulfillJson(r, missions));
  await page.route(RPC('start_inspection'), (r) => fulfillJson(r, session));
  await page.route(RPC('submit_inspection_photo'), (r) =>
    fulfillJson(r, { accepted: true, geofence_status: geo, distance_m: geo === 'out_of_range' ? 480 : null }),
  );
  // Đếm ảnh có vị trí đọc Content-Range; khác origin nên phải mở header này như PostgREST thật.
  await page.route('**/rest/v1/inspection_photos*', (r) =>
    r.fulfill({
      status: 200, contentType: 'application/json',
      headers: { 'content-range': '*/0', 'access-control-expose-headers': 'Content-Range' }, body: '[]',
    }),
  );
  await page.route('**/storage/v1/object/job-attachments/**', (r) =>
    fulfillJson(r, { Key: new URL(r.request().url()).pathname.split('/object/')[1] }),
  );
}

/** Mở phiên Kiểm tra nhà từ màn Hôm nay (/my-day): dòng toà + nút «Bắt đầu FULL». */
async function openRunner(page: Page) {
  await page.goto(`${APP_URL}/my-day`);
  await expect(page.getByRole('button', { name: new RegExp(`Kiểm tra ${BUILDING.name}`) })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Bắt đầu FULL', exact: true }).click();
  await expect(page.getByRole('heading', { name: new RegExp(`Kiểm tra nhà · ${BUILDING.name}`) })).toBeVisible();
}

test('không bắt được vị trí: cảnh báo NGAY ở camera và ở phiên, có nút đi tiếp', async ({ page, context }) => {
  const consoleErrors = trackConsoleErrors(page);
  await loginAt(page);
  await mockInspection(page, 'gps_denied');
  // KHÔNG grant geolocation → trình duyệt từ chối như khi đứng trong hầm/tủ điện
  await context.clearPermissions();

  await openRunner(page);
  await page.getByRole('button', { name: /Tủ điện tổng/ }).click();

  // 1) Camera phải nói thẳng là ảnh này không tính, ngay trước khi bấm chụp
  const warn = page.getByText('Chưa bắt được vị trí');
  await expect(warn).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Thử lấy vị trí lại' })).toBeVisible();

  // 2) Bấm chụp lần đầu = cảnh báo, không chụp vội; lần hai mới chụp (không CHẶN)
  const shutter = page.getByRole('button', { name: 'Chụp ảnh' });
  await shutter.click();
  await expect(page.getByText('Bấm lần nữa để chụp dù chưa có vị trí')).toBeVisible();
  await shutter.click();
  await page.getByRole('button', { name: 'Dùng ảnh này' }).click();

  // 3) Về phiên: cảnh báo thiếu bằng chứng vị trí + ĐƯỜNG ĐI TIẾP (đây là chỗ
  //    trước đây bí: mục đã ✓ hết mà banner chỉ nói "cần ảnh trong bán kính")
  await expect(page.getByText('Còn thiếu 1 ảnh có vị trí tại toà')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Chụp ảnh có vị trí' })).toBeVisible();
  await expect(page.getByRole('button', { name: /GPS trục trặc/ })).toBeVisible();

  expect(appErrors(consoleErrors), `console errors: ${consoleErrors.join(' | ')}`).toEqual([]);
});

test('có vị trí trong bán kính: phiên hiện "1 ảnh có vị trí ✓", không cảnh báo', async ({ page, context }) => {
  const consoleErrors = trackConsoleErrors(page);
  await loginAt(page);
  await mockInspection(page, 'ok');
  await context.grantPermissions(['geolocation'], { origin: new URL(APP_URL).origin });
  await context.setGeolocation({ latitude: BUILDING.lat, longitude: BUILDING.lng });

  await openRunner(page);
  await page.getByRole('button', { name: /Tủ điện tổng/ }).click();

  await expect(page.getByText(/Trong phạm vi/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Chưa bắt được vị trí')).toHaveCount(0);
  await page.getByRole('button', { name: 'Chụp ảnh' }).click(); // 1 lần bấm là chụp
  await page.getByRole('button', { name: 'Dùng ảnh này' }).click();

  await expect(page.getByText('1 ảnh có vị trí ✓')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('Còn thiếu 1 ảnh có vị trí tại toà')).toHaveCount(0);

  expect(appErrors(consoleErrors), `console errors: ${consoleErrors.join(' | ')}`).toEqual([]);
});

// Khi mở và khi bấm hoàn tất phải lấy vị trí mới. Mọi lệnh ghi đều mô phỏng.
// Máy chủ tự đo khoảng cách; ở đây giả lời từ chối của máy chủ để kiểm phần màn hình.
const sessionFloors = {
  ...session,
  checklist: [
    { key: 'hanh_lang_t1', label: 'Hành lang tầng 1', required: true, done: false, floor: 1, kind: 'floor' },
    { key: 'hanh_lang_t2', label: 'Hành lang tầng 2', required: true, done: false, floor: 2, kind: 'floor' },
    { key: 'hanh_lang_t3', label: 'Hành lang tầng 3', required: true, done: false, floor: 3, kind: 'floor' },
    { key: 'san_thuong', label: 'Sân thượng / mái', required: true, done: false, kind: 'fixed' },
    { key: 'nha_xe', label: 'Nhà xe / chỗ để xe', required: true, done: false, kind: 'fixed' },
    { key: 'pccc', label: 'PCCC — bình + lối thoát', required: true, done: false, random: true, kind: 'random' },
    { key: 'dong_ho_dien', label: 'Đồng hồ điện từng phòng', required: true, done: false, random: true, kind: 'random' },
    { key: 'phong_trong', label: 'Vào trong phòng trống', required: true, done: false, kind: 'vacant' },
  ],
  reqs: { rooms: 8, size_idx: 0, photos_min: 8, dwell_min_seconds: 600, items_required: 8, random_count: 2, items_short: 0, start_gps_required: true },
  start_check: { status: 'ok', distance_m: 12, accuracy_m: 8, enforced: true },
};

test('bắt đầu FULL ở xa: bị chặn, nói còn cách bao xa; tới toà bấm Thử lại thì mở được', async ({ page, context }) => {
  const consoleErrors = trackConsoleErrors(page);
  await loginAt(page);
  await mockInspection(page, 'ok');
  const bodies: Record<string, unknown>[] = [];
  await page.route(RPC('start_inspection'), async (route) => {
    bodies.push(route.request().postDataJSON() as Record<string, unknown>);
    if (bodies.length === 1) {
      await route.fulfill({
        status: 400, contentType: 'application/json',
        body: JSON.stringify({ code: 'P0001', hint: 'full_start_location',
          message: 'Bạn đang cách toà 1112 m. Cần đứng trong 70 m quanh toà mới bắt đầu kiểm tra FULL được.',
          details: JSON.stringify({ reason: 'out_of_range', distance_m: 1112, radius_m: 70, accuracy_m: 15 }) }),
      });
      return;
    }
    await fulfillJson(route, sessionFloors);
  });
  await context.grantPermissions(['geolocation'], { origin: new URL(APP_URL).origin });
  await context.setGeolocation({ latitude: BUILDING.lat + 0.01, longitude: BUILDING.lng, accuracy: 15 });

  await openRunner(page);
  const block = page.getByTestId('full-start-block');
  await expect(block).toContainText('Bạn chưa ở toà', { timeout: 30_000 });
  await expect(block).toContainText('cách toà 1112 m');
  await expect(page.getByRole('button', { name: 'Hoàn tất' })).toHaveCount(0);
  expect(bodies[0]).toMatchObject({ p_type: 'FULL', p_gps_state: 'ok' });
  expect(Number(bodies[0]!.p_lat)).toBeCloseTo(BUILDING.lat + 0.01, 5);

  await context.setGeolocation({ latitude: BUILDING.lat, longitude: BUILDING.lng, accuracy: 8 });
  await block.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByRole('button', { name: 'Hoàn tất' })).toBeVisible({ timeout: 30_000 });
  expect(Number(bodies[1]!.p_lat)).toBeCloseTo(BUILDING.lat, 5);
  const floors = page.getByRole('region', { name: 'Hành lang từng tầng' });
  await expect(floors.getByRole('button')).toHaveText(['Hành lang tầng 1', 'Hành lang tầng 2', 'Hành lang tầng 3']);
  await expect(floors).toContainText('0/3');
  await expect(page.getByRole('region', { name: 'Mục ngẫu nhiên hôm nay' })).toContainText('Đồng hồ điện từng phòng');

  await expect(page.getByText(/tại toà ≥10 phút/)).toBeVisible();
  const finishes: Record<string, unknown>[] = [];
  await page.route(RPC('complete_inspection'), async (route) => {
    finishes.push(route.request().postDataJSON() as Record<string, unknown>);
    if (finishes.length === 1) {
      await route.fulfill({
        status: 400, contentType: 'application/json',
        body: JSON.stringify({ code: 'P0001', hint: 'full_start_location',
          message: 'Bạn đang cách tòa 1112 m. Hãy đến trong phạm vi 70 m rồi thử lại.',
          details: JSON.stringify({ reason: 'out_of_range', distance_m: 1112, radius_m: 70, accuracy_m: 12 }) }),
      });
      return;
    }
    await fulfillJson(route, { status: 'presence', missing: ['Ở lại thêm 10 phút nữa'] });
  });
  await context.setGeolocation({ latitude: BUILDING.lat + 0.01, longitude: BUILDING.lng, accuracy: 12 });
  const finish = page.getByRole('button', { name: 'Hoàn tất', exact: true });
  await finish.click();
  await expect(page.getByTestId('finish-location-error')).toContainText(BUILDING.name);
  await expect(page.getByTestId('finish-location-error')).toContainText('1112 m');
  expect(finishes[0]).toMatchObject({ p_session: sessionFloors.session_id, p_gps_state: 'ok', p_accuracy_m: 12 });
  expect(Number(finishes[0]!.p_lat)).toBeCloseTo(BUILDING.lat + 0.01, 5);

  // Không tràn ngang ở khổ hẹp nhất đang hỗ trợ.
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const overflow = await page.getByRole('dialog').evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow, `tràn ngang ở ${width}px`).toBeLessThanOrEqual(0);
  }
  await context.setGeolocation({ latitude: BUILDING.lat, longitude: BUILDING.lng, accuracy: 9 });
  await finish.click();
  await expect(page.getByTestId('finish-location-error')).toHaveCount(0);
  await expect(page.getByText(/Ở lại thêm 10 phút nữa/)).toBeVisible();
  expect(finishes).toHaveLength(2);
  expect(Number(finishes[1]!.p_lat)).toBeCloseTo(BUILDING.lat, 5);
  expect(bodies).toHaveLength(2);
  expect(appErrors(consoleErrors), `console errors: ${consoleErrors.join(' | ')}`).toEqual([]);
});

test('chủ xem đúng thời gian, GPS và lượt cũ mở từ xa trên điện thoại và máy tính', async ({ page }) => {
  const errors = trackConsoleErrors(page);
  await loginAt(page, 'sysadmin');
  await page.route('**/rest/v1/inspection_sessions?*', (route) => fulfillJson(route, [{
    ...session, id: session.session_id, status: 'presence', start_geofence_status: 'out_of_range',
    dwell_seconds: 900, buildings: { name: 'Tòa mẫu GPS' }, building_id: BUILDING_ID, user_id: null,
  }]));
  await page.goto(`${APP_URL}/reports/coverage`);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.getByRole('tab', { name: 'Nhật ký KT' }).click();
    const old = page.getByRole('button', { name: /Tòa mẫu GPS/ });
    await expect(old).toContainText('Chưa xác nhận có mặt');
    await expect(old).not.toContainText('ở 15:00');
    await page.getByRole('tab', { name: 'Cài đặt v5' }).click();
    const panel = page.getByTestId('full-inspection-settings');
    await expect(panel).toContainText('Kiểm tra nhanh không cần chờ');
    await expect(panel.locator('tbody tr td:last-child')).toHaveText(['10', '10', '10']);
    await expect(panel.getByRole('switch')).toHaveCount(0);
    expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  }
  expect(appErrors(errors)).toEqual([]);
});

// Mạng di động mất phản hồi sau khi đã nhận thân ảnh. Chỉ đăng nhập TEST thật.
// Phiếu, tệp, ghi thưởng và ngày công bên dưới đều là dữ liệu giả của trình duyệt.
test.afterEach(async ({ page }, info) => {
  if (info.status !== info.expectedStatus && !page.isClosed()) {
    await info.attach('Màn hình khi lỗi', { body: await page.screenshot(), contentType: 'image/png' });
  }
});

// Chỉ đọc tệp của multipart. Mỗi lần gửi có thể có boundary khác nhau.
async function cameraFile(req: Request) {
  const raw = req.postDataBuffer();
  if (!raw?.length) throw new Error('Thiếu nội dung ảnh gửi đi');
  const body = new Response(new Uint8Array(raw), { headers: { 'content-type': req.headers()['content-type'] } });
  const files = [...(await body.formData()).values()].filter(value => typeof value !== 'string');
  const file = files[0];
  if (files.length !== 1 || !file?.size || !['image/jpeg', 'image/webp'].includes(file.type)) {
    throw new Error('Mỗi lần gửi phải có đúng một ảnh camera');
  }
  return { type: file.type, bytes: Buffer.from(await file.arrayBuffer()) };
}

type CameraFile = Awaited<ReturnType<typeof cameraFile>>;

async function expectCameraContent(preview: Locator, file: CameraFile) {
  const same = await preview.evaluate(async (img: HTMLImageElement, uploaded) => {
    await img.decode();
    const data = Uint8Array.from(atob(uploaded.b64), letter => letter.charCodeAt(0));
    const sent = await createImageBitmap(new Blob([data], { type: uploaded.type }));
    try {
      const w = img.naturalWidth, h = img.naturalHeight;
      const canvas = new OffscreenCanvas(sent.width, sent.height);
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      // Camera giả Chromium tạo JPEG, hiển thị và gửi nguyên ảnh nếu đủ nhỏ.
      if (uploaded.type === 'image/jpeg') {
        if (sent.width !== w || sent.height !== h) return false;
        ctx.drawImage(img, 0, 0);
        const before = ctx.getImageData(0, 0, w, h).data;
        ctx.drawImage(sent, 0, 0);
        const after = ctx.getImageData(0, 0, w, h).data;
        return before.every((value, i) => value === after[i]);
      }
      // Với khung hình phải nén, đối chiếu WebP được mã hoá từ chính ảnh
      // xem trước bằng các mức chất lượng được imageCompress hỗ trợ.
      const scale = Math.min(1, 1600 / Math.max(w, h));
      if (sent.width !== Math.round(w * scale) || sent.height !== Math.round(h * scale)) return false;
      ctx.drawImage(img, 0, 0, sent.width, sent.height);
      for (const quality of [0.82, 0.7, 0.6]) {
        const blob = await canvas.convertToBlob({ type: 'image/webp', quality });
        if (blob.size !== data.length) continue;
        const bytes = new Uint8Array(await blob.arrayBuffer());
        if (bytes.every((value, i) => value === data[i])) return true;
      }
      return false;
    } finally { sent.close(); }
  }, { b64: file.bytes.toString('base64'), type: file.type });
  expect(same, 'Tệp gửi đi phải chứa đúng ảnh camera đang xem, bao gồm dấu giờ và vị trí').toBe(true);
}

/** Một việc sửa chữa tại toà. Cùng một dòng trả lời cho danh sách việc và lần đọc lại lúc hoàn thành. */
const repairJob = () => ({
  id: '20000000-0000-4000-8000-000000000002', code: 'JOB-TEST-0001', title: 'Sửa phòng thử',
  source_kind: 'OWNER', priority: 'NORMAL', status: 'IN_PROGRESS', created_at: new Date().toISOString(),
  description: null, building_id: BUILDING_ID, room_id: null, job_type_id: null, assignee_id: null,
  assignee_name: null, completion_description: null, deadline: null, completion_time: null,
  attachments: [], rooms: null, job_types: null, profiles: null,
  buildings: { id: BUILDING_ID, name: BUILDING.name, latitude: BUILDING.lat, longitude: BUILDING.lng },
  updated_at: new Date().toISOString(), postpone_count: 0, pending: [],
  job_type: { system_key: 'sua_chua', steps: null, photo_required: null, on_site: true },
});

for (const width of [390, 1280]) {
  test(`hoàn thành phiếu ở ${width}px: còn ảnh sau lỗi, gửi lại đúng ảnh, chỉ ghi một lần`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 844 });
    const errors = trackConsoleErrors(page);
    const job = repairJob();
    await loginAt(page);
    // Toà vừa FULL hôm nay: không hỏi kiểm tra FULL.
    await page.route(RPC('v5_route_candidates_self'), r =>
      fulfillJson(r, [{ ...missions[0], priority_bucket: 4, priority_label: 'checked_today', days_since_full: 0, checked_today: true }]));
    await context.grantPermissions(['geolocation'], { origin: new URL(APP_URL).origin });
    await context.setGeolocation({ latitude: BUILDING.lat, longitude: BUILDING.lng });
    const sent: string[] = [];
    const files: CameraFile[] = [];
    const stopByHand = width === 1280;
    const beforeRetry = stopByHand ? 1 : 3;
    let release!: () => void;
    const slow = new Promise<void>(resolve => { release = resolve; });
    const writes: Record<string, unknown>[] = [];
    let checks = 0;
    let awards = 0;
    let ticks = 0;
    await page.route(RPC('get_org_work_settings_v1'), r => fulfillJson(r, {}));
    await page.route(RPC('award_job_bonus'), r => { awards++; return fulfillJson(r, []); });
    await page.route(RPC('v5_tick_from_job'), r => { ticks++; return fulfillJson(r, { ticked: false }); });
    await page.route(RPC('complete_job_v1'), r => r.abort());
    await page.route('**/rest/v1/jobs?*', r => {
      if (r.request().method() === 'GET') {
        // fetchAllRows hỏi đến trang rỗng kể cả khi trang đầu chỉ có một phiếu.
        const offset = Number(new URL(r.request().url()).searchParams.get('offset'));
        return fulfillJson(r, offset === 0 ? [job] : []);
      }
      if (r.request().method() !== 'PATCH') return r.abort();
      const body = r.request().postDataJSON();
      writes.push(body);
      return fulfillJson(r, { ...job, ...body });
    });
    await page.route('**/storage/v1/object/info/job-attachments/**', r => {
      checks++;
      return r.fulfill({ status: 404, json: { error: 'Not found' } });
    });
    await page.route('**/storage/v1/object/job-attachments/**', async r => {
      const req = r.request();
      expect(req.method()).toBe('POST');
      expect(req.headers()['x-upsert']).toBe('false');
      const key = new URL(req.url()).pathname.split('/object/')[1];
      files.push(await cameraFile(req));
      sent.push(key);
      if (stopByHand && sent.length === 1) {
        await slow;
        return r.abort('aborted');
      }
      if (sent.length <= beforeRetry) return r.fulfill({ status: 503, json: { statusCode: 503 } });
      return fulfillJson(r, { Key: key });
    });
    await page.goto(APP_URL + '/tasks?job=' + job.id);
    const detail = page.getByRole('dialog').filter({ hasText: job.title });
    await expect(detail).toBeVisible({ timeout: 30_000 });
    await detail.getByRole('button', { name: 'Hoàn thành', exact: true }).click();
    const capture = page.getByRole('button', { name: 'Chụp ảnh & hoàn thành' });
    await expect(capture).toBeVisible();
    await capture.click();
    await expect(page.getByText(/Trong phạm vi/)).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Chụp ảnh', exact: true }).click();
    const preview = page.getByAltText('Ảnh vừa chụp');
    await expect(preview).toBeVisible();
    const original = await preview.getAttribute('src');
    await page.getByRole('button', { name: 'Dùng ảnh này' }).click();
    if (stopByHand) {
      try {
        await expect.poll(() => sent.length).toBe(1);
        await page.getByRole('button', { name: 'Dừng gửi' }).click();
      } finally {
        release();
      }
    } else {
      await expect(page.getByText(/Đang thử tải lại/)).toBeVisible();
    }
    const retry = page.getByRole('button', { name: 'Gửi lại ảnh' });
    await expect(retry).toBeVisible({ timeout: 15_000 });
    expect(await preview.getAttribute('src')).toBe(original);
    expect(sent).toHaveLength(beforeRetry);
    await expectCameraContent(preview, files[0]);
    expect(writes).toHaveLength(0);
    expect([awards, ticks]).toEqual([0, 0]);
    await test.info().attach('Ảnh giữ lại ' + width, { body: await page.screenshot(), contentType: 'image/png' });
    await retry.click();
    await expect(page.getByRole('heading', { name: 'Đã hoàn thành công việc' })).toBeVisible();
    expect(checks).toBe(1);
    expect(sent).toHaveLength(beforeRetry + 1);
    expect(files).toHaveLength(sent.length);
    expect(files.every(f => f.type === files[0].type && f.bytes.equals(files[0].bytes)),
      'Cả lần tự thử lại và bấm gửi lại đều phải giữ nguyên byte ảnh đầu tiên').toBe(true);
    expect(new Set(sent).size).toBe(1);
    expect(sent[0]).toContain('/jobs/' + job.id + '/');
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      status: 'COMPLETED', completion_attachments: [expect.stringContaining(sent[0])],
      completion_lat: BUILDING.lat, completion_lng: BUILDING.lng, completion_captured_at: expect.any(String),
    });
    expect(writes[0]).not.toHaveProperty('completion_time');
    await expect.poll(() => [awards, ticks]).toEqual([1, 1]);
    expect(appErrors(errors)).toEqual([]);
  });
}

// Đổi giữa bề rộng điện thoại và máy tính thì trang dựng lại, hộp đang mở đóng theo: mỗi ca giữ một kiểu màn.
for (const [now, widths] of [[true, [320, 390]], [false, [1280]]] as const) {
  test(`hoàn thành việc tại toà quá hạn FULL ở ${widths.at(-1)}px: phải chọn mới xong được, chọn ${now ? 'luôn thì mở phiên FULL' : 'để sau thì xong như thường'}`, async ({ page, context }) => {
    await page.setViewportSize({ width: widths[0], height: 844 });
    const errors = trackConsoleErrors(page);
    const job = repairJob();
    const writes: Record<string, unknown>[] = [];
    await loginAt(page);
    await mockInspection(page, 'ok');
    await context.grantPermissions(['geolocation'], { origin: new URL(APP_URL).origin });
    await context.setGeolocation({ latitude: BUILDING.lat, longitude: BUILDING.lng });
    await page.route('**/rest/v1/inspection_sessions?*', r => fulfillJson(r, []));
    await page.route(RPC('get_org_work_settings_v1'), r => fulfillJson(r, {}));
    await page.route(RPC('award_job_bonus'), r => fulfillJson(r, []));
    await page.route(RPC('v5_tick_from_job'), r => fulfillJson(r, { ticked: false }));
    await page.route('**/rest/v1/jobs?*', r => {
      if (r.request().method() === 'GET') {
        const offset = Number(new URL(r.request().url()).searchParams.get('offset'));
        return fulfillJson(r, offset === 0 ? [job] : []);
      }
      if (r.request().method() !== 'PATCH') return r.abort();
      const body = r.request().postDataJSON();
      writes.push(body);
      return fulfillJson(r, { ...job, ...body });
    });
    await page.goto(APP_URL + '/tasks?job=' + job.id);
    const detail = page.getByRole('dialog').filter({ hasText: job.title });
    await expect(detail).toBeVisible({ timeout: 30_000 });
    await detail.getByRole('button', { name: 'Hoàn thành', exact: true }).click();

    const ask = page.getByRole('region', { name: 'Kiểm tra FULL' });
    await expect(ask).toContainText(`${BUILDING.name} đã quá hạn kiểm tra FULL 2 ngày.`);
    const capture = page.getByRole('button', { name: 'Chụp ảnh & hoàn thành' });
    await expect(capture).toBeDisabled();
    for (const width of widths) {
      await page.setViewportSize({ width, height: 844 });
      expect(await ask.evaluate(el => el.scrollWidth - el.clientWidth), `tràn ngang ở ${width}px`).toBeLessThanOrEqual(0);
      await test.info().attach('Hỏi FULL ' + width, { body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png' });
    }
    await ask.getByRole('button', { name: now ? 'Kiểm tra FULL luôn' : 'Để sau' }).click();
    await expect(ask).toContainText(now ? 'Hoàn thành việc này xong sẽ có nút bắt đầu kiểm tra FULL.' : 'Hạn FULL của toà vẫn giữ nguyên.');
    await expect(capture).toBeEnabled();
    await test.info().attach('Đã chọn', { body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png' });

    await capture.click();
    await expect(page.getByText(/Trong phạm vi/)).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Chụp ảnh', exact: true }).click();
    await page.getByRole('button', { name: 'Dùng ảnh này' }).click();
    await expect(page.getByRole('heading', { name: 'Đã hoàn thành công việc' })).toBeVisible();
    expect(writes).toEqual([expect.objectContaining({ status: 'COMPLETED' })]);
    const start = page.getByRole('button', { name: 'Bắt đầu kiểm tra FULL ' + BUILDING.name });
    await expect(start).toHaveCount(now ? 1 : 0);
    await test.info().attach('Xong việc', { body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png' });
    if (now) {
      await start.click();
      await expect(page.getByRole('heading', { name: new RegExp(`Kiểm tra nhà · ${BUILDING.name}`) })).toBeVisible();
      await expect(page.getByRole('button', { name: /Tủ điện tổng/ })).toBeVisible();
      await test.info().attach('Vào phiên FULL', { body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png' });
    }
    expect(appErrors(errors)).toEqual([]);
  });
}

test('trùng tên ngay lần đầu: yêu cầu chụp lại, không gắn nhầm ảnh vào phiên', async ({ page, context }) => {
  const errors = trackConsoleErrors(page);
  await loginAt(page);
  await mockInspection(page, 'ok');
  await context.grantPermissions(['geolocation'], { origin: new URL(APP_URL).origin });
  await context.setGeolocation({ latitude: BUILDING.lat, longitude: BUILDING.lng });
  const sent: string[] = [];
  let accepted = 0;
  await page.route(RPC('submit_inspection_photo'), r => {
    accepted++;
    return fulfillJson(r, { accepted: true, geofence_status: 'ok', distance_m: 0 });
  });
  await page.route('**/storage/v1/object/job-attachments/**', r => {
    const key = new URL(r.request().url()).pathname.split('/object/')[1];
    sent.push(key);
    if (sent.length === 1) return r.fulfill({ status: 400, json: { statusCode: 409 } });
    return fulfillJson(r, { Key: key });
  });
  await openRunner(page);
  await page.getByRole('button', { name: /Tủ điện tổng/ }).click();
  await expect(page.getByText(/Trong phạm vi/)).toBeVisible({ timeout: 20_000 });
  const shutter = page.getByRole('button', { name: 'Chụp ảnh', exact: true });
  const confirm = page.getByRole('button', { name: 'Dùng ảnh này' });
  await shutter.click();
  await confirm.click();
  await expect(page.getByText(/Ảnh trong kho không khớp/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Gửi lại ảnh' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Đóng', exact: true })).toHaveCount(1);
  expect(accepted).toBe(0);
  await page.getByRole('button', { name: 'Chụp lại' }).click();
  await shutter.click();
  await confirm.click();
  await expect(page.getByText('1 ảnh có vị trí ✓')).toBeVisible();
  expect(accepted).toBe(1);
  expect(sent).toHaveLength(2);
  expect(sent[0]).not.toBe(sent[1]);
  expect(appErrors(errors)).toEqual([]);
});

test('mở lại trang khi mất phản hồi ảnh kiểm tra nhà chỉ khôi phục tệp, chờ xác nhận đúng mục', async ({ page, context }) => {
  const errors = trackConsoleErrors(page);
  await loginAt(page);
  await mockInspection(page, 'ok');
  await context.grantPermissions(['geolocation'], { origin: new URL(APP_URL).origin });
  await context.setGeolocation({ latitude: BUILDING.lat, longitude: BUILDING.lng });
  let sent = 0, checked = 0, recorded = 0, size = 0;
  const uploads: CameraFile[] = [];
  let key = '';
  let end!: () => void;
  const hold = new Promise<void>(resolve => { end = resolve; });
  await page.route(RPC('submit_inspection_photo'), r => {
    recorded++;
    return fulfillJson(r, { accepted: true, geofence_status: 'ok', distance_m: 0 });
  });
  await page.route('**/storage/v1/object/job-attachments/**', async r => {
    const req = r.request();
    sent++;
    key = new URL(req.url()).pathname.split('/object/')[1];
    const file = await cameraFile(req);
    uploads.push(file);
    size = file.bytes.length;
    await hold;
    await r.abort('aborted').catch(() => {});
  });
  await page.route('**/storage/v1/object/info/job-attachments/**', r => {
    checked++;
    expect(new URL(r.request().url()).pathname.split('/object/info/')[1]).toBe(key);
    return fulfillJson(r, { size });
  });
  await openRunner(page);
  const slot = page.getByRole('button', { name: /Tủ điện tổng/ });
  await slot.click();
  await expect(page.getByText(/Trong phạm vi/)).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Chụp ảnh', exact: true }).click();
  const usePhoto = page.getByRole('button', { name: 'Dùng ảnh này' });
  await usePhoto.click();
  try {
    await expect.poll(() => size).toBeGreaterThan(0);
    await expectCameraContent(page.getByAltText('Ảnh vừa chụp'), uploads[0]);
    await openRunner(page);
  } finally { end(); }
  await slot.click();
  const restored = page.getByRole('button', { name: /Xem ảnh đã khôi phục/ });
  await expect(restored).toBeVisible({ timeout: 20_000 });
  expect(recorded).toBe(0);
  expect(checked).toBe(1);
  await restored.click();
  await expect(page.getByAltText('Ảnh vừa chụp')).toBeVisible();
  await expectCameraContent(page.getByAltText('Ảnh vừa chụp'), uploads[0]);
  expect(recorded).toBe(0);
  await usePhoto.click();
  await expect(page.getByText('1 ảnh có vị trí ✓')).toBeVisible();
  expect(recorded).toBe(1);
  expect(sent).toBe(1);
  expect(appErrors(errors)).toEqual([]);
});
