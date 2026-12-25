import type { CSSProperties } from "react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { chuTrangThai, type TrangThaiPhieu } from "@/lib/thuChi/hopDong";

// Nhãn trạng thái phiếu: một nguồn chữ (chuTrangThai) và một bảng màu cho danh sách, chi tiết, phiếu tổng, điện thoại.
// Trạng thái suy từ dòng phiếu bằng suyTrangThai (src/lib/thuChi/hopDong.ts), phiếu tổng bằng trangThaiPhieuTong.
const MAU: Record<TrangThaiPhieu, string> = {
  CHUA_CHI: "bg-amber-100 text-amber-800 hover:bg-amber-100",
  CHO_THU: "bg-amber-100 text-amber-800 hover:bg-amber-100",
  DA_CHI: "bg-blue-100 text-blue-700 hover:bg-blue-100",
  DA_THU: "bg-blue-100 text-blue-700 hover:bg-blue-100",
  DA_HUY: "bg-red-100 text-red-700 hover:bg-red-100",
  GHI_NHAN: "bg-slate-200 text-slate-600 hover:bg-slate-200",
};
const MAU_THE: Record<TrangThaiPhieu, CSSProperties> = {
  CHUA_CHI: { color: "#b45309", background: "#fef3c7" },
  CHO_THU: { color: "#b45309", background: "#fef3c7" },
  DA_CHI: { color: "#1d4ed8", background: "#dbeafe" },
  DA_THU: { color: "#1d4ed8", background: "#dbeafe" },
  DA_HUY: { color: "#b91c1c", background: "#fee2e2" },
  GHI_NHAN: { color: "#475569", background: "#e2e8f0" },
};
const NOI_BO = "Không có tiền ra vào sổ quỹ, không cộng vào tổng thu, tổng chi";

export function VoucherStatusBadge({ state, className }: { state: TrangThaiPhieu; className?: string }) {
  return (
    <Badge variant="secondary" className={cn("whitespace-nowrap", MAU[state], className)} title={state === "GHI_NHAN" ? NOI_BO : undefined}>
      {chuTrangThai(state)}
    </Badge>
  );
}

/** Cùng nhãn, dáng thẻ nhỏ của màn điện thoại (`vch-tag` ở danh sách, `vd-tag` ở chi tiết). */
export function VoucherStatusTag({ state, className = "vch-tag" }: { state: TrangThaiPhieu; className?: string }) {
  return <span className={className} style={MAU_THE[state]}>{chuTrangThai(state)}</span>;
}
