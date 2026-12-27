// Sổ cho scripts/release-verify.mjs: push production thành công chưa phải phát hành
// xong. Ca dễ xanh giả nhất là deployment của project khác (ptcrm-docs) cùng SHA.
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

import { docBuildSha, parseWaitSeconds, resolveCommitSha, verifyCloudflareRelease } from "../release-verify.mjs";

const SHA = "a".repeat(40);
const OTHER = "b".repeat(40);

describe("resolveCommitSha", () => {
  it("phân giải commit thật thành đủ 40 ký tự, kể cả SHA ngắn", () => {
    const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    expect(resolveCommitSha(head.slice(0, 8))).toBe(head);
    expect(resolveCommitSha("HEAD")).toBe(head);
  });

  it.each([undefined, "", "--apply", "khong-co-commit-nay", "0".repeat(40)])("từ chối %j thay vì để GitHub khớp rỗng", (input) => {
    expect(() => resolveCommitSha(input)).toThrow(/commit/);
  });

  it("đầu ra git không đủ 40 hex vẫn bị từ chối", () => {
    expect(() => resolveCommitSha("x", () => "abc123")).toThrow(/40 ký tự/);
    expect(resolveCommitSha("x", () => SHA)).toBe(SHA);
  });
});

describe("đọc trang và chọn deployment", () => {
  it("đọc meta build-sha bất kể thứ tự thuộc tính", () => {
    expect(docBuildSha(`<meta name="build-sha" content="${SHA}" />`)).toBe(SHA);
    expect(docBuildSha(`<META content='${SHA}' name='build-sha'>`)).toBe(SHA);
    expect(docBuildSha('<meta name="description" content="x">')).toBeNull();
    expect(docBuildSha(undefined)).toBeNull();
  });

  it("giới hạn thời gian chờ", () => {
    expect(parseWaitSeconds([], 900)).toBe(900);
    expect(parseWaitSeconds(["--wait-seconds", "0"], 900)).toBe(0);
    for (const bad of ["-1", "1.5", "1801", "x"]) expect(() => parseWaitSeconds(["--wait-seconds", bad], 900)).toThrow();
  });
});


describe('verifyCloudflareRelease', () => {
  function harness({ marker = SHA, meta = SHA, docsStatus = 401, apiStatus = 405, stage, redirect = false } = {}) {
    return async (url, init) => {
      expect(init.redirect).toBe('manual');
      expect(init.headers).toBeUndefined();
      const docs = url.startsWith('https://docs.chillhome.io.vn/');
      const api = url.startsWith('https://chillhome.io.vn/api/');
      const headers = { 'cf-ray': 'mock', 'x-ihome-worker': stage ?? (docs ? 'docs' : 'production'),
        'x-ihome-release': marker, 'www-authenticate': 'Basic realm="docs"', allow: 'POST' };
      return new Response('<meta name="build-sha" content="' + meta + '">', {
        status: redirect ? 302 : docs ? docsStatus : api ? apiStatus : 200, headers,
      });
    };
  }
  const run = request => verifyCloudflareRelease({ sha: SHA, request, waitMs: 0 });
  it('requires the app, API and gated docs at the exact release', async () => {
    expect((await run(harness())).code).toBe(0);
  });
  it.each([{ marker: OTHER }, { meta: OTHER }, { stage: 'docs' }, { apiStatus: 200 },
    { docsStatus: 200 }, { docsStatus: 404 }, { redirect: true }])('rejects %j', async fixture => {
    expect((await run(harness(fixture))).code).toBe(1);
  });
  it('does not pass if the endpoints are unreachable', async () => {
    expect((await run(() => { throw Error(); })).code).toBe(3);
  });
  it('polls through a stale release only up to the deadline', async () => {
    let now = 0;
    const run = await verifyCloudflareRelease({ sha: SHA, waitMs: 15, pollMs: 10, now: () => now,
      request: (...args) => harness({ marker: now < 15 ? OTHER : SHA })(...args),
      sleep: async ms => { now += ms; }, log: () => {} });
    expect(run.code).toBe(0);
    expect(now).toBe(15);
  });
});
