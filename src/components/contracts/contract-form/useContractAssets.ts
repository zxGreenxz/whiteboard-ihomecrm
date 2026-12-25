import { useCallback, useState } from 'react';
import type { UseFormReturn } from 'react-hook-form';
import { toast } from 'sonner';

import { useSuggestedAssetLines } from '@/hooks/useAssetHandovers';
import { assetLinesError, withoutBlankLines, type AssetLine } from '@/lib/assetHandover';
import type { ContractFormData } from '@/lib/contractValidation';
import { applyFeedbackToForm } from '@/lib/formErrors';

/** Danh sách của bản nháp lúc mở. `lines` vắng: nháp chưa từng có mục tài sản. */
interface SavedAssets { roomId: string; lines?: AssetLine[] }

/**
 * Tài sản bàn giao trong form hợp đồng. Danh sách đang hiện suy ra từ phòng đang chọn, theo thứ tự: phần người dùng đã sửa,
 * danh sách của bản nháp, đồ đang ghi trong kho của phòng. Mỗi nguồn mang mã phòng của nó nên dữ liệu phòng cũ về muộn hay
 * lượt tải lại nền không đè được danh sách của phòng đang chọn.
 */
export function useContractAssets({ enabled, roomId }: { enabled: boolean; roomId: string }) {
  const [edited, setEdited] = useState<{ roomId: string; lines: AssetLine[] } | null>(null);
  const [saved, setSaved] = useState<SavedAssets | null>(null);
  const [photoSet, setPhotoSet] = useState<{ roomId: string; urls: string[] } | null>(null);
  const [version, setVersion] = useState(0);

  const own = edited?.roomId === roomId ? edited : null;
  const draft = saved?.roomId === roomId ? saved : null;
  const suggested = useSuggestedAssetLines(roomId, enabled && !own && !draft, { fresh: true });
  const room = enabled && !draft && !suggested.isPlaceholderData ? suggested.data : undefined;
  const lines = own?.lines ?? (draft ? draft.lines : room?.lines) ?? null;
  const missingInDraft = !!draft && !!roomId && lines === null;
  const loadError = enabled && !!roomId && !own && !draft && suggested.isError;

  const reset = useCallback((next: SavedAssets | null) => {
    setEdited(null); setSaved(next); setPhotoSet(null); setVersion(n => n + 1);
  }, []);

  return {
    /** null: chưa biết danh sách (chưa chọn phòng, chưa tải xong, hoặc nháp cũ). Không bao giờ thay bằng mảng rỗng. */
    lines,
    photos: photoSet?.roomId === roomId ? photoSet.urls : [],
    /** Món hư, mất ở lần trả phòng trước. */
    notes: room?.notes ?? [],
    roomIsEmpty: room?.lines.length === 0,
    missingInDraft,
    loading: enabled && !!roomId && lines === null && !missingInDraft && !loadError,
    loadError,
    /** Đổi khi mở lại form hoặc đổi phòng, để ô nhập không giữ chữ của danh sách cũ. */
    editorKey: `${version}-${roomId}`,
    retry: () => void suggested.refetch(),
    /** Nháp chưa có danh sách: chỉ lấy đồ của phòng khi người dùng bấm. */
    takeFromRoom: () => setSaved(null),
    setLines: (next: AssetLine[]) => setEdited({ roomId, lines: next }),
    setPhotos: (urls: string[]) => setPhotoSet({ roomId, urls }),
    changeRoom: (next: string) => {
      const entered = [edited, photoSet?.urls.length ? photoSet : null, draft?.lines?.length ? draft : null];
      if (!next || !entered.some(source => source && source.roomId !== next)) return;
      setEdited(null); setPhotoSet(null);
      toast.info('Danh sách tài sản đã đổi theo phòng mới. Phần nhập cho phòng cũ không giữ lại.');
    },
    /** Trước khi gửi hoặc lưu nháp: bỏ dòng trống, trả câu lỗi đầu tiên. Chưa biết danh sách thì không chặn. */
    check: (): string | null => {
      if (!lines) return null;
      const filled = withoutBlankLines(lines);
      if (filled.length !== lines.length) setEdited({ roomId, lines: filled });
      return assetLinesError(filled);
    },
    reset,
  };
}
export type ContractAssets = ReturnType<typeof useContractAssets>;

/** true khi danh sách có dòng sai: đã báo lỗi tại mục và đưa mắt tới đó. */
export function rejectInvalidAssets(
  { assets, form }: { assets?: Pick<ContractAssets, 'check'>; form: Pick<UseFormReturn<ContractFormData>, 'setError'> },
  root?: HTMLElement | null,
): boolean {
  const message = assets?.check();
  if (!message) return false;
  void applyFeedbackToForm<ContractFormData>(form, { description: message, fieldErrors: { assets: message } }, { root, waitForEnabled: true });
  toast.error('Chưa thể lưu hợp đồng', { description: message });
  return true;
}
