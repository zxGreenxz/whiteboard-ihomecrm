import { test, expect, type Page } from "@playwright/test";
import { login, trackConsoleErrors } from "./auth";

const routes = [
  ["general", "/settings/categories", "Tìm danh mục"],
  ["asset-types", "/settings/categories/asset-types", "Tìm loại tài sản"],
  ["suppliers", "/settings/categories/suppliers", "Tìm nhà cung cấp"],
  ["asset-movements", "/assets?tab=movements", "Lịch sử di chuyển tài sản"],
  ["asset-maintenance", "/assets?tab=maintenance", "Lịch sử sửa chữa tài sản"],
  ["bank-accounts", "/finance/cashbooks?tab=ngan-hang", "Tìm sổ ngân hàng"],
] as const;

async function noOverflow(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
}

for (const width of [390, 1366]) {
  test("six category links, filtering and navigation at " + width, async ({ page }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const errors = trackConsoleErrors(page);
    const failures: number[] = [];
    page.on("response", response => {
      if (/\/rest\/v1\/(accounts|assets|asset_categories|suppliers|asset_maintenance|asset_movements)\?/.test(response.url()) && !response.ok()) failures.push(response.status());
    });
    await login(page, "chunha");
    for (const [path, canonical, label] of routes) {
      await page.goto("/settings/categories/" + path);
      await expect.poll(() => new URL(page.url()).pathname + new URL(page.url()).search).toBe(canonical);
      if (path.startsWith("asset-m")) {
        await expect(page.getByRole("heading", { name: label, exact: true })).toBeVisible();
        await page.getByPlaceholder("Tìm theo tên, mã tài sản").fill("E2E-asset-none");
        await page.getByRole("button", { name: "Xóa bộ lọc" }).click();
        await expect(page.getByPlaceholder("Tìm theo tên, mã tài sản")).toHaveValue("");
      } else {
        await expect(page.getByLabel(label, { exact: true })).toBeVisible();
        if (path === "general") {
          await page.getByLabel(label).fill("sua chua");
          await expect(page.locator('main a[href="/assets?tab=maintenance"]')).toBeVisible();
          await expect(page.locator('main a[href="/settings/categories/general"]')).toHaveCount(0);
        }
        if (path === "bank-accounts") {
          await expect(page.getByRole("status").filter({ hasText: /sổ quỹ|sổ phù hợp/ }).first()).toBeVisible();
        }
        if (path === "asset-types" || path === "suppliers") {
          const noun = path === "asset-types" ? "loại tài sản" : "nhà cung cấp";
          await expect(page.getByRole("status").filter({ hasText: new RegExp(noun) }).first()).toBeVisible();
          await page.getByRole("button", { name: "Thêm " + noun }).click();
          await page.getByRole("dialog").getByRole("button", { name: "Lưu", exact: true }).click();
          await expect(page.getByText("Vui lòng nhập tên.")).toBeVisible();
          await noOverflow(page);
          await page.getByRole("button", { name: "Hủy", exact: true }).click();
        }
      }
      await noOverflow(page);
    }
    await page.goto("/assets?tab=movements");
    await page.locator('nav[aria-label="Các mục tài sản"] a[href*="maintenance"]').click();
    await expect(page.getByRole("heading", { name: "Lịch sử sửa chữa tài sản" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: "Lịch sử sửa chữa tài sản" })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("heading", { name: "Lịch sử di chuyển tài sản" })).toBeVisible();
    expect(errors).toEqual([]);
    expect(failures).toEqual([]);
  });
}
