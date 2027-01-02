import { Button } from "@/components/ui/button";
import type { FlowVoucher } from "@/types/materialFlow";
import { InboxRow, InboxSection } from "./InboxRow";
import { money, sectionTitle } from "./InboxUtils";

interface InboxIssueSectionProps {
  issues: FlowVoucher[];
  canEdit: boolean;
  canDelete?: boolean;
  totalCount?: number;
  rowErrors: Record<string, string>;
  onRemove: (voucher: FlowVoucher) => void;
  onOpen: (voucher: FlowVoucher) => void;
}

export default function InboxIssueSection({
  issues, canEdit, canDelete = true, totalCount = issues.length, rowErrors, onRemove, onOpen,
}: InboxIssueSectionProps) {
  if (issues.length === 0) return null;
  return (
    <InboxSection title={sectionTitle("Có vấn đề", issues.length, totalCount)} warning>
      {issues.map((voucher) => {
        const cancelled = voucher.issue === "CANCELLED";
        const amount = money(voucher.total_amount);
        const warning = cancelled
          ? "Phiếu chi đã huỷ mà vật tư còn trong kho"
          : `Phiếu chi đổi từ ${money(voucher.receipt?.voucher_total ?? voucher.total_amount)} thành ${amount}`;
        const editButton = canEdit ? (
          <Button type="button" variant="outline" className="h-11 flex-1 md:flex-none" onClick={() => onOpen(voucher)}>
            Sửa lại
          </Button>
        ) : null;
        return (
          <InboxRow
            key={voucher.id}
            title={voucher.name}
            amount={amount}
            details={voucher.code}
            warning={warning}
            error={rowErrors[voucher.id]}
          >
            {cancelled ? (
              <>
                {canEdit && canDelete && (
                  <Button
                    type="button"
                    variant="outline"
                    className="h-11 flex-1 md:flex-none"
                    onClick={() => onRemove(voucher)}
                  >
                    Gỡ khỏi kho
                  </Button>
                )}
                <Button type="button" variant="ghost" className="h-11" onClick={() => onOpen(voucher)}>Xem phiếu</Button>
              </>
            ) : editButton}
          </InboxRow>
        );
      })}
    </InboxSection>
  );
}
