import { lazy, Suspense, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { PackagePlus } from "lucide-react";
import MaterialUsageSection from "@/components/materials/MaterialUsageSection";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ReconcileBoundary } from "@/components/bank-reconcile/ReconcileBoundary";
import { importInBackground } from "@/lib/chunkReload";

const MaterialFlowJobMaterials = lazy(() =>
  importInBackground(() => import("@/components/materials/flow/JobMaterialsFlow")),
);

type MaterialUsageState = "saved" | "saving" | "draft";

interface LegacyJobMaterialsProps {
  id: string;
  disabled?: boolean;
  doneButton?: ReactNode;
  openRequest?: number;
  onState?: (state: MaterialUsageState) => void;
}

function LegacyJobMaterials({
  id,
  disabled,
  doneButton,
  openRequest = 0,
  onState,
}: LegacyJobMaterialsProps) {
  const [open, show] = useState(false);
  const [state, changed] = useState<MaterialUsageState>("saved");
  const [confirm, ask] = useState(false);
  const setState = useCallback((next: MaterialUsageState) => {
    changed(next);
    onState?.(next);
  }, [onState]);
  useEffect(() => {
    if (openRequest === 0) return;
    setState("saved");
    ask(false);
    show(true);
  }, [openRequest, setState]);
  const close = () => {
    if (state === "saving") return;
    if (state === "draft") {
      ask(true);
      return;
    }
    show(false);
  };
  return (
    <>
      <Button
        type="button"
        disabled={disabled}
        variant="outline"
        onClick={() => {
          setState("saved");
          ask(false);
          show(true);
        }}
      >
        <PackagePlus size={16} className="mr-1.5" />
        Thêm / sửa vật tư
      </Button>
      {doneButton}
      {open && (
        <Dialog
          open
          onOpenChange={(v) => {
            if (!v) close();
          }}
        >
          <DialogContent
            aria-describedby={undefined}
            className="max-h-[90dvh] w-[calc(100%-1rem)] max-w-xl overflow-y-auto rounded-xl"
          >
            <DialogTitle>Vật tư công việc</DialogTitle>
            <MaterialUsageSection jobId={id} onState={setState} />
            {confirm && state === "draft" ? (
              <div role="alert" className="space-y-2 text-sm">
                <p>Còn thay đổi vật tư chưa lưu.</p>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => ask(false)}
                >
                  Tiếp tục nhập
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => show(false)}
                >
                  Bỏ thay đổi
                </Button>
              </div>
            ) : (
              <Button
                type="button"
                disabled={state === "saving"}
                variant="outline"
                onClick={close}
              >
                Đóng
              </Button>
            )}
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

function LoadingMaterialFlow({
  onLater,
  disabled = false,
}: {
  onLater: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
      <p role="status" className="text-sm text-muted-foreground">
        Đang tìm vật tư đã dùng…
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onLater} disabled={disabled}>
          Để sau
        </Button>
      </div>
    </div>
  );
}

export function JobMaterials({
  id,
  disabled,
  onBusyChange,
  onDone,
  doneButton,
}: {
  id: string;
  disabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onDone?: () => void;
  doneButton?: ReactNode;
}) {
  const activeId = useRef(id);
  activeId.current = id;
  const [dismissed, setDismissed] = useState(false);
  const [legacyEditRequest, setLegacyEditRequest] = useState(0);
  useEffect(() => {
    setDismissed(false);
    onBusyChange?.(false);
  }, [id, onBusyChange]);
  const reportBusy = useCallback((busy: boolean, sourceId: string) => {
    if (activeId.current === sourceId) onBusyChange?.(busy);
  }, [onBusyChange]);
  const reportDone = useCallback((sourceId: string) => {
    if (activeId.current === sourceId) onDone?.();
  }, [onDone]);
  const reportLegacyState = useCallback(
    (state: MaterialUsageState) => reportBusy(state === "saving", id),
    [id, reportBusy],
  );
  const dismiss = () => {
    setDismissed(true);
    reportDone(id);
  };
  const legacy = (
    <LegacyJobMaterials
      key={id}
      id={id}
      disabled={disabled}
      doneButton={doneButton}
      openRequest={legacyEditRequest}
      onState={reportLegacyState}
    />
  );
  if (dismissed) return legacy;
  return (
    <ReconcileBoundary fallback={() => legacy}>
      <Suspense fallback={<LoadingMaterialFlow onLater={dismiss} disabled={disabled} />}>
        <MaterialFlowJobMaterials
          id={id}
          disabled={disabled}
          onBusyChange={(busy) => reportBusy(busy, id)}
          onDone={() => reportDone(id)}
          doneButton={doneButton}
          onEditExisting={() => {
            setLegacyEditRequest((current) => current + 1);
            setDismissed(true);
          }}
          onLater={dismiss}
          legacy={legacy}
        />
      </Suspense>
    </ReconcileBoundary>
  );
}
