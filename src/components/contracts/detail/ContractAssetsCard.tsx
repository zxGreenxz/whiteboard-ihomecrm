import { useState } from 'react';
import { Package } from 'lucide-react';
import { AssetHandoverList } from '@/components/assets/handover/AssetHandoverList';
import { RecordAssetHandoverDialog } from '@/components/assets/handover/RecordAssetHandoverDialog';
import { QueryRegion } from '@/components/errors/QueryRegion';
import { Button } from '@/components/ui/button';
import { useContractAssetHandovers } from '@/hooks/useAssetHandovers';
import { currentHandover, latestCheckOut, type AssetHandoverRecord, type AssetHandoverType } from '@/lib/assetHandover';
import { canUse, type PermsLike } from '@/lib/permissionCheck';
import { addDaysISO, vnTodayISO } from '@/lib/vnDate';
import { isContractInEffect, type ContractWithRelations } from '@/types/contract';
import { DauThe, The } from './desktop/ui';
import type { ContractHistoryItem } from './types';

interface HandoverAction { label: string; type: AssetHandoverType; roomId: string; roomName?: string | null; defaultDate?: string; secondary?: boolean }

const isEnded = (status: string | null) => status === 'TERMINATED' || status === 'TRANSFERRED' || status === 'EXPIRED';

/** Hai phòng của một lần chuyển phòng đã xong; null cho dòng lịch sử khác, kể cả sang nhượng (không đổi phòng). */
function roomMove({ type, status, details }: ContractHistoryItem): { from: string; to: string } | null {
  const from = details.old_room_id as string | null, to = details.new_room_id as string | null;
  return type === 'transfer' && status === 'COMPLETED' && from && to && from !== to ? { from, to } : null;
}
const liveCheckOut = (record: AssetHandoverRecord, roomId: string) => !record.voided_at && record.room_id === roomId && record.type === 'CHECK_OUT';

/** Biên bản trả của lần ở cuối cùng: khách từng rời phòng này rồi quay lại thì biên bản trả của lần trước không tính. */
function finalCheckOut(records: readonly AssetHandoverRecord[], roomId: string | null, history: readonly ContractHistoryItem[]): AssetHandoverRecord | null {
  if (!roomId || currentHandover(records, roomId)) return null;
  const cameBack = history.find(item => roomMove(item)?.to === roomId);
  return latestCheckOut(cameBack ? records.filter(r => Date.parse(r.created_at) >= Date.parse(cameBack.created_at)) : records, roomId);
}

/** Việc lập biên bản hợp với tình trạng hợp đồng ở phòng hiện tại; null khi chưa có gì phải lập. */
function currentRoomAction(contract: ContractWithRelations, records: readonly AssetHandoverRecord[], history: readonly ContractHistoryItem[], today: string): HandoverAction | null {
  const roomId = contract.room_id;
  if (!roomId) return null;
  if (isContractInEffect(contract.status)) {
    const started = contract.start_date <= today;
    const current = currentHandover(records, roomId);
    if (!started) return { label: current ? 'Khai lại tài sản' : 'Khai tài sản', type: 'AGREED', roomId, defaultDate: contract.start_date, secondary: !!current };
    if (!current) return { label: 'Khai tài sản', type: 'CHECK_IN', roomId };
    if (current.type === 'AGREED') return { label: 'Xác nhận nhận phòng', type: 'CHECK_IN', roomId };
    return { label: 'Lập lại biên bản nhận', type: 'CHECK_IN', roomId, secondary: true };
  }
  if (!isEnded(contract.status) || finalCheckOut(records, roomId, history)) return null;
  // Lập bù sau khi thanh lý: điền sẵn ngày khách thật sự trả phòng.
  const leftOn = contract.actual_end_date;
  return { label: 'Lập biên bản trả phòng', type: 'CHECK_OUT', roomId, defaultDate: leftOn && leftOn <= today ? leftOn : undefined };
}

/** Lần chuyển lâu hơn mức này mà phòng cũ chưa từng khai đồ thì không mời lập bù: đồ trong kho lúc này đã là của khách sau. */
const LATE_CHECK_OUT_DAYS = 30;

/**
 * Phòng khách đã chuyển đi mà chưa có biên bản trả còn hiệu lực: lúc chuyển chưa lưu được, hoặc lập sai rồi huỷ. Phòng đã khai đồ thì
 * biết từ biên bản nhận; hợp đồng ký trước khi có tính năng này không có biên bản nào nên phải nhìn vào lần chuyển phòng.
 */
function leftRoomActions(contract: ContractWithRelations, records: readonly AssetHandoverRecord[], history: readonly ContractHistoryItem[], today: string): HandoverAction[] {
  const left = new Map<string, { name: string | null; date?: string }>();
  for (const { room_id: roomId } of records) {
    const kept = currentHandover(records, roomId);
    if (kept) left.set(roomId, { name: kept.room_name });
  }
  const oldest = addDaysISO(today, -LATE_CHECK_OUT_DAYS) ?? today;
  // Lịch sử xếp mới trước: lần rời gần nhất của mỗi phòng là lần gặp đầu tiên.
  const seen = new Set<string>();
  for (const item of history) {
    const roomId = roomMove(item)?.from;
    if (!roomId || seen.has(roomId)) continue;
    seen.add(roomId);
    const { created_at, details } = item;
    const date = details.transfer_date as string;
    const returned = records.some(r => liveCheckOut(r, roomId) && Date.parse(r.created_at) >= Date.parse(created_at));
    if (!returned && (left.has(roomId) || date >= oldest)) left.set(roomId, { name: details.old_room_name ?? left.get(roomId)?.name ?? null, date });
  }
  left.delete(contract.room_id ?? '');
  return [...left].map(([roomId, { name, date }]) => ({ label: `Lập biên bản trả phòng ${name ?? 'cũ'}`, type: 'CHECK_OUT', roomId, roomName: name,
    defaultDate: date && date <= today ? date : undefined, secondary: true }));
}

/** Khớp quyền mà record_asset_handover_v1 đòi trên toà: hiện nút cho người chắc chắn bị từ chối là hứa suông. */
const canRecord = (perms: PermsLike, type: AssetHandoverType, buildingId: string) =>
  (['handover', type === 'CHECK_OUT' ? 'terminate' : 'create', 'transfer'] as const).some(action => canUse(perms, 'contracts', action, buildingId));

interface ContractAssetsCardProps {
  contract: ContractWithRelations;
  perms: PermsLike;
  /** Lịch sử hợp đồng, để biết khách đã rời phòng nào. */
  history: readonly ContractHistoryItem[];
  /** Dùng khung thẻ của màn điện thoại. */
  mobile?: boolean;
}

/** Thẻ «Tài sản bàn giao» trong chi tiết hợp đồng: danh sách đang dùng, việc cần lập và các biên bản khác. */
export function ContractAssetsCard({ contract, perms, history, mobile }: ContractAssetsCardProps) {
  const [recording, setRecording] = useState<HandoverAction | null>(null);
  const handovers = useContractAssetHandovers(contract.id);
  const records = handovers.data ?? [];
  const buildingId = contract.room?.building_id ?? contract.room?.building?.id;
  const today = vnTodayISO();
  const top = currentHandover(records, contract.room_id) ?? (isEnded(contract.status) ? finalCheckOut(records, contract.room_id, history) : null);
  const others = records.filter(record => record !== top);
  const showRoom = records.some(record => record.room_id !== contract.room_id);
  const canVoid = !!buildingId && canUse(perms, 'contracts', 'handover', buildingId);
  const actions = [currentRoomAction(contract, records, history, today), ...leftRoomActions(contract, records, history, today)]
    .filter((action): action is HandoverAction => !!action && !!buildingId && canRecord(perms, action.type, buildingId));
  const customers = contract.contract_customers ?? [];
  const customerName = (customers.find(c => c.is_representative) ?? customers[0])?.customer?.full_name;

  const recordingRoom = recording && (recording.roomId === contract.room_id ? contract.room?.name : recording.roomName);

  const content = (
    <>
      <QueryRegion label="tài sản bàn giao của hợp đồng" queries={[handovers]} skeleton="lines" rows={3}>
        <div className="space-y-4 text-sm">
          {top ? <AssetHandoverList records={[top]} showRoom={showRoom} canVoid={canVoid} openFirst />
            : <p className="text-muted-foreground">Chưa có danh sách tài sản cho phòng này.</p>}
          {actions.length > 0 && <div className="flex flex-wrap gap-2">{actions.map(action => (
            <Button key={action.roomId} type="button" variant={action.secondary ? 'outline' : 'default'} className="max-md:h-11 max-md:w-full" onClick={() => setRecording(action)}>{action.label}</Button>
          ))}</div>}
          {others.length > 0 && <div>
            <h3 className="mb-2 font-medium">Biên bản khác</h3>
            <AssetHandoverList records={others} showRoom={showRoom} canVoid={canVoid} />
          </div>}
        </div>
      </QueryRegion>
      {recording && (
        <RecordAssetHandoverDialog open onOpenChange={open => { if (!open) setRecording(null); }} contractId={contract.id} roomId={recording.roomId}
          type={recording.type} defaultDate={recording.defaultDate}
          subtitle={[recordingRoom && `Phòng ${recordingRoom}`, customerName].filter(Boolean).join(', ')} />
      )}
    </>
  );

  if (mobile) {
    return (
      <div className="cd-card mt-3.5">
        <div className="cd-card-h"><span className="cd-card-t"><Package size={16} />Tài sản bàn giao</span></div>
        {content}
      </div>
    );
  }
  return (
    <The>
      <DauThe icon={Package} nhan="Tài sản bàn giao" />
      <div className="px-[var(--px)] py-4">{content}</div>
    </The>
  );
}
