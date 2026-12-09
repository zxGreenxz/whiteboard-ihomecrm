// Nhật ký cuộc gọi từ máy nhân viên: công tắc của chủ, tình trạng từng máy, danh sách cuộc gọi.
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Copy, PhoneCall, ShieldCheck, Smartphone } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { QueryRegion } from "@/components/errors/QueryRegion";
import { Card, CardTitle, PersonAvatar, StaffHeader, StaffShell, StatusPill } from "@/components/staff-day/StaffShell";
import { useCallLogSettings, useSetCallLogEnabled, useStaffCallLogs } from "@/hooks/staff-call-log/useStaffCallLog";
import { actionErrorMessage } from "@/lib/actionFeedback";
import { relativeMinutes } from "@/lib/gpsCheckin";
import {
  CALL_LOG_APK, CALL_RANGES, CALL_TYPES, callRange, callTypeLabel, callTypeTone, filterCalls, formatDuration, formatTalkTime,
  phoneStateLabel, telHref, type CallLogEntry, type CallLogMember, type CallRangeKey, type CallTypeFilter,
} from "@/lib/staffCallLog";
import { shortDate, vnDateOf, vnTime } from "@/lib/staffDay";
import { cn } from "@/lib/utils";

const ALL = "all";

function SwitchCard() {
  const settings = useCallLogSettings(true);
  const save = useSetCallLogEnabled();
  const enabled = settings.data?.enabled ?? false;
  const toggle = async (value: boolean) => {
    try {
      await save.mutateAsync(value);
      toast.success(value ? "Đã bật thu nhật ký cuộc gọi cho cả công ty" : "Đã tắt thu nhật ký cuộc gọi");
    } catch (error) {
      toast.error(actionErrorMessage(error, "Chưa đổi được công tắc nhật ký cuộc gọi"));
    }
  };
  return (
    <Card label="Công tắc nhật ký cuộc gọi">
      <div className="flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-emerald-800">
          <PhoneCall className="h-5 w-5" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-bold">Thu nhật ký cuộc gọi từ máy nhân viên</h2>
          <p className="text-xs text-muted-foreground">
            {settings.data ? (enabled ? "Đang bật cho cả công ty" : "Đang tắt — máy nhân viên không gửi gì") : "Đang đọc trạng thái…"}
          </p>
        </div>
        <Switch
          checked={enabled}
          disabled={!settings.data || save.isPending}
          onCheckedChange={(value) => { void toggle(value); }}
          aria-label="Thu nhật ký cuộc gọi từ máy nhân viên"
        />
      </div>
      <ul className="ml-4 list-disc space-y-1 text-[13px] text-slate-700">
        <li>App chỉ gửi khi công ty bật <b>và</b> nhân viên tự bật trên điện thoại của mình.</li>
        <li>App gửi số điện thoại, giờ gọi, loại cuộc gọi và thời lượng. Không ghi âm, không lấy tên trong danh bạ.</li>
        <li>Cuộc gọi trước lúc nhân viên bật không được gửi.</li>
        <li>Cuộc gọi qua Zalo, Messenger không nằm trong nhật ký điện thoại nên không có ở đây.</li>
        <li>Máy nhân viên phải cài app <a className="font-semibold text-primary underline" href={CALL_LOG_APK.url}>iHome Gateway {CALL_LOG_APK.version}</a> trở lên. App «iHome Điểm danh» cũ chưa có phần này; đổi sang iHome Gateway thì phải ghép máy lại.</li>
      </ul>
      {settings.data?.updated_at ? (
        <p className="text-xs text-muted-foreground">
          Đổi lần cuối {relativeMinutes(settings.data.updated_at)}{settings.data.updated_by ? ` bởi ${settings.data.updated_by.name}` : ""}.
        </p>
      ) : null}
      {settings.isError ? (
        <p role="alert" className="text-xs text-destructive">Chưa đọc được trạng thái công tắc. Tải lại trang để thử lại.</p>
      ) : null}
    </Card>
  );
}

function StaffHelpCard({ enabled, me }: { enabled: boolean; me: CallLogMember | undefined }) {
  const state = me ? phoneStateLabel(me) : null;
  return (
    <Card label="Bật trên điện thoại của bạn">
      <CardTitle icon={<Smartphone className="h-[18px] w-[18px] text-primary" aria-hidden="true" />}>Bật trên điện thoại của bạn</CardTitle>
      {!enabled ? (
        <p className="rounded-[10px] bg-amber-50 px-2.5 py-2 text-[13px] text-amber-900">
          Công ty chưa bật thu nhật ký cuộc gọi. Khi chủ công ty bật, bạn mới bật được trên máy.
        </p>
      ) : null}
      <ol className="ml-4 list-decimal space-y-1 text-[13px] text-slate-700">
        <li>Tải app <a className="font-semibold text-primary underline" href={CALL_LOG_APK.url}>iHome Gateway {CALL_LOG_APK.version}</a> về máy Android rồi cài. Máy chặn không cho cài thì báo chủ công ty.</li>
        <li>Mở app. Thẻ «Điểm danh» còn ghi «Chưa ghép máy» thì vào trang <Link to="/my-day/diem-danh" className="font-semibold text-primary underline">Điểm danh tự động</Link>, bỏ qua dòng tải app ở đó, bấm «Tạo mã ghép máy» rồi «Mở app để ghép». Máy hỏi mở bằng app nào thì chọn iHome Gateway.</li>
        <li>Khi thẻ «Điểm danh» đã ghi «Đã ghép máy», gỡ app «iHome Điểm danh» cũ nếu máy còn app đó.</li>
        <li>Vào thẻ «Cuộc gọi», bấm «Bật gửi nhật ký cuộc gọi» rồi chọn Cho phép khi máy hỏi quyền đọc nhật ký cuộc gọi.</li>
        <li>Từ lúc bật, app gửi số, giờ, loại và thời lượng từng cuộc gọi. Không ghi âm, không lấy tên danh bạ.</li>
      </ol>
      {state ? (
        <div className="flex items-center gap-2 text-[13px]">
          <span className="text-muted-foreground">Máy của bạn:</span>
          <StatusPill tone={state.tone}>{state.text}</StatusPill>
        </div>
      ) : null}
    </Card>
  );
}

/** Điện thoại: ô số có nhãn (`wide` thì nhãn và số cùng một dòng); máy tính: chỉ số, nhãn nằm ở đầu cột. */
function Stat({ label, value, alert, wide }: { label: string; value: number | string; alert?: boolean; wide?: boolean }) {
  return (
    <div className={cn("h-full rounded-[10px] bg-slate-100 px-2 py-1.5 md:bg-transparent md:p-0 md:text-right", wide &&"flex items-baseline justify-between gap-2 md:block")}>
      <div className="text-[11px] text-muted-foreground md:sr-only">{label}</div>
      <div className={cn("whitespace-nowrap font-mono text-sm font-semibold", alert && "text-orange-700")}>{value}</div>
    </div>
  );
}

const MEMBER_GRID = "md:grid md:grid-cols-[minmax(0,1fr)_150px_80px_60px_70px_60px_120px] md:items-center md:gap-3";

function MemberStatus({ members }: { members: readonly CallLogMember[] }) {
  return (
    <Card label="Tình trạng máy từng người" className="gap-1">
      <CardTitle icon={<ShieldCheck className="h-[18px] w-[18px] text-primary" aria-hidden="true" />} right={`${members.length} người`}>
        Tình trạng từng máy
      </CardTitle>
      {members.length === 0 ? <p className="py-2 text-sm text-muted-foreground">Chưa có ai ghép máy điểm danh.</p> : (
        <div role="table" aria-label="Tình trạng máy từng người">
          <div role="row" className={cn("hidden border-b pb-1.5 text-[11px] font-semibold text-muted-foreground", MEMBER_GRID)}>
            <span role="columnheader">Nhân viên</span>
            <span role="columnheader">Trên máy</span>
            <span role="columnheader" className="text-right">Đến đã nghe</span>
            <span role="columnheader" className="text-right">Nhỡ</span>
            <span role="columnheader" className="text-right">Từ chối</span>
            <span role="columnheader" className="text-right">Gọi đi</span>
            <span role="columnheader" className="text-right">Thời gian nói</span>
          </div>
          {members.map((member) => {
            const state = phoneStateLabel(member);
            return (
              <div key={member.id} role="row" className={cn("grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-t py-2.5 first:border-t-0", MEMBER_GRID)}>
                <div role="cell" className="flex min-w-0 items-center gap-2">
                  <PersonAvatar name={member.name} size="sm" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-semibold">{member.name}</div>
                    <div className="truncate text-[11px] text-muted-foreground">
                      {member.paired ? (member.last_seen_at ? `máy báo ${relativeMinutes(member.last_seen_at)}` : "đã ghép máy") : "chưa ghép máy"}
                    </div>
                  </div>
                </div>
                <div role="cell"><StatusPill tone={state.tone}>{state.text}</StatusPill></div>
                <div className="col-span-2 grid grid-cols-4 gap-1.5 md:contents">
                  <div role="cell"><Stat label="Đến đã nghe" value={member.counts.incoming} /></div>
                  <div role="cell"><Stat label="Nhỡ" value={member.counts.missed} alert={member.counts.missed > 0} /></div>
                  <div role="cell"><Stat label="Từ chối" value={member.counts.rejected} /></div>
                  <div role="cell"><Stat label="Gọi đi" value={member.counts.outgoing} /></div>
                  <div role="cell" className="col-span-4 md:col-span-1"><Stat wide label="Thời gian nói" value={formatTalkTime(member.talk_seconds)} /></div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

async function copyNumber(number: string) {
  try {
    await navigator.clipboard.writeText(number);
    toast.success(`Đã chép số ${number}`);
  } catch {
    toast.error("Máy không cho chép tự động. Bấm giữ vào số để chép tay.");
  }
}

// Máy tính: một hàng năm cột như bảng. Điện thoại: hai dòng — số và loại ở trên, giờ · người và
// thời lượng ở dưới — đặt bằng `order` trên cùng một DOM để không phải vẽ hai lần.
const CALL_GRID = "md:grid-cols-[96px_minmax(0,1fr)_minmax(0,1.3fr)_150px_70px] md:items-center md:gap-3";

function CallList({ calls, names, multiDay, showName }: {
  calls: readonly CallLogEntry[];
  names: ReadonlyMap<string, string>;
  multiDay: boolean;
  showName: boolean;
}) {
  return (
    <div role="table" aria-label="Danh sách cuộc gọi">
      <div role="row" className={cn("hidden border-b pb-1.5 text-[11px] font-semibold text-muted-foreground md:grid", CALL_GRID)}>
        <span role="columnheader">Giờ</span>
        <span role="columnheader">{showName ? "Nhân viên" : ""}</span>
        <span role="columnheader">Số điện thoại</span>
        <span role="columnheader">Loại</span>
        <span role="columnheader" className="text-right">Thời lượng</span>
      </div>
      {calls.map((call) => {
        const tel = telHref(call.number);
        const when = multiDay ? `${shortDate(vnDateOf(call.started_at))} ${vnTime(call.started_at)}` : vnTime(call.started_at);
        return (
          <div key={call.id} role="row" className={cn("grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5 border-t py-2 first:border-t-0", CALL_GRID)}>
            <div role="cell" className="hidden font-mono text-[13px] md:block">{when}</div>
            <div role="cell" className="order-3 min-w-0 truncate text-xs text-muted-foreground md:order-none md:text-[13px] md:text-foreground">
              <span className="font-mono md:hidden">{when}</span>
              {showName ? <span className="md:hidden"> · </span> : null}
              {showName ? <span>{names.get(call.user_id) ?? "Nhân viên"}</span> : null}
            </div>
            <div role="cell" className="order-1 flex min-w-0 items-center gap-1 md:order-none">
              {tel && call.number ? (
                <a href={tel} className="truncate font-mono text-[15px] font-semibold text-primary underline-offset-2 hover:underline">{call.number}</a>
              ) : (
                <span className="truncate font-mono text-[15px] font-semibold text-muted-foreground">{call.number ?? "Số ẩn"}</span>
              )}
              {call.number ? (
                <Button type="button" variant="ghost" size="icon" className="h-10 w-10 shrink-0 md:h-8 md:w-8" aria-label={`Chép số ${call.number}`}
                  onClick={() => { void copyNumber(call.number ?? ""); }}>
                  <Copy className="h-4 w-4" aria-hidden="true" />
                </Button>
              ) : null}
            </div>
            <div role="cell" className="order-2 justify-self-end md:order-none md:justify-self-start">
              <StatusPill tone={callTypeTone(call.type)}>{callTypeLabel(call.type)}</StatusPill>
            </div>
            <div role="cell" className="order-4 justify-self-end font-mono text-[13px] md:order-none md:text-right">
              {formatDuration(call.duration_sec)}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export default function CallLogPage() {
  const [rangeKey, setRangeKey] = useState<CallRangeKey>("today");
  const [person, setPerson] = useState<string>(ALL);
  const [type, setType] = useState<CallTypeFilter>(ALL);
  const range = useMemo(() => callRange(rangeKey), [rangeKey]);
  const team = useStaffCallLogs(range, null);
  const doc = team.data;
  const teamScope = doc?.scope === "team";
  const selected = teamScope && person !== ALL ? person : null;
  // Chọn một người thì hỏi riêng người đó: danh sách cả công ty có trần số dòng.
  const single = useStaffCallLogs(range, selected, selected !== null);
  const listDoc = selected ? single.data : doc;
  const names = useMemo(() => new Map((doc?.members ?? []).map((member) => [member.id, member.name])), [doc]);
  const calls = useMemo(() => filterCalls(listDoc?.calls ?? [], type), [listDoc, type]);
  const members = useMemo(
    () => (doc?.members ?? []).filter((member) => selected === null || member.id === selected),
    [doc, selected],
  );
  const rangeLabel = CALL_RANGES.find((item) => item.key === rangeKey)?.label ?? "";
  const multiDay = range.from !== range.to;

  return (
    <StaffShell wide>
      <StaffHeader
        backTo={doc?.can_manage ? "/my-day/team" : "/my-day/diem-danh"}
        backLabel="Quay lại"
        title="Nhật ký cuộc gọi"
        sub={doc ? `${rangeLabel} · ${teamScope ? `cả công ty, ${doc.members.length} người` : "máy của bạn"}` : "từ máy điện thoại nhân viên"}
      />

      <QueryRegion label="nhật ký cuộc gọi" skeleton="list" rows={4} queries={[team]}>
        {doc ? (
          <div className="space-y-3">
            {doc.can_manage ? <SwitchCard /> : <StaffHelpCard enabled={doc.enabled} me={doc.members[0]} />}

            <section aria-label="Bộ lọc" className="flex flex-col gap-2 md:flex-row md:items-center">
              <div className="flex gap-1.5" role="group" aria-label="Khoảng ngày">
                {CALL_RANGES.map((item) => (
                  <Button
                    key={item.key}
                    type="button"
                    size="sm"
                    variant={rangeKey === item.key ? "default" : "outline"}
                    aria-pressed={rangeKey === item.key}
                    className="h-9 flex-1 md:flex-none"
                    onClick={() => setRangeKey(item.key)}
                  >
                    {item.label}
                  </Button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-1.5 md:ml-auto md:flex">
                {teamScope ? (
                  <Select value={person} onValueChange={setPerson}>
                    <SelectTrigger className="h-9 md:w-[200px]" aria-label="Chọn nhân viên"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={ALL}>Cả công ty</SelectItem>
                      {doc.members.map((member) => <SelectItem key={member.id} value={member.id}>{member.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                ) : null}
                <Select value={type} onValueChange={(value) => setType(value as CallTypeFilter)}>
                  <SelectTrigger className={cn("h-9 md:w-[180px]", !teamScope && "col-span-2")} aria-label="Chọn loại cuộc gọi"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL}>Mọi loại cuộc gọi</SelectItem>
                    {CALL_TYPES.map((item) => <SelectItem key={item} value={item}>{callTypeLabel(item)}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </section>

            {teamScope ? <MemberStatus members={members} /> : null}

            <Card label="Các cuộc gọi" className="gap-1">
              <CardTitle icon={<PhoneCall className="h-[18px] w-[18px] text-primary" aria-hidden="true" />} right={listDoc ? `${calls.length} cuộc` : undefined}>
                Các cuộc gọi
              </CardTitle>
              <QueryRegion label="danh sách cuộc gọi" skeleton="list" rows={3} queries={selected ? [single] : [team]}>
                {listDoc?.truncated ? (
                  <p role="status" className="rounded-[10px] bg-amber-50 px-2.5 py-2 text-xs text-amber-900">
                    Chỉ hiện {listDoc.limit} cuộc gần nhất. Chọn khoảng ngắn hơn hoặc từng người để xem đủ.
                  </p>
                ) : null}
                {listDoc && calls.length === 0 ? (
                  <p className="py-3 text-sm text-muted-foreground">
                    {!doc.enabled
                      ? "Công ty đang tắt thu nhật ký cuộc gọi nên chưa có cuộc gọi nào ở đây."
                      : type !== ALL
                        ? "Không có cuộc gọi loại này trong khoảng đã chọn."
                        : teamScope
                          ? "Chưa có cuộc gọi nào trong khoảng này. Máy chỉ gửi khi nhân viên đã bật trên app."
                          : "Chưa có cuộc gọi nào trong khoảng này."}
                  </p>
                ) : null}
                {listDoc && calls.length > 0 ? (
                  <CallList calls={calls} names={names} multiDay={multiDay} showName={teamScope && selected === null} />
                ) : null}
              </QueryRegion>
            </Card>
          </div>
        ) : null}
      </QueryRegion>
    </StaffShell>
  );
}
