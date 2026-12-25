import { useState } from 'react';
import { RecordAssetHandoverDialog } from '@/components/assets/handover/RecordAssetHandoverDialog';
import { Button } from '@/components/ui/button';
import { useContractAssetHandovers } from '@/hooks/useAssetHandovers';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { currentHandover } from '@/lib/assetHandover';
import { canUse } from '@/lib/permissionPages';
import { vnTodayISO } from '@/lib/vnDate';
import type { ContractWithRelations } from '@/types/contract';

/** Nhắc trong hộp gia hạn: khách đang ở mà hợp đồng chưa có danh sách tài sản. Chỉ nhắc, không chặn gia hạn. */
export function MissingAssetsNote({ contract }: { contract: ContractWithRelations }) {
  const [recording, setRecording] = useState(false);
  const { data: permissions } = useMyPermissions();
  const buildingId = contract.room?.building_id ?? contract.room?.building?.id;
  // Người không được lập biên bản thì không nhắc: họ không làm gì được ở đây.
  const canRecord = (['handover', 'create', 'transfer'] as const).some(action => canUse(permissions, 'contracts', action, buildingId));
  const handovers = useContractAssetHandovers(contract.id, canRecord);
  if (!contract.room_id) return null;
  if (!handovers.data) return handovers.isError ? (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm">
      <span>Chưa kiểm được danh sách tài sản. Vẫn gia hạn được.</span>
      <Button type="button" variant="outline" size="sm" onClick={() => void handovers.refetch()}>Tải lại</Button>
    </div>
  ) : null;
  if (!recording && (contract.start_date > vnTodayISO() || currentHandover(handovers.data, contract.room_id))) return null;
  const customers = contract.contract_customers ?? [];
  const customerName = (customers.find(c => c.is_representative) ?? customers[0])?.customer?.full_name;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm">
      <span>Hợp đồng này chưa có danh sách tài sản.</span>
      <Button type="button" variant="outline" onClick={() => setRecording(true)}>Khai tài sản</Button>
      {recording && <RecordAssetHandoverDialog open onOpenChange={setRecording} contractId={contract.id} roomId={contract.room_id} type="CHECK_IN"
        subtitle={[contract.room?.name && `Phòng ${contract.room.name}`, customerName].filter(Boolean).join(', ')} />}
    </div>
  );
}
