import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { AssetLinesEditor } from '@/components/assets/handover/AssetLinesEditor';
import { LoadingState } from '@/components/loading/LoadingState';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { cn } from '@/lib/utils';
import type { HandoverLines } from './useHandoverLines';

interface HandoverBlockProps {
  title: string;
  /** Câu nói sẽ lưu gì, thấy được cả khi khối đang gập. */
  summary: ReactNode;
  problem?: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}

/** Khối tài sản gập mở được trong hộp chuyển phòng và trả phòng. */
export function HandoverBlock({ title, summary, problem, open, onOpenChange, children }: HandoverBlockProps) {
  return (
    // Enter trong ô tên món không được gửi luôn cả hộp đang chứa khối này.
    <section aria-label={title} className="rounded-md border" onKeyDown={event => {
      if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault();
    }}>
      <Collapsible open={open} onOpenChange={onOpenChange}>
        <CollapsibleTrigger className="flex min-h-11 w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <span className="min-w-0"><span className="block font-medium">{title}</span><span className="block text-muted-foreground">{summary}</span></span>
          <ChevronDown aria-hidden="true" className={cn('h-4 w-4 shrink-0 transition-transform', open && 'rotate-180')} />
        </CollapsibleTrigger>
        {problem && <p role="alert" className="px-3 pb-2 text-sm text-destructive">{problem}</p>}
        <CollapsibleContent className="space-y-4 border-t p-3">{children}</CollapsibleContent>
      </Collapsible>
    </section>
  );
}

interface HandoverLinesFieldProps {
  title?: string;
  roomId: string | null;
  mode: 'handover' | 'return';
  list: HandoverLines;
  disabled?: boolean;
}

/** Danh sách đồ của một phòng. Tải hỏng thì có nút tải lại, việc chính vẫn làm được. */
export function HandoverLinesField({ title, roomId, mode, list, disabled }: HandoverLinesFieldProps) {
  return (
    <div className="space-y-2">
      {title && <h4 className="text-sm font-medium">{title}</h4>}
      {list.notes.length > 0 && <p className="text-sm text-muted-foreground">{list.notes.join('. ')}.</p>}
      {list.lines ? <AssetLinesEditor key={roomId} lines={list.lines} mode={mode} disabled={disabled} onChange={list.setLines} emptyText="Phòng chưa có tài sản nào trong kho. Thêm từng món ở dưới." />
        : list.failed ? <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          <span>Chưa tải được tài sản của phòng.</span>
          <Button type="button" variant="outline" size="sm" onClick={list.retry}>Tải lại</Button>
        </div> : <LoadingState label="tài sản của phòng" rows={3} />}
    </div>
  );
}
