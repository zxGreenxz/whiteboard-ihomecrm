// Nhãn trạng thái phiếu trên màn: một nguồn chữ, một phép suy, cho mọi màn (25/12/2026). Trước ngày này mỗi màn tự có bộ
// chữ riêng («Chờ duyệt», «Đã ghi nhận», «Đã vào sổ», «Đã Duyệt - Chưa Chi»…); tệp này giữ cho chúng không mọc lại.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import type { ReactElement } from "react";

import { VOUCHER_SOURCES, isInternalSource, laPhieuNoiBo } from "../voucherSources";
import { TRANG_THAI_PHIEU, chuTrangThai } from "../thuChi/hopDong";
import { VoucherStatusBadge, VoucherStatusTag } from "../../components/income-expenses/VoucherStatusBadge";

describe("laPhieuNoiBo — phiếu không có tiền ra vào", () => {
  const phieuChi = { type: "EXPENSE", approval_status: "APPROVED", posting_status: "POSTED", posting_mode: "CASHBOOK", account_is_virtual: false };

  it.each([
    ["phiếu đã chi trên sổ thật", { ...phieuChi, system_source: "profit.ledger_payout" }, false],
    ["bàn giao tiền mặt là tiền thật giữa hai két", { ...phieuChi, system_source: "handover.transfer" }, false],
    ["phiếu chi chưa vào sổ vẫn là tiền thật", { ...phieuChi, posting_status: "UNPOSTED", system_source: "contract.commission" }, false],
    ["phiếu chi nằm sổ ảo", { ...phieuChi, account_is_virtual: true }, true],
    ["bút toán không qua sổ", { ...phieuChi, posting_mode: "NON_CASH", posting_status: "NOT_APPLICABLE" }, true],
    ["nguồn nội bộ nhưng đã vào sổ thật: tiền thật, số dư sổ có tính", { ...phieuChi, system_source: "termination.offset" }, false],
    ["phiếu thu nằm sổ ảo", { ...phieuChi, type: "INCOME", account_is_virtual: true }, true],
  ] as const)("%s ⇒ %s", (_ten, phieu, mongDoi) => {
    expect(laPhieuNoiBo(phieu)).toBe(mongDoi);
  });

  it("isInternalSource() khớp bảng VOUCHER_SOURCES", () => {
    for (const [source, meta] of Object.entries(VOUCHER_SOURCES)) expect(isInternalSource(source), source).toBe(!!meta.internal);
    for (const source of [null, undefined, "unknown.source"]) expect(isInternalSource(source)).toBe(false);
  });
});

describe("nhãn trạng thái trên màn", () => {
  const chuTrong = (el: ReactElement<{ children?: unknown }>) => el.props.children;

  it.each(TRANG_THAI_PHIEU)("%s: danh sách, chi tiết và điện thoại cùng một chữ", (state) => {
    expect(chuTrong(VoucherStatusBadge({ state }))).toBe(chuTrangThai(state));
    expect(chuTrong(VoucherStatusTag({ state }))).toBe(chuTrangThai(state));
  });

  it("phiếu chi chỉ nói Chưa chi / Đã chi, không còn chữ «duyệt»", () => {
    expect(TRANG_THAI_PHIEU.map(chuTrangThai)).toEqual(["Chưa chi", "Đã chi", "Chờ thu", "Đã thu", "Đã huỷ", "Ghi nhận nội bộ"]);
  });

  // Các màn này từng tự viết nhãn. Chữ trạng thái chỉ được ở src/lib/thuChi/hopDong.ts.
  it.each([
    "pages/payments/VoucherDetailPage.tsx",
    "pages/payments/IncomeExpenseMobilePage.tsx",
    "components/income-expenses/IncomeExpenseList.tsx",
    "components/income-expenses/IncomeExpenseDetailDialog.tsx",
    "components/income-expenses/IncomeExpenseDetailMobile.tsx",
    "components/income-expenses/IncomeExpenseBatchList.tsx",
    "components/income-expenses/IncomeExpenseBatchListMobile.tsx",
    "components/income-expenses/IncomeExpenseBatchDetailDialog.tsx",
    "components/income-expenses/IncomeExpenseBatchDetailMobile.tsx",
  ])("%s dùng nhãn chung, không tự viết", (tep) => {
    const src = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..", tep), "utf8");
    expect(src).toMatch(/VoucherStatus(Badge|Tag) state=/);
    for (const chu of ["Chờ duyệt", "Đã duyệt", "Đã Duyệt", "Đã ghi nhận", "Đã vào sổ", "Đã hoàn tác", "Nháp"]) expect(src, chu).not.toContain(chu);
  });
});
