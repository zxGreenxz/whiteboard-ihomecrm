import { rentMonthText, type SalManager } from "@/lib/managerSalary";
import { salaryVoucherTotal } from "@/lib/salaryProfit";
import { salFmt } from "./salaryFormat";

// Tiền trừ theo kỳ lương có thể đã đóng băng. Khoản cấn dự kiến lấy
// từ dư nợ hóa đơn hiện tại, giống phép tính khi lập yêu cầu chi.
export function SalaryRentNotice({ manager, compact = false, mobile = false }: {
  manager: Pick<SalManager, "roomRent" | "roomRentInvoice" | "rentMonth" | "status">;
  compact?: boolean;
  mobile?: boolean;
}) {
  const { roomRent, roomRentInvoice: invoice, status } = manager;
  const offset = salaryVoucherTotal(0, invoice);
  const gap = roomRent - offset;
  if (roomRent <= 0 && offset <= 0) return null;
  if (compact && (!invoice || gap === 0)) return null;

  return (
    <div style={{
      fontSize: 12, lineHeight: 1.5, borderRadius: 8, padding: "8px 10px",
      background: mobile ? "#251F40" : "hsl(var(--muted) / .5)",
      color: mobile ? "#EDEAF7" : "hsl(var(--foreground))",
    }}>
      <b>Trừ tiền phòng {salFmt(roomRent)}</b><br />
      {invoice ? (
        <>
          <span>Dư nợ hóa đơn {salFmt(invoice.remaining)} · Dự kiến cấn {salFmt(offset)}</span>
          {gap !== 0 && (
            <div role="note" style={{ color: mobile ? "#FFD23F" : "hsl(var(--status-warning-fg))", marginTop: 4 }}>
              {gap > 0
                ? <>Khoản trừ lương cao hơn số có thể cấn {salFmt(gap)}. Kiểm tra người đã nộp và khoản bù trước khi chi.</>
                : <>Dự kiến cấn cao hơn khoản trừ lương {salFmt(-gap)}. Đối chiếu hóa đơn phòng với kỳ lương trước khi chi.</>}
            </div>
          )}
        </>
      ) : (
        <span>{status === "LOCKED"
          ? `Chưa có hóa đơn phòng ${rentMonthText(manager)}, giữ khoản trừ đã chốt.`
          : `Chưa có hóa đơn phòng ${rentMonthText(manager)}, trừ theo mức cố định trong cấu hình.`}</span>
      )}
    </div>
  );
}
