import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import { useBuildingServices } from "@/hooks/useBuildingServices";
import { buildingServiceFeeNotice, resolveBuildingDefaults } from "@/lib/buildingPriceDefaults";
import { resolveInvoicePricing } from "@/lib/contractServicePricing";
import type { ContractWithRelations } from "@/types/contract";

// Thu và hoàn tiền dùng cùng một đơn giá và cùng điều kiện mở quyết toán.
export function useTerminationPricing(contract: ContractWithRelations) {
  const query = useBuildingServices(contract.room?.building_id || "");
  const defaults = useMemo(() => resolveBuildingDefaults(query.data), [query.data]);
  const pricing = useMemo(
    () => resolveInvoicePricing(contract.contract_services, defaults),
    [contract.contract_services, defaults],
  );
  const waiting = !!(query.isLoading || query.isFetching);
  const unavailable = !!(query.isError || query.error || !query.data);
  const blocked = !pricing.hasContractServices && (waiting || unavailable);
  const notice = pricing.hasContractServices || blocked ? null : buildingServiceFeeNotice(defaults);
  const feedback = blocked ? (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-sm text-destructive">
      {waiting ? "Đang tải giá dịch vụ của toà…" : "Chưa tải được giá dịch vụ của toà"}
      <Button type="button" size="sm" variant="outline" disabled={waiting} onClick={() => void query.refetch()}>
        Tải lại
      </Button>
    </div>
  ) : notice ? <p className="text-sm text-amber-800">{notice}</p> : null;
  return { pricing, blocked, feedback };
}
