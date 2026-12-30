import { expect, test, type Page } from "@playwright/test";
import { login, trackConsoleErrors } from "./auth";

/**
 * Kiểm tra bản THIẾT KẾ LẠI trang Báo cáo Lợi Nhuận (desktop):
 * dải hero xanh (thương hiệu + bước tháng + tab pill + KPI + chip cảnh báo),
 * sổ 2 cột Thu/Chi kiểu mới, và bảng chốt theo quyền trên cả hai kích thước màn hình.
 *
 * Chạy trên build LOCAL (vite preview) khi thay đổi chưa deploy:
 *   FLEET_BASE_URL=http://localhost:4173 npx playwright test specs/profit-hub-redesign.spec.ts
 */

const ROUTE = "/reports/finance/profit-distribution";
const WRITE_RPCS = new Set([
  "profit_close_v2", "profit_reclose_v2", "profit_unlock_v2", "profit_reset_checked_v2", "profit_reset_v2",
  "landlord_settlement_close_v1", "landlord_settlement_reopen_v1", "profit_close_mark_v1",
  "profit_alert_rule_save_v1",
]);

async function openHub(page: Page) {
  await login(page, "chunha");
  await page.setViewportSize({ width: 1440, height: 950 });
  await page.goto(ROUTE);
  await expect(page.locator(".ph-hero")).toBeVisible({ timeout: 45_000 });
  // Hero dựng ngay cả khi quyền chưa tải xong (tab rỗng) → chờ tab thật xuất hiện.
  await expect(page.getByRole("tab").first()).toBeVisible({ timeout: 45_000 });
}

async function checkFeeBreakdown(page: Page) {
  // Mọi tháng có nhà thật đều xem được chi tiết, kể cả khi chưa có phiếu hoặc không có cảnh báo.
  const chips = page.locator("button.ph-chip");
  const review = chips.filter({ hasText: /^(Chưa kiểm đủ|Nên đối chiếu|Chưa ghi nhận|Chưa đến lịch|Chi tiết phí theo tòa)/ });
  await expect(review).toBeVisible({ timeout: 45_000 });
  await review.click();
  const panel = page.getByRole("dialog").filter({ hasText: "Đối chiếu từng khoản" });
  await expect(panel).toBeVisible();
  const first = panel.locator("details").first();
  await expect(first.locator("summary")).toHaveText(/· \d+ phiếu ·/);
  if (!(await first.evaluate(el => el.hasAttribute("open")))) await first.locator("summary").click();
  await expect(first.locator("dt")).toHaveText(["Đã lập", "Tính chi phí", "Đã chi"]);
  await expect(first.locator("dd").first()).toBeVisible();
  // Chỉ kiểm dữ liệu mà trang đã cho thấy. Không tạo thêm phiếu để ép phát sinh nghi trùng.
  const details = await panel.locator("details").evaluateAll(items => items.map(item => ({
    count: Number(item.querySelector("summary")?.textContent?.match(/· (\d+) phiếu ·/)?.[1]),
    vouchers: item.querySelectorAll("li").length,
    flagged: item.querySelectorAll("li strong").length,
    withPeriods: Array.from(item.querySelectorAll("li:has(strong)")).filter(v => v.textContent?.includes("Kỳ gốc")).length,
  })));
  for (const item of details) {
    expect(item.vouchers).toBe(item.count);
    expect(item.flagged).not.toBe(1);
    expect(item.withPeriods).toBe(item.flagged);
  }
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  const suspectCount = details.filter(item => item.flagged > 0).length;
  const duplicate = chips.filter({ hasText: /^Nghi trùng:/ });
  await expect(duplicate).toHaveCount(suspectCount ? 1 : 0);
  if (suspectCount) {
    await duplicate.click();
    const warning = page.getByRole("dialog").filter({ hasText: "Nghi trùng chứng từ" });
    await expect(warning.locator("details")).toHaveCount(suspectCount);
    await expect(warning.locator("details").first().locator("li strong").nth(1)).toBeVisible();
    await page.keyboard.press("Escape");
  }
}

test("hero + sổ 2 cột dựng đúng hệ thiết kế mới", async ({ page }) => {
  const errors = trackConsoleErrors(page);
  await openHub(page);

  // Hero: thương hiệu + breadcrumb phụ
  await expect(page.locator(".ph-brand__title")).toHaveText("Báo cáo Lợi Nhuận");
  await expect(page.locator(".ph-brand__sub")).toHaveText("Báo cáo Tài chính → Lợi nhuận");

  // Nền tối của hero đúng gradient xanh đậm của mock.
  const heroBg = await page
    .locator(".ph-hero")
    .evaluate((el) => getComputedStyle(el).backgroundImage);
  expect(heroBg).toContain("rgb(12, 59, 42)");

  // Bộ lọc kỳ nằm TRÊN hero (không còn trong thân trang).
  await expect(page.locator(".ph-stepper")).toBeVisible();
  const monthLabel = page.locator(".ph-stepper__select");
  const before = (await monthLabel.textContent())?.trim();
  await page.locator(".ph-stepper__btn").first().click();
  await expect(monthLabel).not.toHaveText(before ?? "", { timeout: 15_000 });
  await page.locator(".ph-stepper__btn").last().click();
  await expect(monthLabel).toHaveText(before ?? "", { timeout: 15_000 });

  // Dải KPI: Doanh thu − Chi phí = Lợi nhuận + cột 6 tháng.
  await expect(page.locator(".ph-kpi__label", { hasText: "Doanh thu" })).toBeVisible();
  await expect(page.locator(".ph-kpi__label", { hasText: "Chi phí" })).toBeVisible();
  await expect(page.locator(".ph-kpi__label", { hasText: "Lợi nhuận 6 tháng" })).toBeVisible();
  expect(await page.locator(".ph-spark__bar").count()).toBe(6);
  expect(await page.locator(".ph-op").count()).toBe(2);

  // Chip kiểm chứng luôn có (OK / lệch / đang tải).
  await expect(page.locator(".ph-chip--push")).toBeVisible();

  // Sổ 2 cột + chú thích màu.
  await expect(page.locator(".ph-panel--income .ph-panel__name")).toHaveText("Khoản thu");
  await expect(page.locator(".ph-panel--expense .ph-panel__name")).toHaveText("Khoản chi");
  await expect(page.locator(".ph-legend__item:has(.ph-legend__sw)")).toHaveText([
    "Phòng trống / thanh lý", "Thiếu hoá đơn", "Chi cố định chưa có phiếu",
    "HĐ tháng đầu còn thiếu", "HĐ không đủ ngày / đã đủ",
  ]);
  await expect(page.locator(".ph-panel--income .ph-row").first()).toBeVisible();

  // Thanh kiểm chứng vẫn còn (bản chi tiết) và chip cuộn tới được.
  await expect(page.locator("#ph-verify")).toBeAttached();

  // Chờ dữ liệu thật (hết skeleton) rồi mới chụp — org DEMO có phiếu tháng này.
  await expect(page.locator(".ph-panel--income .ph-row__desc").first()).toBeVisible({
    timeout: 60_000,
  });
  await checkFeeBreakdown(page);
  expect(errors, `console errors: ${errors.join(" | ")}`).toEqual([]);
});

test("màn 1280 vẫn giữ sổ 2 cột và không tràn ngang", async ({ page }) => {
  await login(page, "chunha");
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(ROUTE);
  await expect(page.getByRole("tab").first()).toBeVisible({ timeout: 45_000 });
  await expect(page.locator(".ph-panel--income .ph-row__desc").first()).toBeVisible({
    timeout: 60_000,
  });

  const [incomeBox, expenseBox] = await Promise.all([
    page.locator(".ph-panel--income").boundingBox(),
    page.locator(".ph-panel--expense").boundingBox(),
  ]);
  // Cùng hàng ⇒ 2 cột (không rơi xuống dòng dưới).
  expect(Math.abs((incomeBox?.y ?? 0) - (expenseBox?.y ?? 1))).toBeLessThan(4);

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test("chuyển các tab báo cáo và giữ tháng Dự kiến khi quay lại", async ({ page }) => {
  const errors = trackConsoleErrors(page);
  await openHub(page);
  await expect(page.getByRole("tab", { name: "Dự kiến", exact: true })).toBeVisible({ timeout: 30_000 });

  // Chấm "•" của tab nhạy cảm là aria-hidden → tên khả truy cập KHÔNG có nó.
  const labels = await page.getByRole("tab").evaluateAll((els) =>
    els.map((el) => (el.getAttribute("aria-label") ?? el.textContent ?? "").replace(/\s*•\s*$/, "").trim()),
  );
  expect(labels.length).toBeGreaterThanOrEqual(4);
  expect(labels).not.toContain("Chốt LN tháng");
  expect(labels).toContain("BC Doanh Thu Chi Phí");
  expect(labels).toContain("Cổ đông & tỷ lệ");
  expect(labels).toContain("Dự kiến");

  let selectedMonth = "";
  for (const label of labels) {
    const tab = page.getByRole("tab", { name: label, exact: true });
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    const panel = page.getByRole("tabpanel", { name: label, exact: true });
    await expect(panel).toBeVisible();
    if (label === "Dự kiến") {
      const month = panel.getByLabel("Tháng báo cáo");
      if (process.env.FLEET_PROFIT_DEMO === "1") {
        const holderId = process.env.FLEET_PROFIT_SHAREHOLDER_ID;
        if (!holderId) throw new Error("Thiếu cổ đông của lượt kiểm TEST");
        await panel.getByLabel("Cổ đông").selectOption(holderId);
      }
      const [year, monthNumber] = (await month.inputValue()).split("-").map(Number);
      selectedMonth = new Date(Date.UTC(year, monthNumber - 2, 1)).toISOString().slice(0, 7);
      await month.fill(selectedMonth);
      await expect(panel.getByText("Góp theo nhà", { exact: true }).or(
        panel.getByText(/^Chưa có nhà góp vốn thuộc diện chốt chung trong phạm vi được xem\./),
      )).toBeVisible({ timeout: 30_000 });
      if (process.env.FLEET_PROFIT_DEMO === "1") {
        const house = panel.locator("summary.forecast-row").filter({ hasText: "E2E-profit-" });
        await expect(house).toHaveCount(1);
        await expect(house.locator(":scope > span[title]:not([role])")).toHaveCount(4);
        await expect(house.getByText("Được chia", { exact: true }).locator("..")).toHaveAttribute("title", /^10\.000\s₫$/);
      }
      continue;
    }
    await expect(page.locator(".ph-kpis .ph-kpi").first()).toBeVisible({ timeout: 30_000 });
    await expect(
      page.locator('[role="tabpanel"]:not([hidden]) .ph-card, [role="tabpanel"]:not([hidden]) .ph-panel').first(),
    ).toBeVisible({ timeout: 30_000 });
    await page.waitForLoadState("networkidle").catch(() => {});
  }

  await page.getByRole("tab", { name: "Dự kiến", exact: true }).click();
  await expect(page.getByLabel("Tháng báo cáo")).toHaveValue(selectedMonth);
  expect(errors, `console errors: ${errors.join(" | ")}`).toEqual([]);
});

for (const width of [1440, 390]) {
  test(`Xem trước chốt trong Báo cáo thu chi ở ${width}px, không ghi`, async ({ page }, testInfo) => {
    const errors = trackConsoleErrors(page);
    const writes: string[] = [];
    page.on("request", request => {
      const rpc = new URL(request.url()).pathname.match(/\/rpc\/([^/]+)\/?$/)?.[1];
      if (rpc && WRITE_RPCS.has(rpc)) writes.push(rpc);
    });
    await login(page, "chunha");
    await page.setViewportSize({ width, height: 900 });
    await page.goto(ROUTE + "?tab=report");
    const trigger = page.getByRole("button", { name: "Chốt lợi nhuận tháng", exact: true });
    await expect(trigger).toBeVisible({ timeout: 45_000 });
    await trigger.click();
    const panel = page.locator("#profit-month-close");
    await expect(panel).toBeVisible();
    // Mở ra là danh sách nhà. Máy tính hiện sẵn nhà đầu tiên cần xử lý, điện thoại bấm vào nhà mới sang trang của nhà đó.
    const filters = panel.getByRole("group", { name: "Lọc nhà theo trạng thái" });
    await expect(filters).toBeVisible({ timeout: 45_000 });
    await expect(panel.getByText("Đang kiểm tra", { exact: true })).toHaveCount(0, { timeout: 45_000 });
    await expect(panel.getByText(/Chưa tải được các mục đã xác nhận/)).toHaveCount(0);
    await expect(panel.getByText(/sổ quỹ chưa chốt/i)).toHaveCount(0);
    const noOverflow = async (name: string) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
      await page.screenshot({ path: testInfo.outputPath(name + "-" + width + ".png") });
    };
    await filters.scrollIntoViewIfNeeded();
    await noOverflow("danh-sach-nha");
    const house = panel.getByRole("region", { name: /^Chốt lợi nhuận / });
    if (width === 390) {
      await expect(house).toBeHidden();
      await panel.locator(".pc-house").first().click();
    }
    await expect(house).toBeVisible();
    await expect(house.getByText("Lợi nhuận sau lương", { exact: true })).toBeVisible();
    await noOverflow("tung-nha");
    if (width === 390) {
      await house.getByRole("button", { name: "Về danh sách nhà" }).click();
      await expect(house).toBeHidden();
    }
    await panel.getByRole("button", { name: "Bảng số", exact: true }).click();
    await expect(panel.getByRole("checkbox", {name:"Chọn tất cả nhà"})).toBeVisible();
    await expect(panel.getByText("Chuyển kỳ sau", { exact: true })).toHaveCount(0);
    const heading = panel.getByRole("heading", { name: /^Chốt lợi nhuận · / });
    const period = (await heading.innerText()).split(" · ")[1];
    const [month, year] = period.split("/").map(Number);
    const previous = new Date(Date.UTC(year, month - 2, 1));
    const previousMonth = previous.toISOString().slice(0, 7);
    const previousLabel = previousMonth.slice(5) + "/" + previousMonth.slice(0, 4);

    // Bỏ một nhà đang chọn (có thể kéo theo cả nhóm lương), ghi nhận đúng tập còn lại.
    const rows = panel.locator("tbody").getByRole("checkbox", { name: /^Chọn / });
    const selected = panel.locator("tbody").getByRole("checkbox", { name: /^Chọn /, checked: true });
    const selection = () => selected.evaluateAll(nodes => nodes.map(n => n.getAttribute("aria-label")).sort());
    const before = await selection();
    expect(before.length).toBeGreaterThan(0);
    await selected.first().click();
    await expect(rows.first()).toBeVisible();
    const picked = await selection();
    expect(picked.length).toBeLessThan(before.length);
    const reasons = panel.getByRole("textbox", { name: /^Lý do điều chỉnh / });
    const draft = reasons.first();
    if (picked.length) await draft.fill("Kiểm tra nháp theo kỳ");
    if (width === 390) {
      await page.getByRole("button", { name: "Lọc", exact: true }).click();
      await page.getByRole("button", { name: /Phân bổ theo kỳ áp dụng/ }).click();
      await page.getByRole("button", { name: "Xong", exact: true }).click();
    } else {
      await page.locator("#accrual-mode").click();
    }
    await expect(panel.getByText(/^Chốt đủ thu và chi/)).toBeVisible({ timeout: 45_000 });
    await expect(heading).toHaveText("Chốt lợi nhuận · " + period);
    await expect(rows.first()).toBeVisible();
    expect(await selection()).toEqual(picked);
    if (picked.length) await expect(draft).toHaveValue("Kiểm tra nháp theo kỳ");

    if (width === 390) {
      await page.getByRole("button", { name: period, exact: true }).click();
      if (month === 1) await page.getByRole("button", { name: "Năm trước" }).click();
      await page.getByRole("button", { name: "Tháng " + (previous.getUTCMonth() + 1), exact: true }).click();
    } else {
      await page.getByRole("button", { name: "Tháng trước", exact: true }).click();
    }
    await expect(heading).toHaveText("Chốt lợi nhuận · " + previousLabel, { timeout: 45_000 });
    // Sang kỳ khác thì bảng chốt dựng lại từ danh sách nhà.
    await expect(filters).toBeVisible({ timeout: 45_000 });
    await panel.getByRole("button", { name: "Bảng số", exact: true }).click();
    await expect(rows.first()).toBeVisible();
    expect(await reasons.evaluateAll(inputs => inputs.map(input => (input as HTMLInputElement).value)))
      .not.toContain("Kiểm tra nháp theo kỳ");
    await page.getByRole("button", {name:"Thu gọn bảng chốt"}).click();
    await expect(panel).toBeHidden();
    await trigger.click();
    await expect(panel).toBeVisible();
    // Fixture sổ lợi nhuận chỉ tạo nhà thuê. Kiểm liên kết khi kỳ này có nhà vận hành được phép xem.
    const operated = panel.getByText("Quyết toán riêng, không chốt ở đây", { exact: true });
    if (await operated.count()) {
      const link = panel.getByRole("link", { name: "Xem quyết toán vận hành", exact: true }).first();
      await expect(link).toBeVisible();
      const name = (await link.locator("..").locator("span").innerText()).split(" · ")[0];
      const target = new URL((await link.getAttribute("href"))!, page.url());
      expect(target.pathname).toBe("/reports/finance/quyet-toan-van-hanh");
      expect(target.searchParams.get("building")).toBeTruthy();
      expect(target.searchParams.get("month")).toBe(previousMonth);
      await link.click();
      await expect(page).toHaveURL(target.href);
      await expect(page.getByTestId("settlement-building-picker")).toContainText(name);
      await expect(page.getByTestId("settlement-month-label")).toHaveText(
        new RegExp("^T(?:háng )?" + (previous.getUTCMonth() + 1) + "/" + previous.getUTCFullYear() + "$"),
      );
    } else {
      testInfo.annotations.push({ type: "fixture", description: "Kỳ này không có nhà vận hành để kiểm liên kết." });
    }
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
}
