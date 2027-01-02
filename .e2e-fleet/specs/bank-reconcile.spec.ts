import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { login } from './auth';
import { queryTestFixture as sql, testPublicApi } from '../support/test-project-sql';

const uuid = (value?: string) => {
  if (!value || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) throw Error('Thiếu mã fixture TEST');
  return value;
};
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const claims = (id: string) => `SELECT set_config('request.jwt.claims','{"sub":"${id}","role":"authenticated"}',true);`;
const now = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
const rpc = (page: Page, name: string) => page.waitForResponse(r =>
  r.request().method() === 'POST' && new URL(r.url()).pathname === '/rest/v1/rpc/' + name);
const tab = (page: Page) => page.getByRole('tab', { name: 'Đối soát', exact: true });

async function single(page: Page, invoice: string, amount: number) {
  // Hóa đơn có thể tải được trong khi quan hệ với các dòng phiếu trên TEST
  // còn thiếu. Kiểm đúng phản hồi của màn hình trước khi thử ghi nhận tiền.
  const [vouchers] = await Promise.all([
    page.waitForResponse(response => {
      const url = new URL(response.url());
      return response.request().method() === 'GET' && url.pathname === '/rest/v1/income_expenses'
        && url.searchParams.get('invoice_id') === 'eq.' + invoice
        && !!url.searchParams.get('select')?.includes('income_expense_items(');
    }),
    page.goto('/invoices/' + invoice),
  ]);
  const rows = await vouchers.json();
  const errorCode = typeof rows?.code === 'string' && /^PGRST\d{3}$/.test(rows.code) ? rows.code : '';
  expect(vouchers.status(), 'Không tải được phiếu của hóa đơn TEST ' + errorCode).toBe(200);
  expect(Array.isArray(rows) && rows.every(row => Array.isArray(row?.items)),
    'Thiếu danh sách phiếu hoặc dòng chi tiết trong phản hồi TEST').toBe(true);
  await page.getByRole('button', { name: 'Ghi nhận thanh toán' }).click();
  const dialog = page.getByRole('dialog').filter({ hasText: 'Ghi nhận thanh toán' });
  // Một dòng thu thì hộp không đánh số «Thanh toán #1».
  await dialog.getByText('Phương thức *', { exact: true }).locator('..').getByRole('combobox').click();
  await page.getByRole('option', { name: 'TT', exact: true }).click();
  await dialog.locator('#amount').fill(String(amount));
  return dialog;
}

async function off(page: Page, invoice: string, amount: number, room: string, building: string) {
  const calls: string[] = [];
  const record = (request: { url(): string }) => {
    const path = new URL(request.url()).pathname;
    if (/\/(bank_rec_|bank-reconcile-)/.test(path)) calls.push(path);
  };
  page.on('request', record);
  async function quiet() {
    // Dài hơn debounce 350 ms. Mỗi lần tải hẳn trang chỉ được một lần đọc cờ nguội.
    await expect.poll(() => calls.length).toBe(1);
    await page.waitForTimeout(550);
    expect(calls.splice(0)).toEqual(['/rest/v1/rpc/bank_rec_settings_v1']);
    await expect(tab(page)).toHaveCount(0);
    await expect(page.locator('[data-bank-status]')).toHaveCount(0);
    await expect(page.getByText(/Đang dò|Đã thấy tiền vào|Chưa thấy tiền vào|Đối soát chuyển khoản|Gửi cả ảnh bill/)).toHaveCount(0);
  }
  await single(page, invoice, amount);
  await quiet();
  await page.goto('/invoices');
  await page.locator('button:has(svg.lucide-wallet)').first().click();
  const bulk = page.getByRole('dialog').filter({ hasText: 'Thanh toán hàng loạt' });
  await bulk.getByRole('combobox').first().click();
  await page.getByRole('option').filter({ hasText: building }).click();
  await bulk.getByRole('button', { name: 'Tải dữ liệu' }).click();
  await bulk.getByRole('row').filter({ hasText: room }).locator('input[inputmode=numeric]').nth(1).fill(String(amount));
  await quiet();
  await page.goto('/thu-tien');
  await page.locator('.ic-code').filter({ hasText: room }).click();
  await page.getByLabel('Hình thức dòng 1').selectOption('TT');
  await page.getByLabel('Số tiền dòng 1').fill(String(amount));
  await quiet();
  await page.goto('/income-expense');
  await page.getByRole('tab').first().waitFor();
  await quiet();
  page.off('request', record);
}

test.use({ viewport: { width: 1440, height: 1000 }, timezoneId: 'Asia/Ho_Chi_Minh' });
test('Đối soát chuyển khoản từ tin giả đến V5, gỡ ghép, K1 và phạm vi', async ({ page }) => {
  test.setTimeout(480_000);
  const env = process.env;
  const api = testPublicApi();
  if (env.FLEET_TARGET_ENV !== 'TEST' || !env.FLEET_ATTESTED_TEST_SHA || !env.FLEET_EMAIL_CHUNHA ||
    !env.FLEET_PASS_CHUNHA || !env.FLEET_EMAIL_DEPOSIT_MAKER || !env.FLEET_PASS_DEPOSIT_MAKER) {
    throw Error('Cần runner TEST đã cấp lease và hai tài khoản dùng một lần.');
  }
  const org = uuid(env.FLEET_CI_FINANCE_ORG_ID), book = uuid(env.FLEET_CI_FINANCE_CASHBOOK);
  const house = uuid(env.FLEET_CI_ACCOUNTING_BUILDING), source = uuid(env.FLEET_CI_BANK_SOURCE);
  const actor = uuid(env.FLEET_USER_ID_CHUNHA), maker = uuid(env.FLEET_USER_ID_DEPOSIT_MAKER);
  const role = randomUUID(), binding = randomUUID(), other = randomUUID();
  const secret = randomBytes(32).toString('hex'), deviceId = randomUUID();
  const day = now(), since = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const rows = [173400, 219500].map((amount, i) => ({
    amount, room: randomUUID(), invoice: randomUUID(), customer: randomUUID(), contract: randomUUID(),
    label: 'P' + (501 + i), name: i ? 'MAU NHU Y' : 'MAU TRUC LAM',
  }));
  const seedRoom = (r: typeof rows[number]) => `
    INSERT INTO public.rooms(id,organization_id,building_id,name,rent_price,deposit_amount,status)
      VALUES('${r.room}','${org}','${house}','${r.label}',${r.amount},0,'AVAILABLE');
    INSERT INTO public.contracts(id,organization_id,user_id,room_id,contract_number,status,signed_date,start_date,end_date,rent_price,total_deposit)
      VALUES('${r.contract}','${org}','${actor}','${r.room}','HD-${r.label}','ACTIVE','${day}','${day}',date '${day}'+360,${r.amount},0);
    INSERT INTO public.customers(id,organization_id,user_id,full_name,phone)
      VALUES('${r.customer}','${org}','${actor}','${r.name}','000000${r.label.slice(1)}0');
    INSERT INTO public.contract_customers(organization_id,contract_id,customer_id,is_representative)
      VALUES('${org}','${r.contract}','${r.customer}',true);
    INSERT INTO public.invoices(id,organization_id,user_id,building_id,contract_id,room_id,billing_month,due_date,status,subtotal,total_amount)
      VALUES('${r.invoice}','${org}','${actor}','${house}','${r.contract}','${r.room}','${day.slice(0,7)}',date '${day}'+5,'APPROVED',${r.amount},${r.amount});`;
  const seed = rows.map(seedRoom).join('\n');
  await sql(`BEGIN;
    DO $check$ BEGIN
      IF NOT EXISTS (SELECT FROM public.organizations o JOIN public.buildings b ON b.organization_id=o.id
        JOIN public.accounts a ON a.organization_id=o.id JOIN public.organization_memberships m ON m.organization_id=o.id
        WHERE o.id='${org}' AND o.slug='ci-finance-${org}' AND o.created_by='${actor}' AND NOT o.is_demo
          AND b.id='${house}' AND a.id='${book}' AND m.user_id='${maker}' AND m.member_type='STAFF')
        OR EXISTS (SELECT FROM public.invoices WHERE organization_id='${org}')
        OR EXISTS (SELECT FROM app_private.bank_settings WHERE organization_id='${org}')
      THEN RAISE EXCEPTION 'Sai công ty giả'; END IF;
    END $check$;
    INSERT INTO public.organization_roles(id,organization_id,name,is_system,system_key,status)
      VALUES('${role}','${org}','Chủ thử',true,'TENANT_OWNER','ACTIVE');
    INSERT INTO public.role_bindings(id,organization_id,membership_id,role_id,valid_from)
      SELECT '${binding}','${org}',id,'${role}',now() FROM public.organization_memberships
      WHERE organization_id='${org}' AND user_id='${actor}' AND member_type='OWNER';
    INSERT INTO public.role_binding_scopes(organization_id,role_binding_id,scope_id)
      SELECT '${org}','${binding}',id FROM public.authorization_scopes WHERE organization_id='${org}' AND scope_type='ORGANIZATION';
    INSERT INTO public.role_permissions(organization_id,role_id,permission_key,effect)
      VALUES('${org}','${role}','bank_reconcile.view','ALLOW'),('${org}','${role}','bank_reconcile.confirm','ALLOW');
    UPDATE public.buildings SET default_account_id_tk='${book}' WHERE id='${house}' AND organization_id='${org}';
    INSERT INTO app_private.bank_event_sources(id,name,organization_id,created_by,kind)
      VALUES('${source}','Nguồn thử ${source}','${org}','${actor}','android');
    INSERT INTO app_private.bank_event_credentials(source_id,digest,fingerprint) VALUES('${source}','${hash(secret)}','fixture');
    ${seed}
    COMMIT;`);
  async function ingest(message:
    | { event: 'sms.received'; sender: string; subscriptionId: null; body: string }
    | { event: 'notification.received'; packageName: string; appName: string; title: string; body: string }) {
    const id = hash(randomUUID());
    const response = await fetch(api.url + '/functions/v1/bank-event-ingest', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(25000),
      headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json', 'x-idempotency-key': id },
      body: JSON.stringify({ id, deviceId, schemaVersion: 1, receivedAt: new Date().toISOString(), ...message }),
    });
    expect(response.status).toBe(201);
    return uuid((await response.json()).data.eventId);
  }
  function send(amount: number, name: string, balance = amount * 2) {
    return ingest({ event: 'sms.received', sender: 'VCB', subscriptionId: null,
      body: `TK 0000001101 +${amount} VND. SD sau GD: ${balance} VND. ND: ${name} chuyen tien` });
  }
  // Chỉ lấy vé thuộc đúng nguồn mới tạo. Không chạy dispatch chung của TEST.
  async function waitForEvent(id: string, state: 'unmapped' | 'done' | 'ignored') {
    await expect.poll(async () => {
      const [entry] = await sql<{ state: string; ticket: string | null }>(`WITH issued AS (
          UPDATE app_private.bank_transaction_events SET ticket=gen_random_uuid(),ticket_until=now()+interval '90 seconds'
          WHERE source_id='${source}' AND event_id='${id}' AND state='queued' AND NOT paused
          AND next_at<=now() AND attempts<3 AND (ticket_until IS NULL OR ticket_until<=now()) RETURNING ticket)
        SELECT state,(SELECT ticket FROM issued) AS ticket FROM app_private.bank_transaction_events
          WHERE event_id='${id}' AND source_id='${source}';`);
      if (entry?.ticket) {
        const work = await fetch(api.url + '/functions/v1/bank-reconcile-worker', {
          method: 'POST', headers: { 'content-type': 'application/json' }, redirect: 'error',
          body: JSON.stringify({ tickets: [entry.ticket] }), signal: AbortSignal.timeout(25000),
        });
        expect(work.ok).toBe(true);
      }
      return entry?.state;
    }, { timeout: 115000, intervals: [500, 1000, 2000] }).toBe(state);
  }

  // Quyền nền tảng của tài khoản thử chỉ tồn tại trong giao dịch dựng nguồn.
  async function map(action: 'inspect' | 'bind', event: string) {
    const data = action === 'inspect'
      ? `jsonb_build_object('action','inspect','sourceId','${source}','from','${since}','to','${now()}')`
      : `jsonb_build_object('action','bind','sourceId','${source}','observationId','${event}',
          'orgId','${org}','accountId','${book}','rev',0,'from','${since}','channel','sms',
          'senderRule',(SELECT sender_rule FROM app_private.bank_transaction_events
            WHERE source_id='${source}' AND event_id='${event}'),'reason','verified','singleAccount',false)`;
    const [row] = await sql<{ ok: boolean }>(`BEGIN;
      INSERT INTO public.super_admins(user_id) VALUES('${maker}');
      ${claims(maker)}
      SELECT (public.bank_rec_map_v1(gen_random_uuid(),${data})->>'ok')::boolean ok;
      DELETE FROM public.super_admins WHERE user_id='${maker}';
      COMMIT;`);
    expect(row?.ok).toBe(true);
  }
  const invoiceIds = rows.map(r => "'" + r.invoice + "'").join(',');
  const receipts = () => sql<{ id: string; invoice_id: string; code: string; batch: string; linked: boolean }>(`
    SELECT v.id,v.invoice_id,v.code,v.payment_collection_id batch,
      EXISTS (SELECT FROM app_private.bank_links k WHERE k.organization_id=v.organization_id
        AND k.voucher_id=v.id AND k.closed_at IS NULL) AS linked
    FROM public.income_expenses v WHERE v.organization_id='${org}' AND v.invoice_id IN (${invoiceIds})
      AND v.type='INCOME' AND v.deleted_at IS NULL AND v.approval_status<>'CANCELLED'`, true);
  try {
    await login(page, 'chunha');
    const [one, two] = rows;
    await test.step('Tắt, kiểm số RPC và giao diện của ba form cùng Thu chi', async () => {
      await off(page, one.invoice, one.amount, one.label, 'ci-finance-' + org);
    });
    await test.step('Khảo sát, gắn sổ, bật và chờ báo có qua Edge TEST', async () => {
      const sample = await send(31700, 'MAU VAN AN');
      const promo = await ingest({ event: 'notification.received', packageName: 'com.mbmobile', appName: 'MB',
        title: 'Tặng bạn cổ phiếu', body: 'Nhận 2 cổ phiếu, giao dịch 15 triệu nhận thêm 18 cổ phiếu. Tham gia ngay!' });
      const stamp = new Date(Date.now() + 7 * 3600000).toISOString();
      const mbDay = [stamp.slice(8, 10), stamp.slice(5, 7), stamp.slice(2, 4)].join('/');
      const mbCredit = await ingest({ event: 'notification.received', packageName: 'com.mbmobile', appName: 'MB',
        title: 'Thông báo biến động số dư',
        body: `TK 00xxx789|GD: +345,678VND ${mbDay} ${stamp.slice(11, 16)} |SD: 2,345,678VND|Tu: NGUYEN PHI LONG - 0123456789|ND: P305` });
      await map('inspect', sample);
      await waitForEvent(sample, 'unmapped');
      await waitForEvent(promo, 'ignored');
      // Nguồn TEST chưa gắn MB. Phải nhận đúng khoản vào và đuôi tài khoản nhận, không tự gắn sổ.
      await waitForEvent(mbCredit, 'unmapped');
      const [mb] = await sql<{ recognized: boolean }>(`SELECT bank_code='MB' AND direction='in' AND amount=345678
        AND tail4='789' AND account_tag IS NULL AND mapping_id IS NULL AND tx_id IS NULL AS recognized
        FROM app_private.bank_transaction_events WHERE event_id='${mbCredit}' AND source_id='${source}';`, true);
      expect(mb?.recognized).toBe(true);
      const [ad] = await sql<{ excluded: boolean }>(`SELECT reason='excluded' AND direction IS NULL AND amount IS NULL
        AND bank_code IS NULL AND mapping_id IS NULL AND tx_id IS NULL AS excluded
        FROM app_private.bank_transaction_events WHERE event_id='${promo}' AND source_id='${source}';`, true);
      expect(ad?.excluded).toBe(true);
      await map('bind', sample);
      // Trang Thu chi đang mở, cờ tắt. Chủ không cần quyền xem nguồn toàn hệ thống.
      await page.getByRole('button', { name: 'Cài đặt đối soát', exact: true }).click();
      const setup = page.getByRole('dialog', { name: 'Cài đặt đối soát' });
      const detect = setup.getByRole('switch', { name: 'Dò tiền vào' });
      const confirm = setup.getByRole('switch', { name: 'Cho xác nhận ghép' });
      await expect(detect).not.toBeChecked();
      await expect(confirm).toBeDisabled();
      await detect.click();
      await expect(detect).toBeChecked();
      await expect(confirm).toBeEnabled();
      await confirm.click();
      await expect(confirm).toBeChecked();
      await expect(setup.getByRole('switch', { name: 'AI đối soát' })).not.toBeChecked();
      await expect(setup.getByRole('switch', { name: 'Tự ghép theo giờ bill MB' })).toBeDisabled();
      await setup.getByRole('button', { name: 'Đóng', exact: true }).click();
      await expect(tab(page)).toBeVisible();
      await waitForEvent(sample, 'done');
      for (const r of rows) await waitForEvent(await send(r.amount, r.name), 'done');
      expect(await receipts()).toHaveLength(0);
    });
    await test.step('Thu TT và xác nhận một lần, xem Đã ghép trên Thu chi rồi gỡ', async () => {
      const dialog = await single(page, one.invoice, one.amount);
      await expect(dialog.locator('[data-bank-status]')).toContainText('Đã thấy tiền vào');
      const save = rpc(page, 'record_invoice_collection_v5');
      await dialog.getByRole('button', { name: 'Ghi nhận thanh toán' }).click();
      expect((await save).ok()).toBe(true);
      const saved = page.getByRole('complementary', { name: 'Đã lưu phiếu thu' });
      await saved.getByRole('button', { name: 'Ghép với khoản này' }).click();
      await expect(saved.getByText('Đã ghép')).toBeVisible();
      const entries = await receipts();
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ invoice_id: one.invoice, linked: true });
      await page.goto('/income-expense');
      await tab(page).click();
      await page.getByRole('button', { name: /^Đã ghép/ }).click();
      const receipt = page.getByRole('button').filter({ hasText: entries[0].code }).filter({ hasText: 'Đã ghép' });
      await receipt.click();
      await page.getByRole('button', { name: 'Gỡ ghép' }).click();
      await page.getByLabel('Lý do', { exact: true }).selectOption('wrong_pair');
      const remove = rpc(page, 'bank_rec_link_action_v1');
      await page.getByRole('button', { name: 'Xác nhận', exact: true }).click();
      expect((await remove).ok()).toBe(true);
      expect((await receipts())[0]).toMatchObject({ id: entries[0].id, linked: false });
    });
    await test.step('Tiền vào chưa có phiếu, mở đúng phòng, thu đủ vẫn giữ ngăn K1', async () => {
      await page.goto('/income-expense');
      await tab(page).click();
      await page.getByRole('button', { name: 'Tiền vào chưa có phiếu' }).click();
      await page.getByLabel('Sổ nhận', { exact: true }).selectOption(book);
      await page.getByRole('button', { name: 'Áp dụng', exact: true }).click();
      const credit = page.getByRole('article').filter({ hasText: 'Phòng ' + two.label });
      await credit.getByRole('button', { name: 'Mở Thu tiền' }).click();
      await page.getByRole('dialog').filter({ hasText: 'Chọn hình thức thu' }).getByRole('button', { name: 'Chuyển khoản' }).click();
      await expect(page.getByLabel('Hình thức dòng 1')).toHaveValue('TK');
      await expect(page.getByLabel('Sổ nhận TK')).toHaveValue(book);
      await expect(page.locator('[data-bank-status]')).toContainText('Đã thấy tiền vào');
      const save = rpc(page, 'record_invoice_collection_v5');
      await page.locator('button.btn-collect').click();
      expect((await save).ok()).toBe(true);
      await expect(page.getByRole('button', { name: 'Đã thu đủ' })).toBeVisible();
      const entries = await receipts();
      expect(entries.map(r => r.invoice_id).sort()).toEqual(rows.map(r => r.invoice).sort());
    });
    const target = uuid((await receipts()).find(row => row.invoice_id === one.invoice)?.id);
    async function loginMaker(guest: Page) {
      await guest.goto('/login');
      await guest.getByRole('textbox', { name: 'Tài Khoản' }).fill(env.FLEET_EMAIL_DEPOSIT_MAKER!);
      await guest.getByRole('textbox', { name: 'Mật khẩu' }).fill(env.FLEET_PASS_DEPOSIT_MAKER!);
      await guest.getByRole('button', { name: 'Đăng nhập' }).click();
      await guest.waitForURL(url => !url.pathname.startsWith('/login'));
    }
    const moveMaker = (from: string, to: string) => `
      UPDATE public.staff_assignments SET building_id='${to}' WHERE organization_id='${org}'
        AND staff_id='${maker}' AND building_id='${from}';
      UPDATE public.member_override_scopes s SET scope_id=b.id FROM public.authorization_scopes a,
          public.authorization_scopes b, public.member_permission_overrides p, public.organization_memberships m
        WHERE s.organization_id='${org}' AND s.override_id=p.id AND m.id=p.membership_id AND m.user_id='${maker}'
          AND a.id=s.scope_id AND a.building_id='${from}' AND b.building_id='${to}' AND b.organization_id='${org}'
          AND b.scope_type='BUILDING';`;
    for (const wrongHouse of [false, true]) {
      await test.step(wrongHouse ? 'Quản lý được giao nhà khác' : 'Nhân viên thiếu quyền đối soát', async () => {
        if (wrongHouse) {
          await sql(`BEGIN;
            INSERT INTO public.buildings(id,organization_id,user_id,name,code,province,district,ward)
              VALUES('${other}','${org}','${actor}','Nhà phụ','E2E-B','TEST','TEST','TEST');
            ${moveMaker(house, other)}
            COMMIT;`);
        }
        const guest = await page.context().browser()!.newPage({ baseURL: env.FLEET_BASE_URL });
        try {
          await loginMaker(guest);
          await guest.goto('/income-expense');
          await guest.getByRole('tab', { name: 'Phiếu lẻ' }).waitFor();
          await expect(tab(guest)).toHaveCount(0);
          const code = await guest.evaluate(async ({ api, org, target }) => {
            const key = 'sb-' + new URL(api.url).hostname.split('.')[0] + '-auth-token';
            const token = JSON.parse(localStorage.getItem(key) || '{}').access_token;
            if (!token) throw Error('Thiếu phiên người thử');
            const res = await fetch(api.url + '/rest/v1/rpc/bank_rec_detail_v1', {
              method: 'POST', headers: { apikey: api.key, authorization: 'Bearer ' + token, 'content-type': 'application/json',
                'content-profile': 'public' }, // Schema mặc định của PostgREST là api.
              body: JSON.stringify({ o: org, x: { voucherId: target } }), redirect: 'error',
            });
            return (await res.json()).code;
          }, { api, org, target });
          expect(code).toBe('42501');
          if (wrongHouse) {
            // Kiểm riêng hàng rào nhà khi đã cấp V. Quyền thử chỉ tồn tại đến ROLLBACK.
            const grant = randomUUID();
            await sql(`BEGIN;
              INSERT INTO public.member_permission_overrides(id,organization_id,membership_id,permission_key,effect,reason,scope_mode)
                SELECT '${grant}',organization_id,id,'bank_reconcile.view','ALLOW','E2E nhà khác','ORGANIZATION'
                FROM public.organization_memberships WHERE organization_id='${org}' AND user_id='${maker}';
              INSERT INTO public.member_override_scopes(organization_id,override_id,scope_id)
                SELECT '${org}','${grant}',id FROM public.authorization_scopes
                WHERE organization_id='${org}' AND scope_type='ORGANIZATION';
              ${claims(maker)}
              DO $check$ BEGIN
                IF app_private.can_v3('bank_reconcile.view','${other}','${book}') IS NOT TRUE
                  OR public.can_access_building('${other}') IS NOT TRUE
                  OR public.can_access_building('${house}') IS TRUE THEN RAISE EXCEPTION 'Sai phạm vi quản lý'; END IF;
              END $check$;
              -- authenticated không vào được app_private, nên chỉ đổi vai khi gọi vỏ public.
              SET LOCAL ROLE authenticated;
              DO $check$ BEGIN
                BEGIN
                  PERFORM public.bank_rec_detail_v1('${org}',jsonb_build_object('voucherId','${target}'));
                  RAISE EXCEPTION 'Lộ phiếu nhà khác';
                EXCEPTION WHEN insufficient_privilege THEN NULL;
                END;
              END $check$;
              ROLLBACK;`);
          }
        } finally {
          await guest.close();
        }
      });
    }
    const witness = { amount: 31700, label: 'P503', name: 'MAU VAN AN',
      room: randomUUID(), contract: randomUUID(), customer: randomUUID(), invoice: randomUUID() };
    await test.step('JWT có V ở nhà phụ và sổ chung không đọc được dữ liệu hoặc số đếm nhà chính', async () => {
      const grant = randomUUID();
      // Tin khảo sát chưa có phiếu. Tạo hóa đơn cùng tên và tiền để có gợi ý thật làm đối chứng.
      await sql(`BEGIN; ${seedRoom(witness)} COMMIT;`);
      const entries = await receipts();
      expect(entries).toHaveLength(2);
      const range = { accountId: book, from: since, to: now() };
      const args = (f: Record<string, unknown>) => ({ o: org, f, c: null, n: 50 });
      const read = (browser: Page, name: string, input: Record<string, unknown>) =>
        browser.evaluate(async ({ api, name, input }) => {
          const key = 'sb-' + new URL(api.url).hostname.split('.')[0] + '-auth-token';
          const token = JSON.parse(localStorage.getItem(key) || '{}').access_token;
          if (!token) throw Error('Thiếu JWT của phiên thử');
          const response = await fetch(api.url + '/rest/v1/rpc/bank_rec_' + name + '_v1', {
            method: 'POST', redirect: 'error',
            headers: { apikey: api.key, authorization: 'Bearer ' + token,
              'content-type': 'application/json', 'content-profile': 'public' },
            body: JSON.stringify(input),
          });
          return { status: response.status, body: await response.json() };
        }, { api, name, input });
      const credit = args({ ...range, state: 'no_voucher', amount: witness.amount });
      const control = await read(page, 'incoming', credit);
      expect(control).toMatchObject({ status: 200, body: { data: { total: 1,
        rows: [{ roomHints: [expect.objectContaining({ invoiceId: witness.invoice, roomId: witness.room })] }] } } });
      const txId = uuid(control.body.data.rows[0].txId);
      expect(await read(page, 'vouchers', args(range))).toMatchObject({ status: 200, body: { data: { total: 2 } } });

      const guest = await page.context().browser()!.newPage({ baseURL: env.FLEET_BASE_URL });
      try {
        // Khóa view chỉ nhận scope ORGANIZATION. V còn bắt buộc quyền tòa và sổ,
        // được kiểm trên cả hai tòa trước khi gọi qua phiên nhân viên.
        await sql(`BEGIN;
          UPDATE public.buildings SET default_account_id_tk='${book}' WHERE id='${other}' AND organization_id='${org}';
          INSERT INTO public.member_permission_overrides(id,organization_id,membership_id,permission_key,effect,reason,scope_mode)
            SELECT '${grant}',organization_id,id,'bank_reconcile.view','ALLOW','E2E JWT nhà phụ','ORGANIZATION'
            FROM public.organization_memberships WHERE organization_id='${org}' AND user_id='${maker}';
          INSERT INTO public.member_override_scopes(organization_id,override_id,scope_id)
            SELECT '${org}','${grant}',id FROM public.authorization_scopes
            WHERE organization_id='${org}' AND scope_type='ORGANIZATION';
          ${claims(maker)}
          DO $check$ BEGIN
            IF app_private.can_v3('bank_reconcile.view','${other}','${book}') IS NOT TRUE
              OR app_private.bank_rec_access_v1('${org}','${other}','${book}','view') IS NOT TRUE
              OR app_private.bank_rec_access_v1('${org}','${house}','${book}','view') IS NOT FALSE
              THEN RAISE EXCEPTION 'Sai quyền V nhà phụ'; END IF;
          END $check$;
          COMMIT;`);
        await loginMaker(guest);
        const forbidden = [house, txId, ...entries.flatMap(r => [r.id, r.code, r.batch]),
          ...[...rows, witness].flatMap(r => [r.room, r.label, r.invoice, r.customer, r.name, r.contract])];
        const checked = async (name: string, input: Record<string, unknown>) => {
          const result = await read(guest, name, input);
          const serialized = JSON.stringify(result.body).toLowerCase();
          for (const value of forbidden) expect(serialized).not.toContain(value.toLowerCase());
          return result;
        };
        for (const f of [range, { voucherIds: entries.map(r => r.id) }, { ...range, states: ['suggested', 'linked'] }]) {
          const result = await checked('vouchers', args(f));
          expect(result).toMatchObject({ status: 200, body: { ok: true, data: {
            rows: [], total: 0, amountTotal: '0', next: null,
          } } });
          expect(result.body.data.byState).toEqual({});
        }
        // Gợi ý phòng nằm trong incoming. Sổ chung thiếu quyền một nhà phải bị từ chối cả trang.
        for (const input of [args({ ...range, state: 'no_voucher' }), args({ ...range, txId })]) {
          const result = await checked('incoming', input);
          expect(result).toMatchObject({ status: 403, body: { code: '42501' } });
          expect(result.body).not.toHaveProperty('data');
        }
        const detail = await checked('detail', { o: org, x: { voucherId: target } });
        expect(detail).toMatchObject({ status: 403, body: { code: '42501' } });
        expect(detail.body).not.toHaveProperty('data');
      } finally {
        try {
          await sql(`BEGIN;
            DELETE FROM public.member_permission_overrides WHERE id='${grant}' AND organization_id='${org}';
            UPDATE public.buildings SET default_account_id_tk=NULL WHERE id='${other}' AND organization_id='${org}';
            COMMIT;`);
        } finally {
          await guest.close();
        }
      }
    });
    await test.step('Mất mạng lúc mở tab Đối soát thì báo, bấm Tải lại thì mở được', async () => {
      const file = /\/assets\/Reconciliation-[^/]+\.js$/;
      let loads = 0;
      const count = () => { loads++; };
      await page.goto('/income-expense');
      page.on('load', count);
      await page.route(file, route => route.abort('internetdisconnected'));
      await tab(page).click();
      const notice = page.getByRole('alert').filter({ hasText: 'Chưa mở được phần đối soát. Kiểm tra mạng rồi tải lại trang.' });
      await expect(notice).toBeVisible();
      expect(loads, 'trang không tự tải lại lúc mất mạng').toBe(0);
      await page.unroute(file);
      await notice.getByRole('button', { name: 'Tải lại' }).click();
      await expect.poll(() => loads).toBe(1);
      page.off('load', count);
      await tab(page).click();
      await expect(page.getByRole('button', { name: 'Phiếu thu chuyển khoản' })).toBeVisible();
    });
    await test.step('Chủ bật AI: từng nhóm nhân viên chỉ gọi được AI trong phần việc của mình', async () => {
      // TEST cố ý không có khoá 9router: người đủ quyền qua cửa JWT của Edge rồi dừng ở 503, không gì được gửi ra ngoài.
      // Edge dừng trước lớp kiểm lại phía máy chủ, nên lớp đó gọi thẳng bằng ticket().
      const waiting = await send(rows[0].amount, 'MAU NHU LAM', 987654);
      await waitForEvent(waiting, 'done');
      const day0 = now();
      const draft = (id = witness.invoice) => ({ kind: 'draft', requestId: randomUUID(), target: { invoiceId: id,
        accountId: book, method: 'TT', day: day0, amount: String(witness.amount), expectedPaid: '0', lineKey: 'TT' } });
      const asked = {
        draft, read: () => ({ kind: 'read', target: { voucherId: target } }),
        rank: () => ({ kind: 'rank', target: { voucherId: target } }),
        // Ảnh ngoài phiếu nên ai cũng phải bị từ chối. Ảnh thật của phiếu thử ở bank-reconcile-ai.test.mjs.
        receipt: () => ({ kind: 'receipt', requestId: randomUUID(), target: { voucherId: target }, proofId: hash('ngoài phiếu') }),
      };
      type Job = { jobId: string; version: string; state: string; actorId: string };
      const post = (browser: Page, path: string, body: unknown, signedIn = true) =>
        browser.evaluate(async ({ api, path, body, signedIn }) => {
          const key = 'sb-' + new URL(api.url).hostname.split('.')[0] + '-auth-token';
          const token = signedIn ? JSON.parse(localStorage.getItem(key) || '{}').access_token : api.key;
          if (!token) throw Error('Thiếu JWT của phiên thử');
          const response = await fetch(api.url + path, { method: 'POST', redirect: 'error', body: JSON.stringify(body),
            headers: { apikey: api.key, 'content-type': 'application/json',
              ...(path.startsWith('/rest') ? { 'content-profile': 'public' } : {}),
              ...(signedIn || path.startsWith('/functions') ? { authorization: 'Bearer ' + token } : {}) } });
          return { status: response.status, body: await response.json().catch(() => null) };
        }, { api, path, body, signedIn });
      // Lịch mỗi phút của máy chủ ghi lại mốc kiểm nguồn. Trúng lúc đang hỏi thì máy chủ trả PT409, app mời thử lại;
      // ở đây hỏi lại đúng một lần. Lời từ chối vì quyền là 403 nên không bị che.
      const ask = async (browser: Page, x: unknown, signedIn = true) => {
        const once = () => post(browser, '/rest/v1/rpc/bank_rec_ai_v1', { o: org, x }, signedIn);
        const answer = await once();
        return answer.status === 409 && answer.body?.code === 'PT409' ? once() : answer;
      };
      // Ảnh trắng 16×16 lấy từ Canvas của Chromium rồi qua cleanJpeg như màn gửi ảnh. Không có chữ hay dữ liệu.
      const image = 'data:image/jpeg;base64,' +
        '/9j/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkF' +
        'BQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAAQABADASIAAhEBAxEB/8QAFQABAQAA' +
        'AAAAAAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAM' +
        'AwEAAhEDEQA/AKpgA//Z';
      // Edge gọi lại đúng cửa trên nên cũng gặp lịch mỗi phút, lúc đó báo «conflict» trước khi nhận việc.
      const edge = async (browser: Page, x: { kind: string }, job: Job, signedIn = true) => {
        const once = () => post(browser, '/functions/v1/bank-reconcile-preview', { o: org, x, jobId: job.jobId, version: job.version,
          ...(x.kind === 'rank' ? {} : { image, maskRev: 'user-1' }) }, signedIn);
        const answer = await once();
        return answer.status === 409 && answer.body?.error === 'conflict' ? once() : answer;
      };
      const denied = { status: 403, body: { code: '42501' } };
      const noKey = { status: 503, body: { error: 'service_unavailable' } };
      // Lấy vé như Edge rồi trả lại nguyên trạng. Sửa quyền hay phạm vi quyền làm đổi phiên bản quyền nên vé cũ vô hiệu;
      // mặc định làm mới phiên bản đó trước khi gọi, để null chỉ có thể do lớp kiểm lại quyền của người làm.
      async function ticket(x: { kind: string }, job: Job, renew = true) {
        if (!/^[0-9a-f]{64}$/.test(job.version)) throw Error('Thiếu phiên bản của việc AI');
        const id = uuid(job.jobId), content = x.kind === 'rank' ? 'NULL' : `'${hash('ảnh thử')}'`;
        const [row] = await sql<{ r: { state: string } | null }>(`BEGIN;
          UPDATE app_private.bank_ai_jobs SET checked_at=clock_timestamp()${renew
            ? `,auth_rev=(SELECT authorization_version FROM public.organizations WHERE id='${org}')` : ''} WHERE id='${id}';
          SELECT public.bank_rec_draft_v1('${id}','${uuid(job.actorId)}',${content},'${job.version}') AS r;
          ROLLBACK;`);
        return row.r?.state ?? null;
      }
      async function expectRights(browser: Page, who: string, can: Partial<Record<keyof typeof asked, boolean>>) {
        for (const kind of Object.keys(asked) as (keyof typeof asked)[]) {
          const answer = await ask(browser, asked[kind]());
          if (can[kind]) expect(answer, who + ' được ' + kind).toMatchObject({ status: 200, body: { ok: true } });
          else expect(answer, who + ' không được ' + kind).toMatchObject(denied);
        }
      }
      const grants = new Map<string, string>();
      // thu_tien.collect cấp theo nhà và sổ; bank_reconcile.view chỉ nhận phạm vi công ty, nhà do phần được giao quyết định.
      async function grant(permission: 'thu_tien.collect' | 'bank_reconcile.view') {
        const id = randomUUID(), wide = permission === 'bank_reconcile.view';
        await sql(`BEGIN;
          INSERT INTO public.member_permission_overrides(id,organization_id,membership_id,permission_key,effect,reason,scope_mode)
            SELECT '${id}',organization_id,id,'${permission}','ALLOW','E2E AI','${wide ? 'ORGANIZATION' : 'SCOPED'}'
            FROM public.organization_memberships WHERE organization_id='${org}' AND user_id='${maker}';
          INSERT INTO public.member_override_scopes(organization_id,override_id,scope_id)
            SELECT '${org}','${id}',id FROM public.authorization_scopes WHERE organization_id='${org}'
              AND ${wide ? "scope_type='ORGANIZATION'" : `(building_id='${house}' AND scope_type='BUILDING' OR cashbook_id='${book}')`};
          COMMIT;`);
        grants.set(permission, id);
      }
      async function revoke(permission: string) {
        await sql(`DELETE FROM public.member_permission_overrides WHERE id='${uuid(grants.get(permission))}' AND organization_id='${org}';`);
        grants.delete(permission);
      }
      const usage = () => sql<{ sent: number; mine: number }>(`SELECT
        (SELECT count(*)::int FROM public.ai_usage_logs WHERE organization_id='${org}') AS sent,
        (SELECT count(*)::int FROM app_private.bank_ai_jobs WHERE organization_id='${org}' AND actor_id='${maker}') AS mine`, true);
      async function switchAI(on: boolean) {
        await page.goto('/income-expense');
        await tab(page).click();
        await page.getByRole('button', { name: 'Cài đặt', exact: true }).click();
        const toggle = page.getByRole('switch', { name: 'AI đối soát' });
        await expect(toggle).toBeChecked({ checked: !on });
        const saved = rpc(page, 'bank_rec_settings_v1');
        await toggle.click();
        expect((await saved).ok()).toBe(true);
        await expect(toggle).toBeChecked({ checked: on });
      }

      await expectRights(page, 'Chủ lúc AI tắt', {});
      await switchAI(true);
      await test.step('Chủ bật tự ghép riêng, CRM tự dò và dừng khi tắt', async () => {
        const option = page.getByRole('switch', { name: 'Tự ghép theo giờ bill MB' });
        await expect(option).toBeEnabled();
        await expect(option).not.toBeChecked();
        await page.bringToFront();
        const polled = page.waitForResponse(response => {
          const req = response.request();
          return req.method() === 'POST' && new URL(response.url()).pathname === '/rest/v1/rpc/bank_rec_ai_v1' &&
            req.postDataJSON()?.x?.kind === 'bill_queue';
        });
        await option.click();
        await expect(option).toBeChecked();
        const response = await polled;
        expect(response.ok()).toBe(true);
        expect(await response.json()).toMatchObject({ ok: true, data: { rows: [] } });
        await option.click();
        await expect(option).not.toBeChecked();
        expect(await ask(page, { kind: 'bill_queue', actorId: actor })).toMatchObject(denied);
      });
      const ownerDraft = draft();
      const owned = await ask(page, ownerDraft);
      expect(owned).toMatchObject({ status: 200, body: { data: { state: 'queued', actorId: actor } } });
      expect(await ask(page, asked.read())).toMatchObject({ status: 200, body: { data: { state: 'done', proofs: [] } } });
      const ranked = asked.rank();
      const ownerRank = await ask(page, ranked);
      expect(ownerRank).toMatchObject({ status: 200, body: { data: { state: 'queued', actorId: actor } } });
      // Ảnh không thuộc phiếu thì chính chủ cũng không gửi được.
      expect(await ask(page, asked.receipt())).toMatchObject(denied);
      expect(await edge(page, ownerDraft, owned.body.data)).toMatchObject(noKey);
      expect(await edge(page, ranked, ownerRank.body.data)).toMatchObject(noKey);

      await sql(`BEGIN; ${moveMaker(other, house)} COMMIT;`);
      const guest = await page.context().browser()!.newPage({ baseURL: env.FLEET_BASE_URL });
      try {
        await loginMaker(guest);
        // Chưa đăng nhập: có mã việc của chủ cũng không dùng được.
        for (const make of Object.values(asked)) expect((await ask(guest, make(), false)).status).toBe(401);
        expect([401, 403]).toContain((await edge(guest, ownerDraft, owned.body.data, false)).status);

        await expectRights(guest, 'Nhân viên chỉ xem thu chi', {});
        expect(await edge(guest, ownerDraft, owned.body.data)).toMatchObject({ status: 403 });
        expect(await edge(guest, ranked, ownerRank.body.data)).toMatchObject({ status: 403 });
        // Ba cửa trong chỉ dành cho máy chủ, nhân viên gọi thẳng cũng không được.
        for (const [name, args] of [
          ['draft', { preview_id: owned.body.data.jobId, actor_id: actor, content_hash: hash('x'), version: owned.body.data.version }],
          ['prepare', { id: owned.body.data.jobId, lease: randomUUID(), version: owned.body.data.version, actor_id: actor, purpose: 'ai' }],
          ['finish', { id: owned.body.data.jobId, lease: randomUUID(), version: owned.body.data.version, actor_id: actor, x: {} }],
        ] as const) expect(await post(guest, '/rest/v1/rpc/bank_rec_' + name + '_v1', args), name).toMatchObject(denied);
        // Nhân viên chỉ biết công tắc bật hay tắt, không đổi được.
        const flags = await post(guest, '/rest/v1/rpc/bank_rec_settings_v1', { o: org, q: null, x: null });
        expect(flags.body.data).toEqual({ enabled: true, aiEnabled: true });
        expect(await post(guest, '/rest/v1/rpc/bank_rec_settings_v1',
          { o: org, q: randomUUID(), x: { rev: 1, aiEnabled: false } })).toMatchObject(denied);
        expect((await usage())[0]).toEqual({ sent: 0, mine: 0 });

        await grant('thu_tien.collect');
        await expectRights(guest, 'Người thu tiền', { draft: true });
        expect(await edge(guest, ownerDraft, owned.body.data)).toMatchObject({ status: 403 });
        const mine = draft();
        const job = await ask(guest, mine);
        expect(job.body.data).toMatchObject({ state: 'queued', actorId: maker });
        expect(await ticket(mine, job.body.data)).toBe('claimed');
        expect(await edge(guest, mine, job.body.data)).toMatchObject(noKey);
        await sql(`BEGIN; ${moveMaker(house, other)} COMMIT;`);
        const [there] = await sql<{ allowed: boolean }>(`BEGIN; SELECT allowed FROM app_private.authorize_tenant_action_v3(
          '${maker}','${org}','thu_tien.collect','${other}','${book}'); ROLLBACK;`);
        expect(there.allowed, 'vẫn thu được ở nhà kia').toBe(true);
        await expectRights(guest, 'Người thu tiền của nhà khác', {});
        expect(await ticket(mine, job.body.data), 'người thu tiền chuyển nhà giữa chừng').toBeNull();
        expect(await edge(guest, mine, job.body.data)).toMatchObject({ status: 403 });
        await sql(`BEGIN; ${moveMaker(other, house)} COMMIT;`);
        const back = await ask(guest, mine);
        expect(back).toMatchObject({ status: 200, body: { data: { state: 'queued' } } });
        expect(await ticket(mine, back.body.data)).toBe('claimed');
        await revoke('thu_tien.collect');
        expect(await ticket(mine, back.body.data), 'máy chủ: thu hồi quyền thu').toBeNull();
        expect(await edge(guest, mine, back.body.data), 'thu hồi quyền giữa chừng').toMatchObject({ status: 403 });

        await grant('bank_reconcile.view');
        await expectRights(guest, 'Người xem đối soát', { read: true, rank: true });
        const theirs = await ask(guest, ranked);
        expect(theirs.body.data).toMatchObject({ state: 'queued', actorId: maker });
        expect(theirs.body.data.jobId).not.toBe(ownerRank.body.data.jobId);
        expect(await edge(guest, ranked, ownerRank.body.data), 'dùng mã việc của chủ').toMatchObject({ status: 403 });
        expect(await ticket(ranked, theirs.body.data)).toBe('claimed');
        await revoke('bank_reconcile.view');
        expect(await ticket(ranked, theirs.body.data), 'máy chủ: thu hồi quyền xem').toBeNull();
        expect(await edge(guest, ranked, theirs.body.data), 'thu hồi quyền xem giữa chừng').toMatchObject({ status: 403 });
        await grant('bank_reconcile.view');
        const again = await ask(guest, ranked);
        expect(await ticket(ranked, again.body.data, false)).toBe('claimed');
        await sql(`BEGIN; ${moveMaker(house, other)} COMMIT;`);
        await expectRights(guest, 'Người xem đối soát của nhà khác', {});
        // Quyền xem cấp cho cả công ty nên lớp kiểm lại không biết nhà. Ở đây vé cũ vô hiệu vì phạm vi quyền đổi, còn gỡ
        // nhà khỏi khu vực thì phiên bản quyền giữ nguyên: khi đó JWT trong Edge là lớp chặn duy nhất, không được bỏ.
        // Mất nhà ngay giữa lượt gửi thử ở bank-reconcile-ai.test.mjs.
        expect(await ticket(ranked, again.body.data, false), 'máy chủ: vé trước khi chuyển nhà').toBeNull();
        expect(await edge(guest, ranked, again.body.data), 'chuyển nhà giữa chừng').toMatchObject({ status: 403 });
        await revoke('bank_reconcile.view');

        // AI không chạy được thì phiếu vẫn mở, vẫn ghép tay được.
        await tab(page).click();
        await page.getByRole('button', { name: /^Cần kiểm tra/ }).click();
        await page.getByRole('button').filter({ hasText: (await receipts()).find(r => r.id === target)!.code }).click();
        await expect(page.getByText('AI chưa đọc được, kết quả dò vẫn dùng được.')).toBeVisible();
        await expect(page.getByRole('button', { name: /^Ghép/ }).first()).toBeEnabled();

        await switchAI(false);
        await expectRights(page, 'Chủ sau khi tắt AI', {});
        expect(await edge(page, ownerDraft, owned.body.data), 'tắt AI giữa chừng').toMatchObject({ status: 403 });
        expect((await usage())[0].sent, 'không lượt nào gửi sang 9router').toBe(0);
      } finally {
        try {
          for (const permission of [...grants.keys()]) await revoke(permission);
        } finally {
          await guest.close();
        }
      }
    });
  } finally {
    for (const batch of new Set((await receipts()).map(r => uuid(r.batch)))) {
      await sql(`BEGIN; ${claims(actor)} SET LOCAL ROLE authenticated;
        SELECT public.reverse_invoice_collection_v5('${batch}','${now()}','Dọn lần thu đối soát thử','${randomUUID()}');
        COMMIT;`);
    }
    expect(await receipts()).toHaveLength(0);
  }
});
