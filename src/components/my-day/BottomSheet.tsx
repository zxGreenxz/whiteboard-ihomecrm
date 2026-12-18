// Tấm đáy dùng chung cho các màn Hôm nay đợt 2a (Dời việc, Chi tiết việc, Giao việc): nút Đóng 44px có chữ tiếng Việt,
// cuộn bên trong, không tràn ngang ở 390px.
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { ReactNode } from "react";

export function BottomSheet({
  open,
  onClose,
  title,
  sub,
  busy = false,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  sub?: ReactNode;
  /** Đang gửi: không cho đóng giữa chừng. */
  busy?: boolean;
  children: ReactNode;
}) {
  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className="fixed inset-x-0 bottom-0 z-50 mx-auto flex max-h-[92dvh] w-full max-w-[560px] flex-col rounded-t-2xl bg-white shadow-xl outline-none"
        >
          <div className="flex shrink-0 justify-center pt-2">
            <span className="h-1 w-10 rounded-full bg-slate-300" aria-hidden="true" />
          </div>
          <div className="flex shrink-0 items-start gap-2 px-4 pb-2 pt-1">
            <div className="min-w-0 flex-1 pt-2">
              <DialogPrimitive.Title className="break-words text-[17px] font-bold leading-6">{title}</DialogPrimitive.Title>
              {sub ? <div className="mt-0.5 break-words text-xs text-slate-600">{sub}</div> : null}
            </div>
            <DialogPrimitive.Close
              disabled={busy}
              aria-label="Đóng"
              className="-mr-2 grid size-11 shrink-0 place-items-center rounded-full text-slate-700 hover:bg-slate-100 disabled:opacity-50"
            >
              <X className="size-5" aria-hidden="true" />
            </DialogPrimitive.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
            {children}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
