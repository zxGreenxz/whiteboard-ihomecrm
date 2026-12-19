import { useState } from "react";
import { toast } from "sonner";
import { Clock3, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/hooks/useAuth";
import { useBatch } from "@/hooks/useNotificationBatch";
import { type MyNotificationPreferences, type PushWindow } from "@/hooks/useNotificationSettings";
import { notificationGroups, type GroupId } from "@/lib/notifications/groups";
import {
  formatMinute,
  groupWindow,
  parseTime,
  windowLabel,
  windowWarning,
  type BatchRow,
  type Range,
} from "@/lib/notifications/batch";

export const selectStyle = "h-10 w-full min-w-0 rounded-md border bg-background px-2 text-sm text-foreground";

export function WindowInputs({
  value,
  onChange,
  quiet,
  rooms,
}: {
  value: Range;
  onChange: (r: Range) => void;
  quiet: PushWindow;
  rooms: boolean;
}) {
  const custom = value.start_min != null || value.end_min != null;
  const warning = windowWarning(value, quiet, rooms);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant={custom ? "outline" : "secondary"}
          aria-pressed={!custom}
          onClick={() => onChange({ start_min: null, end_min: null })}
        >
          Cả ngày
        </Button>
        <Button
          size="sm"
          variant={custom ? "secondary" : "outline"}
          aria-pressed={custom}
          onClick={() => {
            if (!custom) onChange({ start_min: 480, end_min: 1080 });
          }}
        >
          Theo khung giờ
        </Button>
      </div>
      {custom && (
        <div className="grid max-w-sm grid-cols-2 gap-3">
          {(["start_min", "end_min"] as const).map((key, i) => (
            <label key={key} className="min-w-0 space-y-1 text-sm">
              <span>{i ? "Đến" : "Từ"}</span>
              <Input
                className="block min-w-0"
                type="time"
                step={60}
                value={value[key] == null ? "" : formatMinute(value[key])}
                onChange={(e) => onChange({ ...value, [key]: parseTime(e.target.value) })}
              />
            </label>
          ))}
        </div>
      )}
      {custom && !validRange(value) && (
        <p role="alert" className="text-sm text-destructive">
          Chọn đủ hai mốc cách nhau ít nhất 15 phút.
        </p>
      )}
      {value.start_min != null && value.end_min != null && value.end_min < value.start_min && (
        <p className="text-xs font-medium">Kết thúc vào ngày hôm sau.</p>
      )}
      <p className="text-xs leading-relaxed text-muted-foreground">
        Theo giờ công ty.{" "}
        {quiet.quiet_start !== quiet.quiet_end && (
          <>
            Giờ yên công ty từ {formatMinute(quiet.quiet_start * 60)} đến {formatMinute(quiet.quiet_end * 60)}.{" "}
          </>
        )}
        Giờ yên cá nhân vẫn có hiệu lực. Chuông trong app vẫn nhận ngay. Máy chủ kiểm tra hàng chờ mỗi 15 phút và bỏ qua
        tin đã đọc trước lượt gửi.
      </p>
      {warning && (
        <p role="alert" className="text-sm font-medium text-amber-700 dark:text-amber-300">
          {warning}
        </p>
      )}
    </div>
  );
}

export const validRange = (value: Range) =>
  (value.start_min == null && value.end_min == null) ||
  (value.start_min != null && value.end_min != null && (value.end_min - value.start_min + 1440) % 1440 >= 15);

function WindowRow({
  org,
  actor,
  user,
  id,
  initial,
}: {
  org: string;
  actor: string;
  user: string;
  id: GroupId;
  initial: PushWindow;
}) {
  const [range, setRange] = useState<Range>(initial);
  const save = useBatch(org, actor);
  const changed = range.start_min !== initial.start_min || range.end_min !== initial.end_min;
  const submit = () => {
    const row: BatchRow = {
      user_id: user,
      prefs: {},
      expected: {},
      windows: {
        [id]: { start_min: range.start_min, end_min: range.end_min, expected: initial.updated_at },
      },
    };
    save.mutate([row], { onSuccess: () => toast.success("Đã lưu khung giờ đẩy") });
  };
  return (
    <fieldset disabled={save.isPending} className="space-y-3 pb-3">
      <WindowInputs value={range} onChange={setRange} quiet={initial} rooms={id === "rooms"} />
      <Button size="sm" onClick={submit} disabled={!validRange(range) || !changed || save.isPending}>
        {save.isPending ? "Đang lưu…" : "Lưu khung giờ"}
      </Button>
      {save.isError && (
        <p role="alert" className="text-sm text-destructive">
          Chưa xác nhận thay đổi. Đọc lại giờ đã lưu trước khi thử lại.
        </p>
      )}
    </fieldset>
  );
}

export function NotificationWindows({
  org,
  data,
  userId,
  readOnly = false,
}: {
  org: string;
  data: MyNotificationPreferences;
  userId?: string;
  readOnly?: boolean;
}) {
  const { data: actor } = useAuth();
  const [active, setActive] = useState<GroupId | null>(null);
  const configured = notificationGroups.filter((group) => groupWindow(data, group)?.start_min != null).length;
  if (!actor || !notificationGroups.every((group) => groupWindow(data, group))) return null;
  return (
    <Card className="min-w-0 px-4">
      <details>
        <summary className="flex min-h-14 cursor-pointer items-center gap-2 text-sm font-semibold [&::-webkit-details-marker]:hidden">
          <Clock3 className="h-4 w-4 shrink-0 text-primary" />
          Giờ đẩy theo nhóm
          <span className="ml-auto text-xs font-normal text-muted-foreground">
            {configured ? configured + "/6 đã đặt" : "Cả ngày"}
          </span>
          <ChevronDown className="h-4 w-4 shrink-0" />
        </summary>
        <p className="pb-3 text-xs text-muted-foreground">
          Khung giờ giới hạn lúc đẩy về máy. Các kênh đã tắt và giờ yên vẫn được giữ nguyên.
        </p>
        {notificationGroups.map((group) => {
          const current = groupWindow(data, group);
          if (!current) return null;
          const open = active === group.id;
          return (
            <div key={group.id} className="border-t">
              <button
                className="flex min-h-12 w-full flex-wrap items-center justify-between gap-1 py-2 text-left text-sm"
                disabled={readOnly}
                aria-expanded={open}
                onClick={() => setActive(open ? null : group.id)}
              >
                <span>{group.title}</span>
                <span className="font-medium text-primary">{windowLabel(current)}</span>
              </button>
              {open && !readOnly && (
                <WindowRow
                  key={current.updated_at ?? "initial"}
                  org={org}
                  actor={actor.id}
                  user={userId ?? actor.id}
                  id={group.id}
                  initial={current}
                />
              )}
            </div>
          );
        })}
      </details>
    </Card>
  );
}
