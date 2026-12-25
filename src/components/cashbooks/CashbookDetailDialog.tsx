import { useNavigate } from "react-router-dom";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { History, X, Pencil, Trash2, Wallet } from "lucide-react";
import { type AccountWithBalance } from "@/hooks/useAccounts";
import {
  useCashbookAccessAdminV2,
  useCashbookOrgId,
  useProfileLabels,
  type CashbookAccessMemberV2,
} from "@/components/cashbooks/CashbookForm";
import { useFinanceV2Routes, isCanonicalAccess } from "@/lib/financeV2Route";
import { useIsMobile } from "@/hooks/use-mobile";
import { useMyPermissions } from "@/hooks/useMyPermissions";
import { formatDate } from "@/lib/formatDate";
import { canUse } from "@/lib/permissionPages";
import { formatVND } from "@/lib/utils";
import { InlineSkeleton } from "@/components/loading/LoadingState";
import CashbookStopAction from "@/components/cashbooks/CashbookStopAction";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  account: AccountWithBalance | null;
  onEdit: (acc: AccountWithBalance) => void;
  onDelete: (id: string) => void;
  onReopenHistory: (acc: AccountWithBalance) => void;
}


const Row = ({
  label,
  value,
}: {
  label: string;
  value: React.ReactNode;
}) => (
  <div className="flex items-start justify-between gap-3 py-3 border-b border-zinc-200 last:border-b-0">
    <div className="text-[15px] text-zinc-700 shrink-0">{label}</div>
    <div className="text-[15px] font-semibold text-zinc-900 text-right break-words">
      {value || "—"}
    </div>
  </div>
);

export function CashbookDetailDialog({
  open,
  onOpenChange,
  account,
  onEdit,
  onDelete,
  onReopenHistory,
}: Props) {
  const navigate = useNavigate();
  const isMobile = useIsMobile();

  // ── Finance V2 (route-aware): khi org của sổ có access route CANONICAL,
  //    hiển thị 2 dòng CUSTODIAN/KNOWER (get_cashbook_access_admin_v2) thay
  //    dòng "Người được phép sử dụng". Chưa CANONICAL → giữ NGUYÊN hiển thị
  //    legacy. Máy chủ đòi quyền cashbooks.share: không có thì không hỏi và
  //    không bày dòng phân quyền.
  const v2Routes = useFinanceV2Routes();
  const orgFromAccount = account?.organization_id ?? null;
  const orgIdQuery = useCashbookOrgId(open ? account?.id : null, orgFromAccount);
  const cashbookOrgId = orgFromAccount ?? orgIdQuery.data ?? null;
  const v2AccessMode = isCanonicalAccess(v2Routes.getOrg(cashbookOrgId));
  const permsQuery = useMyPermissions();
  const canSeeAccess = canUse(permsQuery.data, "cashbooks", "share");
  const accessQuery = useCashbookAccessAdminV2(
    account?.id ?? null,
    open && v2AccessMode && canSeeAccess
  );
  const access = accessQuery.data ?? null;
  const { data: profileLabels, isLoading: dangTaiTen } = useProfileLabels(
    access
      ? [...access.custodians, ...access.knowers].map((m) => m.user_id)
      : []
  );

  if (!account) return null;

  // Không đọc được số dư thì hiện «—» như ở danh sách; ép về số là thành «0 đ».
  const balanceText = (amount: number | null | undefined) =>
    account.balance_visible ? formatVND(Number(amount)) : "—";

  const showV2Access = v2AccessMode && !!access;
  const hideAccess = v2AccessMode && !!permsQuery.data && !canSeeAccess;
  const memberNames = (list: CashbookAccessMemberV2[]) =>
    list.length > 0 && dangTaiTen
      ? <InlineSkeleton label="tên người giữ sổ" width="8rem" />
      : list.map((m) => profileLabels?.get(m.user_id) ?? "Không rõ tên").join(", ");

  const isRefundLogAccount =
    typeof account.name === "string" &&
    (account.name.trim().endsWith("Thối") ||
      account.name.trim() === "Làm tròn tiền thiếu");

  const handleViewIncomeExpense = () => {
    onOpenChange(false);
    if (isRefundLogAccount) {
      navigate(`/finance/refund-log?account_id=${account.id}`);
    } else {
      navigate(`/income-expense?account_id=${account.id}`);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={
          isMobile
            ? "max-w-full w-full h-[100vh] !top-0 !left-0 !translate-x-0 !translate-y-0 rounded-none p-0 overflow-hidden flex flex-col"
            : "max-w-md p-0 overflow-hidden flex flex-col"
        }
      >
        {/* Green header */}
        <header className="bg-emerald-600 text-white flex items-center px-3 py-4 relative">
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="absolute left-3 p-1.5 rounded hover:bg-white/10 active:bg-white/20"
            aria-label="Đóng"
          >
            <X className="h-6 w-6" />
          </button>
          <DialogTitle className="flex-1 text-center text-base font-bold uppercase tracking-wide">
            Thông tin sổ quỹ
          </DialogTitle>
        </header>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-3 py-4">
          <div className="bg-zinc-100/70 rounded-2xl p-4">
            <Row label="Tên sổ quỹ:" value={account.name} />
            <Row label="Phụ trách:" value={account.owner_name || "—"} />
            {showV2Access && access ? (
              <>
                <Row
                  label="Người giữ sổ (CUSTODIAN):"
                  value={memberNames(access.custodians) || "—"}
                />
                <Row
                  label="Người biết sổ (KNOWER):"
                  value={memberNames(access.knowers) || "—"}
                />
              </>
            ) : hideAccess ? null : (
              // Đang chờ: vạch xám trong ô (chủ chốt 02/10/2026). Đọc hỏng thì nói rõ là chưa
              // tải được — "—" dễ bị đọc thành "sổ không ai có quyền". Route chưa CANONICAL: "—".
              <Row
                label="Phân quyền sổ:"
                value={
                  v2Routes.isLoading || orgIdQuery.isLoading || accessQuery.isLoading || (v2AccessMode && permsQuery.isLoading)
                    ? <InlineSkeleton label="phân quyền sổ" width="8rem" />
                    : orgIdQuery.isError || accessQuery.isError || (v2AccessMode && permsQuery.isError)
                      ? <span className="text-destructive">Chưa tải được phân quyền sổ</span>
                      : "—"
                }
              />
            )}
            <Row
              label="Ngày chốt số dư đầu kỳ:"
              value={
                account.initial_date
                  ? formatDate(account.initial_date)
                  : "—"
              }
            />
            <Row
              label="Số dư đầu kỳ:"
              value={balanceText(account.initial_amount)}
            />
            <Row
              label="Số dư hiện tại:"
              value={
                <span
                  className={
                    !account.balance_visible
                      ? "text-muted-foreground"
                      : Number(account.current_amount) < 0
                        ? "text-red-600"
                        : "text-emerald-600"
                  }
                >
                  {balanceText(account.current_amount)}
                </span>
              }
            />
            {account.lock_date && (
              <Row
                label="Ngày khoá sổ:"
                value={formatDate(account.lock_date)}
              />
            )}
            {account.stopped_at && (
              <Row label="Ngưng dùng từ:" value={formatDate(account.stopped_at)} />
            )}
            {account.description && (
              <Row label="Mô tả:" value={account.description} />
            )}
          </div>

          <Button variant="outline" className="mt-4 w-full" onClick={() => { onOpenChange(false); onReopenHistory(account); }}>
            <History className="mr-2 h-4 w-4" />Lịch sử mở khóa
          </Button>
          <CashbookStopAction book={account} onDone={() => onOpenChange(false)} />

          {/* CTA: Xem thu chi */}
          <button
            type="button"
            onClick={handleViewIncomeExpense}
            className="mt-5 w-full flex items-center justify-center gap-2 py-3.5 rounded-xl border-2 border-emerald-600 text-emerald-700 font-medium active:bg-emerald-50"
          >
            <Wallet className="h-5 w-5" />
            <span>Xem thu chi</span>
          </button>
        </div>

        {/* Footer actions */}
        {!account.stopped_at && <footer className="border-t border-zinc-200 px-4 py-3 bg-white flex items-center justify-end gap-6">
          <button
            type="button"
            onClick={() => {
              onOpenChange(false);
              onEdit(account);
            }}
            className="flex flex-col items-center gap-1 text-blue-500 active:opacity-70"
          >
            <span className="w-9 h-9 rounded-md border-2 border-blue-500 grid place-items-center">
              <Pencil className="h-4 w-4" />
            </span>
            <span className="text-xs">Chỉnh sửa</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onOpenChange(false);
              onDelete(account.id);
            }}
            className="flex flex-col items-center gap-1 text-red-500 active:opacity-70"
          >
            <span className="w-9 h-9 rounded-md border-2 border-red-500 grid place-items-center">
              <Trash2 className="h-4 w-4" />
            </span>
            <span className="text-xs">Xoá</span>
          </button>
        </footer>}

        {/* Đệm safe-area cho iPhone notch */}
        {isMobile && (
          <div
            style={{ height: "env(safe-area-inset-bottom, 0px)" }}
            className="bg-white"
          />
        )}

        {/* Hide native dialog close button — chúng ta dùng X header riêng */}
        <Button
          variant="ghost"
          size="icon"
          className="hidden"
          aria-hidden
        />
      </DialogContent>
    </Dialog>
  );
}

export default CashbookDetailDialog;
