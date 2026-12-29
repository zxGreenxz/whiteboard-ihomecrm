import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import IncomeExpenseForm, { type IncomeExpensePrefill } from "@/components/income-expenses/IncomeExpenseForm";
import InvoiceDetailModal from "@/components/invoices/InvoiceDetailModal";
import PaymentsSummaryDialog from "@/components/invoices/PaymentsSummaryDialog";
import { useInvoice } from "@/hooks/useInvoices";
import { FIXED_EXPENSE_CATEGORIES, findTypeForFixedCategory } from "@/lib/fixedExpenseCategories";
import { pickableIeTypes } from "@/lib/ieTypeCatalog";
import { canUse } from "@/lib/permissionCheck";
import type { PendingReturn } from "@/lib/profitPendingReturns";
import { fixedFeePrefillAmount, type FixedFeeCell } from "@/lib/profitReportChecks";
import type { useProfitReportScope } from "./ProfitReportClose";

const ProfitVoucherViewer = lazy(() => import("@/components/reports/ProfitVoucherViewer"));
const RoomContractLifecycleDrawer = lazy(() => import("@/components/reports/room-contract-lifecycle/RoomContractLifecycleDrawer"));

type Dialog =
  | { type: "expense"; prefill: IncomeExpensePrefill }
  | { type: "voucher"; id: string; buildings: readonly string[] }
  | { type: "invoice"; id: string; title?: string; buildings: readonly string[] }
  | { type: "payments"; id: string; buildingId: string }
  | { type: "room"; id: string; name: string; anchor?: HTMLElement | null; buildings?: readonly string[] };

/** Bảng chốt và các dòng báo cáo cùng dùng một bộ hộp thoại, giữ nguyên tháng và bộ lọc. */
export function useProfitReportActions(
  scope: ReturnType<typeof useProfitReportScope>,
  startDate: string,
  endDate: string,
  pending?: ReadonlyMap<string, PendingReturn>,
) {
  const client = useQueryClient();
  const { perms, scopeReady, scopeIds, selectedOrganizationId, singleBuilding, expenseTypes } = scope;
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const canCreateAt = (id: string) => scopeReady && scopeIds.includes(id) && canUse(perms, "income_expenses", "create", id);
  const canCreate = scopeIds.some(canCreateAt);
  const canViewVoucher = (id?: string | null) => !!id && scopeIds.includes(id) && canUse(perms, "income_expenses", "view", id);
  const canViewInvoice = (id?: string | null) => !!id && scopeIds.includes(id) && canUse(perms, "invoices", "view", id);
  const canViewRoom = (id: string) => scopeIds.includes(id) && canUse(perms, "rooms", "view", id) && canUse(perms, "contracts", "view", id);

  // Quyền có thể thay đổi trong lúc đang xem. Đóng luôn, không để hộp cũ bật lại khi đổi bộ lọc.
  const allowed = scopeReady && (
    dialog?.type === "expense" ? canCreate && (!dialog.prefill.building_id || canCreateAt(dialog.prefill.building_id))
    : dialog?.type === "invoice" ? dialog.buildings.every(canViewInvoice)
    : dialog?.type === "payments" ? canViewInvoice(dialog.buildingId)
    : dialog?.type === "voucher" ? dialog.buildings.every(canViewVoucher)
    : dialog?.type === "room" ? (dialog.buildings?.every(canViewRoom) ?? true)
    : false
  );
  useEffect(() => { if (dialog && !allowed) setDialog(null); }, [dialog, allowed]);
  const paymentInvoice = useInvoice(allowed && dialog?.type === "payments" ? dialog.id : undefined);

  const refreshClose = useCallback(() => {
    if (!selectedOrganizationId) return;
    for (const queryKey of [
      ["profit-close-preview", selectedOrganizationId],
      ["profit-close-state", selectedOrganizationId],
      ["income-expenses", "accrual-month"],
      ["income-expenses", "profit-expense-review"],
      ["profit-post-lock"],
      ["profit-verification"],
      ["contract-settlement", "profit-commission-checks"],
      ["financial-analysis", "monthly-pnl"],
      ["landlord-settlement", "ihome"],
    ]) {
      // Thu chi có thể đã yêu cầu tải lại tháng này sau khi ghi, tránh huỷ lần tải đó.
      void client.invalidateQueries({ queryKey }, { cancelRefetch: queryKey[0] !== "income-expenses" });
    }
  }, [client, selectedOrganizationId]);

  const closeViewer = useCallback(() => {
    setDialog(null);
    // Các hộp chi tiết có thể sửa chứng từ tại chỗ, chỉ báo về khi đóng.
    refreshClose();
    if (dialog?.type === "invoice") {
      for (const queryKey of [
        ["invoices", "profit-income-month"], ["invoices", "profit-income-overlap"],
        ["reports", "vacant-room-notes"], ["profit-report-invoices"], ["invoice-amount-parts"],
      ]) void client.invalidateQueries({ queryKey }, { cancelRefetch: false });
    }
  }, [client, dialog, refreshClose]);
  const create = (buildingId?: string, rank?: number, amount = 0) => {
    if (!canCreate || (buildingId && !canCreateAt(buildingId))) {
      toast.error("Bạn không có quyền lập phiếu chi tại toà này.");
      return;
    }
    const prefill: IncomeExpensePrefill = { building_id: buildingId, period: { start_date: startDate, end_date: endDate } };
    if (rank !== undefined) {
      const available = pickableIeTypes(expenseTypes, {
        canPickRestricted: canUse(perms, "income_expenses", "restricted_create", buildingId),
      });
      // Khớp cùng khoá với bộ dò. Chỉ tra theo tên khi công ty chưa gắn khoá phí này.
      const key = FIXED_EXPENSE_CATEGORIES[rank]?.key;
      const type = key && expenseTypes.some(t => t.fee_category === key)
        ? available.find(t => t.fee_category === key)
        : findTypeForFixedCategory(available.filter(t => !t.fee_category), rank);
      if (type) {
        prefill.items = [{ income_expense_type_id: type.id, type_name: type.name, quantity: 1, unit_price: amount }];
      } else toast.info("Chưa tìm thấy loại chi phù hợp. Chọn hạng mục trong phiếu chi.");
    }
    setDialog({ type: "expense", prefill });
  };
  const openCreateExpense = () => create(singleBuilding && !singleBuilding.is_virtual ? singleBuilding.id : undefined);
  const openCreateMissingExpense = (row: { fixedRank?: number }) => create(singleBuilding?.id, row.fixedRank);
  const openCreateFixedFee = (cell: FixedFeeCell) =>
    create(cell.buildingId, FIXED_EXPENSE_CATEGORIES.findIndex(c => c.key === cell.key), fixedFeePrefillAmount(cell));
  const openVoucher = (id: string, buildings: readonly string[]) => setDialog({ type: "voucher", id, buildings });
  const openInvoice = (id: string, buildings: readonly string[], title?: string) => setDialog({ type: "invoice", id, buildings, title });
  const openPayments = (id: string, buildingId: string) => setDialog({ type: "payments", id, buildingId });
  const openRoom = (id: string, name: string, anchor: HTMLElement | null) => setDialog({ type: "room", id, name, anchor });

  // Bảng chốt chỉ gửi id chứng từ, không kèm toà. Kiểm quyền xem trên cả phạm vi của bảng.
  const closeActions = (buildings: readonly string[]) => ({
    onCreateExpense: buildings.some(canCreateAt) ? (cell: FixedFeeCell) => {
      if (buildings.includes(cell.buildingId)) openCreateFixedFee(cell);
    } : undefined,
    onVoucher: buildings.every(canViewVoucher) ? (id: string) => openVoucher(id, buildings) : undefined,
    onInvoice: buildings.every(canViewInvoice) ? (id: string) => openInvoice(id, buildings) : undefined,
    onRoom: buildings.every(canViewRoom) ? (id: string, name: string) => setDialog({ type: "room", id, name, buildings }) : undefined,
  });

  const dialogs = allowed && dialog && (
    <>
      {dialog.type === "expense" && (
        <IncomeExpenseForm
          open voucher={null} defaultType="EXPENSE" defaultPrefill={dialog.prefill}
          onOpenChange={open => { if (!open) setDialog(null); }}
          onSaved={refreshClose}
        />
      )}
      {dialog.type === "invoice" && (
        <InvoiceDetailModal open invoiceId={dialog.id} title={dialog.title} onOpenChange={open => { if (!open) closeViewer(); }} />
      )}
      {dialog.type === "payments" && (
        <PaymentsSummaryDialog open invoice={paymentInvoice.data ?? null} onOpenChange={open => { if (!open) setDialog(null); }} />
      )}
      <Suspense fallback={null}>
        {dialog.type === "voucher" && (
          <ProfitVoucherViewer key={dialog.id} voucherId={dialog.id} organizationId={selectedOrganizationId} onClose={closeViewer} />
        )}
        {dialog.type === "room" && (
          <RoomContractLifecycleDrawer
            key={dialog.id} roomId={dialog.id} roomName={dialog.name} pendingReturns={pending}
            initialYear={Number(startDate.slice(0, 4))} alignAfter={dialog.anchor} onClose={() => setDialog(null)}
          />
        )}
      </Suspense>
    </>
  );
  return { canCreate, canViewVoucher, canViewInvoice, openCreateExpense, openCreateMissingExpense, openCreateFixedFee,
    openVoucher, openInvoice, openPayments, openRoom, closeActions, dialogs };
}
