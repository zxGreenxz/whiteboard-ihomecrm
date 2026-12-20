import { test, expect, Page } from '@playwright/test';
import { login, trackConsoleErrors } from './auth';

/**
 * Finance V2 — smoke E2E trọn vòng đời phiếu trên org DEMO (§21 acceptance):
 *
 *   seed phiếu chi CHỜ DUYỆT (qua ie_compat_insert_v2 — server ép UNAPPROVED,
 *     đúng đường compat mà user không-đủ-capability đi trong đời thật; user
 *     DEMO nào tạo qua form cũng auto-APPROVED nên UI không tạo pending được)
 *   chunha CHỈ DUYỆT       → Đã Duyệt - Chưa Thu (V2: duyệt KHÔNG đổi tồn quỹ)
 *   chunha THU TIỀN VÀO SỔ → Đã Thu (CUSTODIAN + evidence bắt buộc)
 *   chunha HUỶ             → Đã huỷ (bridge reversal trả tiền) — fixture tự dọn.
 *
 * Chạy: FLEET_PASS_CHUNHA=... FLEET_PASS_KETOAN=... \
 *         npx playwright test specs/finance-v2.spec.ts
 * Dữ liệu DEMO cần có: Tòa DEMO A (scope duyệt demo.chunha), sổ "DEMO Quỹ tiền mặt"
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

/** Seed phiếu chi UNAPPROVED qua compat RPC — server ép Chờ duyệt + khai sinh. */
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

/** Duyệt-only V2 qua REST (nhanh, khỏi phải bấm UI) → APPROVED-UNPOSTED. */
async function approveVoucherRest(a: SbAuth, voucherId: string) {
  const r = await fetch(`${a.base}/rest/v1/rpc/approve_income_expense_v2`, {
    method: 'POST',
    headers: {
      apikey: a.apikey,
      Authorization: a.auth,
      'Content-Type': 'application/json',
      'Content-Profile': 'public',
    },
    body: JSON.stringify({
      p_voucher: voucherId,
      p_expected_approval_version: 1,
      p_idempotency_key: `e2e-approve-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    }),
  });
  if (!r.ok) throw new Error(`approve v2 → ${r.status} ${await r.text()}`);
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
      expect(await reverse.json()).toMatchObject({voucherId,postingStatus:'REVERSED'});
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

// Tổ hợp từng LỌT lưới (P0002 prod 24/07): writer canonical create v1 sinh phiếu
// CHỜ DUYỆT (chi vượt ngưỡng tự-duyệt) — mọi user DEMO tạo qua form đều tự-duyệt
// nên UI không bao giờ mở nhánh này; phải gọi RPC trực tiếp với số tiền lớn.
// Regression guard cho hotfix 20260724070000 (a86 không được đè hash writer).
test('finance-v2-create-v1-pending-over-threshold', async ({ browser }) => {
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
          unit_price: 99_999_000, // vượt ngưỡng tự-duyệt → PHẢI sinh Chờ duyệt
          start_date: today,
          end_date: today,
        },
      ],
      p_idempotency_key: `e2e-v1-pending-${Date.now()}`,
    }),
  });
  expect(r.status, `create v1: ${await r.clone().text()}`).toBe(200);

  const [v] = await sbGet(
    auth,
    `income_expenses?select=id,approval_status,source_payload_hash,birth_operation_id&name=eq.${encodeURIComponent(name)}&limit=1`,
  );
  expect(v.approval_status).toBe('UNAPPROVED');
  expect(v.birth_operation_id).not.toBeNull();
  // Hash writer phải ĐƯỢC GIỮ — không bị a86 đè bằng marker khai sinh.
  const crypto = await import('node:crypto');
  const birthHash = crypto.createHash('md5').update(`birth:${v.id}`).digest('hex');
  expect(v.source_payload_hash).not.toBe(birthHash);

  // Chỉ duyệt V2 trên CHÍNH phiếu v1 (tổ hợp gây 55000 "may only change
  // lifecycle columns" prod 24/07 — hotfix 20260724090000 widen allowlist).
  const ap = await fetch(`${auth.base}/rest/v1/rpc/approve_income_expense_v2`, {
    method: 'POST',
    headers: {
      apikey: auth.apikey,
      Authorization: auth.auth,
      'Content-Type': 'application/json',
      'Content-Profile': 'public',
    },
    body: JSON.stringify({
      p_voucher: v.id,
      p_expected_approval_version: 1,
      p_idempotency_key: `e2e-v1-approve-${Date.now()}`,
    }),
  });
  expect(ap.status, `approve v2 trên phiếu v1: ${await ap.clone().text()}`).toBe(200);
  const [v2] = await sbGet(
    auth,
    `income_expenses?select=approval_status,posting_status&id=eq.${v.id}`,
  );
  expect(v2.approval_status).toBe('APPROVED');
  // Duyệt-only KHÔNG được ghi sổ (§2.2).
  expect(['UNPOSTED', null]).toContain(v2.posting_status);

  // Cleanup: cancel v1 (đường maker) từ chối phiếu ĐÃ DUYỆT (409 — đúng) →
  // dùng compat cancel (sau 7t allowlist đã nhận deleted_at/cancellation_kind).
  const c = await fetch(`${auth.base}/rest/v1/rpc/cancel_income_expense_v1`, {
    method: 'POST',
    headers: {
      apikey: auth.apikey,
      Authorization: auth.auth,
      'Content-Type': 'application/json',
      'Content-Profile': 'public',
    },
    body: JSON.stringify({ p_voucher_id: v.id, p_reason: 'e2e cleanup' }),
  });
  if (c.status !== 200 && c.status !== 204) {
    const cc = await fetch(`${auth.base}/rest/v1/rpc/ie_compat_cancel_v2`, {
      method: 'POST',
      headers: {
        apikey: auth.apikey,
        Authorization: auth.auth,
        'Content-Type': 'application/json',
        'Content-Profile': 'public',
      },
      body: JSON.stringify({ p_ids: [v.id], p_reason: 'e2e cleanup' }),
    });
    expect(cc.status, `compat cancel: ${await cc.clone().text()}`).toBeLessThan(300);
  }
  await ctx.close();
});

test('finance-v2-lifecycle', async ({ browser }) => {
  const name = `[E2E-V2] lifecycle ${Date.now()}`;

  // ---- 1. Seed phiếu Chờ duyệt bằng phiên ketoan (compat, server ép UNAPPROVED) ----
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
    await expect(rowK.getByText('Chờ duyệt')).toBeVisible({ timeout: 30_000 });
    // Duyệt phiếu chi mà chưa ghi sổ.
    const pc = await ctxChunha.newPage();
    const errs = trackConsoleErrors(pc);
    await login(pc, 'chunha');
    const navC = pc.goto('/income-expense');
    const authC = await captureSupabaseAuth(pc);
    await navC;
    cleanupAuth=authC;
    const row = await findVoucherRow(pc, name);
    await row.getByRole('button', { name: 'Duyệt phiếu',exact:true }).click();
    const [approveResp] = await Promise.all([
      pc.waitForResponse(
        (r) => RPC('approve_income_expense_v2').test(r.url()) && r.status() === 200,
        { timeout: 30_000 },
      ),
      pc.getByRole('button', { name: 'Chỉ duyệt' }).click(),
    ]);
    expect(approveResp.status()).toBe(200);
    await expect(row.getByText(/Đã Duyệt - Chưa (Thu|Chi)/)).toBeVisible({ timeout: 30_000 });

    // ---- 3. CHUNHA: Thu tiền vào sổ (custodian-post, không cần quyền duyệt) ----
    await row.getByRole('button', { name: /Thu tiền vào sổ|Chi tiền từ sổ/ }).click();
    await pc.getByRole('combobox', { name: 'Sổ quỹ *' }).click();
    await pc.getByRole('option', { name: 'DEMO Quỹ tiền mặt' }).click();
    await uploadEvidence(pc);
    const [postResp] = await Promise.all([
      pc.waitForResponse(
        (r) => RPC('post_approved_income_expense_v2').test(r.url()) && r.status() === 200,
        { timeout: 30_000 },
      ),
      pc.getByRole('dialog').getByRole('button', { name: /^(Thu|Chi)$/ }).click(),
    ]);
    expect(postResp.status()).toBe(200);
    await expect(row.getByText(/^Đã (Thu|Chi)$/)).toBeVisible({ timeout: 30_000 });

    // ---- 3b. MÔ HÌNH 2 NÚT: HOÀN TÁC qua UI → "Đã hoàn tác" (phiếu nằm chờ) ----
    const [vRow] = await sbGet(
      authC,
      `income_expenses?select=id&name=eq.${encodeURIComponent(name)}&limit=1`,
    );
    await row.getByRole('button', { name: /Mở lại \(tiền (rời|về) sổ/ }).click();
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
      .toBe('REVERSED');

    // ---- 3c. CHI LẠI (thế hệ bút toán mới, 7x) → Đã Thu trở lại ----
    await pc.reload();
    const rowR = await findVoucherRow(pc, name);
    await rowR.getByRole('button', { name: /Thu LẠI vào sổ|Chi LẠI từ sổ/ }).click();
    await pc.getByRole('combobox', { name: 'Sổ quỹ *' }).click();
    await pc.getByRole('option', { name: 'DEMO Quỹ tiền mặt' }).click();
    await uploadEvidence(pc);
    const [repostResp] = await Promise.all([
      pc.waitForResponse(
        (r) => RPC('post_approved_income_expense_v2').test(r.url()) && r.status() === 200,
        { timeout: 30_000 },
      ),
      pc.getByRole('dialog').getByRole('button', { name: /^(Thu|Chi)$/ }).click(),
    ]);
    expect(repostResp.status()).toBe(200);
    await expect
      .poll(async () => {
        const [st] = await sbGet(
          authC,
          `income_expenses?select=posting_status&id=eq.${vRow.id}`,
        );
        return st.posting_status;
      }, { timeout: 30_000 })
      .toBe('POSTED');

    // ---- 4. HUỶ PHIẾU ĐÃ CHI qua UI (hành vi owner yêu cầu 24/07): client tự
    // HOÀN TÁC (reversal — tiền trả về sổ, giữ dấu vết §2.2) rồi huỷ. Assert
    // bằng DB thật (REST) — không tin "row biến khỏi list" (từng false-positive).
    await rowR.getByRole('button', { name: 'Huỷ phiếu' }).click();
    await pc.getByRole('alertdialog').getByRole('textbox').fill('E2E huỷ phiếu chi đã ghi sổ');
    await pc
      .getByRole('alertdialog')
      .getByRole('button', { name: /Huỷ phiếu|Xác nhận/ })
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

// ---- TEST 3: HUỶ phiếu ĐÃ HOÀN TÁC (REVERSED) qua UI desktop ----------------
// Regression cho nới `approvedShape` phủ posting_status==='REVERSED'
// (src/hooks/income-expenses/statusMutations.ts): phiếu Đã-hoàn-tác bấm Huỷ trên
// UI phải ra CANCELLED (cancel v1 409 → fallback ie_compat_cancel_v2), KHÔNG lỗi.
// Dialog huỷ là dialog THƯỜNG (không posted-aware) vì phiếu không còn POSTED.
test('finance-v2 huỷ phiếu REVERSED qua UI (desktop)', async ({ browser }) => {
  test.setTimeout(120_000);
  const name = `[E2E-V2] reversed-cancel ${Date.now()}`;

  // Seed phiếu Chờ duyệt bằng phiên ketoan (compat, server ép UNAPPROVED).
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

    // Duyệt-only (V2) → Đã Duyệt - Chưa Thu (không đổi tồn quỹ).
    await row.getByRole('button', { name: 'Duyệt phiếu',exact:true }).click();
    await Promise.all([
      pc.waitForResponse(
        (r) => RPC('approve_income_expense_v2').test(r.url()) && r.status() === 200,
        { timeout: 30_000 },
      ),
      pc.getByRole('button', { name: 'Chỉ duyệt' }).click(),
    ]);
    await expect(row.getByText(/Đã Duyệt - Chưa (Thu|Chi)/)).toBeVisible({ timeout: 30_000 });

    // Thu tiền vào sổ (Posting dialog POST_APPROVED, evidence bắt buộc).
    await row.getByRole('button', { name: /Thu tiền vào sổ|Chi tiền từ sổ/ }).click();
    await pc.getByRole('combobox', { name: 'Sổ quỹ *' }).click();
    await pc.getByRole('option', { name: 'DEMO Quỹ tiền mặt' }).click();
    await uploadEvidence(pc);
    await Promise.all([
      pc.waitForResponse(
        (r) => RPC('post_approved_income_expense_v2').test(r.url()) && r.status() === 200,
        { timeout: 30_000 },
      ),
      pc.getByRole('dialog').getByRole('button', { name: /^(Thu|Chi)$/ }).click(),
    ]);
    await expect(row.getByText(/^Đã (Thu|Chi)$/)).toBeVisible({ timeout: 30_000 });

    // HOÀN TÁC (nút violet, dialog có Textarea lý do) → posting_status=REVERSED.
    await row.getByRole('button', { name: /Mở lại \(tiền (rời|về) sổ/ }).click();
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
      .toBe('REVERSED');

    // HUỶ phiếu REVERSED: reload lấy state tươi → dialog THƯỜNG (không posted-aware).
    await pc.reload();
    const rowR = await findVoucherRow(pc, name);
    await rowR.getByRole('button', { name: 'Huỷ phiếu' }).click();
    const cancelDialog = pc.getByRole('alertdialog');
    // Bằng chứng dialog thường: KHÔNG có nút "Hoàn tác & Huỷ phiếu" của posted-aware.
    await expect(
      cancelDialog.getByRole('button', { name: 'Hoàn tác & Huỷ phiếu' }),
    ).toHaveCount(0);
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

// ---- TEST 4: MOBILE parity 2 nút (Thu vào sổ → Hoàn tác) ---------------------
// Trang mobile render khi viewport ≤767px (usePhoneViewport). Kiểm nút Thu/Chi
// (aria-label "Thu tiền vào sổ") trên phiếu APPROVED-UNPOSTED trong sheet chi
// tiết → Posting dialog POST_APPROVED; và nút "Hoàn tác" trên phiếu POSTED.
test('finance-v2 mobile parity 2 nút (Thu → Hoàn tác)', async ({ browser }) => {
  test.setTimeout(120_000);
  const name = `[E2E-V2] mobile parity ${Date.now()}`;

  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pc = await ctx.newPage();
  const errs = trackConsoleErrors(pc);
  let auth: SbAuth | null = null;
  let voucherId: string | null = null;
  try {
    // Seed phiếu Chờ duyệt bằng phiên ketoan. RLS bảng `accounts` ẨN sổ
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

    // Chủ nhà (fleet) có quyền duyệt + là CUSTODIAN sổ DEMO Quỹ tiền mặt.
    await login(pc, 'chunha');
    const nav = pc.goto('/income-expense');
    auth = await captureSupabaseAuth(pc);
    await nav;

    // Duyệt qua REST → phiếu APPROVED-UNPOSTED (khỏi bấm UI duyệt).
    voucherId = await getVoucherId(auth, name);
    await approveVoucherRest(auth, voucherId);
    await expect
      .poll(
        async () => {
          const [st] = await sbGet(
            auth!,
            `income_expenses?select=approval_status,posting_status&id=eq.${voucherId}`,
          );
          return `${st.approval_status}/${st.posting_status ?? 'null'}`;
        },
        { timeout: 15_000 },
      )
      .toMatch(/^APPROVED\/(UNPOSTED|null)$/);

    // Sheet chi tiết → nút Thu tiền vào sổ (phiếu đã duyệt, chưa ghi sổ).
    await openMobileDetail(pc, name);
    await pc.getByRole('button', { name: /Thu tiền vào sổ|Chi tiền từ sổ/ }).click();

    // Posting dialog POST_APPROVED: sổ quỹ + ngày (mặc định hôm nay) + chứng từ.
    await pc.getByRole('combobox', { name: 'Sổ quỹ *' }).click();
    await pc.getByRole('option', { name: 'DEMO Quỹ tiền mặt' }).click();
    await uploadEvidence(pc);
    await Promise.all([
      pc.waitForResponse(
        (r) => RPC('post_approved_income_expense_v2').test(r.url()) && r.status() === 200,
        { timeout: 30_000 },
      ),
      pc.getByRole('dialog').getByRole('button', { name: /^(Thu|Chi)$/ }).click(),
    ]);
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

    // Mở lại sheet → nút Hoàn tác (mô hình 2 nút trên mobile), nhập lý do.
    await openMobileDetail(pc, name);
    await pc.getByRole('button', { name: 'Hoàn tác' }).click();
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
      .toBe('REVERSED');

    expect(errs, `mobile console: ${errs.join(' | ')}`).toEqual([]);
  } finally {
    if (auth && voucherId) await cleanupVoucher(auth, voucherId);
    await ctx.close();
  }
});
