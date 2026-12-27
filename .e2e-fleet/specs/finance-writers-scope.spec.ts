import { test, expect, Page } from '@playwright/test';
import { login, trackConsoleErrors } from './auth';
import { ciFixtureId } from '../support/financial-browser-room';
import { testPublicApi } from '../support/test-project-sql';

// A disposable TEST tenant has one CUSTODIAN and one KNOWER for the exact cashbook.
// A receipt born without a selected cashbook is APPROVED + UNPOSTED until the custodian posts it.
// PNG 1×1 — chứng từ tối thiểu cho posting evidence (finalized).
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

// ── Auth capture + REST helpers (mô phỏng finance-v2.spec) ──────────────────
async function captureSupabaseAuth(page: Page) {
  const req = await page.waitForRequest((r) => /\/rest\/v1\//.test(r.url()), { timeout: 30_000 });
  const h = req.headers();
  const base = new URL(req.url()).origin;
  expect(base).toBe(testPublicApi().url);
  const jwt = (h['authorization'] ?? '').replace(/^Bearer /, '');
  const sub = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64').toString()).sub as string;
  expect([process.env.FLEET_USER_ID_CHUNHA, process.env.FLEET_USER_ID_QUANLY]).toContain(sub);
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

/** Gọi RPC PostgREST, KHÔNG throw — trả {status, ok, json, text} để assert lỗi sạch. */
async function sbRpc(a: SbAuth, name: string, body: unknown) {
  const r = await fetch(`${a.base}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: {
      apikey: a.apikey,
      Authorization: a.auth,
      'Content-Type': 'application/json',
      'Content-Profile': 'public',
    },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: r.status, ok: r.ok, json, text };
}

async function sbRpcOk(a: SbAuth, name: string, body: unknown) {
  const r = await sbRpc(a, name, body);
  if (!r.ok) throw new Error(`RPC ${name} → ${r.status} ${r.text}`);
  return r.json;
}

const rnd = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`;

// ── Fixtures dùng chung ──────────────────────────────────────────────────────
type Refs = { buildingId: string; orgId: string; cashbookId: string; cashbookName: string; incomeTypeId: string };

async function resolveRefs(a: SbAuth): Promise<Refs> {
  const orgId = ciFixtureId('FLEET_CI_FINANCE_ORG_ID');
  const buildingId = ciFixtureId('FLEET_CI_ACCOUNTING_BUILDING');
  const cashbookId = ciFixtureId('FLEET_CI_FINANCE_CASHBOOK');
  const [building] = await sbGet(a, `buildings?select=id,organization_id&id=eq.${buildingId}&organization_id=eq.${orgId}`);
  expect(building).toEqual({id: buildingId, organization_id: orgId});
  const [category] = await sbGet(a, `income_expense_types?select=id&organization_id=eq.${orgId}&type=eq.income&is_default=is.true&system_only=is.false&is_deposit=is.false`);
  expect(category?.id, 'Expected the manual income category in this fixture').toBeTruthy();
  const books = await sbRpcOk(a, 'list_cashbooks_for_expense_v2', {}) as {id: string; name: string}[];
  const book = books.find(entry => entry.id === cashbookId);
  expect(book?.name, 'Expected the fixture cashbook in the custodian’s list').toBeTruthy();
  return {orgId, buildingId, cashbookId, cashbookName: book!.name, incomeTypeId: category.id};
}

async function seedIncomeVoucher(a: SbAuth, name: string, refs: Refs, cashbook: string | null): Promise<string> {
  const r = await sbRpc(a, 'ie_compat_insert_v2', {
    p_row: {
      user_id: a.userId,
      creator_name: 'E2E Fleet',
      type: 'INCOME',
      name,
      building_id: refs.buildingId,
      organization_id: refs.orgId,
      account_id: cashbook,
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
        income_expense_type_id: refs.incomeTypeId,
        accounting_class: 'PNL',
        description: 'E2E writers-scope',
        quantity: 1,
        unit_price: 45000,
        start_date: null,
        end_date: null,
      },
    ],
  });
  if (!r.ok) throw new Error(`seed compat → ${r.status} ${r.text}`);
  expect(r.json?.id).toMatch(/^[0-9a-f-]{36}$/);
  return r.json.id;
}

/**
 * Tạo phiếu INCOME canonical (maker = actor) — dùng cho lát KNOWER own-visibility. Đi writer chính
 * create_income_expense_v1 (trang Thu chi dùng): create_income_expense_v2 bị REVOKE khỏi authenticated
 * ở migration danh mục chi chuẩn 20261003151606 (không trang nào gọi, nhận nhãn KQKD tuỳ ý).
 */
async function createIncomeVoucher(a: SbAuth, name: string, refs: Refs): Promise<string> {
  const today = new Date().toISOString().slice(0, 10);
  const res = await sbRpc(a, 'create_income_expense_v1', {
    p_type: 'INCOME',
    p_name: name,
    p_building_id: refs.buildingId,
    p_room_id: null,
    p_tenant_id: null,
    p_contract_id: null,
    p_payer_name: null,
    p_receive_bank_account: null,
    p_receive_bank_name: null,
    p_account_id: refs.cashbookId,
    p_attachments: [],
    p_business_result_accounting: null,
    p_notes: null,
    p_voucher_date: today,
    p_items: [
      {
        income_expense_type_id: refs.incomeTypeId,
        description: 'E2E own income',
        quantity: 1,
        unit_price: 45000,
        start_date: today,
        end_date: today,
      },
    ],
    p_idempotency_key: `e2e-create-${rnd()}`,
  });
  if (!res.ok) throw new Error(`create_income_expense_v1 → ${res.status} ${res.text}`);
  return res.json.id as string;
}

async function readVoucher(a: SbAuth, id: string) {
  const [v] = await sbGet(
    a,
    `income_expenses?select=approval_status,posting_status,approval_version,posting_version,account_id&id=eq.${id}`,
  );
  return v as {
    approval_status: string;
    posting_status: string | null;
    approval_version: number;
    posting_version: number;
    account_id: string | null;
  };
}

async function assertUnposted(a: SbAuth, voucherId: string) {
  const voucher = await readVoucher(a, voucherId);
  expect(voucher).toMatchObject({approval_status: 'APPROVED', posting_status: 'UNPOSTED', account_id: null});
  const postings = await sbGet(a, `income_expense_postings?select=id&voucher_id=eq.${voucherId}`);
  expect(postings).toEqual([]);
  return voucher;
}

/** intent → upload storage → finalize; trả evidence_id FINALIZED. */
async function createFinalizedEvidence(a: SbAuth, orgId: string): Promise<string> {
  const intent = await sbRpcOk(a, 'create_finance_evidence_upload_intent_v2', { p_organization_id: orgId });
  const { evidence_id, bucket_id, object_name } = intent as {
    evidence_id: string;
    bucket_id: string;
    object_name: string;
  };
  const up = await fetch(`${a.base}/storage/v1/object/${bucket_id}/${object_name}`, {
    method: 'POST',
    headers: { apikey: a.apikey, Authorization: a.auth, 'Content-Type': 'image/png' },
    body: PNG_1PX,
  });
  if (!up.ok) throw new Error(`storage upload → ${up.status} ${await up.text()}`);
  await sbRpcOk(a, 'finalize_finance_evidence_v2', { p_evidence_id: evidence_id });
  return evidence_id;
}

function postInput(opts: {
  voucher: string;
  cashbook: string;
  evidence: string[];
  apprVer: number;
  postVer: number;
  key: string;
}) {
  return {
    input: {
      subjectKind: 'VOUCHER',
      subjectId: opts.voucher,
      cashbookId: opts.cashbook,
      postedOn: new Date().toISOString().slice(0, 10),
      evidenceIds: opts.evidence,
      expectedApprovalVersion: opts.apprVer,
      expectedPostingVersion: opts.postVer,
      idempotencyKey: opts.key,
    },
  };
}

// TEST 1 — KNOWER không leak
// ═══════════════════════════════════════════════════════════════════════════
test('finance-writers-scope: KNOWER không leak', async ({ browser }) => {
  test.setTimeout(120_000);
  const tag = rnd();
  const ownName = `[E2E-WS] knower own ${tag}`;
  const otherName = `[E2E-WS] other income ${tag}`;

  const ctxC = await browser.newContext();
  const pc = await ctxC.newPage();
  const ctxQ = await browser.newContext();
  const pq = await ctxQ.newPage();
  const errsQ = trackConsoleErrors(pq);

  let authC: SbAuth | null = null;
  let authQ: SbAuth | null = null;
  let refs: Refs | null = null;
  let ownId: string | null = null;
  let otherId: string | null = null;

  try {
    // Chủ giữ sổ của tổ chức thử.
    await login(pc, 'chunha');
    const navC = pc.goto('/income-expense');
    authC = await captureSupabaseAuth(pc);
    await navC;
    refs = await resolveRefs(authC);

    // Nhân viên chỉ được biết sổ này.
    await login(pq, 'quanly');
    const navQ = pq.goto('/income-expense');
    authQ = await captureSupabaseAuth(pq);
    await navQ;

    expect(authC.userId).toBe(process.env.FLEET_USER_ID_CHUNHA);
    expect(authQ.userId).toBe(process.env.FLEET_USER_ID_QUANLY);
    const managerBooks = await sbRpcOk(authQ, 'list_cashbooks_for_expense_v2', {}) as {id: string}[];
    expect(managerBooks.map(book => book.id)).not.toContain(refs.cashbookId);

    const [balQ0] = await sbGet(
      authQ,
      `accounts_with_balance_v2?select=id,initial_amount,current_amount&id=eq.${refs.cashbookId}`,
    );
    expect(balQ0, 'KNOWER phải đọc được hàng sổ TEST').toBeTruthy();

    // Seed phiếu INCOME của NGƯỜI KHÁC (chunha) trên sổ — KNOWER KHÔNG được thấy.
    otherId = await seedIncomeVoucher(authC, otherName, refs, refs.cashbookId);

    // quanly (KNOWER) tạo phiếu INCOME của CHÍNH MÌNH (maker = quanly).
    ownId = await createIncomeVoucher(authQ, ownName, refs);

    // (a) list_income_expenses_v2 (quanly, lọc sổ): thấy phiếu MÌNH, KHÔNG thấy phiếu người khác.
    const list = (await sbRpcOk(authQ, 'list_income_expenses_v2', {
      p_filters: { accountId: refs.cashbookId, limit: 200 },
    })) as { id: string; maker_user_id: string; type: string }[];
    const ids = new Set(list.map((r) => r.id));
    expect(ids.has(ownId), 'KNOWER phải thấy phiếu INCOME của chính mình').toBeTruthy();
    expect(ids.has(otherId!), 'KNOWER KHÔNG được thấy phiếu người khác trên sổ').toBeFalsy();
    for (const row of list) {
      expect(row.type, 'KNOWER chỉ thấy INCOME').toBe('INCOME');
      expect(row.maker_user_id, 'KNOWER chỉ thấy phiếu do chính mình tạo').toBe(authQ.userId);
    }
    const custodianList = (await sbRpcOk(authC, 'list_income_expenses_v2', {
      p_filters: { accountId: refs.cashbookId, limit: 200 },
    })) as { id: string }[];
    for (const id of [ownId, otherId]) {
      expect(custodianList.filter(row => row.id === id), 'Chủ sổ thấy mỗi phiếu đúng một lần').toHaveLength(1);
    }

    // (b) accounts_with_balance_v2: quanly (KNOWER, không custodian) → current = initial (không lộ);
    //     chunha (custodian) qua list_cashbooks_with_balance_v2 → thấy số THẬT khác initial.
    const [balQ] = await sbGet(
      authQ,
      `accounts_with_balance_v2?select=id,initial_amount,current_amount&id=eq.${refs.cashbookId}`,
    );
    expect(Number(balQ.current_amount), 'KNOWER: current_amount = initial (không lộ posting lines)').toBe(
      Number(balQ.initial_amount),
    );
    const custBal = (await sbRpcOk(authC, 'list_cashbooks_with_balance_v2', {})) as {
      id: string;
      current_amount: string;
    }[];
    const custRow = custBal.find((c) => c.id === refs!.cashbookId);
    expect(custRow, 'CUSTODIAN phải thấy sổ trong list_cashbooks_with_balance_v2').toBeTruthy();
    expect(
      Number(custRow!.current_amount),
      'CUSTODIAN thấy tồn quỹ THẬT khác con số KNOWER thấy → chứng minh mask là thật',
    ).not.toBe(Number(balQ.current_amount));

    // (c) Trang Sổ quỹ (browser, quanly): sổ KNOWER hiện "—" cho tồn quỹ.
    await pq.goto('/finance/cashbooks');
    const search = pq.getByPlaceholder(/Tìm theo mã hoặc tên sổ quỹ/);
    await search.waitFor({ timeout: 30_000 });
    await search.fill(refs.cashbookName);
    await search.press('Enter');
    const row = pq.getByRole('row').filter({ has: pq.getByText(refs.cashbookName, {exact: true}) });
    await expect(row).toBeVisible({ timeout: 30_000 });
    await expect(
      row.locator('span[title*="Người biết sổ"], span[title*="không xem tồn quỹ"]'),
      'ô Tồn quỹ phải mask "—" (title KNOWER)',
    ).toBeVisible({ timeout: 15_000 });

    expect(errsQ, `quanly console: ${errsQ.join(' | ')}`).toEqual([]);
  } finally {
    await ctxQ.close();
    await ctxC.close();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// TEST 2 — Idempotency double-submit posting (đúng 1 posting, cộng 1 lần)
// ═══════════════════════════════════════════════════════════════════════════
test('finance-writers-scope: idempotency double-submit posting', async ({ browser }) => {
  test.setTimeout(120_000);
  const ctx = await browser.newContext();
  const pc = await ctx.newPage();
  let auth: SbAuth | null = null;
  let refs: Refs | null = null;

  try {
    await login(pc, 'chunha'); // custodian sổ TEST
    const nav = pc.goto('/income-expense');
    auth = await captureSupabaseAuth(pc);
    await nav;
    refs = await resolveRefs(auth);

    // ── Kịch bản A: CÙNG idempotency_key (replay) ──────────────────────────
    const nameA = `[E2E-WS] idem-same ${rnd()}`;
    const vA = await seedIncomeVoucher(auth, nameA, refs, null);
    const stA = await assertUnposted(auth, vA);
    const evA = await createFinalizedEvidence(auth, refs.orgId);
    const inputA = postInput({
      voucher: vA,
      cashbook: refs.cashbookId,
      evidence: [evA],
      apprVer: stA.approval_version,
      postVer: stA.posting_version,
      key: `e2e-post-same-${rnd()}`,
    });
    const [a1, a2] = await Promise.all([
      sbRpc(auth, 'post_approved_income_expense_v2', inputA),
      sbRpc(auth, 'post_approved_income_expense_v2', inputA),
    ]);
    // Cùng key → cả hai đều 200 (một thật, một replay stored response).
    expect(
      a1.ok && a2.ok,
      `same-key: cả hai phải OK (replay). a1=${a1.status} a2=${a2.status} ${a1.text}${a2.text}`,
    ).toBeTruthy();
    const postingsA = (await sbGet(
      auth,
      `income_expense_postings?select=id,event_kind,posting_generation&voucher_id=eq.${vA}&account_id=eq.${refs.cashbookId}`,
    )) as { id: string; event_kind: string; posting_generation: number }[];
    const postA = postingsA.filter((p) => p.event_kind === 'POSTING');
    expect(postA.length, 'same-key: đúng 1 POSTING active').toBe(1);
    // Balance chỉ cộng 1 lần: tổng signed_amount của các line thuộc phiếu = +45000.
    const linesA = (await sbGet(
      auth,
      `income_expense_posting_lines?select=signed_amount&posting_id=eq.${postA[0].id}`,
    )) as { signed_amount: string }[];
    const sumA = linesA.reduce((s, l) => s + Number(l.signed_amount), 0);
    expect(sumA, 'same-key: net cash effect = +45000 (cộng 1 lần)').toBe(45000);

    // ── Kịch bản B: KHÁC idempotency_key (lần thừa lỗi sạch) ────────────────
    const nameB = `[E2E-WS] idem-diff ${rnd()}`;
    const vB = await seedIncomeVoucher(auth, nameB, refs, null);
    const stB = await assertUnposted(auth, vB);
    const evB = await createFinalizedEvidence(auth, refs.orgId);
    const mk = (key: string) =>
      postInput({
        voucher: vB,
        cashbook: refs!.cashbookId,
        evidence: [evB],
        apprVer: stB.approval_version,
        postVer: stB.posting_version,
        key,
      });
    const [b1, b2] = await Promise.all([
      sbRpc(auth, 'post_approved_income_expense_v2', mk(`e2e-post-diff-1-${rnd()}`)),
      sbRpc(auth, 'post_approved_income_expense_v2', mk(`e2e-post-diff-2-${rnd()}`)),
    ]);
    // Đúng một cái thành công; cái thừa lỗi sạch (55000 — phiếu đã POSTED).
    const okCount = [b1, b2].filter((r) => r.ok).length;
    expect(okCount, `diff-key: đúng 1 lần OK (a=${b1.status} b=${b2.status} ${b1.text}${b2.text})`).toBe(1);
    const loser = b1.ok ? b2 : b1;
    expect(
      loser.json?.code === '55000',
      `diff-key: lỗi phải sạch (trạng thái/CAS), nhận: ${loser.status} ${loser.text}`,
    ).toBeTruthy();
    const postingsB = (await sbGet(
      auth,
      `income_expense_postings?select=id,event_kind&voucher_id=eq.${vB}&account_id=eq.${refs.cashbookId}`,
    )) as { id: string; event_kind: string }[];
    expect(postingsB.filter((p) => p.event_kind === 'POSTING').length, 'diff-key: đúng 1 POSTING active').toBe(1);
  } finally {
    await ctx.close();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// TEST 3 — Rollback khi thiếu điều kiện (không sinh posting rác)
// ═══════════════════════════════════════════════════════════════════════════
test('finance-writers-scope: rollback thiếu điều kiện', async ({ browser }) => {
  test.setTimeout(120_000);
  const ctxC = await browser.newContext();
  const pc = await ctxC.newPage();
  const ctxQ = await browser.newContext();
  const pq = await ctxQ.newPage();

  let authC: SbAuth | null = null;
  let authQ: SbAuth | null = null;
  let refs: Refs | null = null;
  let vId: string | null = null;

  try {
    await login(pc, 'chunha'); // custodian sổ TEST — seed + approve + read + cleanup
    const navC = pc.goto('/income-expense');
    authC = await captureSupabaseAuth(pc);
    await navC;
    refs = await resolveRefs(authC);

    await login(pq, 'quanly'); // KHÔNG custodian sổ TEST → post phải 42501
    const navQ = pq.goto('/income-expense');
    authQ = await captureSupabaseAuth(pq);
    await navQ;

    // Seed + duyệt → APPROVED-UNPOSTED (điểm neo cho cả hai nhánh rollback).
    const name = `[E2E-WS] rollback ${rnd()}`;
    vId = await seedIncomeVoucher(authC, name, refs, null);
    const st0 = await assertUnposted(authC, vId);

    // ── (a) post bởi user KHÔNG-CUSTODIAN (quanly) → 42501 sạch ─────────────
    const denied = await sbRpc(
      authQ,
      'post_approved_income_expense_v2',
      postInput({
        voucher: vId,
        cashbook: refs.cashbookId,
        evidence: [], // fail ở custodian-check TRƯỚC khi cần evidence
        apprVer: st0.approval_version,
        postVer: st0.posting_version,
        key: `e2e-rb-noncust-${rnd()}`,
      }),
    );
    expect(denied.ok, 'non-custodian post phải bị từ chối').toBeFalsy();
    expect(
      denied.json?.code === '42501',
      `non-custodian: phải 42501 sạch, nhận ${denied.status} ${denied.text}`,
    ).toBeTruthy();

    // ── (b) post với expected version SAI (chunha custodian) → PT409 CAS ────
    const evReal = await createFinalizedEvidence(authC, refs.orgId);
    const casErr = await sbRpc(
      authC,
      'post_approved_income_expense_v2',
      postInput({
        voucher: vId,
        cashbook: refs.cashbookId,
        evidence: [evReal],
        apprVer: st0.approval_version,
        postVer: st0.posting_version + 999, // sai → version mismatch
        key: `e2e-rb-cas-${rnd()}`,
      }),
    );
    expect(casErr.ok, 'post version sai phải bị từ chối').toBeFalsy();
    expect(casErr.status).toBe(409);
    expect(casErr.json).toMatchObject({
      code: 'PT409',
      message: expect.stringMatching(/: Phiếu vừa có người đổi\. Tải lại rồi bấm Chi lần nữa\.$/),
    });

    // ── Bất biến: phiếu vẫn APPROVED-UNPOSTED, KHÔNG có posting rác ─────────
    const st1 = await readVoucher(authC, vId);
    expect(st1.approval_status).toBe('APPROVED');
    expect(st1.posting_status).toBe('UNPOSTED');
    expect(st1.account_id).toBeNull();
    expect(st1.posting_version, 'posting_version không đổi (không có bút toán)').toBe(st0.posting_version);
    const postings = (await sbGet(authC, `income_expense_postings?select=id&voucher_id=eq.${vId}`)) as {
      id: string;
    }[];
    expect(postings.length, 'KHÔNG được sinh posting rác').toBe(0);
  } finally {
    await ctxQ.close();
    await ctxC.close();
  }
});
