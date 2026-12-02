import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { login, trackConsoleErrors } from './auth';
import { queryTestFixture } from '../support/test-project-sql';
import { cleanupReservationLiveFixture, createReservationLiveFixture, RESERVATION_DEMO_ORG, type ReservationLiveFixture } from './reservation-settlement-admin';

test.describe.configure({ mode: 'serial' });
test.use({ serviceWorkers: 'block' });

async function reservationRow(page: Page, marker: string) {
  await page.goto('/deposits');
  await page.getByRole('button', { name: /^Sổ cọc đầy đủ/ }).click();
  await page.getByRole('tab', { name: 'Phiếu giữ chỗ', exact: true }).click();
  await page.getByPlaceholder('Tìm mã, nội dung, người nộp, phòng...').fill(marker);
  const row = page.getByRole('row').filter({ hasText: marker });
  await expect(row).toHaveCount(1);
  return row;
}

async function settleFully(page: Page, fixture: ReservationLiveFixture, marker: string) {
  const row = await reservationRow(page, marker);
  await row.getByRole('button', { name: 'Xử lý bỏ cọc', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Xử lý bỏ cọc', exact: true });
  const response = page.waitForResponse((r) => r.url().endsWith('/rpc/settle_reservation_deposit_v1'));
  await dialog.getByRole('button', { name: 'Xác nhận xử lý', exact: true }).click();
  const receipt = await response;
  expect(receipt.status()).toBe(200);
  expect(await receipt.json()).toMatchObject({ sourceVoucherId: fixture.voucher_id, refundAmount: 0 });
  await expect(dialog).not.toBeVisible();
}
const displayDate = (iso: string) => iso.split('-').reverse().join('');

test('DEMO: an already-open contract form preserves input and recovers after another browser settles its deposit', async ({ browser }) => {
  test.setTimeout(150_000);
  const marker = `[E2E-RESERVATION:${randomUUID()}]`, roomId = randomUUID();
  const contractContext = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1440, height: 1000 } });
  const settlementContext = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1440, height: 1000 } });
  try {
    const fixture = await createReservationLiveFixture(marker, roomId, 0, {contractHold:true});
    const contractPage = await contractContext.newPage(), settlementPage = await settlementContext.newPage();
    const contractErrors = trackConsoleErrors(contractPage), settlementErrors = trackConsoleErrors(settlementPage);
    // Keep the form's initial orphan-deposit snapshot so this exercises the
    // server-race recovery path rather than the ordinary Realtime refresh path.
    await contractPage.routeWebSocket(/\/realtime\/v1\/websocket/, () => {});
    await Promise.all([login(contractPage, 'chunha'), login(settlementPage, 'chunha')]);
    const row = await reservationRow(contractPage, marker);
    await row.getByRole('button', { name: 'Tạo HĐ', exact: true }).click();
    const form = contractPage.getByRole('dialog').filter({ has: contractPage.getByRole('heading', { name: 'Tạo hợp đồng mới' }) });
    await expect(form).toContainText(fixture.room_name);
    await expect(form).toContainText(fixture.voucher_code);
    await form.getByLabel('Ghi chú').fill(`${marker} bản nháp vẫn giữ`);
    await form.locator('input[name="start_date"]').fill(displayDate(fixture.today));
    await form.locator('input[name="start_date"]').blur();
    const end = new Date(`${fixture.today}T12:00:00Z`); end.setUTCFullYear(end.getUTCFullYear() + 1);
    await form.locator('input[name="end_date"]').fill(displayDate(end.toISOString().slice(0, 10)));
    await form.locator('input[name="end_date"]').blur();
    await form.locator('input[name="start_billing_date"]').fill(displayDate(fixture.today));
    await form.locator('input[name="start_billing_date"]').blur();
    const firstMonthEnd = new Date(`${fixture.today}T12:00:00Z`); firstMonthEnd.setUTCMonth(firstMonthEnd.getUTCMonth() + 1, 0);
    await form.locator('input[name="end_billing_date"]').fill(displayDate(firstMonthEnd.toISOString().slice(0, 10)));
    await form.locator('input[name="end_billing_date"]').blur();
    await form.getByRole('button', { name: 'Thêm khách hàng', exact: true }).click();
    const customers = contractPage.getByRole('dialog', { name: 'Chọn khách hàng' });
    await customers.getByPlaceholder('Tìm theo tên, SĐT, CCCD...').fill(marker);
    await expect(customers.getByRole('checkbox')).toHaveCount(1);
    await expect(customers.getByText(marker,{exact:true})).toBeVisible();
    await customers.getByRole('checkbox').click();
    await customers.getByRole('button', { name: /^Xác nhận \(1\)$/ }).click();
    await expect(form.getByRole('button', { name: 'Lưu', exact: true })).toBeEnabled();

    await settleFully(settlementPage, fixture, marker);
    await expect(form.getByRole('button', { name: 'Lưu', exact: true })).toBeEnabled();
    const createResponse = contractPage.waitForResponse((r) => r.url().endsWith('/rpc/create_contract_v2'));
    await form.getByRole('button', { name: 'Lưu', exact: true }).click();
    await contractPage.getByRole('dialog', { name: 'Bạn muốn lưu hợp đồng thế nào?' })
      .getByRole('button', { name: 'Xác nhận ký', exact: true }).click();
    const rejected = await createResponse;
    expect(rejected.request().postDataJSON().p_payload).toMatchObject({
      reservation_id:fixture.hold_id, reservation_revision:fixture.hold_revision,
      existing_deposit_voucher_ids:[fixture.voucher_id], expected_room_deposit_amount:3000000,
      customers:[{customer_id:roomId,is_representative:true}],
    });
    expect(rejected.status()).toBe(409);
    const staleMessage = 'Hồ sơ giữ chỗ đã thay đổi. Tải lại cọc của phòng.';
    expect(await rejected.json()).toMatchObject({ code: 'PT409', message: staleMessage });
    await expect(contractPage.getByText('Danh sách cọc giữ chỗ đã thay đổi', { exact: true })).toBeVisible();
    await expect(contractPage.getByText(/Đã tải lại cọc của phòng/)).toBeVisible();
    await expect(form.getByLabel('Ghi chú')).toHaveValue(`${marker} bản nháp vẫn giữ`);
    await expect(form).not.toContainText(fixture.voucher_code);
    expect(contractErrors.filter((message) => !message.includes('PT409') || !message.includes(staleMessage))).toEqual([]);
    const [saved] = await queryTestFixture<{
      contract_count: number; link_count: number; settlements: number; source_contract: string | null;
    }>(`SELECT
        (SELECT count(*)::int FROM public.contracts c WHERE c.organization_id=r.organization_id AND c.room_id=r.id) AS contract_count,
        (SELECT count(*)::int FROM public.contract_deposit_links l WHERE l.organization_id=r.organization_id AND l.income_expense_id=v.id) AS link_count,
        (SELECT count(*)::int FROM public.reservation_deposit_settlements s WHERE s.organization_id=r.organization_id
          AND s.room_id=r.id AND s.source_voucher_id=v.id AND s.created_by=v.user_id) AS settlements,
        v.contract_id AS source_contract
      FROM public.rooms r JOIN public.income_expenses v ON v.room_id=r.id AND v.organization_id=r.organization_id
      WHERE r.organization_id='${RESERVATION_DEMO_ORG}' AND r.id='${roomId}' AND r.description='${marker}'
        AND v.id='${fixture.voucher_id}' AND v.user_id='${fixture.owner_id}' AND v.notes='${marker}'`, true);
    expect(saved).toEqual({ contract_count: 0, link_count: 0, settlements: 1, source_contract: null });
    expect(settlementErrors).toEqual([]);
  } finally {
    await Promise.all([contractContext.close(), settlementContext.close()]);
    await cleanupReservationLiveFixture(marker, roomId, false, {contractHold:true});
  }
});

test('DEMO: authenticated accounting user without settlement permission sees no settlement action', async ({ page }) => {
  test.setTimeout(90_000);
  const marker = `[E2E-RESERVATION:${randomUUID()}]`, roomId = randomUUID();
  try {
    await createReservationLiveFixture(marker, roomId);
    await login(page, 'ketoan');
    const row = await reservationRow(page, marker);
    await expect(row.getByRole('button', { name: 'Xử lý bỏ cọc', exact: true })).toHaveCount(0);
  } finally { await cleanupReservationLiveFixture(marker, roomId); }
});
