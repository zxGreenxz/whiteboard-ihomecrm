import { timeLeft, type Book } from "@/lib/workBook";
import { useState } from "react";
import { useBuildingDuties } from "@/hooks/staff-day/useBuildingDuties";
import { useCreateJob } from "@/hooks/useJobs";
import { BottomSheet } from "./BottomSheet";

type Props = { workload?: Book["load"]; person: string; name: string; day: string; onClose: () => void };

export function AssignJobSheet({ person, name, day, onClose, workload }: Props) {
  const duties = useBuildingDuties(true);
  const create = useCreateJob();
  const [title, setTitle] = useState("");
  const [building, choose] = useState<string>();
  const [urgent, setUrgent] = useState(false);
  const locations = duties.data?.buildings.filter((b) => !b.excluded && b.manager_user_id === person) ?? [];
  const allowed = !building || (!duties.isError && locations.some((b) => b.building_id === building));
  const ready = !!title.trim() && allowed && !create.isPending;
  return (
    <BottomSheet open title={"Giao việc cho " + name} busy={create.isPending} onClose={onClose}>
      {workload && <p className="mx-4 rounded-lg bg-teal-50 p-3 text-sm text-teal-900">{timeLeft(workload.minutes,workload)} theo định mức · {workload.stops} toà · {workload.open} việc đang mở</p>}
      <form className="space-y-4 p-4" onSubmit={(event) => {
        event.preventDefault();
        if (!ready) return;
        create.mutate({
          title: title.trim(),
          assignee_id: person,
          assignee_name: name,
          building_id: building ?? null,
          priority: urgent ? "URGENT" : "NORMAL",
          deadline: new Date(day + "T23:59:59.999+07:00").toISOString(),
          started_at: new Date().toISOString(),
          status: "IN_PROGRESS",
          visible_to_customer: false,
        }, { onSuccess: () => onClose() });
      }}>
        <label className="block text-sm font-semibold">Tên việc
          <input required value={title} onChange={(e) => setTitle(e.target.value)}
            className="mt-2 block min-h-12 w-full rounded-xl border px-3 text-base font-normal" />
        </label>
        <fieldset>
          <legend className="mb-2 text-sm font-semibold">Toà phụ trách (nếu có)</legend>
          {duties.isLoading && <p role="status">Đang tải danh sách toà…</p>}
          {duties.isError && <button type="button" className="min-h-11 text-sm underline" onClick={() => void duties.refetch()}>Chưa tải được toà. Thử lại</button>}
          <div className="grid grid-cols-2 gap-2">
            {locations.map((b) => (
              <button key={b.building_id} type="button" aria-pressed={building === b.building_id}
                onClick={() => choose(building === b.building_id ? undefined : b.building_id)}
                className="min-h-11 break-words rounded-xl border px-2 text-sm aria-pressed:border-emerald-700 aria-pressed:bg-emerald-50 aria-pressed:text-emerald-900">
                {b.building_name}
              </button>
            ))}
          </div>
          {!allowed && <button type="button" className="min-h-11 text-sm underline" onClick={() => choose(undefined)}>Bỏ toà đã chọn để tiếp tục</button>}
        </fieldset>
        <label className="flex min-h-11 items-center gap-2 font-semibold">
          <input type="checkbox" className="size-5" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} />Gấp
        </label>
        <button disabled={!ready} type="submit" className="min-h-12 w-full rounded-xl bg-emerald-700 font-bold text-white disabled:opacity-50">
          {create.isPending ? "Đang giao…" : "Giao việc"}
        </button>
      </form>
    </BottomSheet>
  );
}
