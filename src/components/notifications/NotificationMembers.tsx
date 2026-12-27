import { useState } from "react";
import { Check, Copy, History, LayoutGrid, Search, SlidersHorizontal, UserRound, UsersRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { LoadingState } from "@/components/loading/LoadingState";
import { useAuth } from "@/hooks/useAuth";
import {
  useNotificationMembers,
  useSetMemberNotificationPreference,
  type NotificationMember,
} from "@/hooks/useNotificationMembers";
import { matchNotification } from "@/lib/notifications/groups";
import { isMissingRpcError, isPermissionError } from "@/lib/notifications/settingsRpc";
import { PreferenceEditor } from "./NotificationPreferencesCard";

import { DeviceCount, DeviceGuide } from "./PushSetupNotice";
import NotificationMatrix from "./NotificationMatrix";
import NotificationBatch from "./NotificationBatch";
import NotificationHistory, { SendMemberTest } from "./NotificationHistory";
import { NotificationWindows } from "./NotificationWindows";

const views = [
  { id: "people", label: "Từng người", icon: UserRound },
  { id: "matrix", label: "Tổng quan", icon: LayoutGrid },
  { id: "batch", label: "Hàng loạt", icon: SlidersHorizontal },
  { id: "history", label: "Lịch sử", icon: History },
] as const;
type View = (typeof views)[number]["id"];

function MemberEditor({
  org,
  actor,
  member,
  canEdit,
  refetch,
}: {
  org: string;
  actor: string;
  member: NotificationMember;
  canEdit: boolean;
  refetch: ReturnType<typeof useNotificationMembers>["refetch"];
}) {
  const save = useSetMemberNotificationPreference(org, actor, member);
  return <PreferenceEditor name={member.name} data={member} save={save} refetch={refetch} readOnly={!canEdit} />;
}

export default function NotificationMembers({
  organizationId: org,
  canEdit,
}: {
  organizationId: string;
  canEdit: boolean;
}) {
  const { data: user } = useAuth();
  const actor = user?.id ?? "";
  const { data, error, isError, refetch } = useNotificationMembers(org, actor);
  const [selected, select] = useState("");
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [search, setSearch] = useState("");
  const [view, setView] = useState<View>("people");
  const [from, setFrom] = useState("");
  const [historyUser, setHistoryUser] = useState("");
  if (isError)
    return (
      <Card className="space-y-3 p-4 text-sm">
        <p role="alert">
          {isPermissionError(error)
            ? "Bạn không có quyền xem thông báo của thành viên công ty này."
            : isMissingRpcError(error)
              ? "Máy chủ chưa hỗ trợ cài đặt theo thành viên."
              : "Không tải được danh sách thành viên."}
        </p>
        <Button variant="outline" onClick={() => void refetch()}>
          Tải lại
        </Button>
      </Card>
    );
  if (!data || !actor)
    return <LoadingState label="thành viên" variant="lines" rows={4} onRetry={() => void refetch()} />;
  if (!data.length) return <Card className="p-4 text-sm">Công ty chưa có thành viên nào khác đang hoạt động.</Card>;

  const names = new Map<string, number>();
  for (const row of data) names.set(row.name, (names.get(row.name) ?? 0) + 1);
  const members = data.map((row) =>
    names.get(row.name) === 1 ? row : { ...row, name: row.name + " · " + row.id.slice(-6) },
  );
  const missing = members.filter((m) => m.activeDevices === 0);
  const matches = (onlyMissing && missing.length ? missing : members).filter((m) => matchNotification(m.name, search));
  const member = members.find((m) => m.id === selected);
  const page = view === "batch" && !canEdit ? "people" : view;
  const history = () => {
    setHistoryUser(selected);
    setView("history");
  };
  return (
    <div className="min-w-0 space-y-4">
      <div
        role="group"
        aria-label="Quản lý thông báo thành viên"
        className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap"
      >
        {views
          .filter((v) => v.id !== "batch" || canEdit)
          .map(({ id, label, icon: Icon }) => (
            <Button
              key={id}
              variant={page === id ? "default" : "outline"}
              className="min-h-10 gap-2 px-3"
              aria-pressed={page === id}
              onClick={() => {
                if (page !== id) {
                  setView(id);
                  setFrom("");
                  setHistoryUser("");
                }
              }}
            >
              <Icon className="h-4 w-4" />
              {label}
            </Button>
          ))}
      </div>
      {page === "matrix" ? (
        <NotificationMatrix
          org={org}
          actor={actor}
          members={members}
          canEdit={canEdit}
          select={(id) => {
            select(id);
            setOnlyMissing(false);
            setSearch("");
            setView("people");
          }}
        />
      ) : page === "batch" && canEdit ? (
        <NotificationBatch key={actor} org={org} actor={actor} members={members} from={from} />
      ) : page === "history" ? (
        <NotificationHistory org={org} actor={actor} members={members} initialUser={historyUser} />
      ) : (
        <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[15rem_minmax(0,1fr)]">
          <Card className="min-w-0 space-y-3 p-3 lg:sticky lg:top-4">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <UsersRound className="h-4 w-4" />
              Thành viên ({data.length})
            </h2>
            {missing.length > 0 && (
              <Button variant={onlyMissing ? "secondary" : "outline"} size="sm" className="w-full"
                aria-pressed={onlyMissing} onClick={() => {
                  if (!onlyMissing && member?.activeDevices !== 0) select("");
                  setOnlyMissing(!onlyMissing);
                }}>
                Chưa có thiết bị ({missing.length})
              </Button>
            )}
            <div className="relative">
              <Search className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
              <Input
                type="search"
                aria-label="Tìm thành viên"
                className="h-10 pl-9"
                placeholder="Tìm theo tên"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <div className="max-h-40 space-y-1 overflow-y-auto lg:max-h-[55vh]">
              {matches.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={selected === m.id}
                  className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm hover:bg-muted aria-pressed:bg-primary/10 aria-pressed:font-semibold aria-pressed:text-primary"
                  onClick={() => {
                    select(m.id);
                    setSearch("");
                  }}
                >
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-muted font-medium text-foreground">
                    {m.name.split(/\s+/).at(-1)?.[0]}
                  </span>
                  <span className="min-w-0 flex-1 break-words">
                    <span>{m.name}</span>
                    <DeviceCount count={m.activeDevices} />
                  </span>
                  {selected === m.id && <Check className="h-4 w-4 shrink-0" />}
                </button>
              ))}
              {!matches.length && <p className="p-2 text-sm text-muted-foreground">Không tìm thấy thành viên.</p>}
            </div>
          </Card>
          {member ? (
            <div key={member.id} className="min-w-0 space-y-3">
              <div className="flex flex-wrap gap-2">
                {canEdit && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="gap-2"
                    onClick={() => {
                      setFrom(member.id);
                      setView("batch");
                    }}
                  >
                    <Copy className="h-4 w-4" />
                    Sao chép cho…
                  </Button>
                )}
                <Button variant="outline" size="sm" className="gap-2" onClick={history}>
                  <History className="h-4 w-4" />
                  Xem lịch sử
                </Button>
                {canEdit && <SendMemberTest org={org} actor={actor} member={member} history={history} />}
              </div>
              {member.activeDevices === 0 && <DeviceGuide refresh={() => { setOnlyMissing(false); void refetch(); }} />}
              <NotificationWindows org={org} userId={member.id} data={member} readOnly={!canEdit} />
              <MemberEditor org={org} actor={actor} member={member} canEdit={canEdit} refetch={refetch} />
            </div>
          ) : (
            <Card className="grid justify-items-center gap-2 p-8 text-center">
              <UsersRound className="mb-2 h-8 w-8 text-primary" />
              <h2 className="font-semibold">Chọn thành viên để {canEdit ? "cài đặt" : "xem"} thông báo</h2>
              <p className="max-w-md text-sm text-muted-foreground">
                Mỗi người có lựa chọn riêng theo công ty. Bạn có thể đặt khung giờ đẩy theo nhóm. Mỗi người vẫn tự quản
                lý thiết bị và giờ yên.
              </p>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
