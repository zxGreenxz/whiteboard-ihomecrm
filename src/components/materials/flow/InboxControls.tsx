import { Settings, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";

interface InboxControlsProps {
  running: boolean;
  done: number;
  total: number;
  /** Lô đọc bằng AI vừa dừng hoặc có phiếu không đọc được. */
  aiProblem: string | null;
  aiCount: number;
  sureCount: number;
  bulkBusy: boolean;
  bulkProgress: number;
  saving: boolean;
  empty: boolean;
  canCreate: boolean;
  showSettings: boolean;
  onStop: () => void;
  onStartAi: () => void;
  onBulk: () => void;
  onSettings: () => void;
}

export default function InboxControls({
  running, done, total, aiProblem, aiCount, sureCount, bulkBusy, bulkProgress, canCreate, showSettings,
  saving, empty, onStop, onStartAi, onBulk, onSettings,
}: InboxControlsProps) {
  if (!empty && !showSettings && !running && !aiProblem && (!canCreate || !(sureCount || aiCount))) return null;
  return (
    <div className="flex items-start gap-2">
      <div className="flex min-w-0 flex-1 flex-col gap-2 md:flex-row-reverse md:items-center">
        {sureCount > 0 && canCreate && (
          <Button type="button" className="h-11 w-full md:w-auto" disabled={bulkBusy || saving} onClick={onBulk}>
            {bulkBusy ? `Đang nhập ${bulkProgress}/${sureCount}` : `Nhập ${sureCount} phiếu chắc chắn`}
          </Button>
        )}
        {running && (
          <div className="flex items-center justify-between gap-2">
            <span role="status">Đang đọc {done}/{total}</span>
            <Button type="button" variant="outline" className="h-11" onClick={onStop}>Dừng</Button>
          </div>
        )}
        {!running && canCreate && aiCount > 0 && (
          <Button type="button" variant="outline" className="h-11 w-full md:w-auto" onClick={onStartAi}>
            <Sparkles />Đọc {aiCount} phiếu bằng AI
          </Button>
        )}
        {aiProblem && <p role="status" className="text-sm text-amber-700 md:mr-auto">{aiProblem}</p>}
        {empty && (
          <p className="flex min-h-11 items-center text-sm text-muted-foreground md:mr-auto">Không còn phiếu hay việc nào cần ghi.</p>
        )}
      </div>
      {showSettings && (
        <Button type="button" variant="ghost" size="icon" className="size-11 shrink-0" aria-label="Cài đặt kho vật tư" onClick={onSettings}>
          <Settings />
        </Button>
      )}
    </div>
  );
}
