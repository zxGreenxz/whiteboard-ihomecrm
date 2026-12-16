import { useState } from "react";
import { PackagePlus } from "lucide-react";
import MaterialUsageSection from "@/components/materials/MaterialUsageSection";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

export function JobMaterials({
  id,
  disabled,
}: {
  id: string;
  disabled?: boolean;
}) {
  const [open, show] = useState(false);
  const [state, changed] = useState<"saved" | "saving" | "draft">("saved");
  const [confirm, ask] = useState(false);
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
          changed("saved");
          ask(false);
          show(true);
        }}
      >
        <PackagePlus size={16} className="mr-1.5" />
        Thêm / sửa vật tư
      </Button>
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
            <MaterialUsageSection jobId={id} onState={changed} />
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
