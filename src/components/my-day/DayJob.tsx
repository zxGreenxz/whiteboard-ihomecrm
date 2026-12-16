import { useState } from "react";
import TaskCreateDialog from "@/components/tasks/TaskCreateDialog";
import TaskDetailDialog from "@/components/tasks/TaskDetailDialog";
import TaskCompleteDialog from "@/components/tasks/TaskCompleteDialog";
import TaskEditDialog from "@/components/tasks/TaskEditDialog";
import TaskNotesDialog from "@/components/tasks/TaskNotesDialog";
import type { Ticket } from "@/lib/dayWork";

export default function DayJob({
  job,
  close,
  refresh,
  created,
}: {
  job: Ticket | "new";
  close: () => void;
  refresh: () => void;
  created: (deadline: string, assignee: string | null) => void;
}) {
  const [pane, setPane] = useState<"detail" | "complete" | "edit" | "notes">(
    "detail",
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
  if (job === "new")
    return (
      <TaskCreateDialog {...props} onSuccess={refresh} onCreated={created} />
    );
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
