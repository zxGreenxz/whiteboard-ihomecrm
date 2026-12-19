import { useLeadDepositReceipt } from "@/hooks/useLeads";
import { useReservationSettlements } from "@/hooks/useReservationSettlement";
import { QueryRegion } from "@/components/errors/QueryRegion";

export function LeadReceipt({ leadId }: { leadId: string }) {
  const receipt = useLeadDepositReceipt(leadId);
  const voucher = receipt.data;
  const cancelled = voucher?.approval_status === "CANCELLED" || !!voucher?.deleted_at;
  const checkRefund = !!voucher && !cancelled && voucher.approval_status === "APPROVED";
  const settlements = useReservationSettlements({ sourceVoucherId: voucher?.id, enabled: checkRefund });
  const settlement = settlements.data?.rows.find(row => row.sourceVoucherId === voucher?.id);
  return <QueryRegion label="phiếu cọc của khách hẹn" queries={[receipt]} skeleton="lines" rows={1}>
    <div className="rounded-md bg-muted p-3 text-sm">
      {!voucher ? <p>Chưa xác minh được phiếu cọc liên kết trong phạm vi quyền xem.</p> :
        <p>Phiếu cọc <strong>{voucher.code || voucher.id}</strong> · {cancelled ? "Đã huỷ" :
          voucher.approval_status === "APPROVED" ? "Đã duyệt" : "Chờ duyệt"}</p>}
      {checkRefund && <QueryRegion label="quyết toán cọc" queries={[settlements]} skeleton="lines" rows={1}>
        {settlement && <p>{settlement.refundState === "PAID" ? "Đã hoàn cọc" :
          settlement.refundState === "PENDING" ? "Chờ hoàn cọc" : "Đã quyết toán, không phải hoàn"}
          {settlement.refundVoucherId && <span className="break-all"> · Mã phiếu hoàn {settlement.refundVoucherId}</span>}</p>}
      </QueryRegion>}
    </div>
  </QueryRegion>;
}
