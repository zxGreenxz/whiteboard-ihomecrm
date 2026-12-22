import { randomUUID } from 'node:crypto';
import { testPublicApi } from '../support/test-project-sql';
import { test, expect, type Page } from '@playwright/test';
import { login, trackConsoleErrors } from './auth';
import {
  cleanupDemoCommissionManagerFixture,
  createDemoCommissionManagerFixture,
  type SalaryCommissionFixtureIds,
  cleanupDemoSalaryConfig,
  cleanupDemoSalaryFixture,
  demoSalaryMonthlyIds,
  demoSalaryStaffId,
  ensureDemoSalaryConfig,
  setDemoSalaryFixtureAlias,
} from './accounting-admin';

// Hoa hồng quản lý đi sổ ảo, trả qua lương (migration 20260927155251). Nghiệm thu SAU
// khi migration lên production: org DEMO nằm chung database production, nên trước lúc
// đó màn lương báo "Máy chủ chưa có chức năng hoa hồng quản lý" và spec ĐỎ — cố ý.
//
// Đường thật của người dùng:
//   1. Phiếu Thưởng nóng Sale (chờ duyệt) ở SỔ THẬT, người nhận = tên quản lý fixture
//      ⇒ màn lương hiện "Chưa chi": có trong thu nhập, KHÔNG có trong tiền chuyển.
//   2. Bấm khoản → "Chuyển sang trả qua lương" ⇒ chip "Trả qua lương", tiền chuyển
//      tăng ĐÚNG số phiếu; phiếu nằm ở sổ ảo, NON_CASH / NOT_APPLICABLE, vẫn chờ duyệt.
//   3. Hộp Duyệt (22/12/2026) hỏi trả qua lương hay chi từ sổ quỹ. Chọn chi từ sổ: phiếu đã
//      duyệt CHƯA chi thì bảng lương không trừ như đã chi, và vẫn chuyển sang lương được.
//      Chọn trả qua lương: chuyển phiếu rồi duyệt trong một lần bấm.
//
// Phòng và khách riêng từng lượt trong DEMO của TEST. Cuối lượt hủy phiếu chờ,
// quyết toán hợp đồng và giữ lịch sử chi trả có dấu nhận diện.
test.use({ viewport: { width: 1440, height: 900 } });
test.describe.configure({ mode: 'serial' });

const DEMO_ORG = 'dddd0000-0000-4000-8000-000000000001';
const AMOUNT = 321_000;
const BOOK = 'Hoa hồng QL chờ trả lương';
// Biệt danh riêng của dòng cấu hình fixture — người nhận của phiếu = biệt danh này để
// màn lương khớp phiếu với quản lý fixture qua đường "khớp tên" (chưa gán ô QL).
const ALIAS = 'hhql-' + randomUUID();
const roleTitle = 'Quản lý kiểm thử ' + ALIAS;
let fixtureState: 'existing' | 'created' | null = null;
let keepMonthly: string[] = [];
let staffId = '';

test.beforeAll(async () => {
  if (process.env.TEST_ENV_ONLY !== '1') throw new Error('Salary commission regression requires the TEST fixture runner');
  testPublicApi();
  staffId = await demoSalaryStaffId();
  if (!process.env.FLEET_USER_ID_CHUNHA || process.env.FLEET_USER_ID_QUANLY !== staffId) {
    throw new Error('Cần đúng chủ và quản lý thử vừa cấp cho lượt kiểm lương.');
  }
  keepMonthly = await demoSalaryMonthlyIds();
  fixtureState = await ensureDemoSalaryConfig();
  if (fixtureState !== 'created' || (await setDemoSalaryFixtureAlias(ALIAS, roleTitle)) !== 'da-dat') {
    throw new Error('Chưa xác minh cấu hình lương mới của quản lý kiểm thử.');
  }
});

test.afterAll(async () => {
  if (fixtureState !== 'created') return;
  console.log('[salary-commission-manager] dọn kỳ nháp:', await cleanupDemoSalaryFixture('E2E fleet hhql ', keepMonthly));
  expect(await cleanupDemoSalaryConfig()).toBe(1);
});

async function captureSupabaseAuth(page: Page) {
  const { url } = testPublicApi();
  const req = await page.waitForRequest(async request => {
    const target = new URL(request.url());
    if (target.origin !== url || !target.pathname.startsWith('/rest/v1/') || request.method() === 'OPTIONS') return false;
    const token = (await request.allHeaders()).authorization?.split(' ')[1]?.split('.')[1];
    return !!token && JSON.parse(Buffer.from(token, 'base64url').toString()).role === 'authenticated';
  }, { timeout: 30_000 });
  const h = await req.allHeaders();
  const claims = JSON.parse(Buffer.from(h.authorization.split('.')[1], 'base64url').toString()) as { sub: string };
  return { base: url, apikey: h.apikey, auth: h.authorization, actorId: claims.sub };
}
type SbAuth = Awaited<ReturnType<typeof captureSupabaseAuth>>;
async function sbGet<T>(a: SbAuth, path: string): Promise<T> {
  // Schema mặc định của PostgREST dự án này là `api` — bảng/RPC public phải khai profile.
  const r = await fetch(`${a.base}/rest/v1/${path}`, { headers: { apikey: a.apikey, Authorization: a.auth, 'Accept-Profile': 'public' } });
  if (!r.ok) throw new Error(`GET ${path} → ${r.status} ${await r.text()}`);
  return r.json() as Promise<T>;
}
async function sbRpc(a: SbAuth, name: string, body: unknown) {
  const r = await fetch(`${a.base}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: a.apikey, Authorization: a.auth, 'Content-Type': 'application/json', 'Content-Profile': 'public' },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  let json: unknown = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { ok: r.ok, status: r.status, json: json as Record<string, unknown> | null, text };
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (base: string, days: number) => {
  const d = new Date(`${base}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return iso(d);
};
const money = (s: string) => Number(s.replace(/[^\d-]/g, '')) || 0;
const cashOf = async (page: Page) =>
  money(await page.getByText('Tiền thực chuyển', { exact: true }).locator('xpath=following-sibling::span[1]').innerText());

async function openIncome(page: Page) {
  await page.goto('/finance/salary');
  const tab = page.getByRole('button', { name: /Thu nhập & thanh toán/ });
  await expect(tab).toBeVisible({ timeout: 45_000 });
  await tab.click();
  const manager = page.getByRole('button').filter({ has: page.getByText(roleTitle, { exact: true }) });
  await expect(manager).toHaveCount(1);
  await manager.click();
  await expect(page.getByText('Tiền thực chuyển', { exact: true })).toBeVisible();
}

/** Phòng + hợp đồng + phiếu Thưởng nóng Sale chờ duyệt ở sổ thật, người nhận = biệt danh quản lý fixture. */
async function salePending(page: Page, onFixture: (ids: SalaryCommissionFixtureIds) => void) {
  const [auth] = await Promise.all([captureSupabaseAuth(page), page.goto('/income-expense')]);
  const fixture: SalaryCommissionFixtureIds = { actorId: auth.actorId, roomId: randomUUID(), customerId: randomUUID() };
  onFixture(fixture);
  const marker = 'e2e-hhql-' + fixture.roomId;
  const { account_id, today, month_end } = await createDemoCommissionManagerFixture(fixture);
  const hd = await sbRpc(auth, 'create_contract_v2', {
    p_payload: {
      contract: {
        room_id: fixture.roomId, signed_date: today, start_date: today, end_date: addDays(today, 365),
        rent_price: 5_000_000, total_deposit: 0, payment_cycle: 'MONTHLY',
        start_billing_date: today, end_billing_date: month_end,
        contract_template_id: null, invoice_template_id: null, notes: marker, discounts: [],
        deposit_debt_mode: null, deposit_debt_reason: null, deposit_topup_due_date: null,
      },
      customers: [{ customer_id: fixture.customerId, is_representative: true, notes: null }],
      services: [], deposit_receipts: [], existing_deposit_voucher_ids: [],
    },
    p_idempotency_key: marker,
  });
  expect(hd.ok, `create_contract_v2 → ${hd.status} ${hd.text}`).toBeTruthy();
  const contractId = (hd.json?.contract as { id?: string } | undefined)?.id ?? null;
  expect(contractId).toBeTruthy();

  const requestId = randomUUID();
  const prepared = await sbRpc(auth, 'prepare_commission_requests_v1', {
    p_organization_id: DEMO_ORG, p_intents: [{
      request_id: requestId, contract_id: contractId, kind: 'sale', amount: AMOUNT, voucher_date: today,
      account_id, manager_id: null, payer_name: ALIAS, recipient_name: ALIAS, recipient_bank: null,
      recipient_account: null, item_description: marker, commission_reason: marker, attachments: [],
    }],
  });
  expect(prepared.ok, prepared.text).toBe(true);
  expect(prepared.json).toEqual([expect.objectContaining({ request_id: requestId, contract_id: contractId, kind: 'sale' })]);
  const sale = await sbRpc(auth, 'execute_commission_request_v1', {
    p_organization_id: DEMO_ORG, p_contract_id: contractId, p_kind: 'sale', p_request_id: requestId,
  });
  expect(sale.ok, sale.text).toBe(true);
  expect(sale.json).toMatchObject({ status: 'COMPLETED', id: expect.any(String) });
  const voucherId = String(sale.json?.id);
  const [v0] = await sbGet<{ name: string; approval_status: string }[]>(auth, `income_expenses?select=name,approval_status&id=eq.${voucherId}`);
  expect(v0.approval_status, 'Thưởng nóng Sale không tự duyệt').toBe('UNAPPROVED');
  return { auth, today, marker, voucherId, name: v0.name };
}
const readVoucher = async (auth: SbAuth, id: string) => (await sbGet<{ account_id: string; posting_mode: string; posting_status: string; approval_status: string }[]>(
  auth, `income_expenses?select=account_id,posting_mode,posting_status,approval_status&id=eq.${id}`))[0];
const incomeLine = (page: Page, name: string) => page.getByRole('button', { name: new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }).first();

/** Mở hộp Duyệt của đúng phiếu ở Thu chi. */
async function openApprove(page: Page, name: string) {
  await page.goto('/income-expense');
  await page.getByRole('tab', { name: 'Tất cả' }).click();
  await page.getByRole('textbox', { name: /Tìm mã phòng/ }).fill(name);
  const row = page.getByRole('row').filter({ hasText: name });
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.getByRole('button', { name: 'Duyệt phiếu', exact: true }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Xác nhận duyệt phiếu' });
  await expect(dialog.getByRole('radio', { name: /Trả qua lương/ })).toBeVisible({ timeout: 30_000 });
  await expect(dialog.getByRole('radio', { name: /Chi từ sổ quỹ/ })).not.toBeChecked();
  await expect(dialog.getByRole('radio', { name: /Trả qua lương/ })).not.toBeChecked();
  return dialog;
}
const isRpc = (page: Page, name: string) => page.waitForResponse(response => response.request().method() === 'POST'
  && new URL(response.url()).pathname === '/rest/v1/rpc/' + name, { timeout: 30_000 });

test('chủ công ty: phiếu HH của quản lý ở sổ thật → chuyển sang trả qua lương', async ({ page }) => {
  test.setTimeout(240_000);
  const errs = trackConsoleErrors(page);
  let fixture: SalaryCommissionFixtureIds | undefined;

  try {
    await login(page, 'chunha');
    const { auth, today, marker, voucherId, name } = await salePending(page, ids => { fixture = ids; });

    // ── 1. Màn lương: có trong thu nhập, KHÔNG có trong tiền chuyển ──────────
    await openIncome(page);
    const line = incomeLine(page, name);
    await expect(line, 'phiếu khớp tên người nhận phải hiện ở nhóm Hoa hồng').toBeVisible({ timeout: 30_000 });
    await expect(line).toContainText('chưa chi — chưa chọn trả qua lương hay chi từ sổ');
    await expect(page.getByTestId('salary-unpaid-commission')).toBeVisible();
    await expect(page.getByText('Hoa hồng chi từ sổ thật (không chuyển lại)')).toHaveCount(0);
    const cash0 = await cashOf(page);

    // ── 2. Chuyển sang trả qua lương ────────────────────────────────────────
    await line.click();
    const drawer = page.getByRole('dialog', { name });
    await expect(drawer.getByText('Chưa chi', { exact: true })).toBeVisible();
    await drawer.getByRole('button', { name: /^Chuyển sang trả qua lương/ }).click();
    const assignDialog = page.getByRole('dialog', { name: 'Chuyển hoa hồng sang trả qua lương', exact: true });
    const assignButton = assignDialog.getByRole('button', { name: 'Chuyển sang lương', exact: true });
    await expect(assignButton).toBeDisabled();
    const reason = 'Trả khoản hoa hồng của phòng kiểm thử qua lương ' + marker;
    await assignDialog.getByRole('textbox', { name: /Lý do thay đổi hoa hồng/ }).fill(reason);
    const [assignment] = await Promise.all([
      page.waitForResponse(response => response.request().method() === 'POST'
        && response.url() === auth.base + '/rest/v1/rpc/intervene_commission_v1'),
      assignButton.click(),
    ]);
    expect(assignment.request().postDataJSON()).toMatchObject({
      p_voucher_id: voucherId, p_stage: 'ASSIGN_MANAGER', p_reason: reason, p_payload: { manager_id: staffId },
    });
    expect(assignment.status(), await assignment.text()).toBe(200);
    expect(await assignment.json()).toMatchObject({ voucher_id: voucherId, manager_id: staffId, moved: true });
    await expect(page.getByText(/Đã gán quản lý/)).toBeVisible({ timeout: 30_000 });
    // Trước khi gán, dòng mô tả cũng có chữ "trả qua lương" — nên phải đo đúng câu của
    // trạng thái mới VÀ câu cũ đã biến mất.
    await expect(line).toContainText('Chờ duyệt · tự duyệt khi chốt, trả qua lương', { timeout: 30_000 });
    await expect(line).not.toContainText('chưa chi');
    await expect(page.getByTestId('salary-unpaid-commission')).toHaveCount(0);
    await expect.poll(() => cashOf(page), { timeout: 30_000 }).toBe(cash0 + AMOUNT);

    // ── 3. Phía máy chủ: phiếu ở sổ ảo, không ghi sổ tiền, vẫn chờ duyệt ────
    const v1 = await readVoucher(auth, voucherId);
    expect(v1).toMatchObject({ posting_mode: 'NON_CASH', posting_status: 'NOT_APPLICABLE', approval_status: 'UNAPPROVED' });
    const [book] = await sbGet<{ name: string; is_virtual: boolean }[]>(auth, `accounts?select=name,is_virtual&id=eq.${v1.account_id}`);
    expect(book).toEqual({ name: BOOK, is_virtual: true });
    const meta = await sbRpc(auth, 'salary_commission_meta_v1', { p_voucher_ids: [voucherId], p_period_month: today.slice(0, 8) + '01' });
    expect(meta.ok, meta.text).toBeTruthy();
    expect((meta.json as unknown as { manager_id: string; on_manager_book: boolean }[])[0])
      .toMatchObject({ manager_id: staffId, on_manager_book: true });

    expect(errs, 'console errors: ' + errs.join(' | ')).toEqual([]);
  } finally {
    if (fixture) await cleanupDemoCommissionManagerFixture(fixture, staffId);
  }
});

test('duyệt chọn chi từ sổ quỹ mà chưa chi: lương không trừ như đã chi, vẫn chuyển sang trả qua lương được', async ({ page }) => {
  test.setTimeout(240_000);
  const errs = trackConsoleErrors(page);
  let fixture: SalaryCommissionFixtureIds | undefined;
  try {
    await login(page, 'chunha');
    const { auth, marker, voucherId, name } = await salePending(page, ids => { fixture = ids; });
    const before = await readVoucher(auth, voucherId);

    // Chưa chọn cách trả ⇒ báo ngay tại câu hỏi, phiếu chưa duyệt.
    const dialog = await openApprove(page, name);
    await dialog.getByRole('button', { name: 'Chỉ duyệt', exact: true }).click();
    await expect(dialog.getByRole('alert').filter({ hasText: 'Chọn trả qua lương hay chi từ sổ quỹ' })).toBeVisible();
    expect(await readVoucher(auth, voucherId)).toMatchObject({ approval_status: 'UNAPPROVED' });

    await dialog.getByRole('radio', { name: /Chi từ sổ quỹ/ }).check();
    const [approved] = await Promise.all([isRpc(page, 'approve_income_expense_v2'),
      dialog.getByRole('button', { name: 'Chỉ duyệt', exact: true }).click()]);
    expect(approved.status(), await approved.text()).toBe(200);
    expect(await readVoucher(auth, voucherId)).toEqual({
      account_id: before.account_id, approval_status: 'APPROVED', posting_mode: 'CASHBOOK', posting_status: 'UNPOSTED' });

    // Bảng lương: là thu nhập, chưa ai nhận tiền ⇒ không có dòng "đã chi", tiền chuyển chưa gồm.
    await openIncome(page);
    const line = incomeLine(page, name);
    await expect(line).toContainText('Đã duyệt nhưng', { timeout: 30_000 });
    await expect(page.getByTestId('salary-unpaid-commission')).toBeVisible();
    await expect(page.getByText('Hoa hồng chi từ sổ thật (không chuyển lại)')).toHaveCount(0);
    const cash0 = await cashOf(page);

    await line.click();
    await page.getByRole('dialog', { name }).getByRole('button', { name: /^Chuyển sang trả qua lương/ }).click();
    const assignDialog = page.getByRole('dialog', { name: 'Chuyển hoa hồng sang trả qua lương', exact: true });
    await assignDialog.getByRole('textbox', { name: /Lý do thay đổi hoa hồng/ }).fill('Đã duyệt nhưng trả qua lương ' + marker);
    const [moved] = await Promise.all([isRpc(page, 'intervene_commission_v1'),
      assignDialog.getByRole('button', { name: 'Chuyển sang lương', exact: true }).click()]);
    expect(moved.status(), await moved.text()).toBe(200);
    await expect(page.getByTestId('salary-unpaid-commission')).toHaveCount(0, { timeout: 30_000 });
    await expect.poll(() => cashOf(page), { timeout: 30_000 }).toBe(cash0 + AMOUNT);
    const after = await readVoucher(auth, voucherId);
    expect(after).toMatchObject({ approval_status: 'APPROVED', posting_mode: 'NON_CASH', posting_status: 'NOT_APPLICABLE' });
    expect(await sbGet(auth, `accounts?select=name,is_virtual&id=eq.${after.account_id}`)).toEqual([{ name: BOOK, is_virtual: true }]);
    expect(errs, 'console errors: ' + errs.join(' | ')).toEqual([]);
  } finally {
    if (fixture) await cleanupDemoCommissionManagerFixture(fixture, staffId);
  }
});

test('duyệt chọn trả qua lương: chuyển phiếu rồi duyệt trong một lần bấm', async ({ page }) => {
  test.setTimeout(240_000);
  const errs = trackConsoleErrors(page);
  let fixture: SalaryCommissionFixtureIds | undefined;
  try {
    await login(page, 'chunha');
    const { auth, voucherId, name } = await salePending(page, ids => { fixture = ids; });
    const dialog = await openApprove(page, name);
    await dialog.getByRole('radio', { name: /Trả qua lương/ }).check();
    await expect(dialog.getByRole('button', { name: /Duyệt và Chi/ })).toHaveCount(0);
    const [moved, approved] = await Promise.all([isRpc(page, 'intervene_commission_v1'), isRpc(page, 'approve_income_expense_v2'),
      dialog.getByRole('button', { name: 'Duyệt, trả qua lương', exact: true }).click()]);
    expect(moved.status(), await moved.text()).toBe(200);
    expect(moved.request().postDataJSON()).toMatchObject({ p_voucher_id: voucherId, p_stage: 'ASSIGN_MANAGER', p_payload: { manager_id: staffId } });
    expect(approved.status(), await approved.text()).toBe(200);
    await expect(dialog).toHaveCount(0);
    expect(await readVoucher(auth, voucherId)).toMatchObject({ approval_status: 'APPROVED', posting_mode: 'NON_CASH', posting_status: 'NOT_APPLICABLE' });

    await openIncome(page);
    await expect(incomeLine(page, name)).toContainText('trả qua lương', { timeout: 30_000 });
    await expect(page.getByTestId('salary-unpaid-commission')).toHaveCount(0);
    await expect(page.getByText('Hoa hồng chi từ sổ thật (không chuyển lại)')).toHaveCount(0);
    expect(errs, 'console errors: ' + errs.join(' | ')).toEqual([]);
  } finally {
    if (fixture) await cleanupDemoCommissionManagerFixture(fixture, staffId);
  }
});
