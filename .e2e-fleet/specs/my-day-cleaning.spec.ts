import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

const app = (process.env.FLEET_BASE_URL || "https://chillhome.io.vn").replace(/\/$/, "");
const room = {
  building: "NHÀ A",
  room: "201",
  due: "2026-12-19",
  id: "11110000-aaaa-4000-8000-000000000001",
};

test.use({ viewport: { width: 360, height: 800 } });

test("Đội vệ sinh · ảnh riêng cho báo hư và dọn xong, chỉ giao phòng đã nhận", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.name));
  page.on("console", (msg) => { if (msg.type() === "error") pageErrors.push(msg.type()); });
  let closed = false;
  const reports: string[] = [];
  const images: string[] = [];
  await page.route("**/rest/v1/rpc/crew_work_v1*", async (route) => {
    const args = route.request().postDataJSON();
    if (args.p_action === "list") return route.fulfill({ json: closed ? [] : [room] });
    if (args.p_action === "upcoming") {
      return route.fulfill({ json: [{ ...room, room: "302", due: "2026-12-20" }] });
    }
    expect(args.p_job).toBe(room.id);
    reports.push(args.p_action);
    if (args.p_action === "issue") expect(args.p_note).toBe("Vòi nước bị rò");
    if (args.p_action === "finish") closed = true;
    await route.fulfill({ json: { ok: true } });
  });
  await page.route("**/functions/v1/cleaning-portal-upload*", async (route) => {
    images.push(route.request().headers()["content-type"]);
    await route.fulfill({ json: { path: room.id + "/" + randomUUID() + ".jpg" } });
  });
  await page.goto(app + "/vs#" + "x".repeat(72), { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Phòng 201" })).toBeVisible();
  await expect(page.getByText("Thứ Bảy, ngày 19 tháng 12")).toBeVisible();
  const upcoming = page.getByRole("region", { name: "Sắp tới" });
  await expect(upcoming.getByText("Chủ nhật, ngày 20 tháng 12")).toBeVisible();
  await expect(upcoming.getByRole("button")).toHaveCount(0);
  await page.setViewportSize({width: 1440, height: 900});
  await expect(page.getByRole("heading", {name:"Phòng 201"})).toBeVisible();
  await expect(upcoming).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.setViewportSize({width: 360, height: 800});
  const tap = (name: string) => page.getByRole("button", { name, exact: true }).click();
  const pick = async (name: string) => {
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), tap(name)]);
    expect(await chooser.element().getAttribute("capture")).toBe(name === "Chụp Ảnh" ? "environment" : null);
    const src = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      return canvas.toDataURL("image/png").split(",")[1];
    });
    await chooser.setFiles({ name: "qa.png", mimeType: "image/png", buffer: Buffer.from(src, "base64") });
  };
  await pick("Chụp Ảnh");
  await tap("Báo món hư cần sửa");
  await expect(page.getByRole("button", { name: "Ghi âm báo hư" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Gửi báo hư" })).toBeDisabled();
  await pick("Chọn Ảnh");
  const smallest = await page.locator("main").evaluate((root) => {
    const visible = Array.from(root.querySelectorAll<HTMLElement>("button, h1, h2, h3, h4, p, span, label, textarea, strong"))
      .filter((el) => el.getClientRects().length > 0);
    return Math.min(...visible.map((el) => parseFloat(getComputedStyle(el).fontSize)));
  });
  expect(smallest).toBeGreaterThanOrEqual(18);
  await page.getByRole("textbox").fill("Vòi nước bị rò");
  await tap("Gửi báo hư");
  await tap("Quay lại");
  expect(reports).toEqual([]);
  await tap("Gửi báo hư");
  await tap("Đồng ý gửi");
  await expect(page.getByText("Đã báo hư phòng 201", { exact: false })).toBeVisible();
  await expect(page.getByAltText("Ảnh phòng đã dọn")).toBeVisible();
  await tap("Xác nhận đã dọn");
  await tap("Đồng ý gửi");
  await expect(page.getByText("Hiện chưa có phòng cần dọn.")).toBeVisible();
  expect(pageErrors).toEqual([]);
  expect(reports).toEqual(["issue", "finish"]);
  expect(images).toEqual(["image/jpeg", "image/jpeg"]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
