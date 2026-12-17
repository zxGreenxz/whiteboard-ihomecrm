import { useState } from "react";
import TaskDetailDialog from "@/components/tasks/TaskDetailDialog";
import TaskCompleteDialog from "@/components/tasks/TaskCompleteDialog";
import TaskEditDialog from "@/components/tasks/TaskEditDialog";
import TaskNotesDialog from "@/components/tasks/TaskNotesDialog";
import type { Ticket } from "@/lib/dayWork";

export default function DayJob({
  job,
  readOnly,
  complete,
  close,
  refresh,
}: {
  job: Ticket;
  readOnly: boolean;
  complete: boolean;
  close: () => void;
  refresh: () => void;
}) {
  const [pane, setPane] = useState<"detail" | "complete" | "edit" | "notes">(
    !readOnly && complete ? "complete" : "detail",
  );
  const props = {
    open: true,
    onOpenChange: (v: boolean) => {
      if (!v) close();
    },
    onSuccess: () => {
      refresh();
      close();
    },
  };
  if (readOnly) return <TaskDetailDialog open readOnly onOpenChange={props.onOpenChange} job={job} />;
  if (pane === "complete") return <TaskCompleteDialog {...props} job={job} />;
  if (pane === "edit") return <TaskEditDialog {...props} job={job} />;
  if (pane === "notes") return <TaskNotesDialog {...props} job={job} />;
  return (
    <TaskDetailDialog
      open
      onOpenChange={props.onOpenChange}
      job={job}
      onComplete={() => setPane("complete")}
      onEdit={() => setPane("edit")}
      onAddNotes={() => setPane("notes")}
    />
  );
}
