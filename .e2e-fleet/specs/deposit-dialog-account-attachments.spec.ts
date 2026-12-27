import { test, expect, type Page } from '@playwright/test';
import { cleanupProofs, loginForProofs } from '../support/test-proof-uploads';
import { trackConsoleErrors } from './auth';

test.afterEach(cleanupProofs);

/**
 * Hộp thoại "Tạo phiếu cọc giữ chỗ" (20/08/2026): sổ quỹ của phiếu cọc, ảnh chứng từ cho CẢ
 * phiếu cọc lẫn phiếu thưởng Sale, và STK/ngân hàng người nhận thưởng.
 * Phiếu thưởng nằm ở Chưa chi, sổ quỹ chọn lúc bấm Chi (25/12/2026) nên hộp này không hỏi sổ chi.
 *
 * BÀI NÀY ĐO CÁI GÌ: dialog có gửi đủ các thứ đó sang đúng hàm hay không.
 * Chúng nằm trên HAI đường ghi khác nhau — phiếu cọc đi
 * `create_deposit_income_v1`, phiếu thưởng đi `create_sale_bonus_from_deposit_with_reason_v1`
 * — nên đây là chỗ dễ nối nhầm nhất, và cũng là chỗ đã hở suốt ba tuần (ô thưởng
 * có sẵn trong dialog mà thực tế không ai chạm tới được).
 *
 * Chặn hai lệnh ghi để kiểm riêng dữ liệu form gửi đi, tránh mỗi lượt thử lại
 * lập phiếu thật. Quyền tạo phiếu trên DEMO theo màn Phân quyền giống công ty
 * khác. Các ca máy chủ kiểm sổ, ảnh sai kiểu và chi trùng chạy riêng bằng JWT.
 *
 * Hai PNG khác nhau (1×1, 2×1) tải thật vào kho riêng của TEST.
 * Đọc lại bằng đúng phiên tải lên, kể cả khi RPC ghi phiếu đã bị chặn.
 */

const BUILDING = 'DEMO Toà A';
const FAKE_DEPOSIT_ID = '00000000-0000-4000-8000-00000000d0c0';

test('dialog-coc-gui-du-so-quy-anh-va-stk-sang-hai-rpc', async ({ page }) => {
  const errs = trackConsoleErrors(page);
  const proofs = await loginForProofs(page, 'deposit');
  await checkDepositDialog(page, proofs);
  expect(errs, 'console errors').toEqual([]);
});

type Proofs = Awaited<ReturnType<typeof loginForProofs>>;

async function verifyImage(page: Page, proofs: Proofs, kind: 'coc' | 'thuong', index: number) {
  const image = page.getByRole('img', { name: 'Đính kèm', exact: true }).nth(index);
  await expect(image).toBeVisible();
  await image.scrollIntoViewIfNeeded();
  const { signed, stored } = proofs.urls(kind);
  // Hai URL có thể được ký theo nhóm và hai thẻ ảnh có thể tải xong khác thứ tự.
  // Chỉ trả boolean cho Playwright, không để URL có token lọt vào báo cáo khi lỗi.
  await expect.poll(() => image.evaluate(async (img: HTMLImageElement, expected) => {
    if (!img.complete || !img.currentSrc) return false;
    try { await img.decode(); } catch { return false; }
    const src = new URL(img.currentSrc);
    return src.origin + src.pathname === expected.href && !!src.searchParams.get('token')
      && img.naturalWidth === expected.width && img.naturalHeight === 1;
  }, { href: signed, width: kind === 'coc' ? 1 : 2 }), {
    message: 'Ảnh ' + kind + ' phải mở đúng tệp trên giao diện',
  }).toBe(true);
  return stored;
}

async function checkDepositDialog(page: Page, proofs: Proofs) {
  const stamp = Date.now();
  const stk = `E2E${stamp}`.slice(0, 16);
  const bank = 'Vietcombank E2E';

  let depositPayload: Record<string, unknown> | null = null;
  let bonusPayload: Record<string, unknown> | null = null;

  // Chặn ĐÚNG hai lời gọi ghi; mọi request khác đi bình thường.
  await page.route('**/rest/v1/rpc/get_deposit_income_hold_v1',route=>route.fulfill({json:{hold:null}}));
  await page.route('**/rest/v1/rpc/create_deposit_income_v1', async (route) => {
    depositPayload = JSON.parse(route.request().postData() ?? '{}');
    const args=depositPayload as {p_row:{room_id:string;payer_name:string;amount:number};p_organization_id:string};
    const id='00000000-0000-4000-8000-00000000c0c0';
    const reservation={id,organization_id:args.p_organization_id,room_id:args.p_row.room_id,building_id:id,
      customer_id:null,customer_name:args.p_row.payer_name,customer_phone:null,customer_hint:args.p_row.payer_name,building_name:BUILDING,room_name:'DEMO',
      status:'HOLD',claim_status:'LIVE',revision:1,hold_until:null,intended_move_in_on:null,topup_due_on:null,deposit_target:null,notes:null,
      converted_contract_id:null,overdue:false,received_amount:args.p_row.amount,source_voucher_ids:[FAKE_DEPOSIT_ID],
      receipts:[{source_voucher_id:FAKE_DEPOSIT_ID,source_item_id:id,amount:args.p_row.amount,received:true,approval_status:'APPROVED',code:'PT-E2E',released:false}],
      created_at:'2026-01-01',updated_at:'2026-01-01',history:[]};
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ id: FAKE_DEPOSIT_ID, code: 'PT-E2E', approval_status: 'APPROVED',reservation_id:id,reservation }),
    });
  });
  await page.route('**/rest/v1/rpc/create_sale_bonus_from_deposit_with_reason_v1', async (route) => {
    bonusPayload = JSON.parse(route.request().postData() ?? '{}');
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ voucherId: FAKE_DEPOSIT_ID, code: 'PC-E2E', amount: 120000, note: '' }),
    });
  });

  await page.goto('/deposits');

  await page.getByRole('button', { name: 'Tạo đặt cọc' }).click();
  await expect(page.getByRole('heading', { name: 'Tạo phiếu cọc' })).toBeVisible();

  await page.getByRole('combobox', { name: 'Căn hộ *' }).click();
  await page.getByRole('option', { name: new RegExp(BUILDING) }).first().click();
  await page.getByRole('textbox',{name:'Người gửi'}).fill('Người gửi DEMO');
  await page.getByRole('button',{name:'Sau ngày phiếu 5 ngày'}).click();
  await page.getByRole('textbox', { name: 'Số tiền cọc *' }).fill('1500000');

  // Sổ quỹ giờ BẮT BUỘC — bỏ trống thì zod chặn, không RPC nào được gọi.
  await page.getByRole('combobox', { name: 'Sổ quỹ ghi cọc *' }).click();
  await page.getByRole('option').first().click();

  const fileInputs = page.locator('input[type="file"]');
  await expect(fileInputs).toHaveCount(2);
  await fileInputs.nth(0).setInputFiles(proofs.file('coc'));

  await page.getByRole('spinbutton', { name: 'Số tiền thưởng' }).fill('120000');
  await page.getByLabel(/Lý do \/ căn cứ số tiền thưởng Sale/).fill('Thưởng Sale theo thỏa thuận trong bài kiểm thử DEMO.');
  await page.getByRole('textbox', { name: 'Người nhận', exact: true }).fill(`E2E sale ${stamp}`);
  await page.getByRole('textbox', { name: 'STK người nhận' }).fill(stk);
  await page.getByRole('textbox', { name: 'Ngân hàng' }).fill(bank);
  await fileInputs.nth(1).setInputFiles(proofs.file('thuong'));

  // Chờ ảnh thứ hai lên xong: 2 thumbnail = 2 URL đã nằm trong state.
  await expect(page.getByRole('img', { name: 'Đính kèm' })).toHaveCount(2);
  const depositUrl = await verifyImage(page, proofs, 'coc', 0);
  const bonusUrl = await verifyImage(page, proofs, 'thuong', 1);

  await page.getByRole('button', { name: /^Tạo cọc & giữ chỗ$/ }).click();
  await expect
    .poll(() => (depositPayload && bonusPayload ? 'du' : 'thieu'), { timeout: 30_000 })
    .toBe('du');

  // ── Phiếu cọc: sổ quỹ người dùng chọn + ảnh, không còn tự đoán sổ.
  const request=depositPayload as unknown as {p_row:Record<string,unknown>;p_terms:Record<string,unknown>;p_organization_id:string};
  expect(request.p_organization_id).toBe('dddd0000-0000-4000-8000-000000000001');
  const dep=request.p_row;
  expect(dep.payer_name).toBe('Người gửi DEMO');
  expect(request.p_terms.topup_due_on).toBeTruthy();
  expect(dep.account_id, 'phiếu cọc phải mang sổ quỹ đã chọn').toBeTruthy();
  expect(dep.attachments, 'chỉ ảnh cọc đi vào phiếu cọc').toEqual([depositUrl]);

  // ── Phiếu thưởng: người nhận và ảnh đi đúng tham số của RPC, không kèm sổ quỹ.
  const bon = bonusPayload as unknown as Record<string, unknown>;
  expect(bon.p_deposit_voucher_id, 'thưởng phải neo vào phiếu cọc vừa tạo').toBe(FAKE_DEPOSIT_ID);
  expect(bon.p_account_number, 'STK người nhận').toBe(stk);
  expect(bon.p_bank, 'ngân hàng người nhận').toBe(bank);
  expect(bon.p_account_id ?? null, 'phiếu thưởng chưa chọn sổ').toBeNull();
  expect(bon.p_attachments, 'chỉ ảnh thưởng đi vào phiếu thưởng').toEqual([bonusUrl]);
}
