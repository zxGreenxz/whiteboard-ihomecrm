import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from '@playwright/test';
import { login, trackConsoleErrors, USERS } from './auth';
import { ciFixtureId, contractFinanceOrg } from '../support/financial-browser-room';
import { testPublicApi } from '../support/test-project-sql';

// Hai vai, một phòng trống riêng trong DEMO Toà B. Runner đối chiếu mã yêu
// cầu và người lập trước khi huỷ từng phiếu, kể cả khi bài kiểm bị ngắt.
for (const who of ['chunha', 'ketoan'] as const) {
  test('ie-create-canonical-' + who, async ({ page }) => {
    const {url, key} = testPublicApi();
    const room = ciFixtureId('FLEET_CI_ROOM_ID');
    const building = ciFixtureId('FLEET_CI_ACCOUNTING_BUILDING');
    const cashbook = ciFixtureId('FLEET_CI_FINANCE_CASHBOOK');
    const org = contractFinanceOrg();
    const actor = process.env['FLEET_USER_ID_' + who.toUpperCase()];
    const journal = process.env.FLEET_IE_CREATE_JOURNAL;
    if (!actor || !journal) throw new Error('Thiếu fixture phiếu thu TEST.');
    const scope = JSON.parse(readFileSync(join(journal, 'scope.json'), 'utf8'));
    expect(scope).toMatchObject({room, building, cashbook, org, [who]: actor});
    expect(org).toBe('dddd0000-0000-4000-8000-000000000001');
    expect(scope.chunha).not.toBe(scope.ketoan);
    const name = 'E2E-ie-' + who + '-' + room;
    const create = url + '/rest/v1/rpc/create_income_expense_v1';
    const errs = trackConsoleErrors(page);
    const [signedIn] = await Promise.all([
      page.waitForResponse(r => r.url() === url + '/auth/v1/token?grant_type=password' && r.request().method() === 'POST' && r.ok(),
        { timeout: 60_000 }),
      login(page, who),
    ]);
    const session = await signedIn.json();
    if (session.user?.id !== actor || session.user.email !== USERS[who] || !session.access_token) {
      throw new Error('Phiên TEST khác người lập phiếu.');
    }
    await page.goto('/income-expense', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Thêm phiếu' }).click();
    await page.getByRole('menuitem', { name: 'Thêm phiếu lẻ' }).click();
    await expect(page.getByRole('heading', { name: /THÊM PHIẾU THU\/CHI/i })).toBeVisible();
    await page.getByRole('combobox', { name: 'Tòa nhà *' }).click();
    await page.getByRole('option', { name: 'DEMO Toà B', exact: true }).click();
    await page.getByRole('combobox', { name: 'Phòng', exact: true }).click();
    await page.getByRole('option', { name: 'E2E-fin-' + room, exact: true }).click();
    await page.getByRole('combobox', { name: 'Sổ quỹ *' }).click();
    await page.getByRole('option', { name: /^DEMO Quỹ tiền mặt(?: \(.*\))?$/ }).click();
    await page.getByRole('textbox', { name: /Tên phiếu thu/i }).fill(name);
    await page.getByRole('button', { name: 'Thêm hạng mục' }).click();
    await page.getByRole('checkbox', { name: /^thu chi khác$/i }).click();
    await page.getByRole('button', { name: 'Xác nhận' }).click();
    await page.getByRole('textbox', { name: 'Số tiền' }).first().fill('123000');

    let keySeen: string | undefined;
    await page.route(/\/rest\/v1\/(?:rpc\/(?:create_income_expense_v1|create_deposit_income_v1|ie_compat_insert_keyed_v1|ie_compat_insert_v2)|income_expenses)\b/, async route => {
      const request = route.request();
      if (request.method() !== 'POST') return route.continue();
      const body = request.postDataJSON();
      const headers = await request.allHeaders();
      const item = body?.p_items?.[0];
      if (request.url() !== create || headers.apikey !== key || headers.authorization !== 'Bearer ' + session.access_token ||
          body.p_name !== name || body.p_type !== 'INCOME' || body.p_room_id !== room || body.p_building_id !== building ||
          body.p_account_id !== cashbook || body.p_contract_id != null || body.p_tenant_id != null ||
          body.p_items?.length !== 1 || item?.income_expense_type_id !== scope.category ||
          Number(item.quantity) !== 1 || Number(item.unit_price) !== 123000 ||
          !/^ie-create-[a-z0-9:._-]{8,160}$/i.test(body.p_idempotency_key) || keySeen) {
        return route.abort('blockedbyclient');
      }
      keySeen = body.p_idempotency_key;
      writeFileSync(join(journal, who), body.p_idempotency_key, { flag: 'wx' });
      return route.continue();
    });
    const save = page.getByTestId('ie-form-save');
    await expect(save).toHaveAccessibleName('Lưu');
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url() === create && r.request().method() === 'POST', { timeout: 30_000 }),
      save.click(),
    ]);
    if (response.status() >= 400 && response.status() < 500) {
      writeFileSync(join(journal, who + '.denied'), '', { flag: 'wx' });
    }
    expect(response.status()).toBe(200);
    const voucher = await response.json();
    expect(voucher).toMatchObject({
      id: expect.stringMatching(/^[a-f0-9-]{36}$/i), user_id: actor, name, type: 'INCOME', organization_id: org,
      building_id: building, room_id: room, account_id: cashbook, approval_status: 'APPROVED', posting_status: 'POSTED',
    });
    expect(Number(voucher.total_amount)).toBe(123000);
    expect(errs, 'Không có lỗi console khi tạo phiếu').toEqual([]);
  });
}
