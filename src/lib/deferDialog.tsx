import { Suspense, useEffect, useState, type ComponentType } from "react";
import { Dialog as LoadingDialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { lazyWithRetry } from "@/lib/lazyWithRetry";

// Suspense chỉ commit phần này khi biểu mẫu đã sẵn sàng. Nếu người dùng
// huỷ trong lúc chờ, biểu mẫu cũ sẽ không khởi tạo sau khi đã rời dòng.
function Ready({ remember }: { remember: (value: boolean) => void }) {
  useEffect(() => { remember(true); }, [remember]);
  return null;
}

/** Tải ở lần mở đầu. Sau đó vẫn chuyển open=false cho dialog để đóng,
 * dọn tài nguyên và giữ trạng thái như khi luôn gắn trên trang. */
export function deferDialog<Props extends { open: boolean; onOpenChange?: (next: boolean) => void }>(
  load: () => Promise<{ default: ComponentType<Props> }>,
) {
  const Dialog = lazyWithRetry(async () => {
    const { default: Form } = await load();
    function LoadedDialog({ fields }: { fields: Props }) {
      return <Form {...fields} />;
    }
    return { default: LoadedDialog };
  });
  return function DeferredDialog(props: Props) {
    const [mounted, setMounted] = useState(false);
    if (!mounted && !props.open) return null;
    // Giữ focus và chặn thao tác trên hàng khác ngay cả khi chunk chưa tới.
    // Đóng trong lúc tải phải cập nhật luôn trạng thái do trang cha quản lý.
    const loading = props.open ? (
      <LoadingDialog open onOpenChange={props.onOpenChange}>
        <DialogContent hideClose={!props.onOpenChange} aria-describedby={undefined}
          onCloseAutoFocus={event => event.preventDefault()}>
          <DialogTitle>Đang tải biểu mẫu…</DialogTitle>
        </DialogContent>
      </LoadingDialog>
    ) : null;
    return (
      <Suspense fallback={loading}>
        <Dialog fields={props} />
        {!mounted && <Ready remember={setMounted} />}
      </Suspense>
    );
  };
}
