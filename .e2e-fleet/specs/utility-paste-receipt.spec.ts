// =============================================================================
// Dán ảnh chứng từ (Ctrl+V) trên trang Thu tiền → Đóng tiền theo kỳ.
//
// Bug gốc (user báo 28/07/2026): panel desktop và sheet trong khung điện thoại
// cùng mount useUtilityPayState → 2 listener 'paste'; instance đăng ký trước
// (sheet) nuốt event trong khi key của nó rỗng, nên dán ở bảng desktop luôn ra
// toast "Chạm vào ô Số tiền…". Nay đích dán là biến module (owner+key) và
// hover thắng focus.
//
// Chỉ chạy trên TEST với chủ phiên DEMO đã xác minh. Tải ảnh thật, không bấm Đóng tiền.
// =============================================================================

import { test, expect, type Page } from '@playwright/test';
import { cleanupProofs, loginForProofs } from '../support/test-proof-uploads';
import { trackConsoleErrors } from './auth';
import { cleanupUtilityMeters, meterRows, openFeeTable, openTestUtilityMeters } from '../support/utility-test-meters';

test.afterEach(cleanupProofs);
test.afterEach(cleanupUtilityMeters);

type Proofs = Awaited<ReturnType<typeof loginForProofs>>;

/** Dán một ảnh có dấu riêng cho lượt kiểm (ClipboardEvent + DataTransfer). */
async function pasteImage(page: Page, proofs: Proofs) {
  const file = proofs.file('receipt');
  await page.evaluate(({ b64, name }) => {
    const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], name, { type: 'image/png' }));
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, { b64: file.buffer.toString('base64'), name: file.name });
}

/**
 * Mở panel desktop "Đóng tiền theo kỳ" rồi CHUYỂN sang Điện & Nước — đúng
 * đường user đi. Thứ tự mount này mới lộ bug: sheet trong khung điện thoại
 * mount hook trước, bảng desktop mount sau nên listener 'paste' của nó xếp sau.
 */
/** Dòng chưa đóng đầu tiên trong bảng desktop (còn nút camera). */
function firstUnpaidRow(page: Page) {
  return meterRows(page).first();
}

test('dien-nuoc: re chuot vao dong roi Ctrl+V dinh dung dong do', async ({ page }) => {
  const errs = trackConsoleErrors(page);
  const proofs = await loginForProofs(page, 'utility');
  await openTestUtilityMeters(page);

  const row = firstUnpaidRow(page);
  await expect(row).toBeVisible();
  const attachBtn = row.locator('.ud-attach');
  await expect(attachBtn).not.toHaveClass(/has/);

  // Chỉ RÊ CHUỘT (không bấm gì) rồi dán — đúng thao tác user mô tả.
  await row.hover();
  await pasteImage(page, proofs);

  // Không được ra toast nhắc nữa; phải upload thật và nút ảnh sáng lên.
  await expect(page.getByText('Đã đính kèm ảnh phiếu')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Đưa chuột vào dòng cần đính ảnh')).toHaveCount(0);
  await expect(attachBtn).toHaveClass(/has/);

  expect(errs, 'console errors').toEqual([]);
  expect(proofs.count()).toBe(1);
});

test('dien-nuoc: khong nham dong — dan vao dung dong dang hover', async ({ page }) => {
  const proofs = await loginForProofs(page, 'utility');
  await openTestUtilityMeters(page);

  const rows = meterRows(page);
  await expect(rows).toHaveCount(2);

  // Bấm ô Số tiền dòng 1 (đặt focus target), rồi rê chuột sang dòng 2 và dán:
  // hover phải THẮNG focus.
  const row1 = rows.nth(0);
  const row2 = rows.nth(1);
  await row1.locator('.ud-amt').click();
  await row2.hover();
  await pasteImage(page, proofs);

  await expect(page.getByText('Đã đính kèm ảnh phiếu')).toBeVisible({ timeout: 30_000 });
  await expect(row2.locator('.ud-attach')).toHaveClass(/has/);
  await expect(row1.locator('.ud-attach')).not.toHaveClass(/has/);
  expect(proofs.count()).toBe(1);
});

test('tien-nha (GRID): re chuot vao dong roi Ctrl+V cung dinh duoc anh', async ({ page }) => {
  const errs = trackConsoleErrors(page);
  const proofs = await loginForProofs(page, 'utility');
  await openFeeTable(page, 'Tiền nhà');

  const row = page.locator('.ptt-panel .ud-table tbody tr').filter({ has: page.locator('.ud-attach') }).first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.hover();
  await pasteImage(page, proofs);

  await expect(page.getByText('Đã tải ảnh 100%. Bấm Đóng tiền để lưu phiếu.', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(row.locator('.ud-attach')).toHaveClass(/has/);
  expect(errs, 'console errors').toEqual([]);
  expect(proofs.count()).toBe(1);
});

test('sheet khung dien thoai: dan anh cung an dung the dang hover', async ({ page }) => {
  const proofs = await loginForProofs(page, 'utility');
  await openTestUtilityMeters(page); // bảng desktop mở sẵn ở Điện & Nước

  // Bấm ô Số tiền BÊN DESKTOP trước (đặt focus target ở instance panel), rồi
  // rê chuột sang thẻ trong khung điện thoại — instance sheet phải giành lại.
  await firstUnpaidRow(page).locator('.ud-amt').click();
  await page.locator('.tt-phone-col .ptt-m-ovrow', { hasText: 'Điện & Nước' }).locator('.ptt-go').click();
  const card = meterRows(page, true).first();
  await expect(card).toBeVisible({ timeout: 30_000 });

  await card.hover();
  await pasteImage(page, proofs);

  await expect(page.getByText('Đã đính kèm ảnh phiếu')).toBeVisible({ timeout: 30_000 });
  await expect(card.locator('.ub-attach')).toHaveClass(/has/);
  // Dòng desktop vừa bấm KHÔNG được ăn ảnh.
  await expect(firstUnpaidRow(page).locator('.ud-attach')).not.toHaveClass(/has/);
  expect(proofs.count()).toBe(1);
});

test('dien-nuoc: khong nham dong nao thi nhac 1 lan duy nhat', async ({ page }) => {
  const proofs = await loginForProofs(page, 'utility');
  await openTestUtilityMeters(page);

  // Chuột ở góc trên (ngoài mọi dòng) → chưa có đích.
  await page.mouse.move(2, 2);
  await pasteImage(page, proofs);

  const hint = page.getByText('Đưa chuột vào dòng cần đính ảnh');
  await expect(hint.first()).toBeVisible();
  // 2 instance (panel desktop + sheet mobile) cùng nghe → chỉ MỘT toast.
  await expect(hint).toHaveCount(1);
  expect(proofs.count()).toBe(0);
});
