import { describe, expect, it } from "vitest";
import {
  calculateReservationSplit,
  reservationRefundPaymentSchema,
  reservationSettlementFormSchema,
  THIEU_ANH_HOAN_TIEN,
} from "../reservationSettlementForm";

const base = {
  depositAmount: 3_000_000,
  refundAmount: 0,
  refundMode: "NONE",
  settlementDate: "2026-09-10",
  reasonCode: "CHANGED_MIND",
  reasonText: "",
  refundAccountId: null,
} as const;

describe("calculateReservationSplit", () => {
  it("keeps the refundable amount out of retained revenue", () => {
    expect(calculateReservationSplit(3_000_000, 1_000_000)).toEqual({
      retainedAmount: 2_000_000,
      refundAmount: 1_000_000,
    });
  });

  it.each([-1, 3_000_001, 0.5, Number.NaN])(
    "rejects an invalid refund amount %s",
    (refundAmount) => {
      expect(() => calculateReservationSplit(3_000_000, refundAmount)).toThrow();
    },
  );
});

describe("reservationSettlementFormSchema", () => {
  it("accepts the zero-refund default without a cashbook", () => {
    expect(reservationSettlementFormSchema.parse(base).refundMode).toBe("NONE");
  });

  it("requires NOW or LATER when a refund is due", () => {
    expect(() => reservationSettlementFormSchema.parse({ ...base, refundAmount: 1_000_000 })).toThrow();
  });

  it("requires a real cashbook selection for an immediate refund", () => {
    expect(() => reservationSettlementFormSchema.parse({
      ...base,
      refundAmount: 1_000_000,
      refundMode: "NOW",
    })).toThrow();
  });

  it("hoàn ngay phải có ảnh chứng từ; hoàn sau thì chưa cần", () => {
    const hoanNgay = { ...base, refundAmount: 1_000_000, refundMode: "NOW", refundAccountId: "00000000-0000-4000-8000-000000000010" };
    const thieu = reservationSettlementFormSchema.safeParse(hoanNgay);
    expect(thieu.error?.issues).toEqual([expect.objectContaining({ path: ["refundAttachments"], message: THIEU_ANH_HOAN_TIEN })]);
    expect(reservationSettlementFormSchema.safeParse({ ...hoanNgay, refundAttachments: ["https://example.com/a.png"] }).success).toBe(true);
    expect(reservationSettlementFormSchema.safeParse({ ...hoanNgay, refundMode: "LATER", refundAccountId: null }).success).toBe(true);
  });

  it("does not require a cashbook for a deferred refund", () => {
    expect(reservationSettlementFormSchema.parse({
      ...base,
      refundAmount: 1_000_000,
      refundMode: "LATER",
    }).refundAccountId).toBeNull();
  });

  it("requires an explanation for OTHER", () => {
    expect(() => reservationSettlementFormSchema.parse({
      ...base,
      reasonCode: "OTHER",
      reasonText: "   ",
    })).toThrow();
  });
});

describe("reservationRefundPaymentSchema", () => {
  const hoan = { accountId: "00000000-0000-4000-8000-000000000010", paidOn: "2026-09-10" };
  it("trả khoản đang chờ hoàn phải có ảnh chứng từ", () => {
    expect(reservationRefundPaymentSchema.safeParse({ ...hoan, refundAttachments: [] }).error?.issues[0]?.message).toBe(THIEU_ANH_HOAN_TIEN);
    expect(reservationRefundPaymentSchema.safeParse({ ...hoan, refundAttachments: ["https://example.com/a.png"] }).success).toBe(true);
  });
});
