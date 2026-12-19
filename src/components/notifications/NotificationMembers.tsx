import { useState } from "react";
import { Check, Search, UsersRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { LoadingState } from "@/components/loading/LoadingState";
import { useAuth } from "@/hooks/useAuth";
import { useNotificationMembers, useSetMemberNotificationPreference, type NotificationMember } from "@/hooks/useNotificationMembers";
import { matchNotification } from "@/lib/notifications/groups";
import { isMissingRpcError, isPermissionError } from "@/lib/notifications/settingsRpc";
import { PreferenceEditor } from "./NotificationPreferencesCard";

function MemberEditor({ org, actor, member, canEdit, refetch }: {
  org: string; actor: string; member: NotificationMember; canEdit: boolean;
  refetch: ReturnType<typeof useNotificationMembers>["refetch"];
}) {
  const save = useSetMemberNotificationPreference(org, actor, member);
  return <PreferenceEditor name={member.name} data={member} save={save} refetch={refetch} readOnly={!canEdit} />;
}

export default function NotificationMembers({ organizationId: org, canEdit }: { organizationId: string; canEdit: boolean }) {
  const { data: user } = useAuth();
  const actor = user?.id ?? "";
  const { data, error, isError, refetch } = useNotificationMembers(org, actor);
  const [selected, select] = useState("");
  const [search, setSearch] = useState("");
  if (isError) return <Card className="space-y-3 p-4 text-sm">
    <p role="alert">{isPermissionError(error) ? "Bạn không có quyền xem thông báo của thành viên công ty này."
      : isMissingRpcError(error) ? "Máy chủ chưa hỗ trợ cài đặt theo thành viên." : "Không tải được danh sách thành viên."}</p>
    <Button variant="outline" onClick={() => void refetch()}>Tải lại</Button>
  </Card>;
  if (!data || !actor) return <LoadingState label="thành viên" variant="lines" rows={4} onRetry={() => void refetch()} />;
  if (!data.length) return <Card className="p-4 text-sm">Công ty chưa có thành viên nào khác đang hoạt động.</Card>;

  const names = new Map<string, number>();
  for (const row of data) names.set(row.name, (names.get(row.name) ?? 0) + 1);
  const members = data.map(row => names.get(row.name) === 1 ? row : { ...row, name: row.name + " · " + row.id.slice(-6) });
  const matches = members.filter(m => matchNotification(m.name, search));
  const member = members.find(m => m.id === selected);
  return <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[15rem_minmax(0,1fr)]">
    <Card className="min-w-0 space-y-3 p-3 lg:sticky lg:top-4">
      <h2 className="flex items-center gap-2 text-sm font-semibold"><UsersRound className="h-4 w-4" />Thành viên ({data.length})</h2>
      <div className="relative">
        <Search className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
        <Input type="search" aria-label="Tìm thành viên" className="h-10 pl-9" placeholder="Tìm theo tên" value={search}
          onChange={e => setSearch(e.target.value)} />
      </div>
      <div className="max-h-40 space-y-1 overflow-y-auto lg:max-h-[55vh]">
        {matches.map(m => <button key={m.id} type="button" aria-pressed={selected === m.id}
          className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm hover:bg-muted aria-pressed:bg-primary/10 aria-pressed:font-semibold aria-pressed:text-primary"
          onClick={() => { select(m.id); setSearch(""); }}>
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-muted font-medium text-foreground">{m.name.split(/\s+/).at(-1)?.[0]}</span>
          <span className="min-w-0 flex-1 break-words">{m.name}</span>
          {selected === m.id && <Check className="h-4 w-4 shrink-0" />}
        </button>)}
        {!matches.length && <p className="p-2 text-sm text-muted-foreground">Không tìm thấy thành viên.</p>}
      </div>
    </Card>
    {member ? <MemberEditor key={member.id} org={org} actor={actor} member={member} canEdit={canEdit} refetch={refetch} /> :
      <Card className="grid justify-items-center gap-2 p-8 text-center">
        <UsersRound className="mb-2 h-8 w-8 text-primary" />
        <h2 className="font-semibold">Chọn thành viên để {canEdit ? "cài đặt" : "xem"} thông báo</h2>
        <p className="max-w-md text-sm text-muted-foreground">Mỗi người có lựa chọn riêng theo công ty. Thiết bị và giờ yên do từng người tự quản lý.</p>
      </Card>}
  </div>;
}
