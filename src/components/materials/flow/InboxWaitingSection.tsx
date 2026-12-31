import { Button } from "@/components/ui/button";
import type { FlowVoucher } from "@/types/materialFlow";
import { InboxRow, InboxSection } from "./InboxRow";
import { formatDate, location, money, sectionTitle } from "./InboxUtils";

interface InboxWaitingSectionProps {
  vouchers: FlowVoucher[];
  canCreate: boolean;
  totalCount?: number;
  onOpen: (id: string) => void;
}

export default function InboxWaitingSection({ vouchers, canCreate, totalCount = vouchers.length, onOpen }: InboxWaitingSectionProps) {
  if (vouchers.length === 0) return null;
  return (
    <InboxSection title={sectionTitle("Chờ hàng về", vouchers.length, totalCount)}>
      {vouchers.map((voucher) => {
        const date = voucher.review?.expected_on;
        const expected = date ? formatDate(date) : "chưa biết";
        return (
          <InboxRow
            key={voucher.id}
            title={voucher.name}
            amount={money(voucher.total_amount)}
            details={`${voucher.code} · ${location(voucher) || "Chưa có vị trí"} · dự kiến ${expected}`}
          >
            {canCreate && (
              <Button type="button" variant="outline" className="h-11 flex-1 md:flex-none" onClick={() => onOpen(voucher.id)}>
                Hàng đã về
              </Button>
            )}
          </InboxRow>
        );
      })}
    </InboxSection>
  );
}
