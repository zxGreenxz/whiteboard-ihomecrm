import { useCallback, useState } from 'react';
import { useRecordAssetHandover } from '@/hooks/useAssetHandovers';
import { withoutBlankLines, type AssetLine } from '@/lib/assetHandover';
import { recordWriteMessage } from '@/lib/recordWriteOutcome';

export interface HandoverStep {
  type: 'CHECK_IN' | 'CHECK_OUT';
  roomId: string;
  title: string;
  date: string;
  lines: AssetLine[];
  photos?: string[];
  /** Giữ nguyên khi bấm lại để máy chủ không ghi hai lần. */
  requestId: string;
}

/** Danh sách trống hoặc chưa tải được (null) thì không có gì để lập biên bản. */
export function handoverSteps(parts: (Omit<HandoverStep, 'lines' | 'requestId'> & { lines: AssetLine[] | null; requestId?: string })[]): HandoverStep[] {
  return parts.map(part => ({ ...part, lines: withoutBlankLines(part.lines ?? []), requestId: part.requestId ?? crypto.randomUUID() }))
    .filter(part => part.lines.length > 0);
}

interface SaveState { phase: 'idle' | 'saving' | 'failed' | 'saved'; steps: HandoverStep[]; error: string | null }
const IDLE: SaveState = { phase: 'idle', steps: [], error: null };

/**
 * Ghi biên bản sau khi việc chính (chuyển phòng, trả phòng) ĐÃ xong. Ghi hỏng không làm việc chính thành hỏng: phần chưa ghi
 * được giữ lại để bấm lưu lại, phần đã ghi không gửi nữa.
 */
export function useHandoverSave(contractId: string) {
  const { mutateAsync } = useRecordAssetHandover();
  const [state, setState] = useState<SaveState>(IDLE);
  const save = async (steps: HandoverStep[]): Promise<boolean> => {
    setState({ phase: 'saving', steps, error: null });
    const left: HandoverStep[] = [];
    let error: string | null = null;
    for (const step of steps) {
      try {
        await mutateAsync({ contractId, roomId: step.roomId, type: step.type, date: step.date, lines: step.lines, photos: step.photos, requestId: step.requestId });
      } catch (cause) {
        left.push(step);
        error ??= recordWriteMessage(cause, 'lưu biên bản tài sản');
      }
    }
    setState({ phase: left.length ? 'failed' : 'saved', steps: left, error });
    return !left.length;
  };
  return {
    ...state,
    save,
    retry: () => save(handoverSteps(state.steps)),
    // Sửa danh sách rồi lưu lại là một biên bản khác: giữ mã cũ thì máy chủ từ chối vì trùng mã khác nội dung.
    edit: (index: number, lines: AssetLine[]) => setState(current => ({
      ...current, steps: current.steps.map((step, i) => i === index ? { ...step, lines, requestId: crypto.randomUUID() } : step),
    })),
    reset: useCallback(() => setState(IDLE), []),
  };
}
export type HandoverSave = ReturnType<typeof useHandoverSave>;
