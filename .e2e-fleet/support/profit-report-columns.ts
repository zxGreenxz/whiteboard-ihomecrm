import { expect, type Page } from '@playwright/test';

export async function showReportRoomNames(page: Page) {
  await page.getByRole('button', { name: 'Hiển thị cột' }).click();
  const room = page.getByRole('checkbox', { name: 'Phòng', exact: true });
  // Pin the column, including after a reversal changes the report's automatic layout.
  if (await room.isChecked()) await room.uncheck();
  await room.check();
  await expect(room).toBeChecked();
  await page.keyboard.press('Escape');
}
