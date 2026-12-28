// Luật hiện các nút KHÔNG đụng tiền. Chi, Hoàn tác, Huỷ do máy chủ trả lời từng phiếu từ 25/12/2026, luật hiển thị của chúng
// ở src/lib/thuChi/__tests__/nutPhieu.test.ts.
import { describe, expect, it } from "vitest";
import {
  isReservationLeg,
  payoutPostAllowedAsPayee,
  voucherActionAvailability,
  type VoucherActionViewer,
} from "@/lib/voucherActionRules";
import type { PermsLike } from "@/lib/permissionCheck";
import { docDanhSachNut } from "@/lib/thuChi/hopDong";

// Quyền theo phạm vi (get_my_permissions_v2): chỉ có ở toà b1.
const scoped = (...actions: string[]) => ({
  income_expenses: Object.fromEntries(actions.map((a) => [a, { org_wide: false, building_ids: ["b1"] }])),
});
const viewer = (p: Partial<VoucherActionViewer> = {}): VoucherActionViewer => ({
  perms: scoped(), isAdmin: false, isSuperAdmin: false, isCompanyOwner: false, currentUserId: "u-xem", ...p,
});
const quanTri = viewer({ perms: scoped("edit"), isAdmin: true, isSuperAdmin: true, isCompanyOwner: true });

type V = Parameters<typeof voucherActionAvailability>[0];
const phieu = (p: Partial<V> = {}): V => ({
  type: "EXPENSE", approval_status: "UNAPPROVED", posting_status: "UNPOSTED", system_source: null,
  building_id: "b1", user_id: "u-lap", repeat_cycle: "NONE", repeat_parent_id: null,
  deleted_at: null, invoice_id: null, shareholder_id: null, ...p,
});
const daHuy = { approval_status: "CANCELLED", posting_status: "UNPOSTED", cancellation_kind: "CANCELLED_UNPOSTED" } as const;

describe("phiếu thường", () => {
  it("Khôi phục chỉ super admin; Tạo bản sao cho mọi người; chỉ trên phiếu đã huỷ", () => {
    expect(voucherActionAvailability(phieu(daHuy), quanTri)).toMatchObject({ restore: true, copy: true });
    expect(voucherActionAvailability(phieu(daHuy), viewer())).toMatchObject({ restore: false, copy: true });
    expect(voucherActionAvailability(phieu(), quanTri)).toMatchObject({ restore: false, copy: false });
  });

  it.each(["customer_credit.refund", "termination.forfeit_offset", "termination.forfeit_revenue"])(
    "không cho khôi phục riêng phiếu %s đã huỷ", (system_source) => {
      expect(voucherActionAvailability(phieu({ ...daHuy, system_source }), quanTri))
        .toMatchObject({ restore: false, copy: true });
    },
  );

  it("quản trị vẫn khôi phục được phiếu hoa hồng chưa vào sổ", () => {
    expect(voucherActionAvailability(phieu({ ...daHuy, system_source: "contract.commission" }), quanTri).restore).toBe(true);
  });

  // Đúng điều kiện của restore_income_expense: máy chủ luôn từ chối thì không bày nút.
  it("Khôi phục: phiếu đã chi rồi mới huỷ thì huỷ là dứt, chỉ còn Tạo bản sao; phiếu hoàn tác rồi mới huỷ vẫn khôi phục được", () => {
    expect(voucherActionAvailability(phieu({ ...daHuy, posting_status: "REVERSED", cancellation_kind: "CANCELLED_AFTER_POSTING" }), quanTri)).toMatchObject({ restore: false, copy: true });
    expect(voucherActionAvailability(phieu({ ...daHuy, posting_status: "REVERSED" }), quanTri).restore).toBe(true);
    expect(voucherActionAvailability(phieu({ ...daHuy, cancellation_kind: null }), quanTri).restore).toBe(true);
  });

  it.each([{ salary_staff_id: "nv-1" }, { handover_transfer_id: "bg-1" }, { system_source: "profit.distribution" }, { system_source: "reservation.refund" }, { system_source: "customer_credit.recognition" }])("Khôi phục: %j lập lại từ trang của nó", (nguon) => {
    expect(voucherActionAvailability(phieu({ ...daHuy, ...nguon }), quanTri)).toMatchObject({ restore: false, copy: true });
  });

  it("Đánh dấu đã kiểm: mọi phiếu chưa huỷ", () => {
    expect(voucherActionAvailability(phieu(), viewer()).verify).toBe(true);
    expect(voucherActionAvailability(phieu(daHuy), viewer()).verify).toBe(false);
  });

  it("Dừng lặp lại: phiếu gốc đang lặp + quyền sửa ở ĐÚNG toà của phiếu", () => {
    const goc = phieu({ approval_status: "APPROVED", posting_status: "POSTED", repeat_cycle: "MONTH" });
    const suaB1 = viewer({ perms: scoped("edit") });
    expect(voucherActionAvailability(goc, suaB1).stopRecurring).toBe(true);
    expect(voucherActionAvailability(goc, viewer()).stopRecurring).toBe(false);
    expect(voucherActionAvailability({ ...goc, repeat_parent_id: "p" }, suaB1).stopRecurring).toBe(false);
    expect(voucherActionAvailability({ ...goc, building_id: "b2" }, suaB1).stopRecurring).toBe(false);
    expect(voucherActionAvailability({ ...goc, building_id: null }, suaB1).stopRecurring).toBe(false);
  });

  it("Sửa: phiếu chưa chi lập tay; đã chi thì phải Hoàn tác trước", () => {
    expect(voucherActionAvailability(phieu(), viewer()).edit.show).toBe(true);
    expect(voucherActionAvailability(phieu({ approval_status: "APPROVED", posting_status: "POSTED" }), quanTri).edit.show).toBe(false);
  });

  it("Bổ sung: người lập phiếu, người có quyền sửa ở toà, quản trị", () => {
    expect(voucherActionAvailability(phieu(), viewer({ currentUserId: "u-lap" })).annotate).toBe(true);
    expect(voucherActionAvailability(phieu(), viewer({ perms: scoped("edit") })).annotate).toBe(true);
    expect(voucherActionAvailability(phieu(), viewer({ isAdmin: true })).annotate).toBe(true);
    expect(voucherActionAvailability(phieu(), viewer()).annotate).toBe(false);
    expect(voucherActionAvailability(phieu({ user_id: null as never }), viewer({ currentUserId: null })).annotate).toBe(false);
  });
});

describe("phiếu do luồng khác lập", () => {
  it("phiếu của hồ sơ xử lý cọc: nội dung sửa ở luồng Đặt cọc, chứng từ vẫn bổ sung được", () => {
    expect(isReservationLeg({ system_source: "reservation.refund" })).toBe(true);
    expect(isReservationLeg({ system_source: null })).toBe(false);
    expect(voucherActionAvailability(phieu({ system_source: "reservation.refund" }), quanTri)).toMatchObject({ edit: { show: false }, annotate: true });
  });

  // Máy chủ khoá nội dung phiếu chi lợi nhuận và lương điều hành: bản sao sẽ thành phiếu chi ngoài sổ tổng.
  it.each(["profit.ledger_payout", "profit.manager_salary"])("%s: không Sửa, Khôi phục, Tạo bản sao, Dừng lặp; vẫn kiểm và bổ sung được", (system_source) => {
    const lap = phieu({ system_source, approval_status: "APPROVED", posting_status: "POSTED", repeat_cycle: "MONTH" });
    expect(voucherActionAvailability(lap, quanTri)).toEqual({ edit: { show: false, title: "" }, annotate: true, restore: false, copy: false, verify: true, stopRecurring: false });
    expect(voucherActionAvailability(phieu({ system_source, ...daHuy }), quanTri)).toMatchObject({ restore: false, copy: false, verify: false });
  });

  it("nguồn chia lợi nhuận cũ (profit.distribution) vẫn tạo bản sao được như phiếu thường", () => {
    expect(voucherActionAvailability(phieu({ system_source: "profit.distribution", ...daHuy }), quanTri).copy).toBe(true);
  });
});

describe("Sửa phiếu đã vào sổ: theo câu trả lời của máy chủ, không theo quyền trên web", () => {
  const daChi = phieu({ approval_status: "APPROVED", posting_status: "POSTED" });
  const nut = (edit: unknown) => docDanhSachNut([{ voucherId: "v1", state: "DA_CHI", pay: { allowed: false }, undo: { allowed: true }, cancel: { allowed: true }, edit }]).v1;
  const sua = (edit: unknown, xem = viewer()) => voucherActionAvailability(daChi, xem, nut(edit)).edit;
  it("được sửa thì nút sáng dù người xem không có quyền sửa nháp; bị chặn thì nút mờ kèm nguyên câu của máy chủ", () => {
    expect(sua({ allowed: true })).toEqual({ show: true, title: "Sửa phiếu" });
    expect(sua({ allowed: false, reason: "Sổ quỹ đã chốt tới 30/11." }, quanTri)).toEqual({ show: true, title: "Sửa: Sổ quỹ đã chốt tới 30/11.", disabled: true });
  });
  it("máy chủ chưa trả lời, hoặc bản cũ chưa có cửa Sửa: không bày nút, kể cả với quản trị", () => {
    expect(voucherActionAvailability(daChi, quanTri).edit.show).toBe(false);
    expect(sua(undefined, quanTri).show).toBe(false);
  });
});

it("payoutPostAllowedAsPayee: cờ chủ công ty hoặc quyền chi phủ cả công ty thì được; theo toà, dạng v1, không quyền thì không", () => {
  /** Cờ get_my_permissions_v2 trả cho chủ công ty / super admin. */
  const coChu = { __superadmin: true } as unknown as PermsLike;
  expect(payoutPostAllowedAsPayee(coChu, "distribute")).toBe(true);
  expect(payoutPostAllowedAsPayee({ shareholder_profit: { distribute: { org_wide: true, building_ids: [] } } }, "distribute")).toBe(true);
  expect(payoutPostAllowedAsPayee({ shareholder_profit: { distribute: { org_wide: false, building_ids: ["toa-ao"] } } }, "distribute")).toBe(false);
  expect(payoutPostAllowedAsPayee({ shareholder_profit: { distribute: true } }, "distribute")).toBe(false);
  expect(payoutPostAllowedAsPayee({ shareholder_profit: { distribute: { org_wide: true, building_ids: [] } } }, "pay_manager")).toBe(false);
  expect(payoutPostAllowedAsPayee(null, "distribute")).toBe(false);
});
