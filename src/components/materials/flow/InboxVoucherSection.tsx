import { ImageIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { FlowVoucher, MaterialMatchData, ReceiptDraft } from "@/types/materialFlow";
import { InboxRow, InboxSection } from "./InboxRow";
import { formatDate, location, money, quickAction, sectionTitle, summary } from "./InboxUtils";

interface InboxVoucherSectionProps {
  vouchers: FlowVoucher[];
  draftMap: Map<string, ReceiptDraft>;
  matchData?: MaterialMatchData;
  loading: boolean;
  canCreate: boolean;
  totalCount?: number;
  bulkBusy: boolean;
  savingIds: ReadonlySet<string>;
  rowErrors: Record<string, string>;
  onDirect: (voucher: FlowVoucher) => Promise<boolean>;
  onOpen: (id: string) => void;
  onImage: (attachments: string[]) => void;
}

const actionLabels = {
  receive: "Nhập kho",
  skip: "Không phải vật tư",
  waiting: "Để chờ hàng về",
};

export default function InboxVoucherSection({
  vouchers, draftMap, matchData, loading, canCreate, totalCount = vouchers.length, bulkBusy, savingIds, rowErrors, onDirect, onOpen, onImage,
}: InboxVoucherSectionProps) {
  if (vouchers.length === 0) return null;
  return (
    <InboxSection title={sectionTitle("Phiếu chi chưa nhập", vouchers.length, totalCount)}>
      {vouchers.map((voucher) => {
        const draft = draftMap.get(voucher.id);
        const action = quickAction(draft);
        const label = action ? actionLabels[action] : "Kiểm tra";
        const saving = savingIds.has(voucher.id);
        const disabled = !draft || bulkBusy || saving;
        const items = draft && matchData ? summary(draft, matchData, voucher) : undefined;
        return (
          <InboxRow
            key={voucher.id}
            title={voucher.name}
            amount={money(voucher.total_amount)}
            details={`${voucher.code} · ${location(voucher) || "Chưa có vị trí"} · ${formatDate(voucher.voucher_date)}`}
            items={loading ? "Đang dựng bản nháp…" : items}
            warning={draft?.reasons[0]}
            error={rowErrors[voucher.id]}
          >
            {canCreate && (
              <Button
                type="button"
                variant={action ? "default" : "outline"}
                className="h-11 flex-1 md:flex-none"
                disabled={disabled}
                onClick={() => action ? void onDirect(voucher) : onOpen(voucher.id)}
              >
                {saving ? "Đang ghi…" : label}
              </Button>
            )}
            {canCreate && (action === "skip" || action === "waiting") && (
              <Button type="button" variant="ghost" className="h-11" disabled={disabled} onClick={() => onOpen(voucher.id)}>
                Kiểm tra
              </Button>
            )}
            {voucher.attachments.length > 0 && (
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="size-11 shrink-0"
                aria-label="Xem ảnh"
                onClick={() => onImage(voucher.attachments)}
              >
                <ImageIcon />
              </Button>
            )}
          </InboxRow>
        );
      })}
    </InboxSection>
  );
}
