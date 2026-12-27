import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

// Repo công khai, TEST là bản sao dữ liệu thật, và report/trace/ảnh/video của Playwright giữ nguyên mật khẩu đã gõ, token phiên và nội dung
// trang. Report HTML còn nén dữ liệu bên trong nên tìm chuỗi cũng không thấy. Vì vậy không workflow nào được sinh hay tải chúng lên.
const DIR = ".github/workflows/";
const CAM = /(^|\/)(playwright-report|test-results|blob-report)(\/|$)|trace[^/]*\.zip|\.webm$/i;
const workflows = readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f)).map((f) => [f, readFileSync(DIR + f, "utf8")]);

/** Mọi đường dẫn mà một workflow tải lên artifact. */
const duongDanTaiLen = (noiDung) => Object.values(parse(noiDung).jobs ?? {})
  .flatMap((job) => job.steps ?? [])
  .filter((buoc) => /^actions\/upload-artifact@/.test(buoc.uses ?? ""))
  .flatMap((buoc) => String(buoc.with?.path ?? "").split("\n").map((x) => x.trim()).filter(Boolean));

describe("Bằng chứng Playwright không rời máy chạy", () => {
  it("đọc được các bước tải lên (nếu rỗng thì phép kiểm hỏng)", () => {
    expect(workflows.flatMap(([, s]) => duongDanTaiLen(s)).length).toBeGreaterThan(10);
  });

  it.each(workflows)("%s không tải report, trace hay video", (_f, noiDung) => {
    expect(duongDanTaiLen(noiDung).filter((p) => CAM.test(p))).toEqual([]);
    expect(noiDung).not.toMatch(/--trace[= ](?!off)|--reporter[= ]\S*(html|blob)/);
  });

  it.each(readdirSync(".e2e-fleet").filter((f) => /config\.ts$/.test(f)))("%s tắt trace, ảnh và video", (f) => {
    const cauHinh = readFileSync(`.e2e-fleet/${f}`, "utf8");
    expect(cauHinh).toMatch(/trace: ['"]off['"]/);
    expect(cauHinh).toMatch(/screenshot: ['"]off['"]/);
    expect(cauHinh).not.toMatch(/video: (?!['"]off['"])|\[?['"](html|blob)['"]/);
  });

  it("bắt đúng đường dẫn cấm, không bắt nhầm báo cáo Android", () => {
    for (const p of ["playwright-report/", ".e2e-fleet/test-results/a", "x/trace-1.zip", "v/a.webm"]) expect(p).toMatch(CAM);
    expect("android/app/build/outputs/androidTest-results/connected/").not.toMatch(CAM);
  });
});
