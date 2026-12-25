import { useCallback, useMemo, useState } from 'react';
import { useContractAssetHandovers, useSuggestedAssetLines } from '@/hooks/useAssetHandovers';
import {
  assetLinesError, assetLinesSummary, currentHandover, latestCheckOut, returnLines, withoutBlankLines, type AssetHandoverRecord, type AssetLine,
} from '@/lib/assetHandover';
import type { ContractExitCase } from '@/lib/contractExitCases';

export interface HandoverLines {
  /** null: chưa chọn phòng, đang tải hoặc tải hỏng. */
  lines: AssetLine[] | null;
  setLines: (lines: AssetLine[]) => void;
  /** Bỏ phần đã sửa, quay về danh sách điền sẵn. */
  reset: () => void;
  /** Món hư, mất ở lần trả phòng trước đã trừ vào danh sách điền sẵn. */
  notes: string[];
  failed: boolean;
  retry: () => void;
  /** Câu lỗi nhập, null khi lưu được. Danh sách trống không phải lỗi. */
  problem: string | null;
}

/** Danh sách điền sẵn theo phòng. Đã sửa thì giữ phần đã sửa: đổi phòng mới lấy danh sách khác, tải lại nền không đè. */
function useEditableLines(roomId: string | null | undefined, prefill: AssetLine[] | null) {
  const [edited, setEdited] = useState<{ roomId: string; lines: AssetLine[] } | null>(null);
  const lines = edited && edited.roomId === roomId ? edited.lines : prefill;
  return {
    lines,
    setLines: (next: AssetLine[]) => { if (roomId) setEdited({ roomId, lines: next }); },
    reset: useCallback(() => setEdited(null), []),
    problem: lines && assetLinesError(withoutBlankLines(lines)),
  };
}

/** Đồ khách trả: theo biên bản nhận hoặc danh sách trong hợp đồng, chưa có thì theo kho của phòng. Mọi món mặc định «Đủ». */
export function useReturnLines(contractId: string, roomId: string | null | undefined, enabled: boolean): HandoverLines {
  const handovers = useContractAssetHandovers(contractId, enabled, { fresh: true });
  const current = handovers.data ? currentHandover(handovers.data, roomId) : null;
  const stock = useSuggestedAssetLines(roomId, enabled && !!handovers.data && !current, { fresh: true });
  const source = handovers.data ? current?.lines ?? stock.data?.lines ?? null : null;
  const editable = useEditableLines(roomId, useMemo(() => source && returnLines(source), [source]));
  return {
    ...editable,
    notes: source && !current ? stock.data?.notes ?? [] : [],
    failed: !editable.lines && (handovers.isError || stock.isError),
    retry: () => { void (handovers.isError ? handovers : stock).refetch(); },
  };
}

/** Đồ khách nhận: theo kho của phòng mới, đã trừ món hư, mất ở lần trả phòng gần nhất. */
export function useReceiveLines(roomId: string | null | undefined, enabled: boolean): HandoverLines {
  const stock = useSuggestedAssetLines(roomId, enabled, { fresh: true });
  const editable = useEditableLines(roomId, stock.data?.lines ?? null);
  return { ...editable, notes: stock.data?.notes ?? [], failed: !editable.lines && stock.isError, retry: () => { void stock.refetch(); } };
}

/** Biên bản trả phòng của đúng hồ sơ. Bản không mang mã hồ sơ (trợ lý Hermes ghi) thì tính khi lập sau hồ sơ. */
export function exitCheckOut(records: readonly AssetHandoverRecord[] | undefined, exitCase: Pick<ContractExitCase, 'id' | 'room_at_handover_id' | 'created_at'>): AssetHandoverRecord | null {
  const since = Date.parse(exitCase.created_at);
  return latestCheckOut((records ?? []).filter(record => record.exit_case_id ? record.exit_case_id === exitCase.id : Date.parse(record.created_at) >= since), exitCase.room_at_handover_id);
}

/** Có món để lập biên bản: danh sách trống hoặc chưa tải được thì không. */
export const hasHandoverLines = ({ lines }: HandoverLines): boolean => !!lines && withoutBlankLines(lines).length > 0;

/** Một câu cho phần tiêu đề, để biết sẽ lưu gì khi chưa mở khối ra. */
export function handoverSummary({ lines, failed }: HandoverLines, returning: boolean): string {
  if (!lines) return failed ? 'chưa tải được' : 'đang tải';
  const filled = withoutBlankLines(lines);
  if (!filled.length) return 'chưa có món nào';
  const allOk = returning && filled.every(line => !line.result || line.result === 'OK');
  return `${assetLinesSummary(filled)}${allOk ? ', đều đủ' : ''}`;
}
