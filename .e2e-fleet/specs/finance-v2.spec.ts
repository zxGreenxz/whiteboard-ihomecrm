import { test, expect, Page } from '@playwright/test';
import { login, trackConsoleErrors } from './auth';

/**
 * Finance V2 — smoke E2E trọn vòng đời phiếu trên org DEMO (§21 acceptance):
 *
 *   seed phiếu chi CHƯA CHI (qua ie_compat_insert_v2, không ảnh nên máy chủ không tự chi)
 *   chunha CHI      → Đã chi, một lần bấm: sổ mình giữ + ảnh (25/12/2026 bỏ bước duyệt)
 *   chunha HOÀN TÁC → tiền trở lại sổ, phiếu về Chưa chi, chi lại được
 *   chunha HUỶ      → Đã huỷ, tiền trở lại sổ; fixture tự dọn.
 *
 * Chạy: FLEET_PASS_CHUNHA=... FLEET_PASS_KETOAN=... \
 *         npx playwright test specs/finance-v2.spec.ts
 * Dữ liệu DEMO cần có: Tòa DEMO A (demo.chunha xem được), sổ "DEMO Quỹ tiền mặt"
 * (demo.chunha + demo.ketoan CUSTODIAN).
 */

const RPC = (name: string) => new RegExp(`/rest/v1/rpc/${name}\\b`);

// PNG 1×1 — chứng từ tối thiểu cho flow evidence intent→upload→finalize.
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/** Bắt apikey + token user hiện hành từ một request thật của app tới PostgREST. */
async function captureSupabaseAuth(page: Page) {
  const req = await page.waitForRequest((r) => /\/rest\/v1\//.test(r.url()), {
    timeout: 30_000,
  });
  const h = req.headers();
  const base = new URL(req.url()).origin;
  const jwt = (h['authorization'] ?? '').replace(/^Bearer /, '');
  const sub = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64').toString()).sub as string;
  return { base, apikey: h['apikey'], auth: h['authorization'], userId: sub };
}

type SbAuth = Awaited<ReturnType<typeof captureSupabaseAuth>>;

async function sbGet(a: SbAuth, path: string) {
  const r = await fetch(`${a.base}/rest/v1/${path}`, {
    headers: {
      apikey: a.apikey,
      Authorization: a.auth,
      'Accept-Profile': 'public',
    },
  });
  if (!r.ok) throw new Error(`GET ${path} → ${r.status} ${await r.text()}`);
  return r.json();
}

/** Seed phiếu chi UNAPPROVED qua compat RPC — không có ảnh nên phiếu nằm ở Chưa chi. */
async function seedPendingVoucher(a: SbAuth, name: string) {
  const [b] = await sbGet(a, 'buildings?select=id,organization_id&name=eq.DEMO%20To%C3%A0%20A&limit=1');
  const [acc] = await sbGet(a, 'accounts?select=id&name=eq.DEMO%20Qu%E1%BB%B9%20ti%E1%BB%81n%20m%E1%BA%B7t&limit=1');
  const [t] = await sbGet(
    a,
    `income_expense_types?select=id&organization_id=eq.${b.organization_id}&type=eq.expense&is_deposit=is.false&system_only=is.false&is_restricted=is.false&archived_at=is.null&manual_hidden=is.false&internal_transfer=is.false&order=name&limit=1`,
  );
  const r = await fetch(`${a.base}/rest/v1/rpc/ie_compat_insert_v2`, {
    method: 'POST',
    headers: {
      apikey: a.apikey,
      Authorization: a.auth,
      'Content-Type': 'application/json',
      'Content-Profile': 'public',
    },
    body: JSON.stringify({
      p_row: {
        user_id: a.userId,
        creator_name: 'E2E Fleet',
        type: 'EXPENSE',
        name,
        building_id: b.id,
        organization_id: b.organization_id,
        account_id: acc.id,
        attachments: [],
        repeat_cycle: 'NONE',
        repeat_infinity: false,
        repeat_count: 0,
        repeat_auto_approve: true,
        repeat_remaining: 0,
        repeat_next_date: null,
        voucher_date: new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Ho_Chi_Minh'}).format(new Date()),
      },
      p_items: [
        {
          income_expense_type_id: t.id,
          accounting_class: 'PNL',
          description: 'E2E lifecycle',
          quantity: 1,
          unit_price: 45000,
          start_date: null,
          end_date: null,
        },
      ],
    }),
  });
  if (!r.ok) throw new Error(`seed compat → ${r.status} ${await r.text()}`);
  const row = await r.json() as {id:string};
  expect(row.id).toBeTruthy();
  return row.id;
}

async function uploadEvidence(page: Page) {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Thêm chứng từ' }).click(),
  ]);
  await chooser.setFiles({ name: 'e2e-evidence.png', mimeType: 'image/png', buffer: PNG_1PX });
  await expect(page.getByRole('button', { name: 'Gỡ chứng từ' })).toBeVisible({ timeout: 30_000 });
}

/** Bấm Chi trong hộp Chi: sổ, ảnh chứng từ, một lần bấm là vào sổ. */
async function chiTrongHop(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Chi phiếu' });
  await dialog.getByRole('combobox', { name: 'Chi từ sổ' }).click();
  await page.getByRole('option', { name: 'DEMO Quỹ tiền mặt' }).click();
  await uploadEvidence(page);
  const [res] = await Promise.all([
    page.waitForResponse((r) => RPC('thu_chi_chi_v1').test(r.url()), { timeout: 30_000 }),
    dialog.getByRole('button', { name: 'Chi', exact: true }).click(),
  ]);
  expect(res.status(), await res.text()).toBe(200);
}

async function findVoucherRow(page: Page, name: string) {
  await page.goto('/income-expense');
  await page.getByRole('tab', { name: 'Tất cả' }).click();
  await page.getByRole('textbox', { name: /Tìm mã phòng/ }).fill(name.slice(0, 30));
  const row = page.getByRole('row').filter({ hasText: name });
  await expect(row).toBeVisible({ timeout: 30_000 });
  return row;
}

/** Đọc id phiếu theo tên (sau khi seed). */
async function getVoucherId(a: SbAuth, name: string): Promise<string> {
  const [v] = await sbGet(
    a,
    `income_expenses?select=id&name=eq.${encodeURIComponent(name)}&limit=1`,
  );
  if (!v) throw new Error(`Không tìm thấy phiếu seed: ${name}`);
  return v.id as string;
}

/** Hoàn tác trước khi huỷ và kiểm lại trạng thái thật kể cả sau lỗi giao diện. */
async function cleanupVoucher(a: SbAuth, voucherId: string) {
    const rows = await sbGet(
      a,
      `income_expenses?select=approval_status,posting_status,account_id&id=eq.${voucherId}`,
    );
    const st = rows[0] as
      | { approval_status: string; posting_status: string | null; account_id: string | null }
      | undefined;
    if (!st) throw Error('Không đọc được phiếu TEST để kiểm tra dọn dữ liệu');
    if (st.approval_status === 'CANCELLED') { expect(st.posting_status).not.toBe('POSTED'); return; }
    const hdr = {
      apikey: a.apikey,
      Authorization: a.auth,
      'Content-Type': 'application/json',
      'Content-Profile': 'public',
    };
    if (st.posting_status === 'POSTED') {
      const reverse = await fetch(`${a.base}/rest/v1/rpc/reverse_posted_income_expense_v2`, {
        method: 'POST',
        headers: hdr,
        body: JSON.stringify({
          p_voucher: voucherId,
          p_cashbook: st.account_id,
          p_posted_on: new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Ho_Chi_Minh'}).format(new Date()),
          p_reason: 'e2e cleanup reverse',
          p_idempotency_key: `e2e-clean-rev-${voucherId}-${Date.now()}`,
        }),
      });
      expect(reverse.ok).toBe(true);
      expect(await reverse.json()).toMatchObject({voucherId,postingStatus:expect.not.stringMatching(/^POSTED$/)});
    }
    const cancel = await fetch(`${a.base}/rest/v1/rpc/ie_compat_cancel_v2`, {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ p_ids: [voucherId], p_reason: 'e2e cleanup' }),
    });
    expect(cancel.ok).toBe(true);
    const [closed] = await sbGet(a,'income_expenses?select=approval_status,posting_status&id=eq.'+voucherId);
    expect(closed.approval_status).toBe('CANCELLED');
    expect(closed.posting_status).not.toBe('POSTED');
}

/** Mở sheet chi tiết một phiếu trên TRANG MOBILE (viewport ≤767px). */
async function openMobileDetail(page: Page, name: string) {
  await page.goto('/income-expense');
  // Lớp "Tất cả" để thấy phiếu bất kể trạng thái (mặc định lọc Tiền thật).
  await page.getByRole('button', { name: 'Tất cả', exact: true }).click();
  await page.getByPlaceholder(/Theo mã phòng/).fill(name);
  const card = page.locator('.vch', { hasText: name });
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.click();
  // Màn chờ (VoucherReadState) cũng mang tiêu đề "THÔNG TIN THU/CHI" — đợi mục
  // chỉ có ở nội dung đã tải xong.
  await expect(page.getByText('Thông tin chung')).toBeVisible({ timeout: 15_000 });
}

// Tổ hợp từng LỌT lưới (P0002 prod 24/07): phiếu chi do writer canonical create v1 sinh ra, chưa chi,
// rồi mới Chi. Form lập đủ ảnh thì chi luôn, nên phải gọi RPC trực tiếp để có phiếu Chưa chi.
// Regression guard cho hotfix 20260724070000 (a86 không được đè hash writer).
test('finance-v2-create-v1-pending-over-threshold', async ({ browser }) => {
  test.setTimeout(120_000);
  const name = `[E2E-V2] v1 pending ${Date.now()}`;
  const ctx = await browser.newContext();
  const pk = await ctx.newPage();
  await login(pk, 'ketoan');
  const nav = pk.goto('/income-expense');
  const auth = await captureSupabaseAuth(pk);
  await nav;

  const [b] = await sbGet(auth, 'buildings?select=id,organization_id&name=eq.DEMO%20To%C3%A0%20A&limit=1');
  const [acc] = await sbGet(auth, 'accounts?select=id&name=eq.DEMO%20Qu%E1%BB%B9%20ti%E1%BB%81n%20m%E1%BA%B7t&limit=1');
  const [t] = await sbGet(
    auth,
    // Hạng mục chi lập tay được: writer canonical từ chối system_only (0A000); danh mục chi chuẩn
    // 03/10/2026 thêm mục lưu trữ / ẩn tay / chuyển nội bộ — bỏ hết để thứ tự dòng không chọn nhầm.
    `income_expense_types?select=id&organization_id=eq.${b.organization_id}&type=eq.expense` +
      '&system_only=is.false&is_restricted=is.false&archived_at=is.null&manual_hidden=is.false' +
      '&internal_transfer=is.false&order=name&limit=1',
  );
  const today = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Ho_Chi_Minh'}).format(new Date());
  const owner = await browser.newContext();
  const pc = await owner.newPage();
  await login(pc,'chunha');
  const open = pc.goto('/income-expense');
  const approver = await captureSupabaseAuth(pc);
  await open;
  let createdId: string | undefined;
  try {
    const r = await fetch(`${auth.base}/rest/v1/rpc/create_income_expense_v1`, {
      method: 'POST',
      headers: {
        apikey: auth.apikey,
        Authorization: auth.auth,
        'Content-Type': 'application/json',
        'Content-Profile': 'public',
      },
      body: JSON.stringify({
        p_type: 'EXPENSE',
        p_name: name,
        p_building_id: b.id,
        p_room_id: null,
        p_tenant_id: null,
        p_contract_id: null,
        p_payer_name: null,
        p_receive_bank_account: null,
        p_receive_bank_name: null,
        p_account_id: acc.id,
        p_attachments: [],
        p_business_result_accounting: null,
        p_notes: null,
        p_voucher_date: today,
        p_items: [
          {
            income_expense_type_id: t.id,
            description: 'e2e over-threshold',
            quantity: 1,
            unit_price: 999_000, // vượt mức chỉ cảnh báo; không có ảnh nên phiếu PHẢI nằm ở Chưa chi
            start_date: today,
            end_date: today,
          },
        ],
        p_idempotency_key: `e2e-v1-pending-${Date.now()}`,
      }),
    });
    expect(r.status, `create v1: ${await r.clone().text()}`).toBe(200);

    createdId = ((await r.json()) as {id:string}).id;
    expect(createdId).toBeTruthy();
    const [v] = await sbGet(
      auth,
      `income_expenses?select=id,approval_status,source_payload_hash,birth_operation_id&name=eq.${encodeURIComponent(name)}&limit=1`,
    );
    expect(v.id).toBe(createdId);
    expect(v.approval_status).toBe('UNAPPROVED');
    expect(v.birth_operation_id).not.toBeNull();
    // Hash writer phải ĐƯỢC GIỮ — không bị a86 đè bằng marker khai sinh.
    const crypto = await import('node:crypto');
    const birthHash = crypto.createHash('md5').update(`birth:${v.id}`).digest('hex');
    expect(v.source_payload_hash).not.toBe(birthHash);

    // Chi CHÍNH phiếu v1 đó qua trang Thu chi (tổ hợp từng gây 55000 "may only change
    // lifecycle columns" prod 24/07 — hotfix 20260724090000 widen allowlist).
    const row = await findVoucherRow(pc, name);
    await row.getByRole('button', { name: 'Chi', exact: true }).click();
    await chiTrongHop(pc);
    const [v2] = await sbGet(
      auth,
      `income_expenses?select=approval_status,posting_status&id=eq.${v.id}`,
    );
    expect(v2).toEqual({ approval_status: 'APPROVED', posting_status: 'POSTED' });

  } finally {
    try { if (createdId) await cleanupVoucher(approver,createdId); }
    finally { await Promise.all([ctx.close(),owner.close()]); }
  }
});

test('finance-v2-lifecycle', async ({ browser }) => {
  const name = `[E2E-V2] lifecycle ${Date.now()}`;

  // ---- 1. Seed phiếu Chưa chi bằng phiên ketoan ----
  const ctxKetoan = await browser.newContext();
  const pk = await ctxKetoan.newPage();
  await login(pk, 'ketoan');
  const nav = pk.goto('/income-expense');
  const auth = await captureSupabaseAuth(pk);
  await nav;
  const ctxChunha = await browser.newContext();
  let cleanupAuth=auth;
  const seeded=await seedPendingVoucher(auth, name);
  try {
    const rowK = await findVoucherRow(pk, name);
    await expect(rowK.getByText('Chưa chi', { exact: true })).toBeVisible({ timeout: 30_000 });
    const pc = await ctxChunha.newPage();
    const errs = trackConsoleErrors(pc);
    await login(pc, 'chunha');
    const navC = pc.goto('/income-expense');
    const authC = await captureSupabaseAuth(pc);
    await navC;
    cleanupAuth=authC;
    const row = await findVoucherRow(pc, name);
    // Không còn nút Duyệt: phiếu chi chỉ có Chi và Huỷ.
    await expect(row.getByRole('button', { name: /Duyệt/ })).toHaveCount(0);

    // ---- 3. CHUNHA: Chi một lần bấm (giữ sổ + ảnh) ----
    await row.getByRole('button', { name: 'Chi', exact: true }).click();
    await chiTrongHop(pc);
    await expect(row.getByText('Đã chi', { exact: true })).toBeVisible({ timeout: 30_000 });

    // ---- 3b. HOÀN TÁC qua UI → tiền trở lại sổ, phiếu về Chưa chi ----
    const [vRow] = await sbGet(
      authC,
      `income_expenses?select=id&name=eq.${encodeURIComponent(name)}&limit=1`,
    );
    await row.getByRole('button', { name: 'Hoàn tác', exact: true }).click();
    await pc.getByRole('alertdialog').getByRole('textbox').fill('E2E hoàn tác trước khi ghi lại');
    await pc
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Hoàn tác' })
      .click();
    await expect
      .poll(async () => {
        const [st] = await sbGet(
          authC,
          `income_expenses?select=posting_status&id=eq.${vRow.id}`,
        );
        return st.posting_status;
      }, { timeout: 30_000 })
      .not.toBe('POSTED');

    // ---- 3c. CHI LẠI bằng đúng hộp đó → Đã chi trở lại ----
    await pc.reload();
    const rowR = await findVoucherRow(pc, name);
    await expect(rowR.getByText('Chưa chi', { exact: true })).toBeVisible();
    await rowR.getByRole('button', { name: 'Chi', exact: true }).click();
    await chiTrongHop(pc);
    await expect
      .poll(async () => {
        const [st] = await sbGet(
          authC,
          `income_expenses?select=posting_status&id=eq.${vRow.id}`,
        );
        return st.posting_status;
      }, { timeout: 30_000 })
      .toBe('POSTED');

    // ---- 4. HUỶ PHIẾU ĐÃ CHI qua UI: tiền trở lại sổ và phiếu Đã huỷ trong một lần bấm. Assert
    // bằng DB thật (REST) — không tin "row biến khỏi list" (từng false-positive).
    await pc.reload();
    const postedRow=await findVoucherRow(pc,name);
    await expect(postedRow.getByText('Đã chi',{exact:true})).toBeVisible();
    await postedRow.getByRole('button', { name: 'Huỷ', exact: true }).click();
    await pc.getByRole('alertdialog').getByRole('textbox').fill('E2E huỷ phiếu chi đã ghi sổ');
    await pc
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Huỷ phiếu', exact: true })
      .click();
    const [v] = await sbGet(
      authC,
      `income_expenses?select=id&name=eq.${encodeURIComponent(name)}&limit=1`,
    );
    await expect
      .poll(
        async () => {
          const [st] = await sbGet(
            authC,
            `income_expenses?select=approval_status,posting_status&id=eq.${v.id}`,
          );
          return `${st.approval_status}/${st.posting_status}`;
        },
        { timeout: 30_000 },
      )
      .toBe('CANCELLED/REVERSED');

    expect(errs, `chunha console: ${errs.join(' | ')}`).toEqual([]);
  } finally {
    try { await cleanupVoucher(cleanupAuth,seeded); }
    finally { await Promise.all([ctxKetoan.close(),ctxChunha.close()]); }
  }
});

// ---- TEST 3: HUỶ phiếu ĐÃ HOÀN TÁC qua UI desktop ----------------
// Phiếu đã hoàn tác là phiếu Chưa chi: bấm Huỷ trên UI phải ra CANCELLED, KHÔNG lỗi.
test('finance-v2 huỷ phiếu đã hoàn tác qua UI (desktop)', async ({ browser }) => {
  test.setTimeout(120_000);
  const name = `[E2E-V2] reversed-cancel ${Date.now()}`;

  // Seed phiếu Chưa chi bằng phiên ketoan.
  const ctxKetoan = await browser.newContext();
  const pk = await ctxKetoan.newPage();
  await login(pk, 'ketoan');
  const navK = pk.goto('/income-expense');
  const authK = await captureSupabaseAuth(pk);
  await navK;
  await seedPendingVoucher(authK, name);
  await ctxKetoan.close();

  const ctxChunha = await browser.newContext();
  const pc = await ctxChunha.newPage();
  const errs = trackConsoleErrors(pc);
  let authC: SbAuth | null = null;
  let voucherId: string | null = null;
  try {
    await login(pc, 'chunha');
    const navC = pc.goto('/income-expense');
    authC = await captureSupabaseAuth(pc);
    await navC;
    voucherId = await getVoucherId(authC, name);

    const row = await findVoucherRow(pc, name);

    // Chi một lần bấm.
    await row.getByRole('button', { name: 'Chi', exact: true }).click();
    await chiTrongHop(pc);
    await expect(row.getByText('Đã chi', { exact: true })).toBeVisible({ timeout: 30_000 });

    // HOÀN TÁC (nút violet, dialog có Textarea lý do) → tiền ra khỏi sổ, phiếu về Chưa chi.
    await row.getByRole('button', { name: 'Hoàn tác', exact: true }).click();
    await pc.getByRole('alertdialog').getByRole('textbox').fill('E2E hoàn tác trước khi huỷ');
    await pc.getByRole('alertdialog').getByRole('button', { name: 'Hoàn tác' }).click();
    await expect
      .poll(
        async () => {
          const [st] = await sbGet(
            authC!,
            `income_expenses?select=posting_status&id=eq.${voucherId}`,
          );
          return st.posting_status;
        },
        { timeout: 30_000 },
      )
      .not.toBe('POSTED');

    // HUỶ phiếu đã hoàn tác: reload lấy state tươi.
    await pc.reload();
    const rowR = await findVoucherRow(pc, name);
    await rowR.getByRole('button', { name: 'Huỷ', exact: true }).click();
    const cancelDialog = pc.getByRole('alertdialog');
    await cancelDialog.getByRole('textbox').fill('E2E huỷ phiếu chi đã hoàn tác');
    await cancelDialog.getByRole('button', { name: 'Huỷ phiếu' }).click();

    // Assert bằng DB thật (REST), KHÔNG dựa "row biến khỏi list" (≤10s).
    await expect
      .poll(
        async () => {
          const [st] = await sbGet(
            authC!,
            `income_expenses?select=approval_status&id=eq.${voucherId}`,
          );
          return st.approval_status;
        },
        { timeout: 10_000 },
      )
      .toBe('CANCELLED');

    expect(errs, `chunha console: ${errs.join(' | ')}`).toEqual([]);
  } finally {
    if (authC && voucherId) await cleanupVoucher(authC, voucherId);
    await ctxChunha.close();
  }
});

// ---- TEST 4: MOBILE cùng bộ nút (Chi → Hoàn tác) -----------------------------
// Trang mobile render khi viewport ≤767px (usePhoneViewport). Kiểm hàng nút tiền (`.vd-money`) trong
// tấm chi tiết: phiếu Chưa chi có Chi, phiếu Đã chi có Hoàn tác.
test('finance-v2 mobile cùng bộ nút (Chi → Hoàn tác)', async ({ browser }) => {
  test.setTimeout(120_000);
  const name = `[E2E-V2] mobile parity ${Date.now()}`;

  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pc = await ctx.newPage();
  const errs = trackConsoleErrors(pc);
  let auth: SbAuth | null = null;
  let voucherId: string | null = null;
  try {
    // Seed phiếu Chưa chi bằng phiên ketoan. RLS bảng `accounts` ẨN sổ
    // "DEMO Quỹ tiền mặt" khỏi chunha qua REST trực tiếp (chunha chỉ thấy sổ này
    // trong combobox app, không SELECT bảng accounts được) → seedPendingVoucher
    // phải chạy bằng ketoan như các test kia, không seed bằng chunha.
    const ctxKetoan = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const pk = await ctxKetoan.newPage();
    await login(pk, 'ketoan');
    const navK = pk.goto('/income-expense');
    const authK = await captureSupabaseAuth(pk);
    await navK;
    await seedPendingVoucher(authK, name);
    await ctxKetoan.close();

    // Chủ nhà (fleet) là CUSTODIAN sổ DEMO Quỹ tiền mặt.
    await login(pc, 'chunha');
    const nav = pc.goto('/income-expense');
    auth = await captureSupabaseAuth(pc);
    await nav;

    voucherId = await getVoucherId(auth, name);

    // Tấm chi tiết → nút Chi → hộp Chi.
    await openMobileDetail(pc, name);
    await pc.locator('.vd-money').getByRole('button', { name: 'Chi', exact: true }).click();
    await chiTrongHop(pc);
    await expect
      .poll(
        async () => {
          const [st] = await sbGet(
            auth!,
            `income_expenses?select=posting_status&id=eq.${voucherId}`,
          );
          return st.posting_status;
        },
        { timeout: 30_000 },
      )
      .toBe('POSTED');

    // Mở lại tấm chi tiết → nút Hoàn tác, nhập lý do.
    await openMobileDetail(pc, name);
    await pc.locator('.vd-money').getByRole('button', { name: 'Hoàn tác', exact: true }).click();
    await pc.getByRole('alertdialog').getByRole('textbox').fill('E2E mobile hoàn tác');
    await pc.getByRole('alertdialog').getByRole('button', { name: 'Hoàn tác' }).click();
    await expect
      .poll(
        async () => {
          const [st] = await sbGet(
            auth!,
            `income_expenses?select=posting_status&id=eq.${voucherId}`,
          );
          return st.posting_status;
        },
        { timeout: 30_000 },
      )
      .not.toBe('POSTED');

    expect(errs, `mobile console: ${errs.join(' | ')}`).toEqual([]);
  } finally {
    if (auth && voucherId) await cleanupVoucher(auth, voucherId);
    await ctx.close();
  }
});
