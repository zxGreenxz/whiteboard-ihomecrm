import { CalendarClock, ChevronDown, Settings, Users } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FullCycleDaysSheet } from "./FullCycleDaysSheet";

/**
 * Lối vào các màn của chủ công ty và super admin. Nơi gọi quyết ai thấy nút; route và RPC mới là hàng rào.
 * `owner`: các mục máy chủ chỉ nhận chủ công ty, super admin không thấy.
 */
export function DaySettingsMenu({ className, owner }: { className?: string; owner: boolean }) {
  const [fullDays, setFullDays] = useState(false);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger className={className}>
          <Settings size={15} aria-hidden="true" /> Cài đặt
          <ChevronDown size={12} aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64">
          <DropdownMenuItem asChild className="min-h-11 cursor-pointer gap-3">
            <Link to="/my-day/team">
              <Users className="size-4 shrink-0 text-teal-700" aria-hidden="true" />
              <span>
                <span className="block font-semibold">Việc của quản lý</span>
                <span className="block text-xs text-muted-foreground">Công, KPI và việc của cả đội</span>
              </span>
            </Link>
          </DropdownMenuItem>
          {owner && (
            <DropdownMenuItem className="min-h-11 cursor-pointer gap-3" onSelect={() => setFullDays(true)}>
              <CalendarClock className="size-4 shrink-0 text-teal-700" aria-hidden="true" />
              <span>
                <span className="block font-semibold">Thời hạn kiểm tra nhà</span>
                <span className="block text-xs text-muted-foreground">Số ngày riêng cho từng quản lý</span>
              </span>
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {fullDays && <FullCycleDaysSheet onClose={() => setFullDays(false)} />}
    </>
  );
}
