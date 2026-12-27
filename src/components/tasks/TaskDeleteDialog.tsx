// Hỏi lại trước khi xoá một việc. Trang việc trên máy tính và trên điện thoại dùng chung.
import { useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { machineJobDeleteNote } from "@/lib/autoInspectionJob";
import type { JobWithRelations } from "@/types/jobs";

interface TaskDeleteDialogProps {
  /** Việc đang chờ xoá; null là đóng hộp. */
  job: JobWithRelations | null;
  onClose: () => void;
  onConfirm: (job: JobWithRelations) => void;
}

export default function TaskDeleteDialog({ job, onClose, onConfirm }: TaskDeleteDialogProps) {
  // Giữ việc vừa hỏi để chữ không biến mất trong lúc hộp đang khép lại.
  const [shown, setShown] = useState(job);
  if (job && job !== shown) setShown(job);
  const note = machineJobDeleteNote(shown);

  return (
    <AlertDialog open={!!job} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Xoá công việc này?</AlertDialogTitle>
          <AlertDialogDescription>
            <span className="block break-words font-medium text-foreground">{shown?.title}</span>
            <span className="mt-1 block">Xoá rồi không lấy lại được.{note ? ` ${note}` : ""}</span>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Huỷ</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => job && onConfirm(job)}
            className="bg-red-500 hover:bg-red-600 text-white"
          >
            Xoá
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
