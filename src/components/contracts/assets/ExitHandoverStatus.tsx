import { useState } from 'react';
import { AssetHandoverList } from '@/components/assets/handover/AssetHandoverList';
import { RecordAssetHandoverDialog } from '@/components/assets/handover/RecordAssetHandoverDialog';
import { LoadingState } from '@/components/loading/LoadingState';
import { Button } from '@/components/ui/button';
import { useContractAssetHandovers } from '@/hooks/useAssetHandovers';
import type { ContractExitCase } from '@/lib/contractExitCases';
import { exitCheckOut } from './useHandoverLines';

interface ExitHandoverStatusProps {
  contractId: string;
  exitCase: ContractExitCase;
  canRecord: boolean;
}

/** Biên bản trả phòng của một hồ sơ đã ghi: xem, hoặc lập bù khi lúc trả phòng chưa lập. */
export function ExitHandoverStatus({ contractId, exitCase, canRecord }: ExitHandoverStatusProps) {
  const handovers = useContractAssetHandovers(contractId);
  const [recording, setRecording] = useState(false);
  const record = exitCheckOut(handovers.data, exitCase);
  return (
    <section aria-label="Biên bản trả phòng" className="space-y-2 rounded-md border p-3 text-sm">
      <h3 className="font-medium">Biên bản trả phòng</h3>
      {record ? <AssetHandoverList records={[record]} />
        : handovers.data ? <div className="flex flex-wrap items-center justify-between gap-2">
          <p>Hồ sơ này chưa có biên bản kiểm đồ khách trả.</p>
          {canRecord && <Button type="button" variant="outline" onClick={() => setRecording(true)}>Lập biên bản trả phòng</Button>}
        </div>
          : handovers.isError ? <div role="alert" className="flex flex-wrap items-center gap-2">
            <span>Chưa tải được biên bản trả phòng.</span>
            <Button type="button" variant="outline" size="sm" onClick={() => void handovers.refetch()}>Tải lại</Button>
          </div>
            : <LoadingState label="biên bản trả phòng" rows={1} />}
      {recording && <RecordAssetHandoverDialog open onOpenChange={setRecording} contractId={contractId} roomId={exitCase.room_at_handover_id} type="CHECK_OUT"
        defaultDate={exitCase.actual_move_out_on} subtitle={[exitCase.room_name && `Phòng ${exitCase.room_name}`, exitCase.customer_name].filter(Boolean).join(', ')} />}
    </section>
  );
}
