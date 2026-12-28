import { Minus, Plus } from "lucide-react";
import { useState } from "react";
import { PersonAvatar } from "@/components/staff-day/StaffShell";
import { type FullCyclePerson, useFullCycleDays, useSetFullCycleDays } from "@/hooks/staff-day/useFullCycleDays";
import { BottomSheet } from "./BottomSheet";

const step = "grid size-11 place-items-center text-slate-700 hover:bg-slate-100 disabled:opacity-30";

/** Chủ công ty đặt số ngày tối đa giữa hai lần kiểm tra FULL cho từng quản lý. */
export function FullCycleDaysSheet({ onClose }: { onClose: () => void }) {
  const list = useFullCycleDays();
  const save = useSetFullCycleDays();
  return (
    <BottomSheet
      open
      title="Thời hạn kiểm tra nhà"
      sub="Mỗi toà phải được kiểm tra FULL trong số ngày này, tính từ lần FULL gần nhất."
      busy={save.isPending}
      onClose={onClose}
    >
      {list.isLoading && <p role="status" className="py-6 text-center text-sm text-slate-600">Đang tải…</p>}
      {list.isError && (
        <button type="button" className="min-h-11 text-sm underline" onClick={() => void list.refetch()}>
          Chưa tải được danh sách. Thử lại
        </button>
      )}
      {list.data && !list.data.people.length && (
        <p className="py-6 text-center text-sm text-slate-600">Công ty này chưa có quản lý nào kiểm tra nhà theo thời hạn.</p>
      )}
      {!!list.data?.people.length && (
        <>
          <ul className="divide-y">
            {list.data.people.map((person) => (
              <PersonRow
                key={person.user_id}
                person={person}
                min={list.data.min_days}
                max={list.data.max_days}
                busy={save.isPending}
                onSave={(days, done) => save.mutate({ person, days }, { onSuccess: done })}
              />
            ))}
          </ul>
          <ul className="mt-2 list-disc space-y-1 rounded-xl bg-slate-50 py-3 pl-8 pr-3 text-[13px] text-slate-700">
            <li>Lưu là áp dụng ngay cho mọi toà người đó phụ trách, việc kiểm tra nhà đang mở theo hạn mới.</li>
            <li>Rút ngắn thì hạn sớm nhất là ngày làm việc kế tiếp, không ai bị tính trễ ngược.</li>
            <li>Toà chưa giao cho ai: {list.data.default_days} ngày.</li>
          </ul>
        </>
      )}
    </BottomSheet>
  );
}

function PersonRow({ person, min, max, busy, onSave }: {
  person: FullCyclePerson;
  min: number;
  max: number;
  busy: boolean;
  onSave: (days: number, done: () => void) => void;
}) {
  const [draft, setDraft] = useState<string>();
  const text = draft ?? String(person.days);
  const days = /^\d{1,2}$/.test(text) ? Number(text) : NaN;
  const valid = days >= min && days <= max;
  const changed = days !== person.days;
  const move = (by: number) => setDraft(String(Math.min(max, Math.max(min, (Number.isNaN(days) ? person.days : days) + by))));
  return (
    <li className="py-3">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (valid && changed && !busy) onSave(days, () => setDraft(undefined));
        }}
      >
        <div className="flex items-center gap-3">
          <PersonAvatar name={person.name} />
          <div className="min-w-0 flex-1">
            <p className="break-words font-semibold leading-5">{person.name}</p>
            <p className="text-xs text-slate-600">{person.buildings} toà</p>
          </div>
          <div className="flex shrink-0 items-center overflow-hidden rounded-xl border bg-white">
            <button type="button" className={step} aria-label={"Bớt một ngày cho " + person.name} disabled={busy || days <= min} onClick={() => move(-1)}>
              <Minus size={18} aria-hidden="true" />
            </button>
            <input
              aria-label={"Số ngày của " + person.name}
              inputMode="numeric"
              maxLength={2}
              disabled={busy}
              value={text}
              onChange={(e) => setDraft(e.target.value.replace(/\D/g, ""))}
              onFocus={(e) => e.target.select()}
              className="h-11 w-9 text-center text-base font-bold tabular-nums outline-none focus:bg-teal-50"
            />
            <span className="pr-1 text-sm text-slate-600">ngày</span>
            <button type="button" className={step} aria-label={"Thêm một ngày cho " + person.name} disabled={busy || days >= max} onClick={() => move(1)}>
              <Plus size={18} aria-hidden="true" />
            </button>
          </div>
        </div>
        {changed && (
          <div className="mt-2 flex items-center gap-3">
            <p className={"min-w-0 flex-1 text-[13px] " + (valid ? "text-slate-600" : "text-red-700")}>
              {valid ? `Đang là ${person.days} ngày` : `Nhập từ ${min} tới ${max} ngày`}
            </p>
            <button type="button" className="min-h-11 rounded-xl px-3 text-sm font-semibold text-slate-700" disabled={busy} onClick={() => setDraft(undefined)}>
              Bỏ
            </button>
            <button type="submit" disabled={!valid || busy} className="min-h-11 rounded-xl bg-emerald-700 px-5 text-sm font-bold text-white disabled:opacity-50">
              {busy ? "Đang lưu…" : "Lưu"}
            </button>
          </div>
        )}
      </form>
    </li>
  );
}
