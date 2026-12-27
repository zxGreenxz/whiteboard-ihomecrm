import { useState } from "react";
import { Search } from "lucide-react";
import { toast } from "sonner";
import { DeviceCount } from "./PushSetupNotice";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useBatch } from "@/hooks/useNotificationBatch";
import type { NotificationMember } from "@/hooks/useNotificationMembers";
import { matchNotification, notificationGroups } from "@/lib/notifications/groups";
import { groupWindow, modes, planChange, summary, windowLabel, type Mode } from "@/lib/notifications/batch";

const states = {
  all: ["Bật hết", "bg-primary/10 text-primary"],
  app: ["Trong app", "bg-sky-50 text-sky-800 dark:bg-sky-950 dark:text-sky-200"],
  off: ["Tắt", "bg-muted text-muted-foreground"],
  mixed: ["Tuỳ chỉnh", "bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-200"],
  locked: ["Đã khoá", "bg-muted text-muted-foreground"],
} as const;
export default function NotificationMatrix({
  org,
  actor,
  members,
  canEdit,
  select,
}: {
  org: string;
  actor: string;
  members: NotificationMember[];
  canEdit: boolean;
  select: (id: string) => void;
}) {
  const [search, setSearch] = useState("");
  const [chosen, setChosen] = useState("");
  const save = useBatch(org, actor);
  const matches = members.filter((m) => matchNotification(m.name, search));
  const grid = "grid grid-cols-2 items-stretch gap-1.5 lg:grid-cols-[minmax(0,1.65fr)_repeat(6,minmax(0,1fr))]";
  return (
    <Card className="min-w-0 space-y-3 p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-semibold">Tổng quan theo người nhận</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {canEdit ? "Bấm vào từng ô để đổi nhanh. " : "Chỉ xem. "}Chọn tên để xem chi tiết.
          </p>
        </div>
        <div className="relative w-full sm:w-64">
          <Search className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
          <Input
            className="h-10 pl-9"
            type="search"
            value={search}
            placeholder="Tìm theo tên"
            aria-label="Tìm trên bảng"
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>
      <div className={grid + " hidden border-b pb-2 text-center text-xs font-medium text-muted-foreground lg:grid"}>
        <span className="text-left">Thành viên ({matches.length})</span>
        {notificationGroups.map((g) => (
          <span title={g.title} key={g.id}>
            {g.short}
          </span>
        ))}
      </div>
      <div className="divide-y">
        {!matches.length && <p className="py-4 text-sm">Không có người phù hợp.</p>}
        {matches.map((person) => (
          <div key={person.id} className={grid + " py-2.5"}>
            <button
              aria-label={person.name}
              onClick={() => select(person.id)}
              className="col-span-2 min-h-9 break-words text-left text-sm font-medium hover:underline lg:col-auto"
            >
              <span>{person.name}</span>
              <DeviceCount count={person.activeDevices} />
            </button>
            {notificationGroups.map((g) => {
              const id = person.id + g.id;
              const { mode, app, push, total } = summary(person, g);
              const [label, style] = states[mode];
              const time = groupWindow(person, g);
              return (
                <Popover key={id} open={chosen === id} onOpenChange={(open) => setChosen(open ? id : "")}>
                  <PopoverTrigger asChild>
                    <button
                      disabled={save.isPending}
                      aria-label={person.name + " · " + g.title + " · " + label}
                      className={
                        "grid min-h-11 place-content-center gap-0.5 rounded-md px-1 py-2 text-center text-xs font-medium hover:ring-1 hover:ring-primary " +
                        style
                      }
                    >
                      <span className="font-normal lg:hidden">{g.short}</span>
                      {label}
                      {time?.start_min != null && <span className="text-[10px] font-normal">{windowLabel(time)}</span>}
                    </button>
                  </PopoverTrigger>
                  <PopoverContent className="w-64 space-y-2 text-sm" align="center" collisionPadding={14}>
                    <strong className="block break-words">{person.name}</strong>
                    <div>{g.title}</div>
                    <p className="text-xs text-muted-foreground">
                      {total ? app + " trong app · " + push + " đẩy về máy" : "Nhóm này đã bị khoá theo cấu hình."}
                    </p>
                    {canEdit &&
                      total > 0 &&
                      Object.entries(modes).map(([k, name]) => {
                        const change = planChange(person, { [g.id]: k as Mode });
                        return (
                          <Button
                            key={k}
                            className="w-full"
                            size="sm"
                            variant="outline"
                            disabled={!change || save.isPending}
                            onClick={() => {
                              if (change)
                                save.mutate([change], {
                                  onSuccess: () => {
                                    toast.success("Đã lưu cho " + person.name + " · " + g.short);
                                    setChosen("");
                                  },
                                });
                            }}
                          >
                            {name}
                          </Button>
                        );
                      })}
                    <Button variant="link" className="w-full" size="sm" onClick={() => select(person.id)}>
                      Xem chi tiết
                    </Button>
                  </PopoverContent>
                </Popover>
              );
            })}
          </div>
        ))}
      </div>
    </Card>
  );
}
