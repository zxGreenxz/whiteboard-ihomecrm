// So phép đo hiện tại với cấu hình Cloudflare và GitHub đã xác minh.
// Thời điểm, nhánh checkout cục bộ và ghi chú không quyết định kết quả.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import yaml from "js-yaml";

import { lechSoVoiCommit, locPhanOnDinh } from "../check-external-controls.mjs";

const GOC = JSON.parse(
  readFileSync(new URL("../../docs/generated/external-controls.json", import.meta.url), "utf8"),
);
const ban = () => JSON.parse(JSON.stringify(GOC));

describe("external-controls workflow credentials", () => {
  const workflow = yaml.load(readFileSync(new URL("../../.github/workflows/external-controls.yml", import.meta.url), "utf8"));
  const readers = workflow.jobs["external-controls"].steps.filter((step) => step.run?.includes("node scripts/check-external-controls.mjs"));
  // Evaluate only the secret-reference fallback used by this configuration;
  // no real credential, shell, or network is involved in these fixtures.
  function resolve(expression, secrets) {
    const terms = /^\$\{\{\s*(.*?)\s*\}\}$/.exec(expression)?.[1].split(/\s*\|\|\s*/);
    return terms?.map((term) => {
      const name = /^secrets\.([A-Z_]+)$/.exec(term)?.[1];
      if (!name) throw new Error("Unsupported credential expression");
      return secrets[name] ?? "";
    }).find(Boolean) ?? "";
  }
  it.each([
    [{ EXTERNAL_CONTROLS_GH_TOKEN: "scoped-reader", GITHUB_TOKEN: "limited-runner" }, "scoped-reader"],
    [{ GH_TOKEN: "must-not-use", GITHUB_TOKEN: "limited-runner" }, "limited-runner"],
    [{}, ""],
  ])("one measurement uses the configured reader, then the runner fallback: %j", (secrets, expected) => {
    expect(readers).toHaveLength(1);
    expect(readers.map((step) => resolve(step.env.GH_TOKEN, secrets))).toEqual([expected]);
  });

  it("compares and writes one measurement before the evidence upload, including on drift", () => {
    const steps = workflow.jobs["external-controls"].steps;
    expect(readers[0].run).toBe('node scripts/check-external-controls.mjs --so-ban-commit --write --output "$RUNNER_TEMP/external-controls.json"');
    expect(readers[0]["continue-on-error"]).not.toBe(true);
    const upload = steps.find((step) => step.uses?.startsWith("actions/upload-artifact@"));
    expect(steps.indexOf(upload)).toBeGreaterThan(steps.indexOf(readers[0]));
    expect(upload.if).toBe("always()");
    expect(upload.with.path).toBe("${{ runner.temp }}/external-controls.json");
    expect(upload.with["if-no-files-found"]).toBe("error");
  });
});

describe("locPhanOnDinh", () => {
  it("bỏ checkedAt", () => {
    expect(locPhanOnDinh(GOC).checkedAt).toBeUndefined();
  });

  it("giữ nhánh, đường dẫn workflow và các tên biến của từng Worker", () => {
    const c = locPhanOnDinh(GOC).controls;
    expect(c.cloudflareRelease).toMatchObject({
      status: "checked", branch: "production", workflow: ".github/workflows/cloudflare-web.yml",
    });
    expect(c.cloudflareApp).toMatchObject({
      status: "checked", worker: "ihomecrm", secretNames: ["CRON_SECRET", "GOONG_API_KEY", "HERMES_UPSTREAM_ORIGIN"],
    });
    expect(c.cloudflareDocs).toMatchObject({
      status: "checked", worker: "ihomecrm-docs", secretNames: ["DEMO_RESET_SECRET", "DOCS_PASSWORD"],
    });
    expect(c.cloudflareApp.note).toBeUndefined();
  });

  it("KHÔNG sửa bản gốc — phép lọc phải thuần", () => {
    const truoc = JSON.stringify(GOC);
    locPhanOnDinh(GOC);
    expect(JSON.stringify(GOC)).toBe(truoc);
  });
});

describe("lechSoVoiCommit — cái gì được bỏ qua, cái gì phải kêu", () => {
  it("bỏ qua thời điểm đo, checkout cục bộ và ghi chú", () => {
    const a = ban();
    a.checkedAt = "2099-01-01T00:00:00.000Z";
    a.localHead = { head: "deadbeef", branch: "another-checkout" };
    a.controls.cloudflareDocs.note = "Kiểm tra định kỳ";
    expect(lechSoVoiCommit(a, GOC)).toEqual([]);
  });

  it.each([["branch", "main"], ["workflow", ".github/workflows/other.yml"]])("phát hiện thay đổi %s của quy trình phát hành", (key, value) => {
    const a = ban();
    a.controls.cloudflareRelease[key] = value;
    expect(lechSoVoiCommit(a, GOC).length).toBeGreaterThan(0);
  });

  it.each(["cloudflareApp", "cloudflareDocs"])("phát hiện đổi Worker, trạng thái hoặc tên biến của %s", (key) => {
    for (const change of [
      c => { c.worker = "other"; },
      c => { c.status = "unverified"; },
      c => { c.status = "failed"; },
      c => { c.secretNames.push("MOI"); },
      c => { c.secretNames.pop(); },
    ]) {
      const a = ban();
      change(a.controls[key]);
      expect(lechSoVoiCommit(a, GOC).length).toBeGreaterThan(0);
    }
  });

  it.each(["githubBranchMain", "githubBranchProduction"])("đổi status bảo vệ nhánh %s ⇒ kêu", (key) => {
    const a = ban();
    a.controls[key].status = "hollow";
    expect(lechSoVoiCommit(a, GOC).length).toBeGreaterThan(0);
  });

  it.each(["githubBranchMain", "githubBranchProduction"])("mất rule non_fast_forward ở %s ⇒ kêu", (key) => {
    const a = ban();
    a.controls[key].rules = a.controls[key].rules.filter((r) => r !== "non_fast_forward");
    expect(lechSoVoiCommit(a, GOC).length).toBeGreaterThan(0);
  });

  it("đổi visibility repo ⇒ kêu", () => {
    const a = ban();
    a.controls.githubRepoVisibility.visibility = "private";
    expect(lechSoVoiCommit(a, GOC).length).toBeGreaterThan(0);
  });

  it("đổi trạng thái secret scanning ⇒ kêu", () => {
    const a = ban();
    a.controls.githubSecretScanning.status = "failed";
    a.controls.githubSecretScanning.pushProtection = "disabled";
    expect(lechSoVoiCommit(a, GOC).length).toBeGreaterThan(0);
  });

  it("bypassActors chỉ hiện với token admin ⇒ KHÔNG kêu (hệ quả đã nằm ở status)", () => {
    const a = ban();
    delete a.controls.githubBranchMain.bypassActors;
    expect(lechSoVoiCommit(a, GOC)).toEqual([]);
  });

  it("bằng chứng đã commit đo cả main lẫn production, có rule chặn xoá + force-push", () => {
    for (const key of ["githubBranchMain", "githubBranchProduction"]) {
      expect(GOC.controls[key].status).toBe("present");
      expect(GOC.controls[key].rules).toEqual(expect.arrayContaining(["deletion", "non_fast_forward"]));
    }
    expect(GOC.controls.githubRepoVisibility.visibility).toBe("public");
  });

  it("XOÁ hẳn một control ⇒ kêu — mất control không được đọc thành 'không đổi'", () => {
    const a = ban();
    delete a.controls.cloudflareRelease;
    expect(lechSoVoiCommit(a, GOC).length).toBeGreaterThan(0);
  });

  it("hai bản y hệt ⇒ rỗng", () => {
    expect(lechSoVoiCommit(ban(), GOC)).toEqual([]);
  });

  it("chống-xanh-rỗng: bằng chứng thật có đủ control để phép so có nghĩa", () => {
    expect(Object.keys(GOC.controls).length).toBeGreaterThanOrEqual(4);
  });
});

describe('required production check', () => {
  const {jobs} = yaml.load(readFileSync(new URL('../../.github/workflows/ci-gates.yml', import.meta.url), 'utf8'));
  it('isolates even the skipped PR job and rejects skipped, failed or cancelled aggregation', () => {
    const proof = jobs['main-release'];
    expect(proof.needs).toEqual(['gate-aggregate']);
    const main = "github.ref == 'refs/heads/main' && (github.event_name == 'push' || github.event_name == 'workflow_dispatch')";
    expect(proof.name).toBe("${{ " + main + " && 'ihomecrm-main-verified' || 'non-release-run' }}");
    expect(proof.if).toBe('always() && ' + main);
    expect(proof.steps[0].env.RESULT).toBe('${{ needs.gate-aggregate.result }}');
    expect(proof.steps[0].run).toBe('test "$RESULT" = success');
    expect(proof.permissions).toEqual({});
  });
});
