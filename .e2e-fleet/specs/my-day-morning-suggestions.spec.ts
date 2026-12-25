import { expect, test, type Route } from "@playwright/test";
import { credentials, laWebTest, trackConsoleErrors } from "./auth";

const base = (process.env.FLEET_BASE_URL ?? "").replace(/\/$/, "");
const rpc = (name: string) => "**/rest/v1/rpc/" + name + "*";
const json = (route: Route, value: unknown) =>
  route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(value),
  });

// Đăng nhập TEST. Các quyết định về gợi ý và thay đổi tùy chọn chỉ ở trong trình duyệt.
// scripts/tests/test-hom-nay-ai-live.sql kiểm quyền và dữ liệu thật của hàm trong ROLLBACK.
for (const width of [390, 1366]) {
  test("Hôm nay · gợi ý chờ người bấm, tự tạo và tạo nhanh · " + width, async ({ page }) => {
    expect(laWebTest(), "Chỉ đăng nhập trên TEST").toBe(true);
    await page.setViewportSize({ width, height: 844 });
    const errors = trackConsoleErrors(page);
    page.on("pageerror", (e) => errors.push(e.message));
    const actor = credentials("quanly");
    const seen: string[] = [];
    const suggestions = ["Kiểm tra van nước", "Sửa đèn hành lang", "Hẹn lại khách", "Giải đáp phí xe"].map(
      (title, i) => ({
        id: "s" + i,
        title,
        account: "Nick TEST",
        contact_alias: i === 1 ? "Khách Thử - 101 - Toà thử" : null,
        source_day: "2026-12-18",
        reason: "Khách cần phản hồi trong buổi sáng",
        building_id: i === 1 ? "b1" : null,
        room: i === 1 ? "101" : null,
        source_kind: i === 1 ? "voice" : "text",
        state: "new",
        job: null as string | null,
      }),
    );
    await page.route(rpc("set_my_ui_preference"), (route) => json(route, true));
    await page.route(rpc("work_ai_unread_v1"), (route) =>
      json(route, suggestions.filter((s) => s.state === "new").length),
    );
    await page.route(rpc("work_ai_board_v1"), (route) =>
      json(route, {
        owner: false,
        revision: 1,
        settings: { timeline: true, zalo: true, photos: true },
        accounts: [
          {
            id: "qa1",
            name: "Nick TEST",
            status: "connected",
            mine: true,
            manager: "m",
          },
        ],
        buildings: [{ id: "b1", name: "Toà thử" }],
        people: [],
        reviews: [],
        stats: [],
        suggestions,
      }),
    );
    await page.route(rpc("work_ai_action_v1"), async (route) => {
      const { p_action: action, p_options: opts } = route.request().postDataJSON();
      seen.push(action + "/" + opts.id);
      const item = suggestions.find((s) => s.id === opts.id);
      if (!item || item.state !== "new") return route.fulfill({ status: 409, json: { code: "PT409" } });
      if (action === "create" && opts.id === "s1" && opts.building === "b1") {
        item.state = "created";
        item.job = "j1";
        return json(route, { ok: true, job: item.job });
      }
      if (action === "confirmed" && opts.id === "s0" && Object.keys(opts).length === 1) {
        item.state = "confirmed";
        return json(route, { ok: true, confirmed: true });
      }
      if (action === "ignored" && opts.id === "s3" && opts.reason === "Trùng việc") {
        item.state = "ignored";
        return json(route, { ok: true });
      }
      return route.fulfill({ status: 400, json: { code: "22023" } });
    });
    await page.goto(base + "/login");
    await page
      .getByRole("textbox", { name: "Tài Khoản" })
      .fill(process.env.FLEET_EMAIL_QUANLY || actor.email);
    await page.getByRole("textbox", { name: "Mật khẩu" }).fill(actor.pass);
    await page.getByRole("button", { name: "Đăng nhập" }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/login"), {
      timeout: 45000,
    });
    await page.goto(base + "/my-day");
    const card = (name: string) => page.getByRole("article", { name, exact: true });
    const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    const hand = card("Kiểm tra van nước");
    await expect(hand).toBeVisible({ timeout: 30000 });
    await expect(page.getByRole("button", { name: "Tạo nhanh", exact: true })).toHaveCount(3);
    await expect(card("Giải đáp phí xe")).toHaveCount(0);
    expect(await fits()).toBe(true);
    await test.info().attach("Gợi ý " + width, {
      body: await hand.screenshot(),
      contentType: "image/png",
    });
    await hand.getByText("Xác nhận đã tạo").click();
    await hand.getByText("Quay lại").click();
    expect(seen).toEqual([]);
    await hand.getByText("Xác nhận đã tạo").click();
    await hand.getByText("Đúng, tôi đã tạo").click();
    await expect(hand).toHaveCount(0);
    await expect(card("Giải đáp phí xe")).toBeVisible();
    expect(seen).toEqual(["confirmed/s0"]);
    const quick = card("Sửa đèn hành lang");
    await expect(quick.getByText("Khách Zalo Khách Thử - 101 - Toà thử", { exact: true })).toBeVisible();
    await test.info().attach("Tên gợi nhớ " + width, {
      body: await quick.screenshot(),
      contentType: "image/png",
    });
    await expect(quick.getByText("Toà thử · Phòng 101")).toBeVisible();
    await expect(quick.getByText(/Tin thoại ngày/)).toBeVisible();
    await expect(quick.getByLabel("Chọn toà nếu có")).toHaveCount(0);
    await quick.getByText("Tạo nhanh", { exact: true }).click();
    await expect(quick).toHaveCount(0);
    await page.getByRole("link", { name: /Gợi ý từ Zalo.*2 đang chờ/ }).click();
    await expect(page.getByText("Đã tự tạo · Kiểm tra van nước")).toBeVisible();
    await expect(page.getByText("Đã tạo nhanh · Sửa đèn hành lang")).toBeVisible();
    await expect(page.getByText("Khách Thử - 101 - Toà thử")).toHaveCount(0);
    const ignored = card("Giải đáp phí xe");
    await ignored.getByText("Bỏ qua", { exact: true }).click();
    await expect(ignored.getByText("Xác nhận bỏ qua")).toBeDisabled();
    await ignored.getByLabel("Lý do bỏ qua").selectOption({ label: "Trùng việc" });
    await ignored.getByText("Xác nhận bỏ qua").click();
    await expect(ignored).toHaveCount(0);
    await expect(card("Hẹn lại khách")).toBeVisible();
    await expect(page.getByRole("button", { name: "Cài đặt", exact: true })).toHaveCount(0);
    expect(await fits()).toBe(true);
    expect(seen).toEqual(["confirmed/s0", "create/s1", "ignored/s3"]);
    expect(errors).toEqual([]);
  });
}
