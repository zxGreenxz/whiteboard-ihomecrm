import { test, expect, Page } from '@playwright/test';
import { login, trackConsoleErrors } from './auth';
import { ciFixtureId } from '../support/financial-browser-room';

/**
 * HỒI QUY cho lỗi chủ báo 27/08/2026:
 *
 *   "tôi bấm hủy chi rồi bấm chi lại thêm ảnh chứng từ nhưng sau đó không thấy
 *    ảnh đó trong dòng thu chi … có nghĩa là bấm chi lại đã thêm ảnh chi thành
 *    công, nhưng khi ra ngoài màn thu chi thì không có ảnh chứng từ đó"
 *
 * Nguyên nhân: ảnh dán trong hộp thoại Thu/Chi đi vào `finance_evidence_objects`
 * (path `v2/<org>/<mid>/<uuid>`, không đuôi file), còn mọi chỗ hiển thị chỉ đọc
 * `income_expenses.attachments`. Hai kho tách rời ⇒ ảnh chi xong biến mất khỏi
 * mắt người dùng. Đo trên phiếu thật "Cọc giữ phòng MB Toà nhà 158PVC":
 * 6 chứng từ / 0 ảnh đính kèm.
 *
 * Ảnh ở dạng nháp tới khi bấm Chi. Ảnh đã lên phiếu phải hiện ngoài danh sách sau khi tải lại, và
 * chi lại sau khi hoàn tác thì dùng luôn ảnh đó, không bắt thêm (25/12/2026).
 *
 * Runner TEST cấp một tổ chức riêng cho từng lượt và đóng tổ chức sau khi đối soát.
 */

const RPC = (name: string) => new RegExp(`/rest/v1/rpc/${name}\\b`);

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

async function captureSupabaseAuth(page: Page) {
  const req = await page.waitForRequest((r) => /\/rest\/v1\//.test(r.url()), { timeout: 30_000 });
  const h = req.headers();
  const base = new URL(req.url()).origin;
  const jwt = (h['authorization'] ?? '').replace(/^Bearer /, '');
  const sub = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64').toString()).sub as string;
  expect(base).toBe('https://hzulujxgonszuleqticb.supabase.co');
  expect(sub).toBe(process.env.FLEET_USER_ID_CHUNHA);
  return { base, apikey: h['apikey'], auth: h['authorization'], userId: sub };
}
type SbAuth = Awaited<ReturnType<typeof captureSupabaseAuth>>;

async function sbGet(a: SbAuth, path: string) {
  const r = await fetch(`${a.base}/rest/v1/${path}`, {
    headers: { apikey: a.apikey, Authorization: a.auth, 'Accept-Profile': 'public' },
  });
  if (!r.ok) throw new Error(`GET ${path} → ${r.status} ${await r.text()}`);
  return r.json();
}

async function getVoucher(a: SbAuth, name: string) {
  const rows = await sbGet(
    a,
    `income_expenses?select=id,attachments,approval_status,posting_status&organization_id=eq.${ciFixtureId('FLEET_CI_FINANCE_ORG_ID')}&name=eq.${encodeURIComponent(name)}`,
  );
  expect(rows, 'Phiếu duy nhất trong tổ chức TEST').toHaveLength(1);
  return rows[0] as { id: string; attachments: string[] | null; approval_status: string; posting_status: string | null };
}

async function countAttachments(a: SbAuth, id: string): Promise<number> {
  const [v] = await sbGet(a, `income_expenses?select=attachments&id=eq.${id}`);
  return ((v?.attachments ?? []) as string[]).length;
}

async function findVoucherRow(page: Page, name: string) {
  await page.goto('/income-expense');
  await page.getByRole('tab', { name: 'Tất cả' }).click();
  await page.getByPlaceholder(/Tìm mã phòng/).fill(name);
  const row = page.getByRole('row').filter({ hasText: name });
  await expect(row).toBeVisible({ timeout: 30_000 });
  return row;
}

/** Hộp Chi đang mở. */
const hopChi = (page: Page) => page.getByRole('dialog', { name: 'Chi phiếu' });

/** Thêm một ảnh nháp trong hộp Chi, chờ tải xong. */
async function addEvidence(page: Page, fileName: string) {
  const dialog = hopChi(page);
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    dialog.getByRole('button', { name: 'Thêm chứng từ' }).click(),
  ]);
  await chooser.setFiles({ name: fileName, mimeType: 'image/png', buffer: PNG_1PX });
  await expect(dialog.getByRole('button', { name: 'Gỡ chứng từ' })).toHaveCount(1, { timeout: 30_000 });
}

/** Bấm Chi một lần, chờ máy chủ ghi sổ. */
async function bamChi(page: Page) {
  const [res] = await Promise.all([
    page.waitForResponse((r) => RPC('thu_chi_chi_v1').test(r.url()), { timeout: 30_000 }),
    hopChi(page).getByRole('button', { name: 'Chi', exact: true }).click(),
  ]);
  expect(res.status(), await res.text()).toBe(200);
}

async function chonSoQuy(page: Page, cashbookName: string) {
  await hopChi(page).getByRole('combobox', { name: 'Chi từ sổ' }).click();
  await page.getByRole('option', { name: cashbookName, exact: true }).click();
}

test('chứng từ dán lúc Chi là ảnh đính kèm của phiếu — hiện ở dòng thu chi', async ({
  browser,
}) => {
  const org = ciFixtureId('FLEET_CI_FINANCE_ORG_ID');
  const name = '[E2E-CT] ' + org;
  expect(process.env.FLEET_EVIDENCE_VOUCHER_NAME).toBe(name);
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const errs = trackConsoleErrors(page);

  try {
    await login(page, 'chunha');
    const nav = page.goto('/income-expense');
    const auth = await captureSupabaseAuth(page);
    await nav;

    const book = ciFixtureId('FLEET_CI_FINANCE_CASHBOOK');
    const [account] = await sbGet(auth, `accounts?select=id,name&id=eq.${book}&organization_id=eq.${org}`);
    expect(account?.id).toBe(book);
    const cashbookName: string = account.name;
    const routes = await sbGet(auth, 'rpc/get_finance_v2_client_flags_v1');
    expect(routes.find((r: { organization_id: string }) => r.organization_id === org))
      .toMatchObject({ read_semantics_route: 'CANONICAL', posting_route: 'CANONICAL' });
    const voucher = await getVoucher(auth, name);
    const voucherId = voucher.id;
    expect(voucher.attachments ?? []).toHaveLength(0);
    expect(voucher.approval_status).toBe('UNAPPROVED');
    expect(voucher.posting_status).not.toBe('POSTED');

    // ---- 1. Mở hộp Chi, thêm ảnh: phải thấy THUMBNAIL, không phải dòng chữ ----
    let row = await findVoucherRow(page, name);
    await row.getByRole('button', { name: 'Chi', exact: true }).click();
    const dialog = hopChi(page);
    await chonSoQuy(page, cashbookName);

    await addEvidence(page, 'e2e-chung-tu-1.png');
    // Ảnh thu nhỏ thật (thẻ <img>), không phải dòng chữ "Chứng từ 1" như bản cũ.
    await expect(dialog.getByRole('img', { name: 'Chứng từ' }).first()).toBeVisible({
      timeout: 30_000,
    });

    // Đóng hộp phải bỏ ảnh nháp và giữ nguyên phiếu.
    expect(await countAttachments(auth, voucherId)).toBe(0);
    await dialog.getByRole('button', { name: 'Đóng', exact: true }).click();
    row = await findVoucherRow(page, name);
    await expect(row.getByRole('img', { name: 'Đính kèm' })).toHaveCount(0);
    expect(await countAttachments(auth, voucherId)).toBe(0);

    // ---- 3. Chi thật ----
    await row.getByRole('button', { name: 'Chi', exact: true }).click();
    await chonSoQuy(page, cashbookName);
    await addEvidence(page, 'e2e-chung-tu-xac-nhan.png');
    await bamChi(page);
    await expect(row.getByText('Đã chi', { exact: true })).toBeVisible({ timeout: 30_000 });
    expect(await countAttachments(auth, voucherId)).toBe(1);

    // ---- 4. HOÀN TÁC rồi CHI LẠI — đúng luồng chủ báo ----
    await row.getByRole('button', { name: 'Hoàn tác', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('textbox').fill('E2E hoàn tác để chi lại');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Hoàn tác' }).click();
    await expect
      .poll(async () => (await getVoucher(auth, name)).posting_status, { timeout: 30_000 })
      .not.toBe('POSTED');

    await page.reload();
    row = await findVoucherRow(page, name);
    await row.getByRole('button', { name: 'Chi', exact: true }).click();
    await chonSoQuy(page, cashbookName);

    // Ảnh của lần chi trước vẫn trên phiếu và dùng lại được: không phải thêm ảnh mới.
    await expect(hopChi(page).getByRole('img', { name: 'Chứng từ' })).toHaveCount(1, { timeout: 30_000 });
    await bamChi(page);
    await expect(row.getByText('Đã chi', { exact: true })).toBeVisible({ timeout: 30_000 });

    // ---- 5. ĐÍCH: ảnh chứng từ có mặt trên phiếu (dòng thu chi thấy được) ----
    expect(await countAttachments(auth, voucherId)).toBe(1);
    await page.reload();
    row = await findVoucherRow(page, name);
    await expect(row.getByRole('img', { name: 'Đính kèm' })).toBeVisible({ timeout: 30_000 });

    expect(errs, `console errors: ${errs.join(' | ')}`).toEqual([]);
  } finally {
    await ctx.close();
  }
});
