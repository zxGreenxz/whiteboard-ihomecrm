import { describe, expect, it, vi } from "vitest";
import * as customerCreditRpcModule from "../customerCreditRpc";
import { removeRefundedCredit } from "../customerCreditRefund";

import {
  buildCreditInvoiceCreateRpcArgs,
  buildForfeitWithCreditRpcArgs,
  buildInvoiceCreditLifecycleRpcArgs,
  buildMoveOutWithCreditRpcArgs,
  invokeCustomerCreditRpc,
  prepareCustomerCreditRequest,
  selectInvoiceCreateRpc,
  type CustomerCreditRpcInvoker,
} from "../customerCreditRpc";

const KEY = "invoice-credit-request-00000001";

describe("customer credit RPC request preparation", () => {
  it("trần tiền dư loại cọc, khoản ngoài doanh thu, nợ cũ và phần khuyến mãi", () => {
    const { invoiceCreditLimitError } = customerCreditRpcModule;
    const item = { service_id: null, description: 'Mẫu', type: 'OTHER' as const,
      unit_price: 3_000_000, quantity: 1, coefficient: 1, sort_order: 0 };
    const items = [item, { ...item, accounting_class: 'DEPOSIT' as const, unit_price: 5_000_000 },
      { ...item, accounting_class: 'NON_PNL' as const, unit_price: 1_000_000 }];
    const form = { items, applied_credit: 3_500_000, discount_amount: 3_500_000, previous_debt: 700_000 };
    expect(invoiceCreditLimitError(form)).toContain('tối đa 3.000.000đ.');
    expect(invoiceCreditLimitError({ ...form, discount_amount: 3_700_000 })).toContain('tối đa 2.800.000đ.');
    expect(invoiceCreditLimitError({ ...form, discount_amount: 3_000_000, applied_credit: 2_800_000 })).toBeNull();
  });
  it("trả đúng số tiền vừa xem, nhận lại đúng phiếu và giữ nguyên mã lệnh", () => {
    const request = prepareCustomerCreditRequest("customer-refund", KEY);
    const { buildCustomerCreditRefundArgs, readCustomerCreditRefund } = customerCreditRpcModule;
    const args = buildCustomerCreditRefundArgs("hd-a", 184000, request);
    expect(args).toEqual({ p_contract_id: "hd-a", p_expected_amount: 184000, p_idempotency_key: KEY });
    expect(() => buildCustomerCreditRefundArgs("hd-a", 0, request)).toThrow();
    const voucher_id = "00000000-0000-4000-8000-000000000004";
    expect(readCustomerCreditRefund({ voucher_id, code: "PC04", amount: 184000 }, 184000))
      .toEqual({ voucherId: voucher_id, code: "PC04" });
    expect(() => readCustomerCreditRefund({ voucher_id, code: "PC04", amount: 2000 }, 184000)).toThrow();
    expect(() => readCustomerCreditRefund(null, 184000)).toThrow();
  });
  it("bỏ phần tiền dư đã trả ở hoá đơn nháp, không xoá khuyến mãi", () => {
    expect(removeRefundedCredit(3_000_000, 'Khuyến mãi — Nợ 3.500.000 Tiền Thối', 3_500_000, 200_000))
      .toEqual({ discount_amount: 200_000, discount_notes: 'Khuyến mãi', applied_credit: 0 });
    expect(removeRefundedCredit(200000, "Giảm giá — Nợ 184.000 Tiền Thối", 184000))
      .toEqual({ discount_amount: 16000, discount_notes: "Giảm giá", applied_credit: 0 });
    expect(removeRefundedCredit(1000, undefined, 2000).discount_amount).toBe(0);
  });
  it.each([null, undefined])("gỡ tiền dư khi chưa có ghi chú (%s), giữ phần giảm khác", notes => {
    expect(removeRefundedCredit(200000, notes, 184000))
      .toEqual({ discount_amount: 16000, discount_notes: "", applied_credit: 0 });
  });
  it("keeps one idempotency key stable for every build of a prepared request", () => {
    const request = prepareCustomerCreditRequest("invoice-create", `  ${KEY}  `);

    expect(buildInvoiceCreditLifecycleRpcArgs("invoice-1", request)).toEqual({
      p_invoice_id: "invoice-1",
      p_idempotency_key: KEY,
    });
    expect(buildInvoiceCreditLifecycleRpcArgs("invoice-1", request)).toEqual({
      p_invoice_id: "invoice-1",
      p_idempotency_key: KEY,
    });
  });

  it.each(["short", "contains spaces 1", "bad/key/0001", "bad!key-0001"])(
    "rejects invalid idempotency key %s",
    (key) => {
      expect(() => prepareCustomerCreditRequest("invoice-create", key)).toThrow(
        /idempotency_key/,
      );
    },
  );
});

describe("credit-aware writer selection", () => {
  it("giữ khuyến mãi ngoài phần trừ tiền dư khi phòng 3 triệu có thêm 5 triệu cọc", () => {
    const { invoiceCreditAfterPromotion, capInvoiceCreditApplication } = customerCreditRpcModule;
    const requestedCredit = invoiceCreditAfterPromotion(3_000_000, 3_500_000, 200_000);
    expect(capInvoiceCreditApplication({ subtotal: 8_000_000, previousDebt: 0, requestedDiscount: 3_000_000, requestedCredit }))
      .toMatchObject({ appliedCredit: 2_800_000, discountAmount: 3_000_000, nonCreditDiscount: 200_000 });
    expect(invoiceCreditAfterPromotion(200_000, 3_500_000, 200_000)).toBe(0);
    expect(invoiceCreditAfterPromotion(3_700_000, 3_500_000, 200_000)).toBe(3_500_000);
  });
  it("caps applied credit at the invoice amount after non-credit discounts", () => {
    const cap = (customerCreditRpcModule as any).capInvoiceCreditApplication;
    expect(cap).toBeTypeOf("function");
    expect(cap({
      subtotal: 483_000,
      previousDebt: 0,
      requestedDiscount: 500_000,
      requestedCredit: 500_000,
    })).toEqual({
      appliedCredit: 483_000,
      discountAmount: 483_000,
      nonCreditDiscount: 0,
      remainingCredit: 17_000,
    });
    expect(cap({
      subtotal: 483_000,
      previousDebt: 0,
      requestedDiscount: 550_000,
      requestedCredit: 500_000,
    })).toEqual({
      appliedCredit: 433_000,
      discountAmount: 483_000,
      nonCreditDiscount: 50_000,
      remainingCredit: 67_000,
    });
  });

  it("routes invoices with applied credit only to the atomic wrapper", () => {
    expect(selectInvoiceCreateRpc(1)).toBe("create_invoice_with_credit_v1");
    expect(selectInvoiceCreateRpc(0)).toBe("create_invoice_v1");
  });

  it("giữ nguyên dòng cọc và gửi riêng tiền dư, giảm giá để máy chủ tính trần", () => {
    const items = [{ accounting_class: "REVENUE", amount: 3_000_000 }, { accounting_class: "DEPOSIT", amount: 5_000_000 }];
    const args = buildCreditInvoiceCreateRpcArgs(
      { p_items: items, p_discount_amount: 3_000_000 },
      2_800_000,
      prepareCustomerCreditRequest("invoice-create", KEY),
    );
    expect(args).toMatchObject({ p_items: items, p_applied_credit: 2_800_000, p_non_credit_discount_amount: 200_000 });
    expect(args).not.toHaveProperty("p_voucher_id");
  });

  it("maps invoice credit without exposing a direct compatibility-ledger write", () => {
    const args = buildCreditInvoiceCreateRpcArgs(
      {
        p_contract_id: "contract-1",
        p_items: [],
        p_discount_amount: 175_000,
      },
      125_000,
      prepareCustomerCreditRequest("invoice-create", KEY),
    );

    expect(args).toEqual({
      p_contract_id: "contract-1",
      p_items: [],
      p_discount_amount: 175_000,
      p_applied_credit: 125_000,
      p_non_credit_discount_amount: 50_000,
      p_idempotency_key: KEY,
    });
    expect(args).not.toHaveProperty("amount");
    expect(args).not.toHaveProperty("source_invoice_id");
  });

  it("rejects non-positive or over-precision invoice credit", () => {
    const request = prepareCustomerCreditRequest("invoice-create", KEY);
    expect(() => buildCreditInvoiceCreateRpcArgs({ p_discount_amount: 1 }, 0, request)).toThrow(
      /positive/,
    );
    expect(() => buildCreditInvoiceCreateRpcArgs({ p_discount_amount: 2 }, 1.001, request)).toThrow(
      /decimal places/,
    );
    expect(() =>
      buildCreditInvoiceCreateRpcArgs({ p_discount_amount: 100 }, 101, request),
    ).toThrow(/include the full applied_credit/);
  });
});

describe("termination wrapper arguments", () => {
  it("builds the forfeit payload with the same stable key", () => {
    const request = prepareCustomerCreditRequest("contract-forfeit", KEY);
    expect(
      buildForfeitWithCreditRpcArgs(
        {
          contractId: "contract-1",
          forfeitDate: "2026-07-21",
          extraCharges: [{ amount: 50_000 }],
        },
        request,
      ),
    ).toEqual({
      p_contract_id: "contract-1",
      p_forfeit_date: "2026-07-21",
      p_extra_charges: [{ amount: 50_000 }],
      p_idempotency_key: KEY,
    });
  });

  it("builds the full move-out payload without a second client write", () => {
    const request = prepareCustomerCreditRequest("contract-move-out", KEY);
    expect(
      buildMoveOutWithCreditRpcArgs(
        {
          contractId: "contract-1",
          moveOutDate: "2026-07-21",
          depositRefund: 1_000_000,
          excessRent: 250_000,
          shortfallMode: "DEBT",
        },
        request,
      ),
    ).toEqual(
      expect.objectContaining({
        p_contract_id: "contract-1",
        p_excess_rent: 250_000,
        p_shortfall_mode: "DEBT",
        p_idempotency_key: KEY,
      }),
    );
  });
});

describe("fail-closed invocation", () => {
  it("throws the wrapper error after exactly one RPC and never chooses fallback", async () => {
    const error = { code: "55000", message: "credit reconciliation required" };
    const rpc = vi.fn().mockResolvedValue({ data: null, error }) as unknown as
      CustomerCreditRpcInvoker;

    await expect(
      invokeCustomerCreditRpc(
        rpc,
        "cancel_invoice_with_credit_v1",
        buildInvoiceCreditLifecycleRpcArgs(
          "invoice-1",
          prepareCustomerCreditRequest("invoice-cancel", KEY),
        ),
      ),
    ).rejects.toBe(error);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith(
      "cancel_invoice_with_credit_v1",
      expect.objectContaining({ p_idempotency_key: KEY }),
    );
  });
});
