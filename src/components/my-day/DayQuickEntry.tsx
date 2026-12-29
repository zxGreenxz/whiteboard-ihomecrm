import { useRef, useState, type ReactNode } from "react";
import { ArrowUp, CalendarClock, Send, Zap } from "lucide-react";
import { toast } from "sonner";
import TaskCreateDialog, {
  type InlineJobDraft,
} from "@/components/tasks/TaskCreateDialog";
import { type Change, type WorkDay, clockText, minuteOf } from "@/lib/dayWork";
import { shortDate, vnDateOf } from "@/lib/staffDay";
import { generalJobText } from "@/lib/jobQuickInput";
import { WorkForm } from "./WorkForm";

type Props = {
  me: string;
  who: string;
  data?: WorkDay;
  today: string;
  date: string;
  canCreate: boolean;
  busy: boolean;
  save: (c: Change) => Promise<{ id?: string } | undefined>;
  onSaved: (day: string, sent: boolean) => void;
  onJobChange: () => void;
};

export default function DayQuickEntry({
  me,
  who,
  data,
  today,
  date,
  busy,
  canCreate,
  save,
  onSaved,
  onJobChange,
}: Props) {
  const [value, setValue] = useState("");
  const [target, pick] = useState(who);
  const [more, show] = useState(false);
  const lock = useRef(false);
  const recipient = target;
  const allowed =
    recipient === me ||
    (data?.owner && data.members.some((m) => m.id === recipient));
  const sent = recipient !== me;
  const raw = value.trim();
  const general = generalJobText(raw) !== null;
  const inputRef = useRef<HTMLInputElement>(null);
  const match = raw.match(/\s+([01]\d|2[0-3]):([0-5]\d)$/);
  const title = match ? raw.slice(0, match.index).trim() : raw;
  const first = match ? minuteOf(match[0].trim()) : 17 * 60;
  const done = (day: string, assigned: boolean) => {
    show(false);
    setValue("");
    onSaved(day, assigned);
  };
  const render = (draft?: Parameters<InlineJobDraft["render"]>[0]) => {
    const structured =
      draft?.valid || draft?.isJob || draft?.hasFiles || draft?.pending;
    const blocked = busy || draft?.locked;
    const warning = !allowed
      ? "Kiểm tra lại người nhận."
      : draft?.uncertain
        ? "Chưa rõ kết quả lưu. Kiểm tra Tất cả phiếu trước khi gửi lại."
        : !canCreate && general
          ? "Bạn chưa có quyền tạo phiếu công việc."
          : structured && !draft?.valid
            ? (general ? "" : "Phiếu cần cú pháp phòng (hoặc tn) · tòa · loại · mô tả · 0 cho hôm nay. ") +
              (raw ? (draft?.error ?? "") : "")
            : !structured && raw.length > 200
              ? "Lịch theo dõi tối đa 200 ký tự."
              : structured && !draft?.ready && !draft?.pending
                ? "Chưa sẵn sàng. Kiểm tra lại danh mục tạo công việc."
                : null;
    const disabled =
      blocked ||
      !raw ||
      !!warning ||
      (structured ? !draft?.ready : !data || date < today);
    const send = async () => {
      if (disabled || lock.current) return;
      lock.current = true;
      try {
        if (structured && draft?.valid) {
          await draft.submit();
          return;
        }
        if (!data || !title) return;
        const result = await save({
          op: "create",
          title,
          targets: sent ? [recipient] : [],
          date,
          urgent: false,
          contact: null,
          freq: "once",
          slot: 1,
          step: 1,
          first_min: first,
          times: 1,
          gap: 10,
        });
        if (result) {
          done(date, sent);
          toast.success(sent ? "Đã giao việc." : "Đã lưu lịch.");
        }
      } finally {
        lock.current = false;
      }
    };
    const line = (buttons?: ReactNode) => (
      <div className="flex min-h-12 min-w-0 flex-wrap items-center gap-1 rounded-xl border border-slate-200 bg-white p-1.5 shadow-sm focus-within:border-emerald-500">
        <Zap size={16} className="ml-1 shrink-0 text-emerald-700" />
        <input
          ref={inputRef}
          aria-label="Nhập việc nhanh"
          disabled={blocked}
          className="h-9 min-w-0 flex-[1_1_9rem] bg-transparent px-1 text-sm outline-none placeholder:text-slate-500 sm:text-[13px]"
          value={value}
          placeholder={
            canCreate ? "201 1392qt sửa vòi 0" : "Nhập việc hoặc hẹn giờ"
          }
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <div className="ml-auto flex max-w-full items-center gap-1">
          {data?.owner && (
            <select
              aria-label="Giao cho"
              disabled={blocked || me !== who}
              value={recipient}
              onChange={(e) => pick(e.target.value)}
              className={
                "h-9 min-w-0 max-w-[5rem] rounded-lg border bg-white px-1 text-xs sm:max-w-28" +
                (me === who ? "" : " hidden sm:block")
              }
            >
              <option value={me}>Tôi</option>
              {data.members
                .filter((m) => m.id !== me)
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
            </select>
          )}
          {buttons}
          {data && (
            <button
              disabled={blocked || !!structured || !allowed}
              aria-label="Hẹn giờ, giao ngoài hoặc lặp định kỳ"
              title="Hẹn giờ, giao ngoài hoặc lặp định kỳ"
              className="grid size-9 shrink-0 place-items-center rounded-lg bg-slate-100 text-emerald-800 disabled:opacity-40"
              onClick={() => show(true)}
            >
              <CalendarClock size={17} />
            </button>
          )}
          <button
            type="button"
            title={
              me === who
                ? "Thêm việc"
                : "Giao cho " +
                  (data?.members.find((m) => m.id === who)?.name ?? "quản lý")
            }
            aria-label="Thêm việc"
            onClick={() => void send()}
            disabled={disabled}
            className="grid size-9 shrink-0 place-items-center rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 disabled:cursor-default"
          >
            {sent ? <Send size={16} /> : <ArrowUp size={19} />}
          </button>
        </div>
      </div>
    );
    return (
      <>
        {draft ? draft.photos(line) : line()}
        {draft && !raw && !more && (
          <button type="button" disabled={blocked}
            className="inline-flex items-center gap-1 px-1 py-1 text-xs font-medium text-emerald-700 hover:underline"
            onClick={() => { setValue("chung: "); inputRef.current?.focus(); }}>
            + Việc chung không gắn tòa
          </button>
        )}
        {warning ? (
          <p role="alert" className="px-1 text-xs text-amber-800">
            {warning}
          </p>
        ) : (
          raw && (
            <p role="status" className="px-1 text-xs text-slate-600">
              {structured
                ? "Phiếu công việc · " + draft?.preview
                : !data
                  ? "Chưa tải được lịch. Dùng cú pháp phòng, tòa, loại việc để lưu phiếu."
                  : date < today
                    ? "Chọn hôm nay hoặc ngày tới để thêm lịch."
                    : "Lịch theo dõi · " +
                      shortDate(date) +
                      " · " +
                      clockText(first) +
                      " · Không tự tính thưởng"}
            </p>
          )
        )}
        {more && data && (
          <WorkForm
            {...{ date, data, busy, save }}
            repeat={false}
            initialWho={sent ? recipient : undefined}
            initialTitle={title}
            initialMinute={match ? first : undefined}
            close={() => {
              if (!busy) show(false);
            }}
            onSaved={done}
          />
        )}
      </>
    );
  };
  if (!canCreate) return render();
  return (
    <TaskCreateDialog
      open
      onOpenChange={() => {}}
      onSuccess={onJobChange}
      onCreated={(deadline, id) => done(vnDateOf(deadline), !!id && id !== me)}
      inline={{ value, onValue: setValue, assignee: recipient, generalDay: date, render }}
    />
  );
}
