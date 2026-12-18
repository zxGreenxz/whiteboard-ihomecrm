// Cài đặt «toà này của ai» — chỉ chủ công ty thấy (TeamDayPage bọc trong viewer.isOwner; máy chủ chặn lại lần nữa).
// Hai bảng: người phụ trách theo toà, bên vệ sinh theo toà; đổi tên hiển thị bên vệ sinh. Mỗi lần lưu gửi kèm
// phiên bản đang xem; máy chủ trả PT409 nếu đã có người đổi trước, hook tải lại bản mới.
import { useMemo, useState } from "react";
import { Building2, Brush, Pencil, UserRound } from "lucide-react";
import { QueryRegion } from "@/components/errors/QueryRegion";
import { Card, CardTitle, StatusPill } from "@/components/staff-day/StaffShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  useBuildingDuties,
  useRenameCleaningCrew,
  useSetBuildingDuty,
  type BuildingDuties,
  type BuildingDuty,
} from "@/hooks/staff-day/useBuildingDuties";

const selectClass = "h-10 w-full rounded-lg border bg-white px-2 text-sm";
const rowClass = "flex min-h-11 flex-wrap items-center gap-2 border-t py-2 first:border-t-0";

function ManagerEditor({
  duty,
  people,
  onDone,
}: {
  duty: BuildingDuty;
  people: BuildingDuties["people"];
  onDone: () => void;
}) {
  const save = useSetBuildingDuty();
  const [manager, setManager] = useState(duty.manager_user_id ?? "");
  const [excluded, setExcluded] = useState(duty.excluded);
  const [reason, setReason] = useState(duty.excluded_reason ?? "");
  const needReason = excluded && !reason.trim();
  const id = "phu-trach-" + duty.building_id;
  return (
    <form
      className="grid w-full gap-2 rounded-xl bg-slate-50 p-2.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (needReason) return;
        save.mutate(
          {
            buildingId: duty.building_id,
            managerUserId: excluded ? null : manager || null,
            // Giữ bên vệ sinh đang gắn cả khi bỏ toà ra ngoài: thôi loại trừ thì toà về đúng bên cũ, không về trống.
            crewId: duty.cleaning_crew_id,
            excluded,
            reason: excluded ? reason : null,
            expectedVersion: duty.version,
          },
          { onSuccess: onDone },
        );
      }}
    >
      <label htmlFor={id} className="text-xs font-medium text-slate-600">
        Người phụ trách {duty.building_name}
      </label>
      <select id={id} className={selectClass} value={manager} disabled={excluded} onChange={(e) => setManager(e.target.value)}>
        <option value="">Chưa giao (chủ quyết từng việc)</option>
        {people.map((p) => (
          <option key={p.user_id} value={p.user_id}>
            {(p.name ?? "Chưa có tên") + (p.team ? " · đội quản lý" : "")}
          </option>
        ))}
      </select>
      <label className="flex min-h-10 items-center gap-2 text-[13px]">
        <input type="checkbox" className="h-4 w-4" checked={excluded} onChange={(e) => setExcluded(e.target.checked)} />
        Bỏ toà ra ngoài (không giao, không sinh việc, không ra lượt kiểm tra)
      </label>
      {excluded && (
        <Input
          aria-label={"Lý do bỏ toà " + duty.building_name + " ra ngoài"}
          placeholder="Lý do (bắt buộc)"
          maxLength={300}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={save.isPending || needReason}>
          {save.isPending ? "Đang lưu…" : "Lưu"}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone} disabled={save.isPending}>
          Huỷ
        </Button>
      </div>
    </form>
  );
}

function CrewEditor({ duty, crews, onDone }: { duty: BuildingDuty; crews: BuildingDuties["crews"]; onDone: () => void }) {
  const save = useSetBuildingDuty();
  const [crew, setCrew] = useState(duty.cleaning_crew_id ?? "");
  const id = "ben-ve-sinh-" + duty.building_id;
  return (
    <form
      className="grid w-full gap-2 rounded-xl bg-slate-50 p-2.5"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(
          {
            buildingId: duty.building_id,
            managerUserId: duty.manager_user_id,
            crewId: crew || null,
            excluded: duty.excluded,
            reason: duty.excluded_reason,
            expectedVersion: duty.version,
          },
          { onSuccess: onDone },
        );
      }}
    >
      <label htmlFor={id} className="text-xs font-medium text-slate-600">
        Bên vệ sinh của {duty.building_name}
      </label>
      <select id={id} className={selectClass} value={crew} onChange={(e) => setCrew(e.target.value)}>
        <option value="">Chưa có bên vệ sinh</option>
        {crews
          .filter((c) => c.is_active || c.id === duty.cleaning_crew_id)
          .map((c) => (
            <option key={c.id} value={c.id}>
              {c.display_name}
            </option>
          ))}
      </select>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={save.isPending}>
          {save.isPending ? "Đang lưu…" : "Lưu"}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone} disabled={save.isPending}>
          Huỷ
        </Button>
      </div>
    </form>
  );
}

function CrewName({ crew }: { crew: BuildingDuties["crews"][number] }) {
  const rename = useRenameCleaningCrew();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(crew.display_name);
  if (!editing)
    return (
      <div className={rowClass}>
        <span className="font-medium">{crew.display_name}</span>
        {!crew.is_active && <StatusPill tone="neutral">Ngừng</StatusPill>}
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="ml-auto"
          aria-label={"Đổi tên " + crew.display_name}
          onClick={() => {
            setName(crew.display_name);
            setEditing(true);
          }}
        >
          <Pencil size={14} /> Đổi tên
        </Button>
      </div>
    );
  return (
    <form
      className={rowClass}
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim()) return;
        rename.mutate(
          { crewId: crew.id, displayName: name, expectedVersion: crew.version },
          { onSuccess: () => setEditing(false) },
        );
      }}
    >
      <Input
        aria-label={"Tên mới của " + crew.display_name}
        className="h-10 min-w-0 flex-1"
        maxLength={80}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Button type="submit" size="sm" disabled={rename.isPending || !name.trim()}>
        {rename.isPending ? "Đang lưu…" : "Lưu"}
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)} disabled={rename.isPending}>
        Huỷ
      </Button>
    </form>
  );
}

function DutyRows({ data }: { data: BuildingDuties }) {
  const [editing, setEditing] = useState<{ id: string; what: "manager" | "crew" } | null>(null);
  const nameOf = useMemo(() => new Map(data.people.map((p) => [p.user_id, p.name ?? "Chưa có tên"])), [data.people]);
  const crewOf = useMemo(() => new Map(data.crews.map((c) => [c.id, c.display_name])), [data.crews]);
  const active = data.buildings.filter((b) => !b.excluded);
  const unassigned = active.filter((b) => !b.manager_user_id).length;
  const change = (b: BuildingDuty, what: "manager" | "crew", label: string) =>
    data.can_edit && (
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="ml-auto"
        aria-label={label}
        onClick={() => setEditing({ id: b.building_id, what })}
      >
        Đổi
      </Button>
    );

  return (
    // minmax(0,1fr): cột lưới không nở theo chữ dài (lý do loại trừ, tên người) quá bề ngang điện thoại.
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <Card label="Người phụ trách theo toà">
        <CardTitle
          icon={<UserRound size={16} />}
          right={unassigned > 0 ? <StatusPill tone="warning">{unassigned} toà chưa giao</StatusPill> : undefined}
        >
          Người phụ trách theo toà
        </CardTitle>
        <p className="text-xs text-muted-foreground">
          Việc tự sinh của toà giao cho người này. Toà chưa giao thì việc vào hộp chủ quyết.
        </p>
        <div>
          {data.buildings.map((b) =>
            editing?.id === b.building_id && editing.what === "manager" ? (
              <div key={b.building_id} className={rowClass}>
                <ManagerEditor duty={b} people={data.people} onDone={() => setEditing(null)} />
              </div>
            ) : (
              <div key={b.building_id} className={rowClass}>
                <span className="min-w-[72px] font-semibold">{b.building_name}</span>
                {b.excluded ? (
                  <StatusPill tone="neutral">Bỏ ra ngoài</StatusPill>
                ) : b.manager_user_id ? (
                  <span className="text-[13px]">{nameOf.get(b.manager_user_id) ?? "Người đã rời công ty"}</span>
                ) : (
                  <StatusPill tone="warning">Chưa giao</StatusPill>
                )}
                {change(b, "manager", "Đổi người phụ trách " + b.building_name)}
                {b.excluded && b.excluded_reason && (
                  <p className="w-full min-w-0 break-words text-xs text-muted-foreground">{b.excluded_reason}</p>
                )}
              </div>
            ),
          )}
        </div>
      </Card>

      <Card label="Bên vệ sinh theo toà">
        <CardTitle icon={<Brush size={16} />}>Bên vệ sinh theo toà</CardTitle>
        <div>
          {active.map((b) =>
            editing?.id === b.building_id && editing.what === "crew" ? (
              <div key={b.building_id} className={rowClass}>
                <CrewEditor duty={b} crews={data.crews} onDone={() => setEditing(null)} />
              </div>
            ) : (
              <div key={b.building_id} className={rowClass}>
                <span className="min-w-[72px] font-semibold">{b.building_name}</span>
                {b.cleaning_crew_id ? (
                  <span className="text-[13px]">{crewOf.get(b.cleaning_crew_id) ?? "—"}</span>
                ) : (
                  <StatusPill tone="neutral">Chưa có</StatusPill>
                )}
                {change(b, "crew", "Đổi bên vệ sinh " + b.building_name)}
              </div>
            ),
          )}
        </div>
        {data.crews.length > 0 && (
          <div className="rounded-xl border px-2.5">
            <p className="pt-2 text-xs font-medium text-slate-600">Tên hiển thị các bên vệ sinh</p>
            {data.crews.map((c) =>
              data.can_edit ? (
                <CrewName key={c.id + ":" + c.version} crew={c} />
              ) : (
                <div key={c.id} className={rowClass}>
                  {c.display_name}
                </div>
              ),
            )}
          </div>
        )}
      </Card>
    </div>
  );
}

/** Đặt trong một khối mở ra/thu lại: chỉ tải dữ liệu khi chủ mở. */
export function BuildingDutiesPanel() {
  const q = useBuildingDuties(true);
  return (
    <QueryRegion label="Người phụ trách và bên vệ sinh theo toà" skeleton="list" rows={4} queries={[q]}>
      {q.data && q.data.buildings.length === 0 ? (
        <p className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
          <Building2 size={16} /> Công ty chưa có toà nào.
        </p>
      ) : q.data ? (
        <DutyRows data={q.data} />
      ) : null}
    </QueryRegion>
  );
}
