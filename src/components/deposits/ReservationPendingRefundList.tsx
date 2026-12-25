import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useInfiniteReservationSettlements } from "@/hooks/useReservationSettlement";
import { useMyPermissions } from "@/hooks/useMyPermissions";
import { canUse, type PermsLike } from "@/lib/permissionCheck";
import { formatCurrency } from "@/lib/utils";
import { ReservationRefundDialog } from "./ReservationRefundDialog";

/** Hai quyền máy chủ đòi trên toà của khoản cọc (reservation_settlement_authorize_v1). Đủ quyền hoặc chưa đọc xong quyền thì null. */
function thieuQuyenHoan(perms: PermsLike, buildingId: string): string | null {
  if (!perms) return null;
  const thieu = [
    ...(canUse(perms, "deposits", "refund", buildingId) ? [] : ["«Hoàn cọc / bỏ cọc»"]),
    ...(canUse(perms, "income_expenses", "approve", buildingId) ? [] : ["«Duyệt phiếu thu chi»"]),
  ];
  return thieu.length ? `Bạn chưa hoàn tiền được: cần quyền ${thieu.join(" và ")} ở toà này.` : null;
}

export function ReservationPendingRefundList({ buildingIds }: { buildingIds?: string[] }) {
  const query = useInfiniteReservationSettlements({ buildingIds, refundState: "PENDING" });
  const { data: perms } = useMyPermissions();
  const [payTarget, setPayTarget] = useState<{ id: string; amount: number } | null>(null);
  if (query.isLoading) return <Skeleton className="h-28 w-full" />;
  if (query.error) return <div role="alert" className="text-sm text-destructive">Chưa tải được các khoản chờ hoàn. <Button variant="outline" onClick={()=>void query.refetch()}>Tải lại</Button></div>;
  const rows = query.data?.pages.flatMap((page) => page.rows) ?? [];
  return <section className="space-y-3"><div><h2 className="font-bold">Chờ hoàn cọc</h2><p className="text-sm text-muted-foreground">Các khoản phải trả khách, không phụ thuộc ngày hẹn.</p></div>{rows.length === 0 ? <Card className="p-4 text-sm text-muted-foreground">Không có khoản nào đang chờ hoàn.</Card> : rows.map((row) => { const lyDo = thieuQuyenHoan(perms, row.buildingId); return <Card key={row.id} className="flex flex-wrap items-center gap-3 p-4"><div className="min-w-0 flex-1"><b>{row.voucherCode || "Phiếu giữ chỗ"}</b><div className="text-sm text-muted-foreground">{row.payerName || "—"} · {row.buildingName}{row.roomName ? ` / ${row.roomName}` : ""}</div><div className="mt-1 font-bold text-amber-700">Còn phải hoàn {formatCurrency(row.refundRemaining)}</div></div>{lyDo ? <p className="w-full text-sm text-muted-foreground sm:w-auto sm:max-w-xs">{lyDo}</p> : <Button disabled={!perms} onClick={() => setPayTarget({ id: row.id, amount: row.refundRemaining })}>Hoàn tiền</Button>}</Card>; })}{query.hasNextPage && <Button variant="outline" disabled={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>{query.isFetchingNextPage ? "Đang tải…" : "Tải thêm"}</Button>}<ReservationRefundDialog settlementId={payTarget?.id ?? null} amount={payTarget?.amount ?? 0} open={!!payTarget} onOpenChange={(next) => !next && setPayTarget(null)} /></section>;
}
