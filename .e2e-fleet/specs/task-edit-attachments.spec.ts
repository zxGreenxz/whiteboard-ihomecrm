import { expect, test, type Locator, type Page, type Request } from '@playwright/test';
import { testPublicApi } from '../support/test-project-sql';
import { randomUUID } from 'node:crypto';
import type { JobWithRelations } from '../../src/types/jobs';
import { USERS, login, trackConsoleErrors } from './auth';

/**
 * Chạy với FLEET_BASE_URL của bản cần kiểm và FLEET_PASS_CHUNHA từ vault.
 * Hai ca viewport đăng nhập DEMO thật; jobs và byte ảnh mock trong trình duyệt.
 * Ca "DEMO live" tạo fixture riêng trong org DEMO, upload thật rồi
 * đọc lại và dọn việc cùng ảnh trong afterEach bằng chính phiên vừa tải.
 */
const JOB_ID = 'dddd0000-0000-4000-8000-00000000a771';
const TITLE = 'TEST bổ sung ảnh sau khi tạo công việc';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

async function mockJobAndStorage(page: Page) {
  let job: JobWithRelations = {
    id: JOB_ID,
    code: 'CV-TEST-ANH',
    title: TITLE,
    description: 'Phiếu được tạo trước khi có ảnh.',
    building_id: null,
    room_id: null,
    job_type_id: null,
    priority: 'NORMAL',
    assignee_id: null,
    assignee_name: null,
    deadline: null,
    status: 'IN_PROGRESS',
    attachments: null,
    completion_time: null,
    completion_description: null,
    created_at: new Date().toISOString(),
    buildings: null,
    rooms: null,
    job_types: null,
    profiles: null,
  };
  const patches: Record<string, unknown>[] = [];
  const uploads: string[] = [];
  const unexpectedWrites: string[] = [];
  const firstUploadStarted = deferred();
  const releaseFirstUpload = deferred();

  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();

    if (url.pathname === '/rest/v1/jobs') {
      if (method === 'GET') {
        // fetchAllRows dừng ở trang rỗng, không dừng chỉ vì trang có ít dòng.
        const firstPage = Number(url.searchParams.get('offset') ?? 0) === 0;
        await route.fulfill({
          json: firstPage ? [job] : [],
          headers: { 'content-range': firstPage ? '0-0/1' : '*/1' },
        });
        return;
      }
      if (method === 'PATCH' && url.searchParams.get('id') === `eq.${JOB_ID}`) {
        const patch = request.postDataJSON() as Record<string, unknown>;
        patches.push(patch);
        job = { ...job, ...patch };
        await route.fulfill({ json: job });
        return;
      }
      unexpectedWrites.push(`${method} jobs`);
      await route.abort('blockedbyclient');
      return;
    }

    const supabaseUpload = url.pathname.match(/^\/storage\/v1\/object\/job-attachments\/(.+)$/);
    const r2Key = url.searchParams.get('key');
    const r2Upload = url.pathname === '/upload' && r2Key?.startsWith('job-attachments/');
    if ((supabaseUpload && method === 'POST') || (r2Upload && method === 'PUT')) {
      const key = supabaseUpload ? `job-attachments/${supabaseUpload[1]}` : r2Key!;
      uploads.push(key);
      if (uploads.length === 1) {
        firstUploadStarted.resolve();
        await releaseFirstUpload.promise;
      }
      await route.fulfill({ json: { Key: key, Id: JOB_ID } });
      return;
    }

    if (url.pathname === '/storage/v1/object/sign/job-attachments' && method === 'POST') {
      const { paths } = request.postDataJSON() as { paths: string[] };
      await route.fulfill({
        json: paths.map((path) => ({
          path,
          signedURL: `/object/sign/job-attachments/${path}?token=fleet-fixture`,
        })),
      });
      return;
    }
    if (url.pathname === '/sign' && r2Key?.startsWith('job-attachments/')) {
      await route.fulfill({ json: { url: `https://task-attachments.invalid/${r2Key}` } });
      return;
    }
    if (method === 'GET' && (
      /^\/storage\/v1\/object\/(?:sign|public)\/job-attachments\//.test(url.pathname)
      || url.hostname === 'task-attachments.invalid'
    )) {
      await route.fulfill({ contentType: 'image/png', body: PNG });
      return;
    }
    if (url.pathname.includes('/job-attachments') && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      unexpectedWrites.push(`${method} job-attachments`);
      await route.abort('blockedbyclient');
      return;
    }
    await route.continue();
  });

  return { patches, uploads, unexpectedWrites, firstUploadStarted, releaseFirstUpload };
}

async function openDetails(page: Page, title = TITLE) {
  await page.getByText(title, { exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Sửa phiếu', exact: true })).toBeVisible();
  return dialog;
}

const liveCleanup = new WeakMap<Page, () => Promise<void>>();
test.afterEach(async ({ page }) => {
  const cleanup = liveCleanup.get(page);
  liveCleanup.delete(page);
  await cleanup?.();
});

test('DEMO live: upload thật khi sửa phiếu rồi đọc lại ảnh đã lưu', async ({ page }) => {
  const { url: base, key } = testPublicApi();
  const owner = process.env.FLEET_USER_ID_CHUNHA;
  if (!owner || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(owner) ||
      !/^(?:demo\.)?ci-fleet-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}-chunha@example\.invalid$/.test(USERS.chunha)) {
    throw new Error('Chỉ dùng tài khoản DEMO cấp riêng cho lượt TEST.');
  }
  const demoOrg = 'dddd0000-0000-4000-8000-000000000001';
  const id = randomUUID();
  const title = `TEST ảnh sửa công việc ${id}`;
  const errors = trackConsoleErrors(page);
  page.on('pageerror', (error) => errors.push(error.message));
  const [authResponse] = await Promise.all([
    page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.origin === base && url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'password'
        && response.request().method() === 'POST' && response.ok();
    }),
    login(page, 'chunha'),
  ]);
  const auth = await authResponse.json();
  if (auth.user?.email !== USERS.chunha || auth.user.id !== owner || !auth.access_token) {
    throw new Error('Chủ phiên đăng nhập không khớp với tài khoản DEMO thử.');
  }
  const headers = {
    apikey: key,
    Authorization: `Bearer ${auth.access_token}`,
    'Content-Type': 'application/json',
    'Content-Profile': 'public',
    'Accept-Profile': 'public',
    Prefer: 'return=representation',
  };
  const fixtureQuery = `jobs?id=eq.${id}&organization_id=eq.${demoOrg}&user_id=eq.${owner}&title=eq.${encodeURIComponent(title)}`;
  const storage = 'storage/v1/object/job-attachments';
  const prefix = `${base}/${storage}/`;
  const owned = new RegExp(`^${owner}/[0-9]{13}-[a-z0-9]{6}-${id}[.]png$`);
  const receipts = new Map<Request, 'reading' | 'valid' | 'invalid'>();
  const pending = new Set<Request>();
  let path = '', closing = false, blocked = false;
  const publicUrl = () => `${base}/storage/v1/object/public/job-attachments/${path}`;
  page.on('requestfinished', request => pending.delete(request));
  page.on('requestfailed', request => pending.delete(request));

  // Chromium có thể bỏ nội dung phản hồi khi tải lại trang. Đọc ngay trong
  // lượt tải lên và chỉ giữ kết quả đối chiếu với đúng khóa đã cho phép.
  async function captureReceipt(req: Request, object: string) {
    receipts.set(req, 'reading');
    try {
      const response = await req.response();
      const matches = response?.ok() && (await response.json())?.Key === 'job-attachments/' + object;
      receipts.set(req, matches ? 'valid' : 'invalid');
    } catch {
      receipts.set(req, 'invalid');
    }
  }
  async function requireReceipt() {
    await expect.poll(() => [...receipts].some(([req, state]) => pending.has(req) || state === 'reading'),
      { timeout: 20_000 }).toBe(false);
    if (!owned.test(path) || ![...receipts.values()].includes('valid')) {
      throw new Error('Chưa xác nhận đúng biên nhận ảnh công việc.');
    }
  }
  await page.route(url =>
    url.pathname === '/rest/v1/jobs' || /^\/storage\/v1\/object\/job-attachments(?:\/|$)/.test(url.pathname) ||
    (url.pathname === '/upload' && !!url.searchParams.get('key')?.startsWith('job-attachments/')), async route => {
    const req = route.request();
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method())) return route.continue();
    const url = new URL(req.url());
    const sent = await req.allHeaders();
    const deny = () => {
      blocked = true;
      return route.abort('blockedbyclient');
    };
    if (closing || url.origin !== base || sent.apikey !== key || sent.authorization !== headers.Authorization) return deny();
    if (url.pathname === '/rest/v1/jobs') {
      if (!path || req.method() !== 'PATCH' || url.searchParams.get('id') !== 'eq.' + id) return deny();
      const patch = req.postDataJSON();
      if (patch?.title !== title || patch.attachments?.length !== 1 || patch.attachments[0] !== publicUrl()) return deny();
    } else {
      // PNG 70 byte, nhỏ hơn ngưỡng nén ảnh công việc (200 KB).
      const object = req.url().slice(prefix.length);
      if (req.method() !== 'POST' || req.url() !== prefix + object || !owned.test(object) || (path && object !== path) ||
          sent['x-upsert'] !== 'false' || !req.postDataBuffer()?.includes(PNG)) return deny();
      path = object;
      void captureReceipt(req, object);
    }
    pending.add(req);
    return route.continue();
  });
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${base}/${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error', signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) throw new Error(`${method} công việc DEMO trên TEST thất bại (HTTP ${response.status}).`);
    return response;
  };

  const seed = call('POST', 'rest/v1/jobs', {
    id, code: `TEST-ATT-${id}`, title, user_id: owner,
    organization_id: demoOrg, status: 'IN_PROGRESS', priority: 'NORMAL',
    attachments: null, building_id: null,
  });
  liveCleanup.set(page, async () => {
    closing = true;
    const created = await seed.catch(() => null);
    try {
      if (path) {
        await requireReceipt();
        const read = await call('GET', storage + '/' + path);
        expect(Buffer.from(await read.arrayBuffer()).equals(PNG), 'Ảnh đọc lại không khớp ảnh vừa chọn').toBe(true);
      }
    } finally {
      // Ảnh lỗi hoặc treo vẫn phải dọn phiếu khi không còn lệnh lưu nào đang gửi.
      await expect.poll(() => [...pending].some(req => req.method() === 'PATCH'), { timeout: 20_000 }).toBe(false);
      const removed = await (await call('DELETE', `rest/v1/${fixtureQuery}&select=id`)).json();
      if ((created || removed.length) && (removed.length !== 1 || removed[0]?.id !== id)) {
        throw new Error('Chưa xác nhận xoá đúng công việc DEMO.');
      }
      const remaining = await (await call('GET', `rest/v1/${fixtureQuery}&select=id`)).json();
      expect(remaining, 'fixture công việc DEMO phải được dọn').toEqual([]);
    }
    if (path) {
      const removed = await (await call('DELETE', storage, { prefixes: [path] })).json();
      if (!Array.isArray(removed) || removed.length !== 1 || removed[0]?.name !== path) {
        throw new Error('Kho TEST chưa xác nhận xoá chính xác ảnh công việc.');
      }
    }
    if (blocked) throw new Error('Đã chặn thao tác ngoài phạm vi phiếu công việc DEMO.');
  });

  const seeded = await seed;
  const rows = await seeded.json() as { id: string; organization_id: string; attachments: string[] | null }[];
  expect(rows).toHaveLength(1);
  expect(rows[0]!.id).toBe(id);
  expect(rows[0]!.organization_id).toBe(demoOrg);
  expect(rows[0]!.attachments).toBeNull();

  // Cả hai lần đều chờ danh sách thật của trình duyệt trước khi bấm.
  // Tách trường hợp GET chưa về hoặc không có phiếu khỏi lỗi dựng hàng.
  async function openFromList(afterSave: boolean) {
    const [response] = await Promise.all([
      page.waitForResponse(res => {
        const url = new URL(res.url());
        const select = url.searchParams.get('select')?.split(',') ?? [];
        return res.ok() && res.request().method() === 'GET' && url.origin === base &&
          url.pathname === '/rest/v1/jobs' && Number(url.searchParams.get('offset')) === 0 &&
          select.includes('title') && select.includes('attachments');
      }),
      afterSave ? page.reload() : page.goto('/tasks'),
    ]);
    const list = await response.json();
    const matches = Array.isArray(list) ? list.filter(job => job?.id === id) : [];
    const job = matches[0];
    const phase = afterSave ? 'sau khi tải lại' : 'sau khi tạo';
    if (matches.length !== 1 || job.title !== title || job.status !== 'IN_PROGRESS') {
      throw new Error('Danh sách TEST không trả đúng phiếu công việc ' + phase);
    }
    const files = job.attachments;
    if (afterSave ? !Array.isArray(files) || files.length !== 1 || files[0] !== publicUrl() : files !== null) {
      throw new Error('Danh sách TEST trả sai ảnh công việc ' + phase);
    }
    return openDetails(page, title);
  }

  let details = await openFromList(false);
  await expectImages(details, 0);
  const edit = await openEdit(details, page);
  await pickImage(page, edit, `${id}.png`, 'desktop');
  await expectImages(edit, 1);
  await requireReceipt();
  expect(owned.test(path)).toBe(true);
  const signed = base + '/storage/v1/object/sign/job-attachments/' + path;
  await expectStoredImage(edit.getByRole('img', { name: 'Đính kèm', exact: true }), signed);
  await edit.getByRole('button', { name: 'Lưu', exact: true }).click();
  await expect(edit).toBeHidden();

  const stored = await (await call('GET', `rest/v1/${fixtureQuery}&select=id,organization_id,attachments`)).json();
  expect(stored).toHaveLength(1);
  expect(stored[0].organization_id).toBe(demoOrg);
  expect(stored[0].attachments).toHaveLength(1);
  expect(owned.test(path)).toBe(true);
  expect(stored[0].attachments[0] === publicUrl(), 'Phiếu phải lưu đúng URL ảnh vừa tải').toBe(true);
  details = await openFromList(true);
  await expectImages(details, 1);
  const thumbnail = details.getByRole('img', { name: 'Đính kèm', exact: true });
  await expectStoredImage(thumbnail, signed);
  await thumbnail.click();
  await expectStoredImage(page.getByAltText('Đính kèm phóng lớn', { exact: true }), signed);
  expect(errors).toEqual([]);
});

async function openEdit(details: Locator, page: Page) {
  await details.getByRole('button', { name: 'Sửa phiếu', exact: true }).click();
  const dialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /sửa công việc/i }) });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('input[type="file"][multiple]:not([capture])')).toHaveCount(1);
  return dialog;
}

// Điện thoại có hai đường chọn riêng. Bấm đúng nút rồi kiểm input thật mà trình duyệt mở.
async function pickImage(page: Page, dialog: Locator, name: string, from: 'desktop' | 'gallery' | 'camera') {
  const label = from === 'desktop' ? 'Thêm chứng từ' : from === 'gallery' ? 'Đính kèm ảnh' : 'Chụp ảnh';
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'),
    dialog.getByRole('button', { name: label, exact: true }).click(),
  ]);
  expect(picker.isMultiple()).toBe(from !== 'camera');
  expect(await picker.element().getAttribute('capture')).toBe(from === 'camera' ? 'environment' : null);
  await picker.setFiles({ name, mimeType: 'image/png', buffer: PNG });
}

// Tệp TEST 1×1 ở trên có byte đã được đối chiếu khi đọc lại kho. Chỉ trả
// boolean ra khỏi trang để báo lỗi không ghi URL kèm token.
async function expectStoredImage(image: Locator, signedPath: string) {
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate(async (img: HTMLImageElement, expected) => {
    if (!img.complete || !img.currentSrc) return false;
    try { await img.decode(); } catch { return false; }
    const src = new URL(img.currentSrc);
    return src.origin + src.pathname === expected && !!src.searchParams.get('token') &&
      img.naturalWidth === 1 && img.naturalHeight === 1;
  }, signedPath), { message: 'Phải hiển thị đúng tệp công việc vừa tải lên TEST' }).toBe(true);
}

async function expectImages(dialog: Locator, count: number) {
  const images = dialog.getByRole('img', { name: 'Đính kèm', exact: true });
  await expect(images).toHaveCount(count);
  for (const img of await images.all()) {
    await img.scrollIntoViewIfNeeded();
    await expect(img).toBeVisible();
    await expect.poll(() => img.evaluate((node: HTMLImageElement) => node.complete && node.naturalWidth > 0)).toBe(true);
  }
}

for (const viewport of [
  { name: 'desktop', width: 1440, height: 1000 },
  { name: 'mobile', width: 390, height: 844 },
]) {
  test.describe(viewport.name, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test('sửa phiếu chưa có ảnh, lưu và mở lại; thêm ảnh giữ ảnh cũ', async ({ page }, testInfo) => {
      if (!process.env.FLEET_BASE_URL) {
        throw new Error('Phải cấp FLEET_BASE_URL của bản cần kiểm, không chạy ngầm trên production.');
      }
      const errors = trackConsoleErrors(page);
      page.on('pageerror', (error) => errors.push(error.message));
      const fixture = await mockJobAndStorage(page);
      try {
        await login(page, 'chunha');
        await page.goto('/tasks');
        let details = await openDetails(page);
        await expectImages(details, 0);
        let edit = await openEdit(details, page);
        await expectImages(edit, 0);

        await pickImage(page, edit, 'anh-dau.png', viewport.name === 'mobile' ? 'gallery' : 'desktop');
        await fixture.firstUploadStarted.promise;
        await expect(edit.getByRole('button', { name: /^(Lưu|Đang tải ảnh\.\.\.)$/ })).toBeDisabled();
        expect(fixture.patches).toHaveLength(0);
        fixture.releaseFirstUpload.resolve();
        await expectImages(edit, 1);
        await edit.getByRole('button', { name: 'Lưu', exact: true }).click();
        await expect(edit).toBeHidden();
        expect(fixture.patches).toHaveLength(1);
        const firstAttachments = fixture.patches[0]!.attachments as string[];
        expect(firstAttachments).toHaveLength(1);
        expect(firstAttachments[0]).toContain('/job-attachments/');

        // Reload bỏ React Query cache: ảnh phải đến từ dữ liệu đã gửi qua PATCH.
        await page.reload();
        details = await openDetails(page);
        await expectImages(details, 1);
        edit = await openEdit(details, page);
        await expectImages(edit, 1);
        await pickImage(page, edit, 'anh-bo-sung.png', viewport.name === 'mobile' ? 'camera' : 'desktop');
        await expectImages(edit, 2);
        await edit.getByRole('img', { name: 'Đính kèm', exact: true }).last().scrollIntoViewIfNeeded();
        await page.screenshot({ path: testInfo.outputPath(`task-attachments-${viewport.name}.png`) });
        await edit.getByRole('button', { name: 'Lưu', exact: true }).click();
        await expect(edit).toBeHidden();
        expect(fixture.patches).toHaveLength(2);
        const secondAttachments = fixture.patches[1]!.attachments as string[];
        expect(secondAttachments).toHaveLength(2);
        expect(secondAttachments[0]).toBe(firstAttachments[0]);
        expect(secondAttachments[1]).not.toBe(firstAttachments[0]);
        expect(fixture.uploads).toHaveLength(2);

        await page.reload();
        details = await openDetails(page);
        await expectImages(details, 2);
        expect(fixture.unexpectedWrites).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        fixture.releaseFirstUpload.resolve();
      }
    });
  });
}
