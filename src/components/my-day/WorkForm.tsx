import { useState, type ReactNode } from "react";
import { useForm } from "react-hook-form";
import {
  Bell,
  Check,
  Flag,
  Minus,
  Phone,
  Plus,
  Repeat2,
  Search,
  Wrench,
} from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { addDays, shortDate } from "@/lib/staffDay";
import {
  clockText,
  minuteOf,
  pattern,
  reminders,
  weekday,
  weekdays,
  type Rule,
  type WorkDay,
  type Change,
  type Schedule,
} from "@/lib/dayWork";

export const input =
  "w-full min-w-0 rounded-xl border bg-white px-3 py-2.5 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500";
export const outline =
  "inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl border bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50";
export const primary =
  "inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50";
const selected = "rounded-lg bg-white font-semibold text-emerald-700 shadow-sm";
const footer =
  "sticky bottom-0 z-10 -mx-4 flex gap-2 border-t bg-white px-4 py-3";
type Save = (change: Change) => Promise<{ id?: string } | undefined>;
type Props = { data: WorkDay; save: Save; busy: boolean; close: () => void };

export function WorkModal({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) close();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        className="block max-h-[92dvh] w-[calc(100%-1rem)] max-w-md overflow-y-auto rounded-2xl p-4 pb-0 text-sm sm:rounded-2xl"
      >
        <DialogTitle className="mb-4 pr-9 text-base">{title}</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  );
}

function NumberField({
  name,
  value,
  max,
  set,
}: {
  name: string;
  value: number;
  max: number;
  set: (v: number) => void;
}) {
  return (
    <div className="flex min-w-0 items-center rounded-xl border bg-slate-50">
      <button
        type="button"
        aria-label={"Giảm " + name}
        className="grid size-10 shrink-0 place-items-center"
        disabled={value <= 1}
        onClick={() => set(value - 1)}
      >
        <Minus size={14} />
      </button>
      <input
        aria-label={name}
        className="h-9 w-full min-w-0 bg-white text-center font-bold"
        inputMode="numeric"
        value={value}
        onFocus={(e) => e.target.select()}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (Number.isInteger(n)) set(Math.min(max, Math.max(1, n)));
        }}
      />
      <button
        type="button"
        aria-label={"Tăng " + name}
        className="grid size-10 shrink-0 place-items-center"
        disabled={value >= max}
        onClick={() => set(value + 1)}
      >
        <Plus size={14} />
      </button>
    </div>
  );
}

export function Directory({
  data,
  save,
  busy,
  close,
  pick,
}: Props & { pick: (id: string) => void }) {
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(false);
  const { register, handleSubmit } = useForm<{
    name: string;
    trade: string;
    phone: string;
  }>();
  const entries = data.contacts.filter((c) =>
    [c.name, c.phone, c.trade]
      .join(" ")
      .toLowerCase()
      .includes(q.trim().toLowerCase()),
  );
  return (
    <WorkModal title="Danh bạ thợ & vệ sinh" close={close}>
      <div className="mb-3 flex items-center gap-2">
        <Search size={16} />
        <input
          className={input}
          placeholder="Tên, số điện thoại, chuyên môn"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      {!entries.length && (
        <p className="py-3 text-slate-500">Chưa có liên hệ phù hợp.</p>
      )}
      {entries.map((c) => (
        <div key={c.id} className="flex items-center gap-2 border-t py-2">
          <button
            type="button"
            onClick={() => pick(c.id)}
            className="min-w-0 flex-1 break-words py-1 text-left"
          >
            <b>{c.name}</b> · {c.trade}
            <br />
            <span className="text-slate-500">{c.phone}</span>
          </button>
          <a
            className={outline}
            href={"tel:" + c.phone}
            aria-label={"Gọi " + c.name}
          >
            <Phone size={16} />
          </a>
          <button className={outline} type="button" onClick={() => pick(c.id)}>
            Chọn
          </button>
        </div>
      ))}
      {adding ? (
        <form
          className="mt-3 space-y-2"
          onSubmit={handleSubmit(async (v) => {
            const res = await save({
              op: "contact",
              name: v.name.trim(),
              trade: v.trade.trim(),
              phone: v.phone.replace(/[ .-]/g, ""),
            });
            if (res?.id) pick(res.id);
          })}
        >
          <input
            required
            maxLength={80}
            className={input}
            placeholder="Họ tên"
            {...register("name")}
          />
          <input
            required
            maxLength={80}
            className={input}
            placeholder="Điện nước, máy lạnh, vệ sinh…"
            {...register("trade")}
          />
          <input
            required
            type="tel"
            maxLength={20}
            className={input}
            placeholder="Số điện thoại"
            {...register("phone")}
          />
          <div className={footer}>
            <button disabled={busy} className={primary + " flex-1"}>
              Lưu và chọn
            </button>
          </div>
        </form>
      ) : (
        <div className={footer}>
          <button
            className={outline + " flex-1"}
            onClick={() => setAdding(true)}
          >
            <Plus size={16} />
            Thêm liên hệ
          </button>
        </div>
      )}
    </WorkModal>
  );
}

export function WorkForm({
  data,
  close,
  busy,
  save,
  date,
  repeat,
  existing,
  initialContact,
  initialWho,
  initialTitle,
  initialMinute,
  onSaved,
}: Props & {
  date: string;
  repeat: boolean;
  existing?: Rule;
  initialContact?: string;
  initialWho?: string;
  initialTitle?: string;
  initialMinute?: number;
  onSaved: (date: string, sent: boolean) => void;
}) {
  const min = existing ? addDays(data.today, 1) : data.today;
  const initialDate = existing
    ? existing.starts > min
      ? existing.starts
      : min
    : date < min
      ? min
      : date;
  const [day, setDay] = useState(initialDate);
  const [title, setTitle] = useState(existing?.title ?? initialTitle ?? "");
  const [urgent, setUrgent] = useState(existing?.urgent ?? false);
  const [targets, setTargets] = useState<string[]>(
    initialWho ? [initialWho] : [],
  );
  const [contact, setContact] = useState<string | null>(
    initialContact ?? existing?.contact ?? null,
  );
  const [directory, setDirectory] = useState(false);
  const [s, set] = useState<Schedule>(
    existing
      ? {
          freq: existing.freq,
          slot: existing.slot,
          step: existing.step,
          first_min: existing.first_min,
          times: existing.times,
          gap: existing.gap,
        }
      : {
          freq: repeat ? "daily" : "once",
          slot: 1,
          step: 1,
          first_min: initialMinute ?? 480,
          times: repeat ? 3 : 1,
          gap: 10,
        },
  );
  const isRepeat = s.freq !== "once";
  const switchFreq = (freq: Schedule["freq"]) =>
    set({
      ...s,
      freq,
      step: 1,
      slot:
        freq === "weekly"
          ? weekday(day)
          : freq === "monthly"
            ? Number(day.slice(-2))
            : 1,
      times: freq === "once" ? 1 : isRepeat ? s.times : 3,
    });
  const times = reminders(s);
  const invalid =
    !day ||
    day < min ||
    !Number.isInteger(s.first_min) ||
    times.some((t) => t >= 1440);
  const person = data.contacts.find((c) => c.id === contact);
  const submit = async () => {
    if (invalid || busy || !title.trim()) return;
    const res = await save({
      ...s,
      op: existing ? "replace" : "create",
      id: existing?.id,
      revision: existing?.revision,
      date: day,
      title: title.trim(),
      urgent,
      targets,
      contact,
    });
    if (res) onSaved(day, targets.length > 0);
  };
  return (
    <WorkModal
      title={existing ? "Sửa các lần sắp tới" : "Hẹn giờ và phân công"}
      close={close}
    >
      <p className="mb-2 text-xs text-slate-500">
        Lịch theo dõi không tự sinh thưởng. Nhập đúng cú pháp phòng, tòa và loại
        việc ở ô nhập nhanh để lập phiếu CRM.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="space-y-3"
      >
        {!existing && (
          <div className="grid grid-cols-2 rounded-xl bg-slate-100 p-1">
            <button
              type="button"
              className={"py-2 " + (!isRepeat ? selected : "")}
              onClick={() => switchFreq("once")}
            >
              Một lần
            </button>
            <button
              type="button"
              className={
                "flex items-center justify-center gap-2 py-2 " +
                (isRepeat ? selected : "")
              }
              onClick={() => switchFreq("daily")}
            >
              <Repeat2 size={16} />
              Lặp định kỳ
            </button>
          </div>
        )}
        <input
          autoFocus
          required
          maxLength={200}
          className={input}
          placeholder="Việc cần làm, tòa / phòng…"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        {existing ? (
          <p className="text-xs text-slate-500">
            Giữ nguyên người nhận và các lần đã đến hạn. Lịch mới thay lịch cũ
            từ ngày bắt đầu.
          </p>
        ) : data.owner && data.members.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            <b>Giao cho</b>
            {data.members.map((m) => (
              <button
                key={m.id}
                type="button"
                className={targets.includes(m.id) ? primary : outline}
                aria-pressed={targets.includes(m.id)}
                onClick={() =>
                  setTargets(
                    targets.includes(m.id)
                      ? targets.filter((id) => id !== m.id)
                      : [...targets, m.id],
                  )
                }
              >
                {targets.includes(m.id) && <Check size={14} />}
                {m.name}
              </button>
            ))}
            {!targets.length && (
              <span className="text-xs text-slate-500">Mặc định cho tôi</span>
            )}
          </div>
        ) : (
          <p className="text-xs text-slate-500">Lưu vào lịch của tôi</p>
        )}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            aria-pressed={urgent}
            className={urgent ? primary : outline}
            onClick={() => setUrgent(!urgent)}
          >
            <Flag size={15} />
            Ưu tiên
          </button>
          <button
            type="button"
            className={outline + " max-w-full"}
            onClick={() => setDirectory(true)}
          >
            <Wrench size={15} />
            <span className="truncate">{person?.name ?? "Giao ngoài"}</span>
          </button>
          {contact && (
            <button
              type="button"
              className="text-xs"
              onClick={() => setContact(null)}
            >
              Bỏ chọn
            </button>
          )}
        </div>
        {directory && (
          <Directory
            {...{ data, busy, save }}
            close={() => setDirectory(false)}
            pick={(v) => {
              setContact(v);
              setDirectory(false);
            }}
          />
        )}
        {isRepeat && (
          <>
            <div className="grid grid-cols-3 rounded-xl bg-slate-100 p-1">
              {(["daily", "weekly", "monthly"] as const).map((f, i) => (
                <button
                  key={f}
                  type="button"
                  className={"py-2 " + (s.freq === f ? selected : "")}
                  onClick={() => switchFreq(f)}
                >
                  {["Ngày", "Tuần", "Tháng"][i]}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <span>{s.freq === "monthly" ? "Vào ngày" : "Lặp mỗi"}</span>
              <div className="w-32">
                {s.freq === "monthly" ? (
                  <NumberField
                    name="Ngày trong tháng"
                    value={s.slot}
                    max={31}
                    set={(slot) => set({ ...s, slot })}
                  />
                ) : (
                  <NumberField
                    name="Chu kỳ"
                    value={s.step}
                    max={s.freq === "daily" ? 365 : 52}
                    set={(step) => set({ ...s, step })}
                  />
                )}
              </div>
              {s.freq === "monthly"
                ? "mỗi tháng"
                : s.freq === "weekly"
                  ? "tuần"
                  : "ngày"}
            </div>
            {s.freq === "weekly" && (
              <div className="grid grid-cols-7 gap-1">
                {weekdays.map((w, i) => (
                  <button
                    type="button"
                    key={w}
                    className={
                      (s.slot === i + 1 ? primary : outline) + " !px-0"
                    }
                    onClick={() => set({ ...s, slot: i + 1 })}
                  >
                    {w}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
        <div className="grid grid-cols-2 gap-2 text-xs font-medium text-slate-600">
          <label className="min-w-0">
            Bắt đầu từ
            <input
              required
              className={input + " mt-1 !px-1.5"}
              type="date"
              readOnly={!!existing}
              min={min}
              value={day}
              onChange={(e) => setDay(e.target.value)}
            />
          </label>
          <label className="min-w-0">
            {isRepeat ? "Nhắc lần đầu lúc" : "Giờ hẹn"}
            <input
              required
              className={input + " mt-1"}
              type="time"
              value={
                Number.isInteger(s.first_min) ? clockText(s.first_min) : ""
              }
              onChange={(e) =>
                set({
                  ...s,
                  first_min: e.target.value ? minuteOf(e.target.value) : NaN,
                })
              }
            />
          </label>
          {isRepeat && (
            <>
              <div>
                Nhắc trong ngày
                <NumberField
                  name="Số lần"
                  max={20}
                  value={s.times}
                  set={(times) => set({ ...s, times })}
                />
              </div>
              <fieldset
                disabled={s.times === 1}
                className="min-w-0 disabled:opacity-50"
              >
                Cách nhau (phút)
                <NumberField
                  name="Số phút"
                  max={1440}
                  value={s.gap}
                  set={(gap) => set({ ...s, gap })}
                />
              </fieldset>
            </>
          )}
        </div>
        <div className="flex gap-2 rounded-xl bg-emerald-50 p-3 text-xs leading-5 text-emerald-900">
          <Bell size={16} className="mt-0.5 shrink-0" />
          {invalid ? (
            <span role="alert">
              Chọn ngày hợp lệ và các lần nhắc trước 24 giờ.
            </span>
          ) : (
            <span>
              <b>{pattern(s)}</b> · từ {shortDate(day)}
              {s.freq === "monthly" && s.slot > 28
                ? " · tháng ngắn lấy ngày cuối"
                : ""}
              <br />
              Nhắc khi mở trang lúc {times.map(clockText).join(" → ")}
            </span>
          )}
        </div>
        <div className={footer}>
          <button type="button" className={outline} onClick={close}>
            Hủy
          </button>
          <button
            disabled={invalid || busy || !title.trim()}
            className={primary + " flex-1"}
          >
            {existing
              ? "Cập nhật"
              : isRepeat
                ? "Tạo lịch lặp"
                : targets.length
                  ? "Giao việc"
                  : "Lưu lịch"}
          </button>
        </div>
      </form>
    </WorkModal>
  );
}
