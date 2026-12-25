import { describe, it, expect } from "vitest";
import {
  isNonCashVoucher,
  isForfeitRevenueVoucher,
  isForfeitOffsetVoucher,
  forfeitKqkdGate,
  forfeitKqkdReasonValid,
  FORFEIT_KQKD_REASON_MIN,
  FORFEIT_REVENUE_SOURCE,
  FORFEIT_OFFSET_SOURCE,
} from "../financeV2VoucherState";

describe("isNonCashVoucher — phiếu không qua sổ quỹ", () => {
  it.each([
    [{ posting_mode: "NON_CASH", posting_status: "NOT_APPLICABLE" }, true],
    [{ posting_mode: "CASHBOOK", posting_status: "NOT_APPLICABLE" }, true],
    [{ posting_mode: "NON_CASH", posting_status: null }, true],
    [{ posting_mode: "CASHBOOK", posting_status: "UNPOSTED" }, false],
    [{ posting_mode: null, posting_status: "POSTED" }, false],
    [null, false],
  ])("%o ⇒ %s", (voucher, mongDoi) => {
    expect(isNonCashVoucher(voucher)).toBe(mongDoi);
  });
});

describe("Nhận diện hai chân cặp bút toán bỏ cọc", () => {
  it("nhận chân doanh thu theo system_source", () => {
    expect(isForfeitRevenueVoucher({ system_source: FORFEIT_REVENUE_SOURCE })).toBe(true);
    expect(isForfeitOffsetVoucher({ system_source: FORFEIT_REVENUE_SOURCE })).toBe(false);
  });

  it("nhận chân đối ứng theo system_source", () => {
    expect(isForfeitOffsetVoucher({ system_source: FORFEIT_OFFSET_SOURCE })).toBe(true);
    expect(isForfeitRevenueVoucher({ system_source: FORFEIT_OFFSET_SOURCE })).toBe(false);
  });

  it("KHÔNG đoán theo tên phiếu — tên do người dùng gõ lại được", () => {
    // Phiếu thường đặt tên y hệt vẫn không phải bút toán bỏ cọc: guard ở server
    // canh theo system_source, nên UI phải canh cùng một cột.
    const giaMao = { system_source: null, name: "Doanh thu bỏ cọc — HĐ ABC" };
    expect(isForfeitRevenueVoucher(giaMao)).toBe(false);
    expect(isForfeitOffsetVoucher(giaMao)).toBe(false);
  });

  it("phiếu thường và giá trị rỗng đều trả false", () => {
    for (const v of [null, undefined, {}, { system_source: "invoice.collection.v5" }]) {
      expect(isForfeitRevenueVoucher(v)).toBe(false);
      expect(isForfeitOffsetVoucher(v)).toBe(false);
    }
  });
});

describe("forfeitKqkdGate — ai mở được ô nào trên phiếu bỏ cọc", () => {
  const REV = { system_source: FORFEIT_REVENUE_SOURCE, approval_status: "APPROVED" as const };
  const OFF = { system_source: FORFEIT_OFFSET_SOURCE, approval_status: "APPROVED" as const };
  const THUONG = { system_source: null, approval_status: "APPROVED" as const };

  const chuCongTy = { isAdmin: false, isCompanyOwner: true };
  const superAdmin = { isAdmin: true, isCompanyOwner: false };
  const quanLyToa = { isAdmin: false, isCompanyOwner: false };

  it("chủ công ty mở được cửa KQKD trên chân doanh thu", () => {
    const g = forfeitKqkdGate(REV, chuCongTy);
    expect(g.forfeitKqkdMode).toBe(true);
    // Và cửa hẹp LOẠI TRỪ đường sửa thường — đây là điểm chính.
    expect(g.canEditNormally).toBe(false);
  });

  it("super admin cũng chỉ được cửa hẹp, KHÔNG được sửa mọi ô", () => {
    // Trước đợt này super admin có canEdit = true trên mọi phiếu, nên form mời
    // sửa số tiền rồi trigger writer thanh lý từ chối bằng một câu khó hiểu.
    const g = forfeitKqkdGate(REV, superAdmin);
    expect(g.forfeitKqkdMode).toBe(true);
    expect(g.canEditNormally).toBe(false);
  });

  it("quản lý toà KHÔNG mở được gì trên phiếu bỏ cọc", () => {
    const g = forfeitKqkdGate(REV, quanLyToa);
    expect(g.forfeitKqkdMode).toBe(false);
    expect(g.canEditNormally).toBe(false);
  });

  it("chân ĐỐI ỨNG khoá với tất cả — kể cả chủ công ty và super admin", () => {
    // kqkd của chân cấn cọc phải bằng 0 vĩnh viễn; server trả P0001 nếu gọi.
    for (const ai of [chuCongTy, superAdmin, quanLyToa]) {
      const g = forfeitKqkdGate(OFF, ai);
      expect(g.forfeitKqkdMode).toBe(false);
      expect(g.canEditNormally).toBe(false);
      expect(g.isForfeitLeg).toBe(true);
    }
  });

  it("phiếu bỏ cọc ĐÃ HUỶ thì đóng cửa", () => {
    const g = forfeitKqkdGate(
      { system_source: FORFEIT_REVENUE_SOURCE, approval_status: "CANCELLED" },
      chuCongTy,
    );
    expect(g.forfeitKqkdMode).toBe(false);
  });

  it("phiếu bỏ cọc CHỜ DUYỆT vẫn đi cửa hẹp, không đi đường thường", () => {
    // Đường thường sẽ chết ở trigger writer thanh lý dù phiếu đang chờ duyệt.
    const g = forfeitKqkdGate(
      { system_source: FORFEIT_REVENUE_SOURCE, approval_status: "UNAPPROVED" },
      chuCongTy,
    );
    expect(g.forfeitKqkdMode).toBe(true);
    expect(g.canEditNormally).toBe(false);
  });

  it("phiếu thường: chỉ Chờ duyệt mới mở đường sửa — super admin cũng không sửa phiếu đã duyệt", () => {
    // Đợt 1 sửa phiếu (25/09/2026): bỏ "Sửa phiếu (Super Admin)" — máy chủ không
    // còn cửa ghi nào cho phiếu đã duyệt/đã huỷ, bấm Lưu chỉ ăn lỗi.
    expect(forfeitKqkdGate(THUONG, superAdmin)).toEqual({
      isForfeitLeg: false, forfeitKqkdMode: false, canEditNormally: false,
    });
    expect(forfeitKqkdGate(THUONG, quanLyToa).canEditNormally).toBe(false);
    expect(
      forfeitKqkdGate({ system_source: null, approval_status: "UNAPPROVED" }, quanLyToa)
        .canEditNormally,
    ).toBe(true);
    expect(
      forfeitKqkdGate({ system_source: "contract.commission", approval_status: "UNAPPROVED" }, quanLyToa)
        .canEditNormally,
    ).toBe(true);
  });

  it("phiếu Chờ duyệt nhưng gắn hoá đơn / chia lợi nhuận / hệ thống khác ⇒ chỉ xem", () => {
    const cho = { system_source: null, approval_status: "UNAPPROVED" as const };
    expect(forfeitKqkdGate({ ...cho, invoice_id: "i1" }, superAdmin).canEditNormally).toBe(false);
    expect(forfeitKqkdGate({ ...cho, shareholder_id: "s1" }, superAdmin).canEditNormally).toBe(false);
    expect(
      forfeitKqkdGate({ ...cho, system_source: "invoice.collection.v5" }, superAdmin).canEditNormally,
    ).toBe(false);
  });

  it("tạo phiếu mới (không có voucher) vẫn sửa được bình thường", () => {
    expect(forfeitKqkdGate(null, quanLyToa).canEditNormally).toBe(true);
    expect(forfeitKqkdGate(undefined, quanLyToa).forfeitKqkdMode).toBe(false);
  });
});

describe("forfeitKqkdReasonValid — cùng ngưỡng với server", () => {
  it("giữ đúng con số mà set_forfeit_voucher_kqkd_v1 bắt (22023 khi < 8)", () => {
    expect(FORFEIT_KQKD_REASON_MIN).toBe(8);
  });

  it("từ chối lý do rỗng, thiếu, hoặc chỉ toàn khoảng trắng", () => {
    // Server dùng btrim rồi mới đếm — client phải cắt y hệt, nếu không người
    // dùng bấm được nút rồi mới ăn lỗi 22023.
    for (const r of [null, undefined, "", "   ", "\n\t  ", "ngan"]) {
      expect(forfeitKqkdReasonValid(r)).toBe(false);
    }
  });

  it("nhận lý do đủ 8 ký tự sau khi cắt khoảng trắng", () => {
    expect(forfeitKqkdReasonValid("12345678")).toBe(true);
    expect(forfeitKqkdReasonValid("  12345678  ")).toBe(true);
    expect(forfeitKqkdReasonValid("  1234567  ")).toBe(false);
  });
});
