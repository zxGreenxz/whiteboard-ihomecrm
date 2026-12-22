// Phiếu hoa hồng trên màn Thu chi: nút "Gán QL" chọn quản lý nhận hoa hồng → phiếu chuyển
// sang sổ ảo "Hoa hồng QL chờ trả lương" (migration 20260927155251): duyệt vẫn tính chi phí
// toà nhưng không ra tiền sổ thật; tiền trả qua lương quản lý. Từ 22/12/2026 phiếu ĐÃ DUYỆT
// mà sổ quỹ chưa chi (hoặc đã hoàn tác lần chi) cũng chuyển được, kể cả tháng đã chốt.
//
// Nút chỉ hiện khi phiếu còn đủ điều kiện server nhận (canMoveCommissionToPayroll). Quyền thật do
// assign_commission_manager_v1 quyết — thiếu quyền thì lỗi hiện nguyên văn.

import { useEffect, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { useAssignCommissionManager, useCommissionSupport } from "@/hooks/useCommissionManager";
import { isCommissionType } from "@/lib/managerSalary";
import { canMoveCommissionToPayroll } from "@/lib/commissionPayRoute";
import { CommissionReasonField } from "./CommissionReasonField";
import { isCommissionReasonValid } from "@/lib/commissionAudit";
import { QlManagerSelect } from "./QlManagerSelect";

/** Tên sổ ảo do salary_commission_book_v1 tạo — phiếu nằm đây là đã gán QL. */
export const COMMISSION_MANAGER_BOOK_NAME = "Hoa hồng QL chờ trả lương";

interface Props {
  voucher: {
    id: string;
    type: string;
    approval_status: string;
    approval_version: number;
    organization_id?: string | null;
    posting_status?: string | null;
    posting_mode?: string | null;
    system_source?: string | null;
    account_name?: string | null;
    account_is_virtual?: boolean | null;
    items?: { type_name?: string | null; category?: string | null }[];
  };
  row: (label: string, value: ReactNode) => ReactNode;
  /** Chi tiết phiếu đang đọc lại, chưa phải bản mới ⇒ đóng hộp gán (xem effect bên dưới). */
  locked?: boolean;
}

export function CommissionManagerAction({ voucher, row, locked = false }: Props) {
  const onBook = !!voucher.account_is_virtual && voucher.account_name === COMMISSION_MANAGER_BOOK_NAME;
  const isCommission =
    voucher.type === "EXPENSE" &&
    (voucher.items || []).some((i) => isCommissionType({ category: i.category, name: i.type_name }));
  const assignable = isCommission && canMoveCommissionToPayroll(voucher);
  // Đã duyệt mà sổ quỹ chưa chi: chưa ai trả nhân viên, còn chuyển sang trả qua lương được.
  const approvedUnpaid = assignable && voucher.approval_status === "APPROVED";
  const [open, setOpen] = useState(false);
  const [managerId, setManagerId] = useState("");
  const [reason, setReason] = useState("");
  const assign = useAssignCommissionManager();
  // Hộp gán render qua portal nên fieldset khoá nút của tấm phiếu không chạm tới nó.
  // Phiếu đọc lại (realtime, Thử lại) ⇒ đóng hộp, mở lại theo bản mới — trước 30/09
  // phần nội dung unmount lúc đọc lại nên hộp tự đóng.
  useEffect(() => {
    if (locked) setOpen(false);
  }, [locked]);
  const support=useCommissionSupport(voucher.id,isCommission && !!voucher.organization_id);
  const part=support.data?.part;
  const supportBlocked=support.isLoading || support.isError || support.data?.state==='NEEDS_REVIEW';

  if (!isCommission || (!assignable && !onBook)) return null;

  return (
    <>
      {row(
        "Quản lý nhận HH",
        <span className="inline-flex flex-wrap items-center gap-2">
          <span>{onBook ? "Sổ ảo HH QL — tiền trả qua lương" : approvedUnpaid ? "Chưa gán — đã duyệt, sổ quỹ chưa chi" : "Chưa gán (tiền chi từ sổ quỹ)"}</span>
          {assignable && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 px-2 text-xs"
              onClick={() => { setReason(""); setOpen(true); }}
              data-testid="ie-assign-commission-manager"
            >
              {onBook ? "Đổi QL" : approvedUnpaid ? "Trả qua lương" : "Gán QL"}
            </Button>
          )}
        </span>,
      )}
      {part && row('Hỗ trợ tiền nhà',<span>Đã giữ {Number(part.withheld).toLocaleString('vi-VN')}đ · thực nhận {Number(part.net).toLocaleString('vi-VN')}đ. Chuyển qua lương giữ nguyên khoản đã khấu trừ.</span>)}
      {(support.isError || support.data?.state==='NEEDS_REVIEW') && row('Nguồn hoa hồng',<span>Cần tải lại hoặc đối chiếu nguồn trước khi gán quản lý.</span>)}
      {assignable && (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Gán quản lý nhận hoa hồng</DialogTitle>
              <DialogDescription>
                Phiếu chuyển sang sổ ảo <b>{COMMISSION_MANAGER_BOOK_NAME}</b>: {approvedUnpaid
                  ? "phiếu vẫn Đã duyệt, chi phí và lợi nhuận tháng không đổi"
                  : "duyệt vẫn tính chi phí tòa"} nhưng không chi tiền từ sổ quỹ; tiền trả qua lương của quản lý.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-1">
              <Label htmlFor="hhql-manager">Quản lý</Label>
              {open && (
                <QlManagerSelect
                  id="hhql-manager"
                  organizationId={voucher.organization_id}
                  value={managerId}
                  onPick={(m) => setManagerId(m.staffId)}
                />
              )}
            </div>
            {support.data?.staff_id && managerId && support.data.staff_id!==managerId && <p className="text-sm text-destructive">Quản lý phải đúng người hưởng đã xác nhận của nguồn hoa hồng.</p>}
            <CommissionReasonField id="hhql-reason" value={reason} onChange={setReason} label="Lý do gán hoặc đổi quản lý nhận hoa hồng" />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Huỷ
              </Button>
              <Button
                type="button"
                disabled={!managerId || !isCommissionReasonValid(reason) || assign.isPending || supportBlocked || (!!support.data && support.data.staff_id!==managerId)}
                onClick={() =>
                  assign.mutate(
                    { voucherId: voucher.id, managerId, expectedVersion: voucher.approval_version, reason },
                    { onSuccess: () => setOpen(false) },
                  )
                }
              >
                {assign.isPending ? "Đang gán…" : "Gán quản lý"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

export default CommissionManagerAction;
