import { expect, test, type Page, type Route } from '@playwright/test';
import { credentials, login, trackConsoleErrors } from './auth';

const APP_URL = (process.env.FLEET_BASE_URL || 'https://chillhome.io.vn').replace(/\/$/, '');
const RPC = (name: string) => `**/rest/v1/rpc/${name}*`;

test.use({ viewport: { width: 390, height: 844 } });

type UiPreferences = Record<string, unknown>;

const summary = {
  today: { date: '2026-07-21', status: 'none', tick_source: null },
  attend: { n_chuan: 27, day_rate: 222_222, ticked_days: 12, tam_tinh: 2_666_664, budget: 6_000_000 },
  streak: {
    current: 3,
    best: 8,
    breaks_no_leave: 0,
    shields_free_left: 2,
    shields_reserve_left: 1,
    banked: [{ milestone: 4, delta: 300_000 }],
    next: { milestone: 8, delta: 500_000, days_to_go: 5 },
  },
  pending_checks: [],
  leave: { quota: 1, used: 0, left: 1 },
  stage: 'shadow_coverage',
};

const mission = (
  index: number,
  building_name: string,
  priority_bucket: number,
  days_since_full: number,
  days_since_touch: number,
  latitude: number | null,
  longitude: number | null,
  overrides: Record<string, unknown> = {},
) => ({
  building_id: `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  building_name,
  cluster_id: null,
  latitude,
  longitude,
  street_address: `${index} Đường kiểm thử`,
  ward: 'Phường 1',
  district: 'Gò Vấp',
  province: 'TP. Hồ Chí Minh',
  public_map_url: null,
  last_touch_date: '2026-07-17',
  last_full_date: '2026-07-15',
  days_since_touch,
  days_since_full,
  vacant_rooms: 0,
  rooms_total: 10,
  expiring_contracts: 0,
  open_jobs: 0,
  score: 10,
  priority_bucket,
  priority_label: priority_bucket === 0 ? 'full_overdue' : priority_bucket === 1 ? 'visit_due' : 'due_soon',
  touch_sla_days: 4,
  full_interval_days: 7,
  checked_today: false,
  last_full_by_name: 'Demo Quản lý',
  color: priority_bucket <= 1 ? 'red' : priority_bucket === 2 ? 'yellow' : 'green',
  reason: `${days_since_full} ngày chưa FULL · ${days_since_touch} ngày chưa ghé`,
  ...overrides,
});

const missions = [
  mission(1, '1392QT', 0, 8, 5, 10.790, 106.680, {
    last_touch_date: '2026-07-16',
    last_full_date: '2026-07-13',
  }),
  mission(2, '512TC', 1, 5, 4, 10.780, 106.690),
  mission(3, '403PVB', 1, 6, 4, 10.770, 106.700),
  mission(4, '44TL', 1, 4, 4, 10.760, 106.710),
  mission(5, '65NTG', 2, 6, 3, 10.750, 106.720),
  mission(6, '45/3 Trần Thái Tông', 2, 3, 3, null, null),
  mission(7, '32PVC', 4, 0, 0, 10.740, 106.730, {
    checked_today: true,
    priority_label: 'checked_today',
    color: 'green',
    last_touch_date: '2026-07-21',
    last_full_date: '2026-07-21',
  }),
  mission(8, '111PVC', 3, 2, 1, 10.730, 106.740, {
    priority_label: 'fresh',
    color: 'green',
  }),
];

async function fulfillJson(route: Route, value: unknown) {
  await route.fulfill({
    status: 200,
    contentType: 'application/json; charset=utf-8',
    body: JSON.stringify(value),
  });
}

async function loginAt(page: Page, who: 'quanly' | 'chunha' = 'quanly') {
  const user = credentials(who);
  await page.goto(`${APP_URL}/login`);
  await page.getByRole('textbox', { name: 'Tài Khoản' }).fill(user.email);
  await page.getByRole('textbox', { name: 'Mật khẩu' }).fill(user.pass);
  await page.getByRole('button', { name: 'Đăng nhập' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 45_000 });
}

test('My Day shows every due building and persists a manually reordered route', async ({ page, context }) => {
  const consoleErrors = trackConsoleErrors(page);
  let preferences: UiPreferences = {};

  await loginAt(page);

  await page.route(RPC('day_work_v1'), async (route) => {
    const { p } = route.request().postDataJSON();
    expect(p.op).toBe('read');
    await fulfillJson(route, { today: p.date, who: p.who, owner: false, contacts: [],
      members: [], items: [], rules: [], confirmed: null, summary: null, followups: [] });
  });
  await page.route(RPC('get_my_day_summary'), (route) => fulfillJson(route, summary));
  await page.route(RPC('v5_route_candidates_self'), (route) => fulfillJson(route, missions));
  await page.route(RPC('set_my_ui_preference'), async (route) => {
    const body = route.request().postDataJSON() as { p_key: string; p_value: unknown };
    preferences = { ...preferences, [body.p_key]: body.p_value };
    await fulfillJson(route, preferences);
  });
  // App đọc trọn dòng hồ sơ (select=*) từ PR #710. Dòng thật vẫn đi qua, chỉ cột
  // ui_preferences lấy từ bản giả lập của set_my_ui_preference ở trên.
  await page.route('**/rest/v1/profiles?*', async (route) => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    const response = await route.fetch();
    const profile: unknown = response.ok() ? await response.json() : null;
    if (!profile || typeof profile !== 'object' || !('ui_preferences' in profile)) {
      await route.fulfill({ response });
      return;
    }
    await route.fulfill({ response, json: { ...profile, ui_preferences: preferences } });
  });

  await context.grantPermissions(['geolocation'], { origin: new URL(APP_URL).origin });
  await context.setGeolocation({ latitude: 10.775, longitude: 106.700 });

  await page.goto(`${APP_URL}/my-day`);
  await expect(page.getByRole('heading', { name: 'Hôm nay', exact: true })).toBeVisible();

  // Mỗi tòa hiện ngay trong Cần làm. Tòa đã ghé được thu gọn cùng việc đã xử lý.
  for (const name of ['512TC', '403PVB', '44TL']) {
    await expect(page.getByText('Kiểm tra ' + name, {exact: true})).toBeVisible();
  }
  await expect(page.getByText('Đến hạn FULL', {exact: true})).toHaveCount(1);
  await expect(page.getByText('Nên ghé hôm nay', {exact: true})).toHaveCount(3);
  await expect(page.getByText('Sắp đến nhịp', {exact: true})).toHaveCount(2);
  await page.getByRole('button', {name: /^Đã xử lý\s*\d+$/}).click();
  await expect(page.getByText('Đã ghé hôm nay', {exact: true})).toHaveCount(1);
  await expect(page.getByText('Kiểm tra 32PVC', {exact:true})).toBeVisible();
  const toggle = page.getByRole('button', { name: /Kiểm tra 1392QT/ });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const fullDue = toggle.locator('..');
  await expect(fullDue.getByText('8 ngày chưa FULL · 5 ngày chưa ghé')).toBeVisible();
  await expect(fullDue.getByRole('definition')).toHaveText([
    'Thứ Năm, 16/07/2026',
    'Thứ Hai, 13/07/2026 · Demo Quản lý',
  ]);
  await test.info().attach('Lịch sử ghé tòa trên điện thoại', {
    body: await fullDue.screenshot(), contentType: 'image/png',
  });

  await page.getByRole('button', { name: 'Xếp tuyến' }).click();
  await expect(page.getByRole('heading', { name: 'Xếp tuyến hôm nay' })).toBeVisible();
  await expect(page.getByText('6 toà trong tuyến')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Chặng 1 · 4 toà' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Chặng 2 · 1 toà' })).toBeVisible();
  await expect(page.getByText('Hạn FULL: Thứ Tư, 22/07')).toHaveCount(6);
  await expect(page.getByText('Giữ lại để đối chiếu · không đưa lại vào tuyến hôm nay')).toBeVisible();

  const firstChunkUrl = await page.getByRole('link', { name: 'Chặng 1 · 4 toà' }).getAttribute('href');
  expect(firstChunkUrl).toBeTruthy();
  expect(new URL(firstChunkUrl!).searchParams.get('waypoints')?.split('|')).toHaveLength(3);

  // Pointer DnD proves manual order can cross priority buckets.
  const drag512 = page.getByRole('button', { name: /Kéo để đổi vị trí 512TC/ });
  const drag1392 = page.getByRole('button', { name: /Kéo để đổi vị trí 1392QT/ });
  await drag512.scrollIntoViewIfNeeded();
  const source = await drag512.boundingBox();
  const target = await drag1392.boundingBox();
  expect(source).toBeTruthy();
  expect(target).toBeTruthy();
  await page.mouse.move(source!.x + source!.width / 2, source!.y + source!.height / 2);
  await page.mouse.down();
  await page.mouse.move(target!.x + target!.width / 2, target!.y + 4, { steps: 15 });
  await page.mouse.up();

  const activeCards = page.locator('section[aria-labelledby="active-route-title"] article h3');
  await expect(activeCards.first()).toHaveText('512TC');
  await page.waitForTimeout(300);

  const saveRequest = page.waitForRequest(
    (request) => request.url().includes('/rest/v1/rpc/set_my_ui_preference'),
    { timeout: 5_000 },
  );
  const saveButton = page.getByRole('button', { name: 'Lưu tuyến hôm nay' });
  await expect(saveButton).toBeEnabled();
  await saveButton.click({ force: true });
  await saveRequest;
  await expect.poll(() => {
    const plan = preferences.v5_route_plan as { building_ids?: string[] } | undefined;
    return plan?.building_ids?.[0];
  }).toBe(missions[1].building_id);

  await page.reload();
  await expect(page.getByRole('button', { name: /Kiểm tra 512TC/ })).toBeVisible();
  await page.getByRole('button', { name: 'Xếp tuyến' }).click();
  await expect(activeCards.first()).toHaveText('512TC');

  await page.getByRole('button', { name: /Tối ưu từ vị trí này/ }).click();
  await expect(page.getByText('Đã tối ưu GPS')).toBeVisible();
  expect(consoleErrors, `console errors: ${consoleErrors.join(' | ')}`).toEqual([]);
});

test('hạn FULL 3 ngày: ngoài chỉ hiện toà bắt buộc, báo vướng giữ nguyên hạn, toà chưa đến hạn nằm trong Xếp tuyến', async ({ page }) => {
  const consoleErrors = trackConsoleErrors(page);
  await loginAt(page);
  const full = (index: number, name: string, bucket: number, days: number, last: string, label: string) =>
    mission(index, name, bucket, days, 0, 10.7, 106.7, {full_interval_days:3,last_full_date:last,priority_label:label});
  const later = full(1, 'A12', 3, 1, '2026-07-20', 'full_later');
  const due = full(2, 'B34', 0, 3, '2026-07-18', 'mandatory_full');
  const late = full(3, 'C56', 0, 4, '2026-07-17', 'mandatory_full');
  const notes: {building:string;note:string}[]=[];
  await page.route(RPC('day_work_v1'),async route=>{
    const {p}=route.request().postDataJSON();
    if(p.op==='full_note'){
      expect(p.building).toBe(due.building_id);
      notes.push({building:p.building,note:p.note});
      await fulfillJson(route,{saved:true});
      return;
    }
    expect(p.op).toBe('read');
    await fulfillJson(route,{today:p.date,who:p.who,owner:false,members:[],contacts:[],items:[],rules:[],confirmed:null,summary:null,followups:[],full_notes:notes});
  });
  await page.route(RPC('get_my_day_summary'),route=>fulfillJson(route,{...summary,today:{...summary.today,status:'pending_check',tick_source:null},pending_checks:[{building_id:due.building_id,building_name:due.building_name}]}));
  await page.route(RPC('v5_route_candidates_self'),route=>fulfillJson(route,[late,due,later]));
  await page.route('**/rest/v1/inspection_sessions?*',route=>fulfillJson(route,[]));
  await page.goto(APP_URL+'/my-day');
  await expect(page.getByText('2 FULL bắt buộc',{exact:true})).toBeVisible();
  await expect(page.getByText('FULL quá hạn 1 ngày')).toBeVisible();
  await expect(page.getByText(/A12/)).toHaveCount(0);
  const target=page.getByRole('button',{name:/Kiểm tra B34/});
  await expect(target).toHaveCount(1);
  await expect(target).toContainText('FULL bắt buộc · Sau thu tiền');
  await target.click();
  await page.getByRole('button',{name:'Báo vướng',exact:true}).click();
  await page.getByLabel('Lý do báo chủ').fill('Khách đổi giờ');
  await page.getByRole('button',{name:'Báo chủ, giữ nguyên hạn'}).click();
  await expect(page.getByText('Đã báo chủ · Khách đổi giờ')).toBeVisible();
  await expect(page.getByText('2 FULL bắt buộc',{exact:true})).toBeVisible();
  for (const width of [390,1280]){
    await page.setViewportSize({width,height:844});
    await expect(page.getByRole('button',{name:'Bắt đầu FULL'})).toHaveCount(2);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
    await test.info().attach('FULL '+width,{body:await page.screenshot(),contentType:'image/png'});
  }
  await page.setViewportSize({width:390,height:844});
  await page.getByRole('button',{name:'Xếp tuyến'}).click();
  await expect(page.getByText('2 toà trong tuyến')).toBeVisible();
  const route=page.getByLabel('Tuyến cần ghé'), rest=page.getByLabel('Tất cả toà còn lại');
  await expect(route.getByText('Hạn FULL: Thứ Ba, 21/07')).toBeVisible();
  await expect(rest.getByText('Hạn FULL: Thứ Năm, 23/07')).toBeVisible();
  await expect(rest.getByRole('button',{name:'Kiểm tra sớm'})).toHaveCount(1);
  for (const [name,part] of [['Tuyến cần ghé',route],['Toà còn lại',rest]] as const){
    await part.scrollIntoViewIfNeeded();
    await test.info().attach('Xếp tuyến 390 · '+name,{body:await page.screenshot({animations:'disabled'}),contentType:'image/png'});
  }
  expect(consoleErrors).toEqual([]);
});

test('Chủ mở thẳng việc của từng quản lý, qua Hành trình và trở về đúng ngày', async ({ page }) => {
  const consoleErrors = trackConsoleErrors(page);
  const actor = credentials('testchu');
  await page.goto(APP_URL+'/login');
  await page.getByRole('textbox', { name: 'Tài Khoản' }).fill(actor.email);
  await page.getByRole('textbox', { name: 'Mật khẩu' }).fill(actor.pass);
  await page.getByRole('button', { name: 'Đăng nhập' }).click();
  await page.waitForURL(url => !url.pathname.startsWith('/login'), { timeout: 45_000 });

  const selfRequests: string[] = [];
  page.on('request', req => {
    if (/\/rpc\/(get_my_day_summary|v5_route_candidates_self)\b/.test(req.url())) selfRequests.push('attendance');
  });
  await page.goto(APP_URL+'/my-day');
  const people = page.getByRole('navigation', {name:'Chọn người để xem'});
  const staff = people.locator('a[href*="ke-hoach="]');
  await expect(staff.nth(1)).toBeVisible();
  await expect(page.getByLabel('Nhập việc nhanh')).toBeVisible();
  await expect(page.getByText(/Chưa có công|Đã có công|Xếp tuyến|Xin phép|Xác nhận đủ việc/)).toHaveCount(0);
  const first = await staff.first().getAttribute('href');
  const second = await staff.nth(1).getAttribute('href');
  const a = new URL(first!, APP_URL).searchParams.get('ke-hoach');
  const b = new URL(second!, APP_URL).searchParams.get('ke-hoach');
  expect(a).toBeTruthy();
  expect(b).toBeTruthy();
  expect(a).not.toBe(b);
  await staff.first().click();
  await expect(page.getByRole('button',{name:'Công việc',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(page.getByLabel('Giao cho',{exact:true})).toHaveValue(a!);
  await expect(page.getByText('Cần làm',{exact:false}).first()).toBeVisible();
  await expect(page.getByRole('button',{name:'Bắt đầu FULL'})).toHaveCount(0);
  await staff.nth(1).click();
  await expect(page.getByLabel('Giao cho',{exact:true})).toHaveValue(b!);
  const date = page.getByLabel('Chọn ngày',{exact:true});
  const today = await date.inputValue();
  const yesterday = new Date(Date.parse(today)-86400000).toISOString().slice(0,10);
  await date.fill(yesterday);
  await page.getByRole('link',{name:'Xem hành trình', exact:true}).click();
  await expect(page).toHaveURL(new RegExp('/nguoi/'+b+'/hanh-trinh\\?ngay='+yesterday+'$'));
  await page.getByRole('link',{name:'Quay lại công việc',exact:true}).click();
  await expect(date).toHaveValue(yesterday);
  await expect(page.getByLabel('Giao cho',{exact:true})).toHaveValue(b!);
  await people.getByRole('link',{name:'Cả đội',exact:true}).click();
  const cards = page.getByRole('region',{name:/^Việc của /});
  await expect(cards.nth(1)).toBeVisible();
  await expect(cards.first().getByText('Được giao',{exact:true})).toBeVisible();
  await expect(cards.nth(1).getByText('Giao ngoài',{exact:true})).toBeVisible();
  await expect(page.getByText(/ghép FULL|Nên ghé hôm nay|Sắp đến nhịp/)).toHaveCount(0);
  for (const width of [320,390,1280]) {
    await page.setViewportSize({width,height:844});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await test.info().attach('Cả đội có quản lý '+width,{body:await page.screenshot({fullPage:true,animations:'disabled'}),contentType:'image/png'});
  }
  const card = cards.nth(1);
  const quick = card.getByRole('button', {name:'Giao việc', exact:true});
  if (await quick.count()) {
    const name = (await staff.nth(1).innerText()).trim().toLowerCase();
    await quick.click();
    const form = page.getByRole('dialog');
    await expect(form.getByRole('heading',{name:/Giao việc cho /})).toBeVisible();
    expect((await form.getByRole('heading').innerText()).toLowerCase()).toContain(name);
    const submit = form.getByRole('button', {name:'Giao việc', exact:true});
    await expect(submit).toBeDisabled();
    await form.getByRole('textbox').fill('Kiểm tra đúng người nhận TEST');
    await expect(submit).toBeEnabled();
  } else {
    await card.getByRole('link',{name:'Giao việc',exact:true}).click();
    await expect(page.getByText('Hẹn giờ và phân công',{exact:true})).toBeVisible();
    await expect(page.getByLabel('Giao cho',{exact:true})).toHaveValue(b!);
  }
  expect(selfRequests).toEqual([]);
  expect(consoleErrors).toEqual([]);
});

test('Chủ xem ảnh hoàn thành trong Hành trình, từ ô +2 tới ảnh thứ năm', async ({ page }) => {
  const errors = trackConsoleErrors(page);
  await login(page, 'testchu');
  const id = '10000000-0000-4000-8000-00000000a555';
  const at = '2026-11-20T10:07:00+07:00';
  await page.route(RPC('staff_day_journey_v1'), route => fulfillJson(route, {
    date: '2026-11-20', is_today: false, as_of: at, user: { id, name: 'Quản lý TEST' },
    day: { status: 'ticked' },
    events: [{ kind: 'job_done', at, job_id: id, title: 'Trang trí phòng', photo_count: 5,
      counted: false, geofence_status: 'ok', distance_m: 2 }],
  }));
  const labels = ['Toàn phòng', 'Thiết bị', 'Trang trí', 'Bếp', 'Đồ đạc'];
  await page.route(/\/rest\/v1\/jobs\?/, async route => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('id') !== `in.(${id})`) return route.continue();
    // Kiểm tra cả phép join bằng JWT trên TEST. Chỉ thay dữ liệu trả về cho mã giả.
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    const paths = labels.map((_, i) => `fixture/jobs/${id}/${i + 1}.jpg`);
    const files = paths.map(p => `${url.origin}/storage/v1/object/public/job-attachments/${p}`);
    await fulfillJson(route, [{ id, attachments: files, completion_attachments: files,
      job_types: { steps: labels.map((label, i) => ({ key: String(i), label })) },
      job_photos: paths.map((storage_path, i) => ({ storage_path, step_key: String(i), geofence_status: 'ok' })),
    }]);
  });
  await page.route('**/storage/v1/object/sign/job-attachments', route => {
    const { paths } = route.request().postDataJSON() as { paths: string[] };
    return fulfillJson(route, paths.map(path => ({ path, signedURL: `/object/sign/job-attachments/${path}?token=fixture` })));
  });
  await page.route('**/object/sign/job-attachments/fixture/jobs/**', route => {
    const n = new URL(route.request().url()).pathname.split('/').pop()?.split('.')[0];
    return route.fulfill({ contentType: 'image/svg+xml', body: `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="90">
      <rect width="120" height="90" fill="#dbeafe"/><text x="55" y="40" font-size="22">${n}</text></svg>` });
  });
  await page.goto(`${APP_URL}/my-day/nguoi/${id}/hanh-trinh?ngay=2026-11-20`);
  const group = page.getByRole('group', { name: /Ảnh công việc/ });
  await expect(group.getByRole('img')).toHaveCount(3);
  await expect(group.getByRole('img', { name: 'Thiết bị' })).toHaveAttribute('src', /\/2\.jpg\?/);
  await expect.poll(() => group.locator('img').evaluateAll((images: HTMLImageElement[]) => images.every(img => img.naturalWidth > 0))).toBe(true);
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await test.info().attach('Ảnh hoàn thành ' + width, { body: await group.locator('..').screenshot(), contentType: 'image/png' });
  }
  await group.getByText('+2').click();
  const dialog = page.getByRole('dialog');
  const enlarged = dialog.getByRole('img', { name: 'Đính kèm phóng lớn' });
  await expect(enlarged).toHaveAttribute('src', /\/4\.jpg\?/);
  await expect(enlarged).toHaveJSProperty('complete', true);
  await dialog.getByRole('button', { name: /Ảnh sau/ }).click();
  await expect(enlarged).toHaveAttribute('src', /\/5\.jpg\?/);
  await expect.poll(() => enlarged.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await expect(dialog.getByText('5 / 5')).toBeVisible();
  expect(errors).toEqual([]);
});

test('Quản lý xác nhận kế hoạch một lần và mở lại vẫn có danh sách', async ({ page }) => {
  const errors = trackConsoleErrors(page);
  await loginAt(page);
  const id = '10000000-0000-4000-8000-000000000001';
  let count = 0;
  await page.route(RPC('day_work_v1'), async route => {
    const { p } = route.request().postDataJSON();
    if (p.op === 'confirm') {
      expect(p.note.length).toBeGreaterThan(0);
      count++;
      await fulfillJson(route, { saved:true });
      return;
    }
    expect(p.op).toBe('read');
    await fulfillJson(route, {
      today:p.date, who:p.who, owner:false, workday:true, plan_required:true,
      members:[], contacts:[], confirmed:count ? new Date().toISOString() : null,
      summary:null, followups:[],
      items:[{ id, day:p.date, state:'open', note:null, seq:null, happened:null }],
      rules:[{ id, author:p.who, assignee:p.who, title:'Việc rà soát TEST', urgent:false,
        contact:null, starts:p.date, freq:'once', step:1, slot:1, first_min:0,
        times:1, gap:10, revision:0, paused_from:null, stopped_from:null }],
    });
  });
  await page.route(RPC('get_my_day_summary'), route => fulfillJson(route,summary));
  await page.route(RPC('v5_route_candidates_self'), route => fulfillJson(route,[]));
  await page.route('**/rest/v1/inspection_sessions?*', route => fulfillJson(route,[]));
  await page.setViewportSize({width:320,height:800});
  await page.goto(APP_URL+'/my-day');
  const confirm = page.getByRole('button',{name:'Xác nhận đủ việc'});
  const row = page.getByText('Việc rà soát TEST',{exact:true});
  await expect(row.first()).toBeVisible();
  await expect(confirm).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await confirm.click();
  await expect(page.getByText(/Đã xác nhận ·/).first()).toBeVisible();
  await page.setViewportSize({width:1280,height:800});
  await page.reload();
  await expect(row.first()).toBeVisible();
  await expect(page.getByText(/Đã xác nhận ·/).first()).toBeVisible();
  await expect(confirm).toHaveCount(0);
  expect(count).toBe(1);
  expect(errors).toEqual([]);
});

// Vai lấy từ máy chủ TEST, không giả: chủ công ty có lối vào màn Cả đội, nhân viên thì không.
for (const width of [390, 1280]) {
  test('Chủ công ty mở Việc của quản lý từ Cài đặt trong Hôm nay · ' + width, async ({ page }) => {
    const consoleErrors = trackConsoleErrors(page);
    await page.setViewportSize({ width, height: 844 });
    await loginAt(page, 'chunha');
    if (width >= 1280) {
      await expect(page.locator('a[href="/my-day"]').first()).toBeVisible();
      await expect(page.locator('a[href="/my-day/team"]')).toHaveCount(0);
    }
    await page.goto(APP_URL + '/my-day');
    const settings = page.getByRole('button', { name: 'Cài đặt', exact: true });
    await expect(settings).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('link', { name: 'Công & KPI →' })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await settings.click();
    const item = page.getByRole('menuitem', { name: /Việc của quản lý/ });
    await expect(item).toBeInViewport({ ratio: 1 });
    expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await test.info().attach('Cài đặt ' + width, { body: await page.screenshot(), contentType: 'image/png' });
    await item.click();
    await expect(page).toHaveURL(/\/my-day\/team$/);
    await expect(page.getByRole('heading', { name: 'Cả đội', exact: true })).toBeVisible({ timeout: 30_000 });
    await test.info().attach('Cả đội ' + width, { body: await page.screenshot(), contentType: 'image/png' });
    expect(consoleErrors).toEqual([]);
  });

  // Công ty demo không dùng hạn FULL theo đội, nên danh sách người và kết quả lưu là giả; vai chủ và menu là thật.
  test('Chủ công ty đặt thời hạn kiểm tra nhà riêng cho một quản lý · ' + width, async ({ page }) => {
    const consoleErrors = trackConsoleErrors(page);
    const people = ['An', 'Trần Nguyễn Hoàng Bảo Ngọc'].map((name, i) => ({
      user_id: `10000000-0000-4000-8000-00000000000${i + 1}`, name, buildings: 9 - i, days: 3,
    }));
    const saved: unknown[] = [];
    await page.route(RPC('get_full_cycle_days_v1'), (route) => fulfillJson(route, {
      organization_id: route.request().postDataJSON().p_org, default_days: 3, min_days: 1, max_days: 30, people,
    }));
    await page.route(RPC('set_full_cycle_days_v1'), async (route) => {
      const { p_user, p_days, p_expected_days } = route.request().postDataJSON();
      saved.push({ p_user, p_days, p_expected_days });
      people.find((person) => person.user_id === p_user)!.days = p_days;
      await fulfillJson(route, { user_id: p_user, days: p_days, moved: 1 });
    });
    await page.setViewportSize({ width, height: 844 });
    await loginAt(page, 'chunha');
    await page.goto(APP_URL + '/my-day');
    await page.getByRole('button', { name: 'Cài đặt', exact: true }).click({ timeout: 30_000 });
    const item = page.getByRole('menuitem', { name: /Thời hạn kiểm tra nhà/ });
    await expect(item).toBeInViewport({ ratio: 1 });
    await item.click();
    const sheet = page.getByRole('dialog', { name: 'Thời hạn kiểm tra nhà' });
    const [first, second] = people.map((person) => sheet.getByLabel('Số ngày của ' + person.name));
    await expect(second).toHaveValue('3');
    for (let i = 0; i < 4; i++) await sheet.getByRole('button', { name: 'Thêm một ngày cho ' + people[1].name }).click();
    await expect(second).toHaveValue('7');
    const save = sheet.getByRole('button', { name: 'Lưu', exact: true });
    for (const button of [save, sheet.getByRole('button', { name: 'Thêm một ngày cho ' + people[1].name })]) {
      await expect(button).toBeInViewport({ ratio: 1 });
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    expect(await sheet.evaluate((el) => [...el.querySelectorAll('*')].every((x) => x.getBoundingClientRect().right <= el.getBoundingClientRect().right + 1))).toBe(true);
    await test.info().attach('Thời hạn ' + width, { body: await page.screenshot(), contentType: 'image/png' });
    await save.click();
    await expect(page.getByText(/7 ngày\. 1 việc kiểm tra nhà đang mở đã theo hạn mới/)).toBeVisible();
    await expect(save).toHaveCount(0);
    await expect(second).toHaveValue('7');
    await expect(first).toHaveValue('3');
    expect(saved).toEqual([{ p_user: people[1].user_id, p_days: 7, p_expected_days: 3 }]);
    // Đóng tấm rồi thì màn Hôm nay bấm lại được: menu và tấm không để lại lớp chặn.
    await sheet.getByRole('button', { name: 'Đóng' }).click();
    await expect(sheet).toHaveCount(0);
    await page.getByRole('button', { name: 'Cài đặt', exact: true }).click();
    await expect(item).toBeVisible();
    expect(consoleErrors).toEqual([]);
  });

  test('Nhân viên không thấy Cài đặt trong Hôm nay · ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await loginAt(page);
    await page.goto(APP_URL + '/my-day');
    await expect(page.getByRole('button', { name: 'Xin phép' })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('button', { name: 'Cài đặt', exact: true })).toHaveCount(0);
    await expect(page.locator('a[href="/my-day/team"]')).toHaveCount(0);
    await test.info().attach('Nhân viên ' + width, { body: await page.screenshot(), contentType: 'image/png' });
  });
}
