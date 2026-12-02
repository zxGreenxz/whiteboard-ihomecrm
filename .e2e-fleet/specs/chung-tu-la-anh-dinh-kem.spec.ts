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
 * Ảnh ở dạng nháp tới khi xác nhận Thu. Mỗi lần thu dùng ảnh mới và ảnh đã xác
 * nhận phải hiện ngoài danh sách sau khi tải lại.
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

function rpcHeaders(a: SbAuth) {
  return {
    apikey: a.apikey,
    Authorization: a.auth,
    'Content-Type': 'application/json',
    'Content-Profile': 'public',
  };
}

async function seedPostedVoucher(a: SbAuth, name: string) {
  const org = ciFixtureId('FLEET_CI_FINANCE_ORG_ID');
  expect(org).not.toBe('dddd0000-0000-4000-8000-000000000001');
  const routes = await sbGet(a, 'rpc/get_finance_v2_client_flags_v1');
  expect(routes.find((route: { organization_id: string }) => route.organization_id === org))
    .toMatchObject({ read_semantics_route: 'CANONICAL', posting_route: 'CANONICAL' });
  const book = ciFixtureId('FLEET_CI_FINANCE_CASHBOOK');
  const buildings = await sbGet(a, `buildings?select=id&organization_id=eq.${org}`);
  expect(buildings).toHaveLength(1);
  const [account] = await sbGet(a, `accounts?select=id,name&id=eq.${book}&organization_id=eq.${org}`);
  expect(account?.id).toBe(book);
  const [t] = await sbGet(a, `income_expense_types?select=id&organization_id=eq.${org}&type=eq.income&is_deposit=is.false&is_default=is.true`);
  const r = await fetch(`${a.base}/rest/v1/rpc/ie_compat_insert_v2`, {
    method: 'POST',
    headers: rpcHeaders(a),
    body: JSON.stringify({
      p_row: {
        user_id: a.userId,
        creator_name: 'E2E Fleet',
        type: 'INCOME',
        name,
        building_id: buildings[0].id,
        organization_id: org,
        account_id: book,
        attachments: [],
        repeat_cycle: 'NONE',
        repeat_infinity: false,
        repeat_count: 0,
        repeat_auto_approve: true,
        repeat_remaining: 0,
        repeat_next_date: null,
        voucher_date: new Date().toISOString().slice(0, 10),
      },
      p_items: [
        {
          income_expense_type_id: t.id,
          accounting_class: 'PNL',
          description: 'E2E chung tu = anh dinh kem',
          quantity: 1,
          unit_price: 33000,
          start_date: null,
          end_date: null,
        },
      ],
    }),
  });
  expect(r.ok, `seed TEST receipt: HTTP ${r.status}`).toBe(true);
  return account.name as string;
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

async function reverseVoucher(a: SbAuth, voucherId: string, phase: 'prepare' | 'cleanup') {
  const response = await fetch(`${a.base}/rest/v1/rpc/reverse_posted_income_expense_v2`, {
    method: 'POST', headers: rpcHeaders(a),
    body: JSON.stringify({ p_voucher: voucherId, p_cashbook: ciFixtureId('FLEET_CI_FINANCE_CASHBOOK'),
      p_posted_on: new Date().toISOString().slice(0, 10), p_reason: `e2e ${phase} receipt`,
      p_idempotency_key: `e2e-reverse-${voucherId}-${phase}` }),
  });
  expect(response.ok, `reverse TEST receipt: HTTP ${response.status}`).toBe(true);
}

async function closeVoucher(a: SbAuth, name: string, voucherId: string) {
  const voucher = await getVoucher(a, name);
  expect(voucher.id).toBe(voucherId);
  if (voucher.posting_status === 'POSTED') await reverseVoucher(a, voucherId, 'cleanup');
  if (voucher.approval_status !== 'CANCELLED') {
    const response = await fetch(`${a.base}/rest/v1/rpc/ie_compat_cancel_v2`, {
      method: 'POST', headers: rpcHeaders(a),
      body: JSON.stringify({ p_ids: [voucherId], p_reason: 'e2e cleanup' }),
    });
    expect(response.ok, `cancel TEST receipt: HTTP ${response.status}`).toBe(true);
  }
  expect(await getVoucher(a, name)).toMatchObject({ id: voucherId, approval_status: 'CANCELLED', posting_status: 'REVERSED' });
}

async function findVoucherRow(page: Page, name: string) {
  await page.goto('/income-expense');
  await page.getByRole('tab', { name: 'Tất cả' }).click();
  await page.getByPlaceholder(/Tìm mã phòng/).fill(name);
  const row = page.getByRole('row').filter({ hasText: name });
  await expect(row).toBeVisible({ timeout: 30_000 });
  return row;
}

/** Chờ ảnh nháp tải xong và sẵn sàng dùng cho lần ghi sổ này. */
async function addEvidence(page: Page, fileName: string) {
  const dialog = page.getByRole('dialog');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    dialog.getByRole('button', { name: 'Thêm chứng từ' }).click(),
  ]);
  await chooser.setFiles({ name: fileName, mimeType: 'image/png', buffer: PNG_1PX });
  await expect(dialog.getByText(/1 ảnh tính là chứng từ/)).toBeVisible();
}

async function chonSoQuy(page: Page, cashbookName: string) {
  await page.getByRole('dialog').getByRole('combobox', { name: 'Sổ quỹ *' }).click();
  await page.getByRole('option', { name: cashbookName, exact: true }).click();
}

test('chứng từ dán lúc Thu/Chi là ảnh đính kèm của phiếu — hiện ở dòng thu chi', async ({
  browser,
}) => {
  const name = `[E2E-CT] anh chung tu ${Date.now()}`;
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const errs = trackConsoleErrors(page);
  let auth: SbAuth | null = null;
  let voucherId: string | null = null;

  try {
    await login(page, 'chunha');
    const nav = page.goto('/income-expense');
    auth = await captureSupabaseAuth(page);
    await nav;

    const cashbookName = await seedPostedVoucher(auth, name);
    const v = await getVoucher(auth, name);
    voucherId = v.id;
    expect(v.attachments ?? []).toHaveLength(0); // xuất phát: phiếu chưa có ảnh nào
    expect(v).toMatchObject({ approval_status: 'APPROVED', posting_status: 'POSTED' });
    await reverseVoucher(auth, voucherId, 'prepare');
    expect(await getVoucher(auth, name)).toMatchObject({ approval_status: 'APPROVED', posting_status: 'REVERSED' });

    // ---- 1. Mở hộp thoại Thu, dán ảnh: phải thấy THUMBNAIL, không phải dòng chữ ----
    let row = await findVoucherRow(page, name);
    await row.getByRole('button', { name: 'Thu LẠI vào sổ (bút toán mới sau hoàn tác)', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await chonSoQuy(page, cashbookName);

    await addEvidence(page, 'e2e-chung-tu-1.png');
    // Ảnh thu nhỏ thật (thẻ <img>), không phải dòng chữ "Chứng từ 1" như bản cũ.
    await expect(dialog.getByRole('img', { name: 'Chứng từ' }).first()).toBeVisible({
      timeout: 30_000,
    });
    await expect(dialog.getByText(/1 ảnh tính là chứng từ/)).toBeVisible();

    // Huỷ hộp thoại phải bỏ ảnh nháp và giữ nguyên phiếu.
    expect(await countAttachments(auth, voucherId)).toBe(0);
    await dialog.getByRole('button', { name: 'Huỷ bỏ' }).click();
    row = await findVoucherRow(page, name);
    await expect(row.getByRole('img', { name: 'Đính kèm' })).toHaveCount(0);
    expect(await countAttachments(auth, voucherId)).toBe(0);

    // ---- 3. Thu thật ----
    await row.getByRole('button', { name: 'Thu LẠI vào sổ (bút toán mới sau hoàn tác)', exact: true }).click();
    await chonSoQuy(page, cashbookName);
    await addEvidence(page, 'e2e-chung-tu-xac-nhan.png');
    await Promise.all([
      page.waitForResponse(
        (r) => RPC('post_approved_income_expense_v2').test(r.url()) && r.status() === 200,
        { timeout: 30_000 },
      ),
      page.getByRole('dialog').getByRole('button', { name: /^(Thu|Chi)$/ }).click(),
    ]);
    await expect(row.getByText(/^Đã (Thu|Chi)$/)).toBeVisible({ timeout: 30_000 });
    expect(await countAttachments(auth, voucherId)).toBe(1);

    // ---- 4. HOÀN TÁC rồi THU LẠI — đúng luồng chủ báo ----
    await row.getByRole('button', { name: /Mở lại \(tiền (rời|về) sổ/ }).click();
    await page.getByRole('alertdialog').getByRole('textbox').fill('E2E hoàn tác để thu lại');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Hoàn tác' }).click();
    await expect
      .poll(async () => (await getVoucher(auth!, name)).posting_status, { timeout: 30_000 })
      .toBe('REVERSED');

    await page.reload();
    row = await findVoucherRow(page, name);
    await row.getByRole('button', { name: 'Thu LẠI vào sổ (bút toán mới sau hoàn tác)', exact: true }).click();
    const dialog2 = page.getByRole('dialog');
    await chonSoQuy(page, cashbookName);

    // Ảnh của lần thu trước phải NÓI RÕ vì sao không dùng lại được (luật one-shot).
    await expect(dialog2.getByText(/Đã dùng cho lần ghi sổ trước/)).toBeVisible({
      timeout: 30_000,
    });

    await addEvidence(page, 'e2e-chung-tu-2.png');
    await Promise.all([
      page.waitForResponse(
        (r) => RPC('post_approved_income_expense_v2').test(r.url()) && r.status() === 200,
        { timeout: 30_000 },
      ),
      dialog2.getByRole('button', { name: /^(Thu|Chi)$/ }).click(),
    ]);
    await expect(row.getByText(/^Đã (Thu|Chi)$/)).toBeVisible({ timeout: 30_000 });

    // ---- 5. ĐÍCH: ảnh của lần thu lại có mặt trên phiếu (dòng thu chi thấy được) ----
    expect(await countAttachments(auth, voucherId)).toBe(2);
    await page.reload();
    row = await findVoucherRow(page, name);
    await expect(row.getByRole('img', { name: 'Đính kèm' })).toBeVisible({ timeout: 30_000 });
    await expect(row.getByText('+1')).toBeVisible();

    expect(errs, `console errors: ${errs.join(' | ')}`).toEqual([]);
  } finally {
    if (auth && voucherId) await closeVoucher(auth, name, voucherId);
    await ctx.close();
  }
});
