import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const migrationPath = resolve(
  process.cwd(),
  "supabase/migrations/20260721135000_customer_credit_application_v1.sql",
);
const sql = readFileSync(migrationPath, "utf8");

it("trả dư đi qua cổng số dư, giữ đúng thứ tự khoá và không cho web ghi bảng nối", () => {
  const refund = readFileSync("supabase/migrations/20261226132618_tra_tien_du_cho_khach.sql", "utf8");
  const body = refund.slice(refund.indexOf("FUNCTION public.refund_customer_credit_v1("));
  expect(body.indexOf("PERFORM app_private.lock_org_for_decision_v1")).toBeLessThan(body.indexOf("FOR UPDATE OF c"));
  expect(body.indexOf("credit_lot_id IS NULL")).toBeLessThan(body.indexOf("contract_customer_credit_balance_v1"));
  expect(body).toContain("v_actor, p_contract_id, v_amount, NULL, 'MANUAL'");
  expect(refund).toContain("customer_credit_refund_applications ENABLE ROW LEVEL SECURITY");
  expect(refund).toContain("REVOKE ALL ON TABLE app_private.customer_credit_refund_applications FROM PUBLIC, anon, authenticated");
  expect(body).toContain("GRANT EXECUTE ON FUNCTION public.refund_customer_credit_v1(uuid, numeric, text) TO authenticated");
});

function functionBody(name: string): string {
  const start = sql.indexOf(`FUNCTION ${name}(`);
  const next = sql.indexOf("CREATE OR REPLACE FUNCTION", start + 1);
  return sql.slice(start, next === -1 ? undefined : next);
}

/**
 * Thân hàm của ĐỊNH NGHĨA ĐANG CHẠY — quét toàn bộ thư mục migration, lấy
 * `CREATE OR REPLACE` CUỐI CÙNG.
 *
 * Vì sao cần bên cạnh `functionBody` (đọc file bị ghim ở trên): repo sửa hành vi
 * bằng forward-fix, nên một hàm được định nghĩa lại ở migration muộn hơn. Khi đó
 * khẳng định trên file cũ vẫn XANH vĩnh viễn — file đó bị đóng băng bởi
 * migration-policy.json và băm sha256 trong check-migration-provenance, nên vế
 * "actual" là HẰNG SỐ, không phải phép đo.
 *
 * Đo 06/08/2026: `create_invoice_with_credit_v1` đã dời sang
 * 20260728150000_enable_non_cash_overpay_credit.sql. Bất biến tiền vẫn còn ở bản
 * mới (đã kiểm), nhưng test cũ KHÔNG nói được điều đó — nó chỉ nói bản 21/07.
 *
 * Khuôn lấy từ `liveDefinitionOf()` ở salaryCompletionDate.test.ts.
 */
function liveFunctionBody(qualified: string): { file: string; body: string } {
  const dir = "supabase/migrations";
  const re = new RegExp(`CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+${qualified}\\s*\\(`, "i");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort().reverse()) {
    const text = readFileSync(`${dir}/${f}`, "utf8");
    const at = text.search(re);
    if (at < 0) continue;
    const next = text.indexOf("CREATE OR REPLACE FUNCTION", at + 1);
    return { file: f, body: text.slice(at, next === -1 ? undefined : next) };
  }
  throw new Error(`Không tìm thấy định nghĩa nào của ${qualified}`);
}

describe("customer credit lifecycle migration", () => {
  it("runs after history repair and backfills multi-lot negatives by FIFO split", () => {
    expect(migrationPath).toContain("20260721135000");
    expect(sql).toContain("ORDER BY lot.created_at, lot.id");
    expect(sql).toContain("v_take := LEAST(v_lot.remaining_amount, v_needed)");
    expect(sql).toContain("amount = -v_take");
    expect(sql).toContain("CUSTOMER_CREDIT_FIFO_SPLIT");
    expect(sql).toContain(
      "ORDER BY lot.created_at, lot.source_excess_amount_id, lot.id",
    );
  });

  it("makes linked and negative compatibility-ledger writes core-only", () => {
    expect(sql).toContain("guard_customer_credit_ledger_v1");
    expect(sql).toContain("NEW.credit_lot_id IS NOT NULL OR NEW.amount < 0");
    expect(sql).toContain(
      "REVOKE INSERT, UPDATE, DELETE ON public.excess_amounts",
    );
  });

  it("blocks direct cancel/delete/restore updates for invoices with credit", () => {
    expect(sql).toContain("guard_invoice_credit_lifecycle_v1");
    expect(sql).toContain(
      "Invoice credit lifecycle changes are core-writer only",
    );
    expect(sql).toContain("a00_invoice_credit_lifecycle_guard");
  });

  it("enforces composite tenant provenance for lots and applications", () => {
    expect(sql).toContain("customer_credit_lots_collection_org_fkey");
    expect(sql).toContain("customer_credit_lots_tender_org_fkey");
    expect(sql).toContain("customer_credit_lots_payment_org_fkey");
    expect(sql).toContain("customer_credit_lots_excess_org_fkey");
    expect(sql).toContain("customer_credit_applications_invoice_org_fkey");
    expect(sql).toContain("customer_credit_applications_reversal_excess_org_fkey");
    expect(sql).toContain("VALIDATE CONSTRAINT customer_credit_applications_lot_org_fkey");
  });

  it("reverses applications in locked LIFO order with an opposing ledger row", () => {
    expect(sql).toContain("reverse_customer_credit_application_lifo_v1");
    expect(sql).toContain(
      "ORDER BY application_row.applied_at DESC, application_row.id DESC",
    );
    expect(sql).toContain("v_lot.remaining_amount + v_application.amount");
    expect(sql).toContain("reversal_excess_amount_id = v_reversal_excess_id");
  });

  it.each([
    "create_invoice_with_credit_v1",
    "terminate_contract_forfeit_with_credit_v1",
    "terminate_contract_move_out_with_credit_v1",
    "cancel_invoice_with_credit_v1",
    "soft_delete_invoice_with_credit_v1",
    "bulk_soft_delete_invoices_with_credit_v1",
    "super_admin_force_cancel_invoice_with_credit_v1",
    "restore_invoice_with_credit_v1",
  ])("defines the atomic wrapper %s", (rpcName) => {
    expect(sql).toContain(`FUNCTION public.${rpcName}`);
  });

  it("never hard-deletes credit application or compatibility-ledger history", () => {
    expect(sql).not.toMatch(/DELETE\s+FROM\s+public\.customer_credit_applications/i);
    expect(sql).not.toMatch(/DELETE\s+FROM\s+public\.excess_amounts/i);
  });

  it("replays completed idempotent operations before checking the feature route", () => {
    for (const name of [
      "app_private.apply_customer_credit_fifo_v1",
      "app_private.reverse_customer_credit_application_lifo_v1",
    ]) {
      const body = functionBody(name);
      expect(body.indexOf("v_operation.completed_at IS NOT NULL")).toBeGreaterThan(-1);
      expect(body.indexOf("evaluate_feature_route")).toBeGreaterThan(
        body.indexOf("v_operation.completed_at IS NOT NULL"),
      );
    }
  });

  it("starts in SHADOW, preserves an existing mode, and hides generic RPCs", () => {
    expect(sql).toContain(
      "'customer.credit.apply.v1', 'invoices', 'MONEY', 'SHADOW'",
    );
    expect(sql).not.toContain("SET mode = 'ON'");
    expect(sql).not.toContain("SET mode = EXCLUDED.mode");
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.apply_customer_credit_v1[\s\S]*?FROM PUBLIC, anon, authenticated, service_role;/,
    );
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.reverse_customer_credit_application_v1[\s\S]*?FROM PUBLIC, anon, authenticated, service_role;/,
    );
    expect(sql).not.toContain("GRANT EXECUTE ON FUNCTION public.apply_customer_credit_v1");
    expect(sql).not.toContain(
      "GRANT EXECUTE ON FUNCTION public.reverse_customer_credit_application_v1",
    );
  });

  it("requires invoice discount to equal non-credit discount plus applied credit", () => {
    // Đọc ĐỊNH NGHĨA ĐANG CHẠY, không đọc file migration bị ghim: hàm này đã được
    // định nghĩa lại ở một migration muộn hơn, nên khẳng định trên file cũ chỉ nói
    // về bản 21/07 và sẽ xanh vĩnh viễn dù bản đang chạy có bỏ mất bất biến.
    const { file, body } = liveFunctionBody("public.create_invoice_with_credit_v1");
    expect(body, `định nghĩa sống ở ${file}`).toContain("p_non_credit_discount_amount");
    expect(body, `định nghĩa sống ở ${file}`).toContain(
      "Invoice discount must equal non-credit discount plus applied credit",
    );
  });

  it.each(["public.create_invoice_with_credit_v1", "public.restore_invoice_with_credit_v1"])(
    "%s chỉ ghi doanh thu sau khi đã trừ tiền dư",
    (name) => {
      const { body } = liveFunctionBody(name);
      const apply = body.indexOf("app_private.apply_customer_credit_fifo_v1(");
      expect(apply).toBeGreaterThan(0);
      expect(body.indexOf("app_private.recognize_invoice_credit_v1(")).toBeGreaterThan(apply);
    },
  );

  it("uses a restore-cycle key derived from the pending reversal set", () => {
    const body = functionBody("public.restore_invoice_with_credit_v1");
    expect(body).toContain("v_restore_fingerprint");
    expect(body).toContain(":cycle:");
    expect(body).toContain("restoration_idempotency_key = v_apply_key");
  });

  it("orders bulk deletion by newest active application", () => {
    const body = functionBody("public.bulk_soft_delete_invoices_with_credit_v1");
    expect(body).toContain("latest_application.applied_at DESC NULLS LAST");
  });

  it("keeps legacy termination as a zero-credit compatibility shim", () => {
    const assertion = functionBody(
      "app_private.assert_contract_has_no_customer_credit_v1",
    );
    const balance = functionBody(
      "app_private.contract_customer_credit_balance_v1",
    );
    const forfeit = functionBody("public.terminate_contract_forfeit");
    const moveOut = functionBody("public.terminate_contract_move_out");

    expect(balance).toContain("excess.credit_lot_id IS NULL");
    expect(balance).not.toContain("source_invoice.deleted_at IS NULL");
    expect(balance).toContain("lot.status = 'ACTIVE'");
    expect(balance).toContain("v_ledger_balance IS DISTINCT FROM v_balance");
    expect(assertion).toContain("IF v_balance > 0 THEN");
    for (const body of [forfeit, moveOut]) {
      expect(body).toContain("app_private.accounting_chain_writer_xids");
      expect(body).toContain("IF NOT v_core_writer THEN");
      expect(body).toContain(
        "app_private.assert_contract_has_no_customer_credit_v1",
      );
      expect(body).toContain("public.can_do_on_building(");
    }
    expect(forfeit).toContain("public.terminate_contract_forfeit_impl(");
    expect(moveOut).toContain("public.terminate_contract_move_out_impl(");
    expect(sql).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.terminate_contract_forfeit\(uuid, date, jsonb\)[\s\S]*?TO authenticated, service_role;/,
    );
    expect(sql).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.terminate_contract_move_out\([\s\S]*?TO authenticated, service_role;/,
    );
  });

  it("skips the gated forfeit writer when verified credit is zero", () => {
    const body = functionBody(
      "public.terminate_contract_forfeit_with_credit_v1",
    );
    expect(body).toContain(
      "app_private.contract_customer_credit_balance_v1",
    );
    expect(body).toContain("IF v_credit_balance > 0 THEN");
    expect(body).toContain("'application_kind', 'FORFEIT'");
    expect(body).toContain("'applied_amount', 0");
  });
});
