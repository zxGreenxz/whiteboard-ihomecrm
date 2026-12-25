import { useState } from 'react';
import { AssetLinesEditor } from '@/components/assets/handover/AssetLinesEditor';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { assetLinesError, withoutBlankLines } from '@/lib/assetHandover';
import type { HandoverSave } from './useHandoverSave';

interface HandoverSaveStepProps {
  /** Việc chính đã xong: «Đã chuyển phòng», «Đã trả phòng». */
  done: string;
  save: HandoverSave;
  onClose: () => void;
}

/** Bước cuối của hộp chuyển phòng, trả phòng: việc chính đã xong, chỉ còn biên bản tài sản. */
export function HandoverSaveStep({ done, save, onClose }: HandoverSaveStepProps) {
  const [problem, setProblem] = useState<string | null>(null);
  if (save.phase !== 'failed') return <p role="status" className="py-4 text-sm">{done}. {save.phase === 'saved' ? 'Đã lưu biên bản tài sản.' : 'Đang lưu biên bản tài sản...'}</p>;
  const retry = async () => {
    const found = save.steps.map(step => assetLinesError(withoutBlankLines(step.lines))).find(Boolean) ?? null;
    setProblem(found);
    if (!found && await save.retry()) onClose();
  };
  return (
    <div className="space-y-4">
      <div role="alert" className="space-y-1 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
        <p className="font-medium">{done}. Chưa lưu được biên bản tài sản.</p>
        <p>{save.error}</p>
      </div>
      {save.steps.map((step, index) => <section key={step.type} aria-label={step.title} className="space-y-2">
        <h3 className="text-sm font-medium">{step.title}</h3>
        <AssetLinesEditor lines={step.lines} mode={step.type === 'CHECK_OUT' ? 'return' : 'handover'} onChange={lines => save.edit(index, lines)} />
      </section>)}
      {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      <p className="text-sm text-muted-foreground">Đóng hộp này thì danh sách vừa nhập sẽ mất.</p>
      <DialogFooter className="gap-2">
        <Button type="button" variant="outline" onClick={onClose}>Đóng</Button>
        <Button type="button" onClick={() => void retry()}>Lưu lại biên bản</Button>
      </DialogFooter>
    </div>
  );
}
