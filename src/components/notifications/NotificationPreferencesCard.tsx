import { useState } from "react";
import { Check, ChevronDown, ChevronsDownUp, ChevronsUpDown, Search } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { LoadingState } from "@/components/loading/LoadingState";
import { hasUnconfirmedResponse } from "@/lib/operationOutcome";
import { inAppOnly, matchNotification, notificationGroups } from "@/lib/notifications/groups";
import {
  NotificationSettingsReceiptError, NOTIFICATION_EVENT_KEYS, NOTIFICATION_EVENT_LABELS, MORNING_MERGE_KEYS,
  PUSH_FOLLOWS_IN_APP_KEYS, useMyNotificationPreferences, useSetMyNotificationPreference,
  type NotificationEventKey, type NotificationPreferenceChange,
  type NotificationPreferencePatch, type MyNotificationPreferences,
} from "@/hooks/useNotificationSettings";
import { NotificationWindows } from "./NotificationWindows";
import { MemberChangedError } from "@/hooks/useNotificationMembers";

const isUncertain = (error: unknown) => error instanceof NotificationSettingsReceiptError
  || error instanceof MemberChangedError || hasUnconfirmedResponse(error);

export default function NotificationPreferencesCard({ organizationId }: { organizationId: string | null }) {
  const { data, isLoading, isError, refetch } = useMyNotificationPreferences(organizationId);
  const save = useSetMyNotificationPreference(organizationId);
  if (!organizationId) return <Card className="p-4 text-sm">Bạn chưa thuộc công ty nào nên chưa có tuỳ chọn thông báo để đặt.</Card>;
  if (isError) return <Card className="space-y-3 p-4">
    <p role="alert">Chưa tải được tùy chọn thông báo của bạn. Chưa xác định được trạng thái các công tắc.</p>
    <Button variant="outline" onClick={() => void refetch()}>Tải lại tùy chọn</Button>
  </Card>;
  if (isLoading || !data) return <LoadingState label="tùy chọn thông báo" variant="lines" rows={6} onRetry={() => void refetch()} />;
  return <>
    {data.prefs.E4?.pushWindow && <NotificationWindows org={organizationId} data={data}/>}
    <PreferenceEditor key={organizationId} data={data} save={save} refetch={refetch} />
  </>;
}

type EditorProps = {
  data: MyNotificationPreferences;
  save: ReturnType<typeof useSetMyNotificationPreference>;
  refetch: () => Promise<{ isError: boolean; data?: unknown }>;
  name?: string;
  readOnly?: boolean;
};

export function PreferenceEditor({ data, save, refetch, name, readOnly }: EditorProps) {
  const [pending, setPending] = useState<NotificationPreferencePatch | null>(null);
  const [search, setSearch] = useState("");
  const [closed, setClosed] = useState<string[]>([]);
  const uncertain = isUncertain(save.error);
  const locked = readOnly || uncertain || !data.available || save.isPending || !!pending;
  const readAgain = async () => {
    const result = await refetch();
    if (!result.isError && result.data) { save.reset(); setPending(null); }
  };
  const apply = (change: NotificationPreferenceChange) => {
    if (locked) return;
    setPending("changes" in change ? change.changes : { [change.key]: { [change.field]: change.value } });
    save.mutate(change, {
      onSuccess: () => setPending(null),
      onError: error => { if (!isUncertain(error)) setPending(null); },
    });
  };
  const groups = notificationGroups.map(group => {
    const all = group.keys.filter(k => NOTIFICATION_EVENT_KEYS.includes(k)
      && (data.prefs[k] || ["BILLING", "DEPOSIT", "CONTRACT_EXPIRY"].includes(k)));
    const keys = all.filter(k => matchNotification(
      [group.title, NOTIFICATION_EVENT_LABELS[k].title, NOTIFICATION_EVENT_LABELS[k].desc,
        MORNING_MERGE_KEYS.has(k) ? "tin sáng" : ""].join(" "), search));
    return { ...group, keys, partial: keys.length !== all.length };
  }).filter(group => group.keys.length > 0);

  const value = (k: NotificationEventKey, field: "in_app" | "push") =>
    pending?.[k]?.[field] ?? data.prefs[k]?.[field] ?? false;
  const allowed = (k: NotificationEventKey) => {
    const row = data.prefs[k];
    return !!row && row.companyEnabled !== false && row.cadence !== "OFF";
  };
  const pushOn = (k: NotificationEventKey) => allowed(k) && !inAppOnly.has(k)
    && data.prefs[k]?.cadence !== "DIGEST" && (!PUSH_FOLLOWS_IN_APP_KEYS.has(k) || value(k, "in_app")) && value(k, "push");
  const groupPatch = (keys: NotificationEventKey[], app: boolean, push: boolean) => {
    const changes: NotificationPreferencePatch = {};
    for (const k of keys) {
      if (!allowed(k)) continue;
      if (value(k, "in_app") !== app) changes[k] = { in_app: app };
      if (!inAppOnly.has(k) && data.prefs[k]?.cadence !== "DIGEST" && value(k, "push") !== push)
        changes[k] = { ...changes[k], push };
    }
    return changes;
  };

  return <Card className="min-w-0 overflow-hidden">
    <CardHeader className="space-y-3 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle className="break-words text-lg">{name ? "Thông báo của " + name : "Loại thông báo"}</CardTitle>
        <span role="status" className="flex items-center gap-1 text-xs text-muted-foreground">
          {readOnly ? "Chỉ xem" : save.isPending ? "Đang lưu…" : save.isSuccess ? <><Check className="h-4 w-4" />Đã lưu</> : "Tự động lưu"}
        </span>
      </div>
      <p className="text-sm leading-relaxed text-muted-foreground">
        “Trong app” hiện ở chuông và Bản tin. “Đẩy về máy” cần thiết bị đã đăng ký.
        Chỉ nhận thông báo thuộc công việc và phạm vi được phân quyền.
      </p>
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
        <Search className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
        <Input type="search" className="h-10 pl-9" aria-label="Tìm loại thông báo" placeholder="Tìm loại thông báo" value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        {!search.trim() && <Button variant="outline" size="sm" className="h-10 gap-1 px-2 text-xs"
          onClick={() => setClosed(closed.length ? [] : groups.map(g => g.title))}>
          {closed.length ? <><ChevronsUpDown className="h-4 w-4" />Mở hết</> : <><ChevronsDownUp className="h-4 w-4" />Thu gọn</>}
        </Button>}
      </div>
      {uncertain && <div role="alert" className="space-y-2 rounded-md border border-amber-400 p-3 text-sm">
        <p>{save.error instanceof MemberChangedError ? save.error.message : "Chưa xác nhận được cấu hình thông báo đã lưu. Đọc lại trạng thái trước khi thay đổi tiếp."}</p>
        <Button type="button" variant="outline" size="sm" onClick={() => void readAgain()}>Đọc lại trạng thái</Button>
      </div>}
    </CardHeader>
    <CardContent className="p-0">
      {!groups.length && <p className="p-5 text-sm text-muted-foreground">Không tìm thấy loại thông báo phù hợp.</p>}
      {groups.map(({ title, icon: Icon, keys, partial }) => {
        const open = !!search.trim() || !closed.includes(title);
        const appCount = keys.filter(k => allowed(k) && value(k, "in_app")).length;
        const modes = [["Bật tất cả", true, true], ["Chỉ trong app", true, false], ["Tắt tất cả", false, false]] as const;
        return <section key={title} aria-label={title} className="border-t">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 bg-muted/50 px-3 py-3 sm:px-5">
            <button type="button" className="flex min-h-9 items-center gap-2 text-left" aria-expanded={open} disabled={!!search.trim()}
              onClick={() => setClosed(open ? [...closed, title] : closed.filter(v => v !== title))}>
              <Icon className="h-5 w-5 shrink-0 text-primary" />
              <span className="grid gap-0.5"><span className="text-sm font-semibold">{title}</span>
                <span className="text-xs text-muted-foreground">{appCount} trong app · {keys.filter(pushOn).length} đẩy về máy</span>
              </span>
              {!search.trim() && <ChevronDown className={open ? "h-4 w-4" : "h-4 w-4 -rotate-90"} />}
            </button>
            {!partial && !readOnly && <div className="flex rounded-md border bg-background">
              {modes.map(([label, app, push]) => {
                const changes = groupPatch(keys, app, push);
                return <Button key={label} type="button" variant="ghost" size="sm" className="h-9 px-2 text-xs"
                  aria-label={label + " · " + title} disabled={locked || !Object.keys(changes).length}
                  onClick={() => apply({ changes })}>{label}</Button>;
              })}
            </div>}
          </div>
          {open && <div className="divide-y px-3 sm:px-5">
            <div className="flex justify-end gap-2 py-2 text-center text-[11px] text-muted-foreground">
              <span className="w-14">Trong app</span><span className="w-14">Đẩy về máy</span>
            </div>
            {keys.map(k => {
              const row = data.prefs[k];
              const label = NOTIFICATION_EVENT_LABELS[k];
              const inApp = allowed(k) && value(k, "in_app");
              const needsApp = PUSH_FOLLOWS_IN_APP_KEYS.has(k) && !inApp;
              const hint = !row ? "Máy chủ chưa hỗ trợ loại này." : row.companyEnabled === false ? "Công ty đã tắt loại này."
                : row.cadence === "OFF" ? "Đã tắt theo lịch gửi." : inAppOnly.has(k) ? "Chỉ hỗ trợ trong app."
                  : row.cadence === "DIGEST" ? "Đang gộp bản tin, tạm dừng đẩy về máy."
                    : needsApp ? 'Để đẩy về máy, bật "Trong app" trước.' : null;
              return <div key={k} className="grid grid-cols-[minmax(0,1fr)_3.5rem_3.5rem] items-center gap-x-2 gap-y-1 py-3">
                <p className="text-sm font-medium">{label.title}</p>
                {row && <>
                  <Switch className="justify-self-center" checked={inApp} disabled={locked || !allowed(k)}
                    onCheckedChange={v => apply({ key: k, field: "in_app", value: v })} aria-label={"Trong app · " + label.title} />
                  {inAppOnly.has(k) ? <span className="text-center text-muted-foreground" aria-hidden>—</span> :
                    <Switch className="justify-self-center" checked={pushOn(k)} disabled={locked || !!hint}
                      onCheckedChange={v => apply({ key: k, field: "push", value: v })} aria-label={"Đẩy về máy · " + label.title}
                      aria-describedby={hint ? "push-locked-" + k : undefined} />}
                </>}
                <p className="col-span-3 text-xs leading-relaxed text-muted-foreground sm:pr-36">{label.desc}</p>
                {row && MORNING_MERGE_KEYS.has(k) && <p className="col-span-3 text-xs leading-relaxed text-muted-foreground sm:pr-36">
                  Khi công ty bật gộp, chọn “Trong app” để đưa phần này vào tin sáng.
                </p>}
                {hint && <p id={"push-locked-" + k} className="col-span-3 text-xs font-medium text-muted-foreground">{hint}</p>}
              </div>;
            })}
          </div>}
        </section>;
      })}
    </CardContent>
  </Card>;
}
