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
    const photo = {
      id: "photo1",
      day: "2026-12-18",
      name: "Quản lý TEST",
      actor: "m",
      state: "done",
      kind: "photo",
      building: "Toà thử",
      area: "Hành lang",
      feedback: null,
      manager_feedback: null as "agree" | "wrong" | null,
      manager_note: null as string | null,
      redo: null,
      image: null,
      answer: { verdict: "redo", note: "Cần lau lại sàn hành lang." },
      metrics: null,
    };
    const suggestions = ["Kiểm tra van nước", "Sửa đèn hành lang", "Hẹn lại khách", "Giải đáp phí xe"].map(
      (title, i) => ({
        id: "s" + i,
        title,
        account: "Nick TEST",
        contact_alias: i === 1 ? "Khách Thử - 101 - Toà thử" : null,
        source_day: "2026-12-18",
        reported_at: null as string | null,
        resolved_at: null as string | null,
        reason: "Khách cần phản hồi trong buổi sáng",
        building_id: i === 1 ? "b1" : null,
        room: i === 1 ? "101" : null,
        source_kind: i === 1 ? "voice" : "text",
        state: "new",
        job: null as string | null,
      }),
    );
    await page.route(rpc("set_my_ui_preference"), (route) => json(route, true));
    await page.route(rpc("work_ai_pending_photos_v1"), (route) =>
      json(route, photo.manager_feedback || photo.manager_note ? 0 : 1),
    );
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
        reviews: [photo],
        stats: [],
        suggestions,
      }),
    );
    await page.route(rpc("work_ai_action_v1"), async (route) => {
      const { p_action: action, p_options: opts } = route.request().postDataJSON();
      seen.push(action + "/" + opts.id);
      if (action === "photo_feedback" && opts.id === photo.id && Object.keys(opts).length === 2) {
        if (opts.vote === "agree" || opts.vote === "wrong") photo.manager_feedback = opts.vote;
        else if (typeof opts.note === "string") photo.manager_note = opts.note;
        else return route.fulfill({ status: 400, json: { code: "22023" } });
        return json(route, { ok: true });
      }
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
      if (action === "resolved" && opts.id === "s2") {
        item.state = "resolved";
        item.reported_at = "2026-12-18T01:05:00Z";
        item.resolved_at = "2026-12-18T02:30:00Z";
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
    if (new Date(Date.now() + 7 * 3600000).getUTCHours() >= 16) {
      const pending = page.getByRole("link", { name: /Cần góp ý · 1 ảnh kiểm tra nhà/ });
      await expect(pending).toHaveAttribute("href", "/my-day/ai?tab=photo&feedback=none");
      await expect(page.getByRole("link", { name: /Cần cập nhật · Gợi ý từ Zalo/ })).toBeVisible();
      await test.info().attach("Nhắc góp ý " + width, {
        body: await pending.screenshot(),
        contentType: "image/png",
      });
    }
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
    await card("Hẹn lại khách").getByRole("button", { name: "Đã giải quyết" }).click();
    const resolved = page.getByText("Đã giải quyết · Hẹn lại khách · Khách báo 08:05 · QL giải quyết 09:30", { exact: true });
    await expect(resolved).toBeVisible();
    await test.info().attach("Giờ giải quyết " + width, {
      body: await resolved.screenshot(),
      contentType: "image/png",
    });
    await expect(page.getByRole("button", { name: "Cài đặt", exact: true })).toHaveCount(0);
    expect(await fits()).toBe(true);
    expect(seen).toEqual(["confirmed/s0", "create/s1", "ignored/s3", "resolved/s2"]);

    await page.getByRole("button", { name: "Kiểm tra nhà", exact: true }).click();
    const review = page.getByRole("article").filter({ hasText: photo.answer.note });
    const agree = review.getByRole("button", { name: /Đồng ý/ });
    const wrong = review.getByRole("button", { name: /AI sai/ });
    await expect(review).toBeVisible();
    await expect(review.getByRole("button", { name: "Tạo việc làm lại" })).toHaveCount(0);
    await agree.click();
    await expect(agree).toHaveAttribute("aria-pressed", "true");
    expect(photo.manager_feedback).toBe("agree");
    await review.getByRole("button", { name: "Góp ý", exact: true }).click();
    const note = "Vệt sáng trên sàn là bóng đèn phản chiếu.";
    await review.getByRole("textbox", { name: "Góp ý của bạn" }).fill(note);
    expect(await fits()).toBe(true);
    await review.getByRole("button", { name: "Lưu góp ý" }).click();
    await expect(review.getByText(note)).toBeVisible();
    expect(photo.manager_note).toBe(note);
    await expect(agree).toHaveAttribute("aria-pressed", "true");
    await wrong.click();
    await expect(wrong).toHaveAttribute("aria-pressed", "true");
    await expect(agree).toHaveAttribute("aria-pressed", "false");
    expect(photo.manager_feedback).toBe("wrong");
    await expect(review.getByText(note)).toBeVisible();
    await expect(review.getByRole("button", { name: "Tạo việc làm lại" })).toHaveCount(0);
    expect(seen.slice(4)).toEqual(["photo_feedback/photo1", "photo_feedback/photo1", "photo_feedback/photo1"]);
    expect(await fits()).toBe(true);
    await test.info().attach("Góp ý ảnh kiểm tra nhà " + width, {
      body: await review.screenshot(),
      contentType: "image/png",
    });
    expect(errors).toEqual([]);
  });
}
