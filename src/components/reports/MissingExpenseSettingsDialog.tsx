import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { FIXED_EXPENSE_CATEGORIES } from "@/lib/fixedExpenseCategories";
import { useUpdateBuilding } from "@/hooks/useBuildings";
import { useProfitReminderSettings } from "@/hooks/useProfitReminderSettings";
import { vnTodayISO } from "@/lib/vnDate";

// Toà đang cấu hình — lấy từ danh sách useBuildings (select *) của trang báo cáo.
interface BuildingForSettings {
  id: string;
  name: string | null;
  has_elevator?: boolean | null;
  hidden_fixed_expenses?: string[] | null;
}

interface Props {
  orgId: string | null | undefined;
  period: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  building: BuildingForSettings | null;
}

/**
 * Cài đặt cảnh báo "chưa có phiếu" (dòng vàng panel Khoản chi) theo TỪNG toà —
 * bỏ chọn hạng mục toà không dùng (vd toà xài nước giếng → tắt Nước) để khỏi
 * báo thiếu oan hằng tháng. Lưu vào buildings.hidden_fixed_expenses (mảng key
 * của FIXED_EXPENSE_CATEGORIES) — cấu hình chung mọi user, desktop + mobile.
 */
export default function MissingExpenseSettingsDialog({ open, onOpenChange, building, orgId, period }: Props) {
  const updateBuilding = useUpdateBuilding();
  const rules = useProfitReminderSettings(period, open && !!building, orgId, building?.id);
  const currentMonth = vnTodayISO().slice(0, 7);
  const viewing = period.slice(0, 7);
  const changes = rules.data?.filter(row => row.buildingId === building?.id && row.applicable != null);
  const locked = rules.data?.some(row => row.locked);
  // Tập key ĐANG TẮT cảnh báo — khởi tạo lại từ building mỗi lần mở dialog.
  const [hidden, setHidden] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (open) setHidden(new Set(building?.hidden_fixed_expenses ?? []));
  }, [open, building?.id, building?.hidden_fixed_expenses]);

  const toggle = (key: string) =>
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const save = () => {
    if (!building) return;
    updateBuilding.mutate(
      { id: building.id, updates: { hidden_fixed_expenses: Array.from(hidden) } },
      { onSuccess: () => onOpenChange(false) },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Cảnh báo thiếu phiếu chi — {building?.name ?? ""}</DialogTitle>
          <DialogDescription>
            Bỏ chọn để tắt nhắc thiếu phiếu theo cài đặt chung của toà. Báo cáo áp dụng thay đổi
            từ tháng hiện tại ({currentMonth}). Quy tắc riêng được ưu tiên.
            Để sửa quy tắc riêng hoặc kỳ trước còn mở, vào Chi phí theo tòa → Cảnh báo lợi nhuận.
          </DialogDescription>
          {locked ? <p className="text-sm font-medium">Tháng {viewing} đã chốt, thay đổi ở đây không sửa bản chốt.</p>
            : viewing < currentMonth && <p className="text-sm font-medium">Thay đổi ở đây không áp dụng cho tháng {viewing} đang xem.</p>}
          {rules.isLoading && <p role="status" className="text-xs">Đang kiểm tra quy tắc riêng…</p>}
          {rules.isError && <p role="alert" className="text-xs">Chưa xác minh được quy tắc riêng của tháng {viewing}.</p>}
        </DialogHeader>

        <div className="space-y-1.5">
          {FIXED_EXPENSE_CATEGORIES.map((cat) => {
            // Thang máy đã có cổng riêng theo cờ toà (has_elevator) — toà không
            // thang máy vốn không bao giờ báo, hiện dòng mờ cho khỏi thắc mắc.
            const gatedByElevator = !!cat.requiresElevator && !building?.has_elevator;
            const override = changes?.find(row => row.feeCategory === cat.key);
            return (
              <Label
                key={cat.key}
                htmlFor={`mes-${cat.key}`}
                className={`flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm font-normal ${
                  gatedByElevator ? "opacity-50" : "cursor-pointer hover:bg-accent"
                }`}
              >
                <Checkbox
                  id={`mes-${cat.key}`}
                  checked={!hidden.has(cat.key)}
                  disabled={gatedByElevator}
                  onCheckedChange={() => toggle(cat.key)}
                />
                <span>{cat.label}</span>
                {!gatedByElevator && override && (
                  <span className="ml-auto rounded bg-amber-50 px-1.5 py-1 text-xs text-amber-900">
                    Quy tắc riêng {viewing} · {override.applicable ? "Bật" : "Tắt"}
                  </span>
                )}
                {gatedByElevator && (
                  <span className="ml-auto text-xs text-muted-foreground">
                    toà không có thang máy — không báo
                  </span>
                )}
              </Label>
            );
          })}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Huỷ
          </Button>
          <Button onClick={save} disabled={updateBuilding.isPending || !building}>
            {updateBuilding.isPending ? "Đang lưu..." : "Lưu"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
