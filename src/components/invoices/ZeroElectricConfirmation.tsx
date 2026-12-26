import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

interface Props {
  warnings: Array<{ id: string; roomName: string; message: string }>;
  withoutMeters?: string[];
  onCancel: () => void;
  onConfirm: () => void;
}

export function ZeroElectricConfirmation({ warnings, withoutMeters, onCancel, onConfirm }: Props) {
  return (
    <AlertDialog open={warnings.length > 0} onOpenChange={open => { if (!open) onCancel(); }}>
      <AlertDialogContent className="max-h-[90dvh] grid-rows-[auto_minmax(0,1fr)_auto]">
        <AlertDialogHeader>
          <AlertDialogTitle>Xác nhận tiền điện 0đ</AlertDialogTitle>
          <AlertDialogDescription>Kiểm tra chỉ số và tiền điện của các phòng sau trước khi lập hoá đơn.</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="min-h-0 space-y-2 overflow-y-auto text-sm">
          <ul className="space-y-2 text-destructive">
            {warnings.map(({ id, roomName, message }) => <li key={id}><strong>{roomName}:</strong> {message}</li>)}
          </ul>
          {!!withoutMeters?.length && <p className="text-muted-foreground">Không có đồng hồ trên máy: {withoutMeters.join(', ')}.</p>}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel>Quay lại sửa</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>Đúng, vẫn lập điện 0đ</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
