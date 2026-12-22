// Sổ cho phần STAGE + LOCK của kiem-nhanh-truoc-push (28/08/2026).
//
// Bản cũ stage theo delta `git status` toàn repo trước/sau Bước 1 ∪ mọi file
// bẩn dưới docs/generated/ — trên working tree chung nhiều phiên, nó vơ cả file
// phiên khác ghi trong cửa sổ 30-60s và file bẩn sẵn của họ vào staging của
// mình (vi phạm chính Contract §3/§11.3 mà nó phục vụ). Bản mới: allowlist SỞ
// HỮU tường minh theo từng generator, so với INDEX chứ không so trước/sau.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  GATE_NANG,
  GATE_NHANH,
  GATE_TAM_HOAN,
  chayGioiHan,
  credentialLive,
  danhGiaLock,
  goiYLive,
  nhacKiemTrinhDuyet,
  selectLocalGates,
  danhSachChay,
  dungMigration,
  quyetDinhDoRoOrg,
  soLuongSongSong,
  thuocSoHuu,
  tinhTapStage,
} from "../kiem-nhanh-truoc-push.mjs";
import { isDeferredTest } from "../lib/deferred-modules.mjs";

describe("thuocSoHuu", () => {
  it("khớp file đích danh và tiền tố thư mục (kết thúc bằng /)", () => {
    expect(thuocSoHuu("src/a.ts", ["src/a.ts"])).toBe(true);
    expect(thuocSoHuu("docs/generated/x.md", ["docs/generated/"])).toBe(true);
    expect(thuocSoHuu("docs/generated-khac/x.md", ["docs/generated/"])).toBe(false);
    expect(thuocSoHuu("src/a.ts.bak", ["src/a.ts"])).toBe(false);
  });
});

describe("tinhTapStage", () => {
  const muc = (over) => ({ ten: "t", kieu: "may", soHuu: [], thanhCong: true, daSua: [], ...over });

  it("may: chỉ stage file THUỘC soHuu đang khác index — file lạ của phiên khác không bị vơ", () => {
    const cacMuc = [muc({ soHuu: ["src/integrations/supabase/types.ts"] })];
    const dangKhac = new Set([
      "src/integrations/supabase/types.ts",
      "docs/generated/gia-lap-phien-khac.md", // bẩn dưới docs/generated nhưng KHÔNG ai sở hữu
      "src/copilot/wip-phien-khac.ts",
    ]);
    const { stage } = tinhTapStage(cacMuc, dangKhac, new Set());
    expect(stage).toEqual(["src/integrations/supabase/types.ts"]);
  });

  it("may nhưng generator HỎNG (offline) ⇒ không đụng soHuu của nó", () => {
    const cacMuc = [muc({ soHuu: ["contracts/surfaces/rpc-surface.json"], thanhCong: false })];
    const { stage } = tinhTapStage(cacMuc, new Set(["contracts/surfaces/rpc-surface.json"]), new Set());
    expect(stage).toEqual([]);
  });

  it("va-tay: stage file DA_SUA của lượt này, BỎ QUA file đã bẩn từ trước (có thể phiên khác)", () => {
    const cacMuc = [muc({ kieu: "va-tay", daSua: ["docs/CODEBASE_STRUCTURE.md", "supabase/README.md"] })];
    const banTruoc = new Set(["docs/CODEBASE_STRUCTURE.md"]);
    const { stage, boQua } = tinhTapStage(cacMuc, new Set(), banTruoc);
    expect(stage).toEqual(["supabase/README.md"]);
    expect(boQua.map((b) => b.file)).toEqual(["docs/CODEBASE_STRUCTURE.md"]);
  });

  it("chạy hai lần liên tiếp vẫn stage đủ — so với INDEX, không so trước/sau", () => {
    // Lượt 2 generator không sinh gì mới, nhưng artifact của lượt 1 chưa stage
    // vẫn đang khác index ⇒ vẫn vào tập stage. Đây là ca mà phép delta cũ hụt.
    const cacMuc = [muc({ soHuu: ["docs/generated/repository-inventory.json"] })];
    const { stage } = tinhTapStage(cacMuc, new Set(["docs/generated/repository-inventory.json"]), new Set());
    expect(stage).toEqual(["docs/generated/repository-inventory.json"]);
  });
});

describe("danhGiaLock", () => {
  const pidSong = () => true;
  const pidChet = () => false;

  it("pid còn sống trong hạn ⇒ song (phải chờ)", () => {
    expect(danhGiaLock({ pid: 123, batDauMs: 1000 }, pidSong, 1000 + 60_000)).toBe("song");
  });

  it("pid đã chết ⇒ stale (chiếm được)", () => {
    expect(danhGiaLock({ pid: 123, batDauMs: 1000 }, pidChet, 2000)).toBe("stale");
  });

  it("không cướp lock của pid sống kể cả gate đã chạy hơn 20 phút", () => {
    expect(danhGiaLock({ pid: 123, batDauMs: 0 }, pidSong, 21 * 60 * 1000)).toBe("song");
  });

  it("lock hỏng/không đọc được ⇒ stale", () => {
    expect(danhGiaLock(null, pidSong, 0)).toBe("stale");
    expect(danhGiaLock({ khong: "co-pid" }, pidSong, 0)).toBe("stale");
  });
});

// ── Bước 3: đo rò chéo tổ chức (15/09/2026) ─────────────────────────────────
//
// Vì sao có: `measure-org-leak` chỉ chạy trong job `security-gates` — tức CHỈ
// sau khi đã push lên main, và chỉ khi có PAT. Người ngồi máy không có cách nào
// biết trước. Nhưng nó cần mạng + credential, nên nó KHÔNG được phép giả xanh
// khi thiếu: thiếu credential là ⚠, trừ khi commit này đụng migration — lúc đó
// chính là lúc phép đo có giá trị nhất, nên thiếu là ❌.
describe("dungMigration", () => {
  it("chỉ tính file dưới supabase/migrations/", () => {
    expect(dungMigration(["supabase/migrations/20260915_x.sql"])).toBe(true);
    expect(dungMigration(["docs/a.md", "supabase/migrations/y.sql"])).toBe(true);
    expect(dungMigration(["supabase/functions/llm-proxy/index.ts"])).toBe(false);
    expect(dungMigration(["supabase/migrations-archive/z.sql"])).toBe(false);
    expect(dungMigration([])).toBe(false);
  });
});

describe("quyetDinhDoRoOrg", () => {
  it("tắt tường minh ⇒ bỏ qua", () => {
    expect(quyetDinhDoRoOrg({ bat: false, coCredential: true, dungMigration: false })).toBe("bo-qua");
  });

  it("có credential ⇒ chạy thật", () => {
    expect(quyetDinhDoRoOrg({ bat: true, coCredential: true, dungMigration: false })).toBe("chay");
  });

  it("thiếu credential, KHÔNG đụng migration ⇒ cảnh báo, không giả xanh", () => {
    expect(quyetDinhDoRoOrg({ bat: true, coCredential: false, dungMigration: false })).toBe("canh-bao");
  });

  it("thiếu credential mà ĐỤNG migration ⇒ đỏ — đúng lúc cần đo nhất thì không được bỏ", () => {
    expect(quyetDinhDoRoOrg({ bat: true, coCredential: false, dungMigration: true })).toBe("do");
  });
});

describe("danh sách gate", () => {
  it("mở core offline có chọn lọc, giữ live deferred và kiểm tiền, quyền, migration", () => {
    for (const gate of ["check-copilot-tool-inventory", "check-copilot-forbidden-actions"]) {
      expect(GATE_TAM_HOAN).not.toContain(gate);
      expect(GATE_NHANH).toContain(gate);
    }
    for (const gate of ["check-copilot-golden-eval", "check-copilot-negative-proofs"]) {
      expect(GATE_TAM_HOAN).toContain(gate);
      expect(GATE_NHANH).not.toContain(gate);
    }
    for (const gate of ["check-money-table-dml", "check-route-permission-drift", "check-migration-provenance", "check-test-matrix"]) {
      expect(GATE_NHANH).toContain(gate);
    }
  });

  it("hoãn UI/model và fleet kể cả đường Windows, core và file kế bên vẫn hoạt động", () => {
    for (const path of [
      "src/copilot/__tests__/systemPromptVi.test.ts", "src/copilot/__tests__/pageScope.test.ts",
      "src\\copilot\\__tests__\\pageScope.test.ts",
      "scripts/__tests__/check-copilot-routes.test.mjs",
      ".e2e-fleet/specs/chat-zalo.spec.ts",
    ]) expect(isDeferredTest(path), path).toBe(true);
    for (const path of [
      "src/copilot/__tests__/toolOrgScope.test.ts",
      "src\\copilot\\plan\\__tests__\\actionCatalog.test.ts",
      "scripts/__tests__/check-copilot-tool-inventory.test.mjs",
      // Zalo mở lại 10/10/2026: test đơn vị chạy lại, chỉ spec fleet chat-zalo còn hoãn.
      "src\\hooks\\chat-zalo\\__tests__\\chat.test.ts",
      "worker/__tests__/automation-runner.test.js",
      "src/copilot-other/chat.test.ts", "src/hooks/chat-zalo-other/chat.test.ts",
      "src/hooks/__tests__/OrganizationContext.test.ts",
      "src/lib/__tests__/copilotAuthorizedScopeRevocationMigration.test.ts",
      "src/lib/__tests__/copilotMockOffFinalizeClampMigration.test.ts",
      "src/lib/quickEntry/__tests__/convert.test.ts",
      "supabase/functions/llm-proxy/index.test.ts",
      "supabase/functions/quick-entry/index.test.ts",
      "scripts/__tests__/check-csp-build-attestation.test.mjs",
      "worker/__tests__/room-list-table-parity.test.js",
      "worker/__tests__/lifecycle-sale.test.js",
    ]) expect(isDeferredTest(path), path).toBe(false);
  });

  it("lint ratchet nằm trong nhóm NẶNG — nó là gate CI hay đỏ sau push, nhưng chạy 3,5 phút", () => {
    expect(GATE_NANG).toContain("check-eslint-baseline");
    expect(GATE_NHANH).not.toContain("check-eslint-baseline");
  });

  it("không có gate nào khai hai lần", () => {
    const ten = [...GATE_NHANH, ...GATE_NANG].map((m) => (Array.isArray(m) ? m.join(" ") : m));
    expect(ten.length).toBe(new Set(ten).size);
  });
});

// ── Chạy song song (01/10/2026) ──────────────────────────────────────────────
//
// Đo 01/10: 41 cửa tĩnh chạy lần lượt 72 s, chạy 8 cửa cùng lúc 42 s; nhóm nặng
// (kiểm kiểu + đảo strict + lint) có cache thì mỗi cửa còn vài giây đến 16 s.
// Song song không được đổi KẾT LUẬN: kết quả in theo đúng thứ tự khai, và mỗi cửa
// vẫn chạy đủ một lần.
describe("soLuongSongSong", () => {
  it("chừa 2 luồng cho máy, tối thiểu 2, tối đa 8", () => {
    expect(soLuongSongSong(16)).toBe(8);
    expect(soLuongSongSong(6)).toBe(4);
    expect(soLuongSongSong(2)).toBe(2);
    expect(soLuongSongSong(1)).toBe(2);
  });
});

describe("chayGioiHan", () => {
  it("chạy đủ mọi việc, trả kết quả đúng thứ tự khai dù xong lệch nhau", async () => {
    const tre = [30, 5, 20, 1, 10];
    const kq = await chayGioiHan(
      tre.map((ms, i) => () => new Promise((r) => setTimeout(() => r(i), ms))),
      3,
    );
    expect(kq).toEqual([0, 1, 2, 3, 4]);
  });

  it("không bao giờ vượt giới hạn số việc chạy cùng lúc", async () => {
    let dangChay = 0;
    let caoNhat = 0;
    const viec = Array.from({ length: 9 }, () => async () => {
      dangChay += 1;
      caoNhat = Math.max(caoNhat, dangChay);
      await new Promise((r) => setTimeout(r, 5));
      dangChay -= 1;
      return true;
    });
    const kq = await chayGioiHan(viec, 3);
    expect(kq).toHaveLength(9);
    expect(caoNhat).toBe(3);
  });
});

describe("danhSachChay", () => {
  it("đủ bộ: nhóm nặng xếp TRƯỚC để việc dài khởi động sớm, rồi tới nhóm tĩnh", () => {
    const ds = danhSachChay({ boDaoStrict: false });
    expect(ds.slice(0, GATE_NANG.length)).toEqual(GATE_NANG);
    expect(ds.slice(GATE_NANG.length)).toEqual(GATE_NHANH);
  });

  it("--khong-dao-strict: chỉ nhóm tĩnh", () => {
    expect(danhSachChay({ boDaoStrict: true })).toEqual(GATE_NHANH);
  });

  it("kiểm kiểu (typecheck:baseline) nằm trong nhóm nặng — CI có chạy nó, gate máy phải có", () => {
    expect(GATE_NANG).toContain("check-ts-baseline");
    expect(GATE_NHANH).not.toContain("check-ts-baseline");
  });
});

describe("--live: gate cần credential chạy được ở máy", () => {
  const plan = { gateIds: ["check-docs", "app-build", "check-definer-acl", "reconcile-money"], snapshot: { base: "b", head: "h", tree: "t", source: "index" }, suiteSelections: [] };
  const ids = (options) => selectLocalGates(plan, options).map((gate) => gate.id).sort();

  it("mặc định chỉ chạy gate local; --live thêm gate live mà plan chọn", () => {
    expect(ids({})).toEqual(["check-docs"]);
    expect(ids({ live: true })).toEqual(["check-definer-acl", "check-docs", "reconcile-money"]);
  });

  it("--live --full thêm mọi gate live đang hoạt động, không đụng gate DEFERRED", () => {
    const all = ids({ live: true, full: true });
    for (const id of ["test-cross-tenant", "generated-types-drift", "measure-org-leak", "check-realtime-descriptors"]) expect(all).toContain(id);
    expect(all.filter((id) => GATE_TAM_HOAN.includes(id))).toEqual([]);
    expect(all).not.toContain("app-build");
  });

  it("credential: env thắng vault; PAT dùng cho SUPABASE_ACCESS_TOKEN; thiếu thì bỏ trống", () => {
    const vault = ["sbp_" + "1".repeat(40), "- Email: `fixture@example.test`", "- Password: `fixture-pass`"].join("\n");
    expect(credentialLive({}, vault)).toEqual({
      SUPABASE_PAT: "sbp_" + "1".repeat(40), SUPABASE_ACCESS_TOKEN: "sbp_" + "1".repeat(40),
      SUPABASE_TEST_EMAIL: "fixture@example.test", SUPABASE_TEST_PASSWORD: "fixture-pass",
    });
    expect(credentialLive({ SUPABASE_PAT: "env-pat", SUPABASE_ACCESS_TOKEN: "env-token" }, vault)).toMatchObject({ SUPABASE_PAT: "env-pat", SUPABASE_ACCESS_TOKEN: "env-token" });
    // PAT TEST (sbp_v0_…) không bị nhận nhầm làm PAT production.
    expect(credentialLive({}, "TEST_SUPABASE_PAT=sbp_v0_" + "a".repeat(40))).toEqual({});
    const scoped = "sbp_" + "fc" + "a".repeat(38) + "_Example";
    const testOnly = [
      'TEST_SUPABASE_PAT=' + scoped,
      'TEST_SUPABASE_ACCESS_TOKEN="' + scoped + '"',
      'TEST_SUPABASE_PAT: ' + scoped,
      'TEST_SUPABASE_PAT=' + String.fromCharCode(96) + scoped + String.fromCharCode(96),
      'TEST_SUPABASE_PAT=' + "'" + scoped + "'",
      'SUPABASE_PAT=' + scoped + '.unexpected',
      'x sbp_' + "1".repeat(40) + " y",
    ].join('\r\n');
    expect(credentialLive({}, testOnly)).toEqual({});
    expect(credentialLive({}, testOnly + '\r\n' + vault).SUPABASE_PAT).toBe('sbp_' + "1".repeat(40));
    expect(credentialLive({}, "SUPABASE_PAT=" + scoped)).toMatchObject({SUPABASE_PAT: scoped, SUPABASE_ACCESS_TOKEN: scoped});
    expect(credentialLive({}, "")).toEqual({});
  });

  it("gợi ý --live khi diff đụng migration, bề mặt RPC, file phân quyền hoặc plan có gate live", () => {
    const riskMap = { tiers: { authorization: { paths: ["src/lib/permissions.ts"] } } };
    const goiY = (changedPaths, gateIds = ["check-docs"]) => goiYLive({ changedPaths, gateIds }, riskMap);
    expect(goiY(["supabase/migrations/20261007000000_x.sql"]).paths).toHaveLength(1);
    expect(goiY(["contracts/surfaces/rpc-surface.json"]).paths).toHaveLength(1);
    expect(goiY(["src/lib/permissions.ts"]).paths).toHaveLength(1);
    expect(goiY(["docs/x.md"], ["check-docs", "check-definer-acl"]).gates).toEqual(["check-definer-acl"]);
    expect(goiY(["docs/x.md", "supabase/migrations-archive/old.sql"])).toBeNull();
  });
});

describe("nhacKiemTrinhDuyet", () => {
  const spec = (ten) => `.e2e-fleet/specs/${ten}.spec.ts`;
  const dangStage = { browserRequirements: [{ suiteId: "e2e-fleet", files: [spec("a")], status: "pending-local-receipt" }] };
  let root;
  const git = (...args) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.test", ...args], { cwd: root, encoding: "utf8" }).trim();
  const datMain = (ref) => git("update-ref", "refs/remotes/origin/main", ref);
  const nhac = (tuProduction, plan = {}) => nhacKiemTrinhDuyet({ root, plan, lapPlan: () => tuProduction }).join("\n");

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "nhac-trinh-duyet-"));
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "goc");
    datMain("HEAD");
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("so với bản trên production, nêu đúng spec còn thiếu, lệnh chạy và lúc biên nhận mất hiệu lực", () => {
    const goi = [];
    const dong = nhacKiemTrinhDuyet({ root, plan: dangStage, lapPlan: (thamSo) => {
      goi.push(thamSo);
      return { unavailable: [
        { suiteId: "e2e-fleet", kind: "live-browser", files: [spec("a"), spec("b")], localEvidence: { missing: [spec("a")] } },
        { suiteId: "voucher-detail-read-test", kind: "live-browser", files: [spec("a"), spec("c")] },
        { gateId: "check-timezone", suiteId: "app-unit", reason: "không phải spec trình duyệt" },
      ] };
    } }).join("\n");
    expect(goi).toEqual([{ root, mode: "staged", base: "origin/production", environment: "local" }]);
    expect(dong).toContain("2 spec");
    expect(dong.split(spec("a"))).toHaveLength(2);
    expect(dong).toContain(spec("c"));
    expect(dong).not.toContain(spec("b"));
    expect(dong).toContain("npm run e2e:fleet:bien-nhan");
    expect(dong).toContain("gộp main sau đó thì phải chạy lại");
  });

  it("không thiếu spec nào: im khi nhánh có đủ main, nói chưa kết luận được khi còn thiếu commit của main", () => {
    expect(nhac({ unavailable: [] })).toBe("");
    datMain(git("commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "main đi trước"));
    try { expect(nhac({ unavailable: [] })).toContain("thiếu commit của origin/main"); } finally { datMain("HEAD"); }
  });

  it("hoàn tác phần chưa phát hành: so với production không thiếu hoặc thiếu spec khác, CI của PR vẫn đòi nên phải nêu", () => {
    expect(nhac({ unavailable: [] }, dangStage)).toContain(spec("a"));
    const dong = nhac({ unavailable: [{ suiteId: "e2e-fleet", kind: "live-browser", files: [spec("c")] }] }, dangStage);
    expect(dong).toContain(spec("a"));
    expect(dong).toContain(spec("c"));
  });

  it("không so được với production thì nói ra và vẫn nêu spec của phần đang stage", () => {
    const dong = nhacKiemTrinhDuyet({ root, plan: dangStage, lapPlan: () => { throw new Error("không có origin/production\nchi tiết"); } }).join("\n");
    expect(dong).toContain("CHƯA KIỂM biên nhận E2E so với origin/production: không có origin/production");
    expect(dong).toContain(spec("a"));
  });
});

describe("đảo strict trong gate", () => {
  it("mỗi đảo một cửa riêng (chạy song song), phủ đủ mọi đảo, không chạy gộp thêm lần nữa", async () => {
    const { DAO } = await import("../check-strict-islands.mjs");
    for (const d of DAO) expect(GATE_NANG).toContainEqual(["check-strict-islands", "--dao", d.ten]);
    expect(GATE_NANG).not.toContain("check-strict-islands");
  });
});
