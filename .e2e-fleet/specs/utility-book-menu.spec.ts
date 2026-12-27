// =============================================================================
// Dropdown "Sổ quỹ ghi chi" trên bảng Đóng tiền theo kỳ.
//
// Bug user báo 28/07/2026:
//   1. Mở dropdown ra một mảng nền to đè lên bảng — wrapper portal mượn class
//      .tt-stage nên ăn luôn background/padding/flex của cả màn hình (đo được
//      715×260 trong khi popup chỉ 260 rộng).
//   2. Lướt xuống trong danh sách là menu đóng ngay — listener 'scroll' bắt ở
//      capture phase nên nuốt cả scroll của chính popup.
//   3. Thiếu ô lọc nhanh khi có nhiều sổ.
//
// Test 2–4 cần ≥6 sổ quỹ nên TỰ TẠO sổ tạm (org DEMO) rồi xoá ở finally.
//
// Chạy: cd .e2e-fleet && FLEET_BASE_URL=http://localhost:8080 \
//         npx playwright test specs/utility-book-menu.spec.ts
// =============================================================================

import { randomBytes } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import { queryTestFixture, testPublicApi } from '../support/test-project-sql';
import { login, trackConsoleErrors } from './auth';
import { cleanupUtilityMeters, meterRows, openTestUtilityMeters } from '../support/utility-test-meters';

test.afterEach(cleanupUtilityMeters);

const SEED_PREFIX = 'ZFleet Sổ ';
const SEED_NAMES = ['AG708', 'AG810', 'ATâm', 'Chung', 'HKDHIEN', 'HKDHUY', 'HKDTâm', 'Đức', 'Cuộn A', 'Cuộn B'];

const DEMO_ORG = 'dddd0000-0000-4000-8000-000000000001';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
interface Api { base: string; apikey: string; token: string; uid: string; stamp: string; attempts: (string | null)[] }

/** Bắt apikey từ request supabase đầu tiên (khỏi hard-code key vào repo). */
function trackApiKey(page: Page): { value: string | null } {
  const box: { value: string | null } = { value: null };
  page.on('request', (r) => {
    if (box.value) return;
    const k = r.headers()['apikey'];
    if (k && /supabase\.co\//.test(r.url())) box.value = k;
  });
  return box;
}

async function apiOf(page: Page, keyBox: { value: string | null }): Promise<Api> {
  const sess = await page.evaluate(() => {
    const k = Object.keys(localStorage).find((x) => x.startsWith('sb-') && x.endsWith('-auth-token'));
    if (!k) return null;
    const s = JSON.parse(localStorage.getItem(k)!);
    return { ref: k.slice(3, -('-auth-token'.length)), token: s.access_token as string, uid: s.user.id as string };
  });
  expect(sess, 'phiên supabase trong localStorage').not.toBeNull();
  expect(keyBox.value, 'apikey bắt từ request app').toBeTruthy();
  const { url: base, key } = testPublicApi();
  if (!sess?.token || !UUID.test(sess.uid) || `https://${sess.ref}.supabase.co` !== base || keyBox.value !== key ||
      process.env.FLEET_TARGET_ENV !== 'TEST' || sess.uid !== process.env.FLEET_USER_ID_CHUNHA) {
    throw new Error('Không xác minh được tài khoản chủ DEMO tạm trên TEST');
  }
  // Actor tạm nhận quyền sử dụng sổ qua membership, không sở hữu sổ mẫu của chủ gốc.
  const [owner] = await queryTestFixture<{ ok: boolean }>(`SELECT EXISTS (
    SELECT FROM public.organization_memberships m
    JOIN public.organizations o ON o.id=m.organization_id AND o.is_demo AND o.status='ACTIVE'
    WHERE m.organization_id='${DEMO_ORG}' AND m.user_id='${sess.uid}' AND m.member_type='OWNER'
      AND m.status='ACTIVE' AND m.revoked_at IS NULL AND (m.valid_to IS NULL OR m.valid_to>now())
  ) AS ok`, true);
  if (!owner?.ok) throw new Error('Thiếu quyền chủ công ty DEMO đang hiệu lực');
  return { base, apikey: key, token: sess.token, uid: sess.uid, stamp: randomBytes(8).toString('hex'), attempts: [] };
}

const headers = (a: Api) => ({
  apikey: a.apikey, authorization: `Bearer ${a.token}`,
  'accept-profile': 'public', 'content-profile': 'public',
  prefer: 'return=representation', 'content-type': 'application/json',
});

/**
 * Tạo sổ tạm để danh sách đủ dài (test lọc/cuộn). Tên gắn `stamp` riêng từng
 * lần chạy vì các test chạy SONG SONG trên cùng tài khoản — trùng tên là kết
 * quả lọc lẫn của nhau. Ghi nhận cả lần tạo đang chờ để dọn nếu mất phản hồi.
 *
 * PHẢI đi qua RPC canonical `create_cashbook_v1`, KHÔNG POST thẳng
 * /rest/v1/accounts: `20260730102000_money_tables_revoke_dml.sql` đã REVOKE
 * INSERT/UPDATE/DELETE trên `public.accounts` khỏi `authenticated` (đường cũ cho
 * client tự sửa `initial_amount`/`lock_date`, tức đổi số dư sổ quỹ mà không sinh
 * phiếu hay posting nào). Ghi thẳng bảng nay trả 403 `42501 permission denied
 * for table accounts` — đúng thiết kế, không phải lỗi. Giao diện thật cũng đã
 * chuyển sang RPC này (`useAccounts.ts` → `useCreateAccount`).
 */
async function seedBooks(page: Page, a: Api, count = 8) {
  const { stamp } = a;
  // RPC tạo MỘT sổ mỗi lần gọi (khác POST cũ ghi cả mảng), nên tuần tự hoá.
  for (const [i, n] of SEED_NAMES.slice(0, count).entries()) {
    const payload = {
      p_name: `${SEED_PREFIX}${n}-${stamp}`,
      p_initial_amount: 0,
      p_initial_date: '2026-01-01',
      p_bank_name: null,
      p_account_number: null,
      p_quick_default_building_id: null,
      // Khoá chống phát lại của chính RPC — phải khác nhau từng sổ, kẻo sổ thứ
      // hai bị coi là bấm lại của sổ thứ nhất và không được tạo. RPC đòi
      // 8–200 ký tự ASCII an toàn, nên dùng CHỈ SỐ chứ không dùng `n`
      // (SEED_NAMES có 'ATâm'/'Đức' — tiếng Việt, bị từ chối P0001).
      p_idempotency_key: `fleet-${stamp}-${i}`,
      p_description: null,
      p_is_default: false,
      p_owner_user_id: null,
      p_organization_id: DEMO_ORG,
    };
    // ⚠ LỖI SERVER ĐÃ XÁC NHẬN, KHÔNG PHẢI LỖI TEST: `create_cashbook_v1` gây
    // DEADLOCK (40P01) khi nhiều phiên cùng tạo sổ trong một org. Đo thật
    // 30/07/2026: FLEET_WORKERS=3 xanh 4/4; FLEET_WORKERS=6 đỏ đều đặn 1/4 với
    //   40P01 "Process A waits for ShareLock on transaction X; blocked by B.
    //          Process B waits for ShareLock on transaction Y; blocked by A."
    // Thân hàm lấy khoá theo thứ tự: SELECT ... FOR SHARE trên buildings →
    // app_private.lock_org_for_decision_v1(org) → INSERT canonical_write_operations
    // ON CONFLICT DO NOTHING → SELECT ... FOR UPDATE chính dòng đó. Đảo thứ tự
    // giữa hai phiên là ăn deadlock. Sửa đúng phải nằm TRONG hàm (thống nhất thứ
    // tự khoá) — là một thay đổi trên writer đụng tiền nên tách ra làm riêng,
    // KHÔNG vá vội ở đây.
    // Ở test thì 40P01 là lỗi TẠM THỜI nên thử lại là cách xử lý đúng: khoá chống
    // phát lại (idempotency_key) giữ nguyên qua các lần thử nên không thể sinh sổ
    // thứ hai. Backoff có JITTER, nếu không hai phiên cùng ngủ rồi cùng thức và
    // deadlock lại y như cũ.
    a.attempts.push(null);
    const post = () => page.request.post(`${a.base}/rest/v1/rpc/create_cashbook_v1`, {
      headers: headers(a), data: payload, maxRedirects: 0,
    });
    let res = await post();
    for (let retry = 0; retry < 8 && !res.ok(); retry++) {
      if (!(await res.text()).includes('40P01')) break;   // lỗi khác → để nó đỏ
      // In ra để biết retry CÓ CÒN cần hay không. Sau khi vá thứ tự khoá
      // (20260731040000) thì dòng này KHÔNG được xuất hiện nữa; nếu còn thấy là
      // deadlock quay lại và phải điều tra, đừng để retry che mất.
      console.warn(`[DEADLOCK-40P01] phải thử lại lần ${retry + 1} khi tạo sổ quỹ`);
      await new Promise((r) => setTimeout(r, 200 * (retry + 1) + Math.random() * 400));
      res = await post();
    }
    expect(res.ok(), `tạo sổ tạm qua create_cashbook_v1: HTTP ${res.status()}`).toBeTruthy();
    const body = await res.json();
    // RPC trả json; id có thể nằm ở gốc hoặc trong khoá con tuỳ phiên bản.
    const id = body?.id ?? body?.cashbook_id ?? body?.account_id ?? body?.data?.id;
    if (typeof id !== 'string' || !UUID.test(id) || a.attempts.includes(id)) throw new Error('Mã sổ tạo mới thiếu, trùng hoặc sai');
    a.attempts[i] = id;
  }
}

/**
 * Dọn sổ tạm qua `archive_cashbook_v1` (RPC mà giao diện dùng), vì DELETE thẳng
 * bảng cũng đã bị REVOKE. RPC từ chối nếu sổ còn phiếu — các sổ này vừa tạo và
 * chưa hề dùng nên phải xoá được; nếu không, để test đỏ chứ đừng bỏ qua âm thầm.
 */
async function removeBooks(page: Page, a: Api) {
  if (!a.attempts.length) return;
  // Match a completed server operation as well as owner, org and exact test name.
  // Do not trust a bare response ID or search by a broad prefix.
  const keys = a.attempts.map((_, i) => `fleet-${a.stamp}-${i}`);
  const query = `SELECT b.id, b.name, op.idempotency_key AS key
    FROM app_private.canonical_write_operations op
    JOIN public.accounts b ON b.id=op.subject_id AND b.organization_id=op.organization_id
    WHERE op.organization_id='${DEMO_ORG}' AND op.operation='cashbook.create.v1'
      AND op.subject_scope='${DEMO_ORG}' AND op.actor_id='${a.uid}' AND op.completed_at IS NOT NULL
      AND op.idempotency_key IN (${keys.map(k => `'${k}'`).join(',')})
      AND b.user_id=op.actor_id AND b.initial_amount=0 AND b.deleted_at IS NULL`;
  const rows = await queryTestFixture<{ id: string; name: string; key: string }>(query, true);
  let failures = 0;
  for (const [i, key] of keys.entries()) {
    const found = rows.filter(row => row.key === key);
    if (!found.length && !a.attempts[i]) continue;
    if (found.length !== 1 || !UUID.test(found[0].id) || found[0].name !== `${SEED_PREFIX}${SEED_NAMES[i]}-${a.stamp}` ||
      (a.attempts[i] && found[0].id !== a.attempts[i])) { failures++; continue; }
    try {
      const res = await page.request.post(`${a.base}/rest/v1/rpc/archive_cashbook_v1`, {
        headers: headers(a), data: { p_cashbook_id: found[0].id }, maxRedirects: 0,
      });
      if (!res.ok()) failures++;
    } catch { failures++; }
  }
  const left = await queryTestFixture(query, true);
  expect({ failures, remaining: left.length }, 'Dọn đúng và đủ sổ tạm DEMO').toEqual({ failures: 0, remaining: 0 });
}

function firstUnpaidRow(page: Page) {
  return meterRows(page).first();
}

async function openBookMenu(page: Page, api?: Api) {
  const row = firstUnpaidRow(page);
  await expect(row).toBeVisible({ timeout: 30_000 });
  const trigger = row.locator('.ub-bookbtn');
  await trigger.scrollIntoViewIfNeeded();
  await expect(trigger).toBeInViewport();
  await trigger.click();
  const menu = page.locator('.ub-bookpop');
  await expect(menu).toBeVisible();
  if (api) {
    // Chờ đủ đúng sổ thuộc ca này trước khi đo kích thước hoặc lọc.
    const ours = menu.locator('.ub-bookopt-nm').filter({ hasText: api.stamp });
    const expected = SEED_NAMES.slice(0, api.attempts.length).map(name => SEED_PREFIX + name + '-' + api.stamp).sort();
    await expect.poll(async () => (await ours.allTextContents()).sort()).toEqual(expected);
  }
}

test('so quy: popup khong ve mang nen de len bang', async ({ page }) => {
  const errs = trackConsoleErrors(page);
  await login(page, 'chunha');
  await openTestUtilityMeters(page);
  await openBookMenu(page);

  const portal = page.locator('.ub-bookportal');
  const box = await portal.boundingBox();
  const pop = await page.locator('.ub-bookpop').boundingBox();
  expect(box, 'wrapper portal').not.toBeNull();

  // Wrapper phải ôm sát popup, không phình thành mảng nền (bản cũ: 715×260).
  expect(box!.width).toBeLessThanOrEqual(pop!.width + 2);
  expect(box!.height).toBeLessThanOrEqual(pop!.height + 2);

  const style = await portal.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { bg: cs.backgroundColor, img: cs.backgroundImage, pad: cs.padding, pe: cs.pointerEvents };
  });
  expect(style.bg).toBe('rgba(0, 0, 0, 0)');
  expect(style.img).toBe('none');
  expect(style.pad).toBe('0px');
  expect(style.pe).toBe('none'); // phần rỗng quanh popup không nuốt click

  expect(errs, 'console errors').toEqual([]);
});

test('so quy: lươt trong danh sach khong lam dong menu', async ({ page }) => {
  const keyBox = trackApiKey(page);
  await login(page, 'chunha');
  const api = await apiOf(page, keyBox);
  try {
    // Mười dòng vẫn tràn khung 300 px ở mật độ chữ thấp, không phụ thuộc sổ có sẵn.
    await seedBooks(page, api, SEED_NAMES.length);
    await openTestUtilityMeters(page);
    await openBookMenu(page, api);

    const list = page.locator('.ub-booklist');
    expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight + 4), 'danh sách phải dài hơn khung').toBe(true);

    await list.hover();
    await page.mouse.wheel(0, 200);
    await expect(page.locator('.ub-bookpop')).toBeVisible();
    // Chromium áp scroll ở compositor nên đọc scrollTop ngay sau wheel là ăn
    // hên xui — poll thay vì đọc một phát (đỏ lai rai trên prod).
    await expect
      .poll(() => list.evaluate((el) => el.scrollTop), { message: 'đã cuộn được', timeout: 5_000 })
      .toBeGreaterThan(0);
  } finally {
    await removeBooks(page, api);
  }
});

test('so quy: o loc nhanh — go khong dau van ra dung so, Enter chon luon', async ({ page }) => {
  const keyBox = trackApiKey(page);
  await login(page, 'chunha');
  const api = await apiOf(page, keyBox);
  const { stamp } = api;
  try {
    await seedBooks(page, api);
    await openTestUtilityMeters(page);
    await openBookMenu(page, api);

    const search = page.locator('.ub-booksearch-in');
    await expect(search, 'có ≥6 sổ thì phải hiện ô lọc').toBeVisible();

    const opts = page.locator('.ub-bookopt');
    const before = await opts.count();
    expect(before).toBeGreaterThan(3);

    // Gõ KHÔNG DẤU, chữ thường vẫn phải khớp "ZFleet Sổ HKDTâm-<stamp>".
    await search.fill(`hkdtam-${stamp}`);
    await expect(opts).toHaveCount(1);
    await expect(opts.first().locator('.ub-bookopt-nm')).toHaveText(`${SEED_PREFIX}HKDTâm-${stamp}`);

    // Enter = chọn kết quả đầu → menu đóng, chip đổi tên.
    await search.press('Enter');
    await expect(page.locator('.ub-bookpop')).toHaveCount(0);
    await expect(firstUnpaidRow(page).locator('.ub-bookbtn-nm')).toHaveText(`${SEED_PREFIX}HKDTâm-${stamp}`);
  } finally {
    await removeBooks(page, api);
  }
});

test('so quy: loc khong khop thi bao ro, khong tra ve danh sach cu', async ({ page }) => {
  const keyBox = trackApiKey(page);
  await login(page, 'chunha');
  const api = await apiOf(page, keyBox);
  try {
    await seedBooks(page, api);
    await openTestUtilityMeters(page);
    await openBookMenu(page, api);

    await page.locator('.ub-booksearch-in').fill('zzzkhongcosonao');
    await expect(page.locator('.ub-bookopt')).toHaveCount(0);
    await expect(page.locator('.ub-bookpop-empty')).toContainText('Không có sổ nào khớp');
  } finally {
    await removeBooks(page, api);
  }
});
