import { test, expect, Page } from '@playwright/test';
import { login, trackConsoleErrors } from './auth';

/**
 * Finance V2 — HUỶ phiếu trên TRANG MOBILE (viewport 390×844, org DEMO).
 *
 * Một hộp Huỷ cho mọi phiếu (25/12/2026): máy chủ kể những gì đổi theo, đòi lý do từ 8 ký tự. Phiếu
 * đã chi thì cửa Huỷ trả tiền lại sổ và huỷ phiếu trong một lần bấm.
 *
 * 2 test (fleet CHUNHA — CUSTODIAN sổ "DEMO Quỹ tiền mặt"):
 *   1. Mobile huỷ phiếu ĐÃ CHI      → REVERSED + CANCELLED, tồn sổ về như cũ.
 *   2. Mobile huỷ phiếu đã HOÀN TÁC → CANCELLED, tồn sổ không đổi thêm.
 *
 * Assert DB thật qua REST (sbGet), KHÔNG dựa UI list. Fixture tự dọn; xác nhận
 * balance sổ DEMO Quỹ tiền mặt về nguyên trạng (REST accounts_with_balance).
 *
 * Chạy (dev server chứa working tree):
 *   cd .e2e-fleet && FLEET_BASE_URL=http://localhost:8080 \
 *     FLEET_PASS_CHUNHA=... npx playwright test \
 *     specs/finance-v2-mobile-cancel.spec.ts --workers=1
 */

// PNG 1×1 — chứng từ tối thiểu cho posting (evidence bắt buộc §2.2/§6.3).
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/** Bắt apikey + token user ĐÃ ĐĂNG NHẬP (role authenticated) từ request tới
 *  PostgREST. Trên dev localhost app có thể bắn 1 request anon sớm → phải lọc
 *  tới token có sub + role='authenticated', kẻo RLS ẩn hết dữ liệu. */
async function captureSupabaseAuth(page: Page) {
  const req = await page.waitForRequest(
    (r) => {
      if (!/\/rest\/v1\//.test(r.url())) return false;
      const jwt = (r.headers()['authorization'] ?? '').replace(/^Bearer /, '');
      const parts = jwt.split('.');
      if (parts.length < 2) return false;
      try {
        const claims = JSON.parse(Buffer.from(parts[1], 'base64').toString());
        return claims.role === 'authenticated' && !!claims.sub;
      } catch {
        return false;
      }
    },
    { timeout: 30_000 },
  );
  const h = req.headers();
  const base = new URL(req.url()).origin;
  const jwt = (h['authorization'] ?? '').replace(/^Bearer /, '');
  const sub = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64').toString()).sub as string;
  return { base, apikey: h['apikey'], auth: h['authorization'], userId: sub };
}

type SbAuth = Awaited<ReturnType<typeof captureSupabaseAuth>>;

const jsonHeaders = (a: SbAuth) => ({
  apikey: a.apikey,
  Authorization: a.auth,
  'Content-Type': 'application/json',
  'Content-Profile': 'public',
});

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

async function sbRpc(a: SbAuth, fn: string, body: Record<string, unknown>) {
  const r = await fetch(`${a.base}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: jsonHeaders(a),
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`RPC ${fn} → ${r.status} ${await r.text()}`);
  const txt = await r.text();
  return txt ? JSON.parse(txt) : null;
}

const CANARY = 'DEMO Quỹ tiền mặt';

/**
 * Id sổ DEMO Quỹ tiền mặt qua RPC SECURITY DEFINER `list_cashbooks_for_expense_v2`
 * (sổ actor đang CUSTODIAN). KHÔNG đọc bảng `accounts` trực tiếp: RLS SELECT chỉ
 * cho owner/shared — chunha là CUSTODIAN nhưng KHÔNG owner nên bảng ẩn sổ; đúng
 * đường app đi (posting selector cũng dùng RPC này, §12.6).
 */
async function getCanaryCashbookId(a: SbAuth): Promise<string> {
  const books = (await sbRpc(a, 'list_cashbooks_for_expense_v2', {})) as {
    id: string; name: string;
  }[];
  const book = books.find((x) => x.name === CANARY);
  if (!book) throw new Error(`chunha không CUSTODIAN sổ "${CANARY}" — fixture DEMO drift`);
  return book.id;
}

/** Seed phiếu chi qua compat RPC, không có ảnh nên phiếu nằm ở Chưa chi (sổ có thể còn trống). */
async function seedPendingVoucher(a: SbAuth, name: string, accountId: string) {
  const [b] = await sbGet(a, 'buildings?select=id,organization_id&name=eq.DEMO%20To%C3%A0%20A&limit=1');
  const acc = { id: accountId };
  const [t] = await sbGet(
    a,
    `income_expense_types?select=id&organization_id=eq.${b.organization_id}&type=eq.expense&is_deposit=is.false&system_only=is.false&is_restricted=is.false&archived_at=is.null&manual_hidden=is.false&internal_transfer=is.false&order=name&limit=1`,
  );
  await sbRpc(a, 'ie_compat_insert_v2', {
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
      voucher_date: new Date().toISOString().slice(0, 10),
    },
    p_items: [
      {
        income_expense_type_id: t.id,
        accounting_class: 'PNL',
        description: 'E2E mobile cancel',
        quantity: 1,
        unit_price: 45000,
        start_date: null,
        end_date: null,
      },
    ],
  });
}

/** Đọc id + state phiếu theo tên. */
async function getVoucher(a: SbAuth, name: string) {
  const [v] = await sbGet(
    a,
    `income_expenses?select=id,account_id,organization_id,approval_status,posting_status,approval_version,posting_version&name=eq.${encodeURIComponent(name)}&limit=1`,
  );
  if (!v) throw new Error(`Không tìm thấy phiếu seed: ${name}`);
  return v as {
    id: string;
    account_id: string | null;
    organization_id: string | null;
    approval_status: string;
    posting_status: string | null;
    approval_version: number | null;
    posting_version: number | null;
  };
}

/**
 * Upload chứng từ theo flow §6.3 qua REST: intent → upload storage → finalize.
 * Trả evidence_id (đã FINALIZED, dùng cho posting).
 */
async function uploadEvidenceRest(a: SbAuth, organizationId: string | null): Promise<string> {
  const intent = (await sbRpc(a, 'create_finance_evidence_upload_intent_v2', {
    p_organization_id: organizationId,
  })) as { evidence_id: string; bucket_id: string; object_name: string };
  const up = await fetch(
    `${a.base}/storage/v1/object/${intent.bucket_id}/${intent.object_name}`,
    {
      method: 'POST',
      headers: {
        apikey: a.apikey,
        Authorization: a.auth,
        'Content-Type': 'image/png',
        'x-upsert': 'false',
      },
      body: PNG_1PX,
    },
  );
  if (!up.ok) throw new Error(`upload evidence → ${up.status} ${await up.text()}`);
  await sbRpc(a, 'finalize_finance_evidence_v2', { p_evidence_id: intent.evidence_id });
  return intent.evidence_id;
}

/** Chi phiếu vừa seed qua REST, đúng cửa Chi duy nhất của app (nhanh hơn bấm hộp Chi cho phần SEED). */
async function chiRest(a: SbAuth, name: string, cashbookId: string) {
  const v = await getVoucher(a, name);
  const evidenceId = await uploadEvidenceRest(a, v.organization_id);
  await sbRpc(a, 'thu_chi_chi_v1', {
    input: {
      voucherId: v.id,
      cashbookId,
      postedOn: new Date().toISOString().slice(0, 10),
      evidenceIds: [evidenceId],
      expectedApprovalVersion: v.approval_version,
      expectedPostingVersion: v.posting_version,
      idempotencyKey: `e2e-chi-${v.id}-${Date.now()}`,
    },
  });
}

/** Hoàn tác phiếu ĐÃ CHI qua REST → phiếu ra khỏi sổ, về Chưa chi. */
async function hoanTacRest(a: SbAuth, voucherId: string) {
  await sbRpc(a, 'thu_chi_hoan_tac_v1', {
    input: { voucherId, reason: 'e2e hoàn tác trước khi huỷ', idempotencyKey: `e2e-hoan-tac-${voucherId}-${Date.now()}` },
  });
}

/**
 * Tồn quỹ (current_amount) sổ DEMO Quỹ tiền mặt qua RPC SECURITY DEFINER
 * `list_cashbooks_with_balance_v2` — read model V2 mà CUSTODIAN đọc được (view
 * accounts_with_balance bám RLS accounts → ẩn với chunha không-owner).
 */
async function canaryBalance(a: SbAuth, cashbookId: string): Promise<number> {
  const rows = (await sbRpc(a, 'list_cashbooks_with_balance_v2', {})) as {
    id: string; current_amount: string | number;
  }[];
  const row = rows.find((x) => x.id === cashbookId);
  return Number(row?.current_amount ?? NaN);
}

/** Dọn fixture best-effort: POSTED thì hoàn tác trước, rồi compat-cancel. */
async function cleanupVoucher(a: SbAuth, voucherId: string) {
  try {
    const [st] = await sbGet(
      a,
      `income_expenses?select=approval_status,posting_status,account_id&id=eq.${voucherId}`,
    );
    if (!st || st.approval_status === 'CANCELLED') return;
    if (st.posting_status === 'POSTED') {
      await sbRpc(a, 'reverse_posted_income_expense_v2', {
        p_voucher: voucherId,
        p_cashbook: st.account_id,
        p_posted_on: new Date().toISOString().slice(0, 10),
        p_reason: 'e2e cleanup reverse',
        p_idempotency_key: `e2e-clean-rev-${voucherId}-${Date.now()}`,
      });
    }
    await sbRpc(a, 'ie_compat_cancel_v2', { p_ids: [voucherId], p_reason: 'e2e cleanup' });
  } catch {
    // best-effort — không chặn kết thúc test.
  }
}

/** Mở sheet chi tiết một phiếu trên TRANG MOBILE (viewport ≤767px). */
async function openMobileDetail(page: Page, name: string) {
  await page.goto('/income-expense');
  // Lớp "Tất cả" để thấy phiếu bất kể trạng thái/lớp (mặc định lọc Tiền thật).
  await page.getByRole('button', { name: 'Tất cả', exact: true }).click();
  await page.getByPlaceholder(/Theo mã phòng/).fill(name);
  const card = page.locator('.vch', { hasText: name });
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.click();
  // Màn chờ (VoucherReadState) cũng mang tiêu đề "THÔNG TIN THU/CHI" — đợi mục
  // chỉ có ở nội dung đã tải xong.
  await expect(page.getByText('Thông tin chung')).toBeVisible({ timeout: 15_000 });
}

// ---- TEST 1: MOBILE huỷ phiếu ĐÃ CHI ----------------------------------------
// seed → chi (REST) → tấm chi tiết → Huỷ → hộp kể những gì đổi theo + ô lý do → "Huỷ phiếu" →
// REST: posting_status=REVERSED & approval=CANCELLED.
test('finance-v2 mobile huỷ phiếu ĐÃ CHI', async ({ browser }) => {
  test.setTimeout(120_000);
  const name = `[E2E-V2] mb cancel posted ${Date.now()}`;

  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pc = await ctx.newPage();
  const errs = trackConsoleErrors(pc);
  let auth: SbAuth | null = null;
  let voucherId: string | null = null;
  let balanceBefore = NaN;
  try {
    await login(pc, 'chunha');
    const nav = pc.goto('/income-expense');
    auth = await captureSupabaseAuth(pc);
    await nav;

    const cashbookId = await getCanaryCashbookId(auth);
    balanceBefore = await canaryBalance(auth, cashbookId);

    // Seed Chưa chi → chi vào sổ CUSTODIAN (REST) → POSTED.
    await seedPendingVoucher(auth, name, cashbookId);
    const seeded = await getVoucher(auth, name);
    voucherId = seeded.id;
    await chiRest(auth, name, cashbookId);
    await expect
      .poll(
        async () => (await getVoucher(auth!, name)).posting_status,
        { timeout: 15_000 },
      )
      .toBe('POSTED');

    await expect.poll(() => canaryBalance(auth!,cashbookId)).toBe(balanceBefore - 45_000);
    // Mở tấm chi tiết → nút Huỷ.
    await openMobileDetail(pc, name);
    await pc.locator('.vd-money').getByRole('button', { name: 'Huỷ', exact: true }).click();

    // Hộp Huỷ kể những gì đổi theo + ô lý do.
    const dialog = pc.getByRole('alertdialog');
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    await expect(dialog).toContainText('Huỷ phiếu này thì:', { timeout: 15_000 });
    await expect(dialog.getByRole('listitem').first()).toBeVisible();
    const reason = dialog.getByRole('textbox');
    await expect(reason).toBeVisible();
    await reason.fill('E2E mobile huỷ phiếu đã chi');

    await dialog.getByRole('button', { name: 'Huỷ phiếu', exact: true }).click();

    // Assert DB thật: reverse (REVERSED) + cancel (CANCELLED). Poll ≤15s.
    await expect
      .poll(
        async () => {
          const st = await getVoucher(auth!, name);
          return `${st.approval_status}/${st.posting_status}`;
        },
        { timeout: 15_000 },
      )
      .toBe('CANCELLED/REVERSED');

    // Balance sổ về nguyên trạng (chi rồi hoàn tác → net 0).
    await expect
      .poll(async () => await canaryBalance(auth!, cashbookId), { timeout: 10_000 })
      .toBe(balanceBefore);

    expect(errs, `mobile console: ${errs.join(' | ')}`).toEqual([]);
  } finally {
    if (auth && voucherId) await cleanupVoucher(auth, voucherId);
    await ctx.close();
  }
});

// ---- TEST 2: MOBILE huỷ phiếu đã HOÀN TÁC -------------------------
// seed → chi → hoàn tác (REST) → tấm chi tiết phiếu Chưa chi → Huỷ → "Huỷ phiếu" → REST: approval=CANCELLED.
test('finance-v2 mobile huỷ phiếu đã hoàn tác', async ({ browser }) => {
  test.setTimeout(120_000);
  const name = `[E2E-V2] mb cancel reversed ${Date.now()}`;

  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pc = await ctx.newPage();
  const errs = trackConsoleErrors(pc);
  let auth: SbAuth | null = null;
  let voucherId: string | null = null;
  let balanceBefore = NaN;
  try {
    await login(pc, 'chunha');
    const nav = pc.goto('/income-expense');
    auth = await captureSupabaseAuth(pc);
    await nav;

    const cashbookId = await getCanaryCashbookId(auth);
    balanceBefore = await canaryBalance(auth, cashbookId);

    // Seed → chi → hoàn tác (REST) → về Chưa chi.
    await seedPendingVoucher(auth, name, cashbookId);
    const seeded = await getVoucher(auth, name);
    voucherId = seeded.id;
    await chiRest(auth, name, cashbookId);
    await expect
      .poll(async () => (await getVoucher(auth!, name)).posting_status, { timeout: 15_000 })
      .toBe('POSTED');
    await hoanTacRest(auth, voucherId);
    await expect
      .poll(async () => (await getVoucher(auth!, name)).posting_status, { timeout: 15_000 })
      .not.toBe('POSTED');

    // Mở tấm chi tiết phiếu (đã hoàn tác) → nút Huỷ.
    await openMobileDetail(pc, name);
    await pc.locator('.vd-money').getByRole('button', { name: 'Huỷ', exact: true }).click();

    const dialog = pc.getByRole('alertdialog');
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    // Lý do huỷ BẮT BUỘC từ 8 ký tự ở MỌI trạng thái.
    const reasonReversed = dialog.getByRole('textbox');
    await expect(reasonReversed).toBeVisible();
    await reasonReversed.fill('E2E mobile huỷ phiếu đã hoàn tác');
    await dialog.getByRole('button', { name: 'Huỷ phiếu', exact: true }).click();

    // Assert DB thật: approval_status=CANCELLED (poll ≤15s).
    await expect
      .poll(async () => (await getVoucher(auth!, name)).approval_status, { timeout: 15_000 })
      .toBe('CANCELLED');

    // Balance sổ về nguyên trạng (chi rồi hoàn tác → net 0; huỷ không đụng tiền nữa).
    await expect
      .poll(async () => await canaryBalance(auth!, cashbookId), { timeout: 10_000 })
      .toBe(balanceBefore);

    expect(errs, `mobile console: ${errs.join(' | ')}`).toEqual([]);
  } finally {
    if (auth && voucherId) await cleanupVoucher(auth, voucherId);
    await ctx.close();
  }
});
