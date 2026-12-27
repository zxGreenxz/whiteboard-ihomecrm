import { useState } from "react";
import { Check, Copy, Clock3, SlidersHorizontal, UsersRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useBatch } from "@/hooks/useNotificationBatch";
import type { NotificationMember } from "@/hooks/useNotificationMembers";
import { matchNotification, notificationGroups, type GroupId } from "@/lib/notifications/groups";
import {
  groupWindow,
  modes,
  planChange,
  rolePatterns,
  windowLabel,
  type BatchRow,
  type Mode,
  type Pattern,
  type Range,
} from "@/lib/notifications/batch";
import { selectStyle, validRange, WindowInputs } from "./NotificationWindows";

const methods = [
  { id: "custom", label: "Chọn nhóm", icon: SlidersHorizontal },
  { id: "role", label: "Mẫu chức vụ", icon: UsersRound },
  { id: "copy", label: "Sao chép", icon: Copy },
  { id: "time", label: "Khung giờ", icon: Clock3 },
] as const;
type Method = (typeof methods)[number]["id"];
type Preview = { changes: BatchRow[]; names: string[]; description: string; skipped: number };

export default function NotificationBatch({
  org,
  actor,
  members,
  from,
}: {
  org: string;
  actor: string;
  members: NotificationMember[];
  from: string;
}) {
  const [method, setMethod] = useState<Method>(from ? "copy" : "custom");
  const [sourceId, setSource] = useState(from);
  const [search, setSearch] = useState("");
  const [ids, setIds] = useState<string[]>([]);
  const [role, setRole] = useState("");
  const [pattern, setPattern] = useState<Pattern>({});
  const [copyTime, setCopyTime] = useState(false);
  const [groupId, setGroup] = useState<GroupId | "all">("all");
  const [time, setTime] = useState<Range>({ start_min: 480, end_min: 1080 });
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState("");
  const save = useBatch(org, actor);
  const source = method === "copy" ? members.find((m) => m.id === sourceId) : undefined;
  const available = members.filter((m) => m.id !== source?.id);
  const matches = available.filter((m) => matchNotification(m.name, search));
  const targets = available.filter((m) => ids.includes(m.id));
  const allChecked = matches.length > 0 && matches.every((m) => ids.includes(m.id));
  const windows: Partial<Record<GroupId, Range>> = {};
  const first = members[0];
  const quiet = first?.prefs.E4.pushWindow;
  for (const group of notificationGroups) {
    if (method === "time" && (groupId === "all" || groupId === group.id)) windows[group.id] = time;
    if (source && copyTime) windows[group.id] = groupWindow(source, group);
  }
  const assignments = method === "role" || method === "custom" ? pattern : {};
  const changes = targets
    .map((person) => planChange(person, assignments, source, windows))
    .filter((v): v is BatchRow => !!v);
  const ready =
    targets.length <= 100 &&
    changes.length > 0 &&
    (method !== "copy" || !!source) &&
    (method !== "time" || (!!quiet && validRange(time))) &&
    (method !== "role" || !!role);
  const description =
    method === "time"
      ? (notificationGroups.find((g) => g.id === groupId)?.title ?? "Tất cả nhóm") + " · " + windowLabel(time)
      : source
        ? "Sao chép kênh từ " + source.name + (copyTime ? " và cả khung giờ" : " · Giữ giờ của người nhận")
        : notificationGroups
            .flatMap((g) => {
              const mode = assignments[g.id];
              return mode ? [g.short + " – " + modes[mode]] : [];
            })
            .join(" · ");
  function review() {
    if (!ready) return;
    setPreview({
      changes,
      description,
      names: targets.filter((t) => changes.some((row) => row.user_id === t.id)).map((t) => t.name),
      skipped: targets.length - changes.length,
    });
  }
  function submit() {
    if (!preview) return;
    const before = preview;
    save.mutate(before.changes, {
      onSuccess: () => {
        setResult("Đã lưu cho " + before.names.length + " thành viên.");
        setIds([]);
        setPreview(null);
      },
      onError: () => {
        setResult("Chưa xác nhận được thay đổi. Kiểm tra lại danh sách và xem trước lần nữa.");
        setPreview(null);
      },
    });
  }
  return (
    <div className="space-y-3">
      {result && (
        <div role="status" className="rounded-md border bg-muted p-3 text-sm">
          {result}
        </div>
      )}
      <div
        className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.55fr)_minmax(18rem,1fr)]"
        onChange={() => setResult("")}
      >
        <Card className="min-w-0 space-y-4 p-4">
          <h3 className="font-semibold">1. Chọn cách thiết lập</h3>
          <div className="grid grid-cols-2 gap-2">
            {methods.map(({ id, label, icon: Icon }) => (
              <Button
                key={id}
                variant={method === id ? "secondary" : "outline"}
                aria-pressed={method === id}
                className="h-11 justify-start gap-2 px-2 text-xs sm:px-3 sm:text-sm"
                onClick={() => {
                  if (method !== id) {
                    setMethod(id);
                    setPattern({});
                    setRole("");
                    setResult("");
                  }
                }}
              >
                <Icon className="h-4 w-4" />
                {label}
              </Button>
            ))}
          </div>
          {method === "copy" ? (
            <div className="space-y-3 text-sm">
              <label className="block space-y-1">
                <span>Sao chép từ</span>
                <select
                  className={selectStyle}
                  value={source?.id ?? ""}
                  onChange={(e) => {
                    setSource(e.target.value);
                    setIds(ids.filter((id) => id !== e.target.value));
                  }}
                >
                  <option value="">Chọn người làm mẫu</option>
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-2">
                <input
                  className="h-4 w-4"
                  type="checkbox"
                  checked={copyTime}
                  disabled={!quiet}
                  onChange={(e) => setCopyTime(e.target.checked)}
                />
                Sao chép cả giờ đẩy theo nhóm
              </label>
              <p className="text-xs text-muted-foreground">
                Giữ nguyên giờ yên cá nhân, quyền truy cập và thiết bị của từng người.
              </p>
            </div>
          ) : method === "time" ? (
            <div className="space-y-3">
              <label className="grid gap-1 text-sm">
                Áp dụng giờ đẩy cho
                <select
                  className={selectStyle}
                  value={groupId}
                  onChange={(e) => setGroup(notificationGroups.find((g) => g.id === e.target.value)?.id ?? "all")}
                >
                  <option value="all">Cả 6 nhóm</option>
                  {notificationGroups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.title}
                    </option>
                  ))}
                </select>
              </label>
              {quiet ? (
                <WindowInputs
                  value={time}
                  onChange={setTime}
                  quiet={quiet}
                  rooms={groupId === "rooms" || groupId === "all"}
                />
              ) : (
                <p className="text-sm">Chưa đọc được khung giờ. Hãy tải lại trang.</p>
              )}
            </div>
          ) : (
            <>
              {method === "role" && (
                <div className="space-y-2">
                  <select
                    aria-label="Mẫu theo chức vụ"
                    className={selectStyle}
                    value={role}
                    onChange={(e) => {
                      setRole(e.target.value);
                      setPattern(rolePatterns.find((r) => r.name === e.target.value)?.modes ?? {});
                    }}
                  >
                    <option value="">Chọn mẫu chức vụ</option>
                    {rolePatterns.map((r) => (
                      <option key={r.name}>{r.name}</option>
                    ))}
                  </select>
                  <p className="text-xs text-muted-foreground">
                    Bạn có thể chỉnh từng nhóm của mẫu trước khi lưu. Mẫu chỉ thay đổi kênh nhận.
                  </p>
                </div>
              )}
              <div className="divide-y">
                {notificationGroups.map((g) => (
                  <label key={g.id} className="grid items-center gap-2 py-2 text-sm sm:grid-cols-[1fr_10rem]">
                    {g.title}
                    <select
                      disabled={method === "role" && !role}
                      className={selectStyle}
                      value={pattern[g.id] ?? ""}
                      onChange={(e) => {
                        const mode = e.target.value as Mode | "";
                        setPattern({ ...pattern, [g.id]: mode || undefined });
                      }}
                    >
                      <option value="">Giữ nguyên</option>
                      {Object.entries(modes).map(([key, name]) => (
                        <option key={key} value={key}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
            </>
          )}
        </Card>
        <Card className="min-w-0 space-y-3 p-4">
          <h3 className="font-semibold">2. Chọn người nhận ({targets.length})</h3>
          <Input
            type="search"
            placeholder="Tìm theo tên"
            aria-label="Tìm người nhận"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className="flex flex-wrap justify-between text-xs">
            <button
              className="min-h-8 font-medium text-primary"
              disabled={!matches.length}
              onClick={() =>
                setIds(
                  allChecked
                    ? ids.filter((id) => !matches.some((m) => m.id === id))
                    : [...new Set([...ids, ...matches.map((m) => m.id)])],
                )
              }
            >
              {allChecked ? "Bỏ chọn" : "Chọn tất cả"} ({matches.length})
            </button>
            {targets.length > 0 && (
              <button className="min-h-8 text-muted-foreground" onClick={() => setIds([])}>
                Xoá lựa chọn
              </button>
            )}
          </div>
          <div className="max-h-72 divide-y overflow-y-auto">
            {!matches.length && <p className="p-2 text-sm text-muted-foreground">Không có người nhận phù hợp.</p>}
            {matches.map((m) => (
              <label key={m.id} className="flex min-h-11 items-center gap-3 break-words py-2 text-sm">
                <input
                  type="checkbox"
                  className="h-4 w-4 shrink-0"
                  checked={ids.includes(m.id)}
                  onChange={(e) => setIds(e.target.checked ? [...ids, m.id] : ids.filter((id) => id !== m.id))}
                />
                {m.name}
              </label>
            ))}
          </div>
          <p className="text-xs leading-5 text-muted-foreground">
            {targets.length > 100
              ? "Chọn tối đa 100 người mỗi lần."
              : targets.length > 0 && !changes.length
                ? "Chưa có thay đổi cho người đã chọn."
                : "Tự bỏ qua những người đã có đúng thiết lập."}
          </p>
          <Button disabled={!ready || save.isPending} onClick={review} className="w-full">
            Xem trước ({changes.length})
          </Button>
        </Card>
      </div>
      <Dialog
        open={!!preview}
        onOpenChange={(open) => {
          if (!open && !save.isPending) setPreview(null);
        }}
      >
        <DialogContent className="max-h-[88dvh] max-w-[calc(100%-2rem)] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Xác nhận cho {preview?.names.length} thành viên</DialogTitle>
            <DialogDescription>{preview?.description}</DialogDescription>
          </DialogHeader>
          <ul className="max-h-52 divide-y overflow-y-auto text-sm">
            {preview?.names.map((name, i) => {
              const change = preview.changes[i];
              if (!change) return null;
              return (
                <li key={change.user_id} className="flex flex-wrap justify-between gap-2 py-2">
                  <span>{name}</span>
                  <span className="text-muted-foreground">
                    {Object.keys(change.prefs).length} loại · {Object.keys(change.windows).length} khung giờ
                  </span>
                </li>
              );
            })}
          </ul>
          <p className="text-xs text-muted-foreground">
            Bỏ qua {preview?.skipped} người không có thay đổi. Chính sách công ty và phạm vi nhận tin vẫn được giữ
            nguyên.
          </p>
          <DialogFooter className="gap-2">
            <Button variant="outline" disabled={save.isPending} onClick={() => setPreview(null)}>
              Quay lại
            </Button>
            <Button onClick={submit} disabled={save.isPending}>
              <Check className="mr-1 h-4 w-4" />
              {save.isPending ? "Đang lưu…" : "Áp dụng"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
