import type { FullQuestion } from "@/hooks/staff-day/useFullQuestion";

/** Câu hỏi bắt buộc chọn khi hoàn thành việc tại toà đến hạn FULL (luật ở useFullQuestion). */
export default function FullQuestionCard({ question, disabled }: { question: FullQuestion; disabled: boolean }) {
  if (question.waiting) return <p role="status" className="text-sm text-slate-600">Đang xem hạn kiểm tra FULL của toà…</p>;
  if (!question.ask) return null;
  const { mission, reason } = question.ask;
  const { now } = question;
  return (
    <section aria-label="Kiểm tra FULL" className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-amber-950">
      <p className="break-words text-sm">
        <b>{mission.building_name}</b> {reason}.
      </p>
      <p className="text-[15px] font-bold">Kiểm tra FULL luôn hay để sau?</p>
      <div className="grid grid-cols-2 gap-2">
        {([[true, "Kiểm tra FULL luôn"], [false, "Để sau"]] as const).map(([value, label]) => (
          <button
            key={label}
            type="button"
            disabled={disabled}
            aria-pressed={now === value}
            onClick={() => question.choose(value)}
            className={
              "min-h-11 rounded-[10px] border px-2 text-sm font-semibold disabled:opacity-50 " +
              (now === value ? "border-emerald-700 bg-emerald-700 text-white" : "border-amber-300 bg-white text-slate-900")
            }
          >
            {label}
          </button>
        ))}
      </div>
      <p className="text-xs">
        {now === null
          ? "Chọn một trong hai rồi mới hoàn thành được việc."
          : now
            ? "Hoàn thành việc này xong sẽ có nút bắt đầu kiểm tra FULL."
            : "Hạn FULL của toà vẫn giữ nguyên."}
      </p>
    </section>
  );
}
