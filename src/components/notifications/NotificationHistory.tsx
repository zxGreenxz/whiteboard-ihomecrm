import { useState } from "react";
import { inAppOnly } from "@/lib/notifications/groups";
import { RefreshCw, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useNotificationHistory, useSendMemberTest } from "@/hooks/useNotificationBatch";
import { NOTIFICATION_EVENT_LABELS, NOTIFICATION_EVENT_KEYS } from "@/hooks/useNotificationSettings";
import type { NotificationMember } from "@/hooks/useNotificationMembers";
import { selectStyle } from "./NotificationWindows";

const filters = {
  all: "Tất cả trạng thái",
  test: "Thông báo thử",
  read: "Đã đọc",
  unread: "Chưa đọc",
  sent: "Đã gửi đẩy",
  pending: "Đang chờ đẩy",
  no_device: "Không có thiết bị",
  failed: "Gửi lỗi",
  unconfirmed: "Chưa có biên nhận",
};
const pushLabels: Record<string, string> = {
  SENT: "Đã gửi đẩy",
  PARTIAL: "Đã gửi tới một số thiết bị",
  UNCONFIRMED: "Chưa có biên nhận",
  FAILED: "Đẩy thất bại",
  SKIPPED: "Đã bỏ qua",
  DISABLED: "Đã tắt đẩy",
  NO_DEVICE: "Không có thiết bị",
  QUEUED: "Chờ đẩy",
  PENDING: "Chờ đẩy",
  SENDING: "Đang đẩy",
};
const inboxLabels: Record<string, string> = {
  READ: "Đã đọc",
  SUPERSEDED: "Đã thay bằng tin mới",
  SOURCE_RESOLVED: "Đã xử lý",
  PREFERENCE_DISABLED: "Đã tắt nhắc",
  PENDING: "Đã vào chuông · Chưa đọc",
  SENT: "Đã vào chuông",
  FAILED: "Ghi nhận lỗi",
};
const stamp = new Intl.DateTimeFormat("vi-VN", { dateStyle: "short", timeStyle: "short" });

export function SendMemberTest({
  org,
  actor,
  member,
  history,
}: {
  org: string;
  actor: string;
  member: NotificationMember;
  history: () => void;
}) {
  const [open, setOpen] = useState(false);
  const send = useSendMemberTest(org, actor);
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!send.isPending) {
          setOpen(value);
          if (value) send.reset();
        }
      }}
    >
      <Button
        variant="outline"
        size="sm"
        className="gap-2"
        onClick={() => {
          send.reset();
          setOpen(true);
        }}
      >
        <Send className="h-4 w-4" />
        Gửi thử
      </Button>
      <DialogContent className="max-w-[calc(100%-2rem)] sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{send.isSuccess ? "Đã tạo thông báo thử" : "Gửi thử cho " + member.name + "?"}</DialogTitle>
          <DialogDescription>
            {send.isSuccess
              ? "Đã ghi vào chuông của " + member.name + "."
              : "Tin thử sẽ hiện trong chuông. Nếu đã đăng ký thiết bị, máy chủ sẽ xếp hàng đẩy vào lượt kế tiếp ngoài giờ yên. Tin thử độc lập với 6 nhóm chức năng."}
          </DialogDescription>
        </DialogHeader>
        {send.data ? (
          <p role="status" className="text-sm">
            {send.data.push_state === "NO_DEVICE"
              ? "Người nhận chưa có thiết bị đang hoạt động."
              : send.data.quiet
                ? "Đang trong giờ yên. Tin đã vào hàng chờ đẩy."
                : "Đã xếp hàng đẩy. Bạn có thể kiểm tra kết quả trong Lịch sử."}
          </p>
        ) : (
          <div className="rounded-lg bg-muted p-3 text-sm">
            <b>Thông báo thử</b>
            <p>Quản trị viên đang kiểm tra thông báo iHomeCRM. Bạn không cần xử lý.</p>
          </div>
        )}
        {send.isError && (
          <p role="alert" className="text-sm text-destructive">
            {send.error.message}
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          Hàng chờ chạy mỗi 15 phút. Nếu người nhận đã đọc tin trong app trước đó, hệ thống sẽ bỏ lượt đẩy.
        </p>
        <DialogFooter className="gap-2">
          <Button variant="outline" disabled={send.isPending} onClick={() => setOpen(false)}>
            {send.isSuccess ? "Đóng" : "Huỷ"}
          </Button>
          {send.isSuccess ? (
            <Button onClick={history}>Xem lịch sử</Button>
          ) : (
            <Button disabled={send.isPending} onClick={() => send.mutate(member.id)}>
              {send.isPending ? "Đang gửi…" : "Xác nhận gửi thử"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type Cursor = { id: string; created_at: string };
export default function NotificationHistory({
  org,
  actor,
  members,
  initialUser,
}: {
  org: string;
  actor: string;
  members: NotificationMember[];
  initialUser: string;
}) {
  const [user, setUser] = useState(initialUser);
  const [filter, setFilter] = useState("all");
  const [cursors, setCursors] = useState<Cursor[]>([]);
  const { data, isError, isFetching, refetch } = useNotificationHistory(
    org,
    actor,
    user,
    filter,
    cursors.at(-1) ?? null,
  );
  const last = data?.items.at(-1);
  const names = new Map(members.map((m) => [m.id, m.name]));
  return (
    <Card className="min-w-0 space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Lịch sử 30 ngày gần nhất</h3>
        <Button
          variant="outline"
          size="sm"
          className="gap-1"
          disabled={isFetching}
          onClick={() => {
            if (cursors.length) setCursors([]);
            else void refetch();
          }}
        >
          <RefreshCw className="h-4 w-4" />
          Làm mới
        </Button>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <select
          aria-label="Lịch sử theo người nhận"
          className={selectStyle}
          value={user}
          onChange={(e) => {
            setUser(e.target.value);
            setCursors([]);
          }}
        >
          <option value="">Tất cả thành viên khác</option>
          {members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
        <select
          aria-label="Lọc trạng thái"
          className={selectStyle}
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value);
            setCursors([]);
          }}
        >
          {Object.entries(filters).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        Chỉ hiện loại và trạng thái. “Đã gửi đẩy” nghĩa là dịch vụ đẩy đã nhận yêu cầu thành công. Thiết bị có thể chưa
        hiển thị tin. “Chưa có biên nhận” nghĩa là chưa đủ dữ liệu để xác nhận kết quả, kể cả với tin thưởng và Zalo cũ.
      </p>
      {isError ? (
        <div role="alert" className="text-sm">
          Không tải được lịch sử. Vui lòng kiểm tra quyền và thử làm mới.
        </div>
      ) : !data ? (
        <p role="status">Đang tải lịch sử…</p>
      ) : !data.items.length ? (
        <p className="rounded-lg bg-muted p-6 text-center text-sm">Chưa có thông báo phù hợp.</p>
      ) : (
        <div className="divide-y">
          {data.items.map((row) => {
            const key = NOTIFICATION_EVENT_KEYS.find((k) => k === row.event);
            const title = key
              ? NOTIFICATION_EVENT_LABELS[key].title
              : row.event === "ADMIN_TEST"
                ? "Thông báo thử"
                : "Thông báo khác";
            return (
              <div
                key={row.id}
                className="grid gap-1 py-3 text-sm sm:grid-cols-[1fr_1.3fr_1.25fr] sm:items-center sm:gap-4"
              >
                <div className="flex flex-wrap justify-between gap-1 sm:grid">
                  <strong className="break-words font-medium">{names.get(row.user_id) ?? "Thành viên"}</strong>
                  <time className="text-xs text-muted-foreground" dateTime={row.created_at}>
                    {stamp.format(new Date(row.created_at))}
                  </time>
                </div>
                <span>{title}</span>
                <div className="flex flex-wrap gap-1 text-xs">
                  <span
                    className={
                      "rounded-md px-2 py-1 " + (row.inbox === "READ" ? "bg-primary/10 text-primary" : "bg-muted")
                    }
                  >
                    {row.inbox ? (inboxLabels[row.inbox] ?? "Chưa rõ") : "Không có trong chuông"}
                  </span>
                  <span
                    className={
                      "rounded-md px-2 py-1 " +
                      (row.push === "FAILED"
                        ? "bg-destructive/10 text-destructive"
                        : row.push === "SENT"
                          ? "bg-primary/10 text-primary"
                          : "bg-muted text-muted-foreground")
                    }
                  >
                    {row.push ? (pushLabels[row.push] ?? "Chưa rõ") : key && inAppOnly.has(key) ? "Chỉ trong app" : "Không có kết quả đẩy"}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {(cursors.length > 0 || data?.has_more) && (
        <div className="flex items-center justify-between gap-2 text-sm">
          <Button
            size="sm"
            variant="outline"
            disabled={isFetching || !cursors.length}
            onClick={() => setCursors(cursors.slice(0, -1))}
          >
            Trang trước
          </Button>
          Trang {cursors.length + 1}
          <Button
            size="sm"
            variant="outline"
            disabled={!data?.has_more || !last || isFetching}
            onClick={() => {
              if (last) setCursors([...cursors, { id: last.id, created_at: last.created_at }]);
            }}
          >
            Trang sau
          </Button>
        </div>
      )}
    </Card>
  );
}
