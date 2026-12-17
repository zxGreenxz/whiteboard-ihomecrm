import { useState } from "react";
import { useMonthJobs } from "@/hooks/staff-day/useDayWork";
import { reviewTicket, type WorkDay } from "@/lib/dayWork";
import { shortDate, vnDateOf, vnTime } from "@/lib/staffDay";
import { WorkModal, input, outline, primary } from "./WorkForm";

export default function MonthJobs({
  org,
  me,
  day,
  data,
  close,
}: {
  org: string;
  me: string;
  day: string;
  data: WorkDay;
  close: () => void;
}) {
  const [month, setMonth] = useState(day.slice(0, 7));
  const [person, setPerson] = useState(
    data.owner ? (data.who === me ? "" : data.who) : me,
  );
  const [onlyFlagged, filter] = useState(false);
  const q = useMonthJobs(org, me, month, data.owner);
  const rows = (q.data ?? [])
    .filter((t) => !person || t.assignee_id === person)
    .map((t) => ({ ...t, ...reviewTicket(t) }));
  const flagged = rows.filter((t) => t.flags.length);
  const shown = onlyFlagged ? flagged : rows;
  return (
    <WorkModal close={close} title="Đối chiếu phiếu theo kỳ lương">
      <div className="space-y-3 pb-4">
        <div className="flex flex-wrap gap-2">
          <input
            aria-label="Tháng hoàn thành"
            className={input + " flex-1 !min-w-36"}
            type="month"
            value={month}
            onChange={(e) => {
              if (e.target.value) setMonth(e.target.value);
            }}
          />
          {data.owner && (
            <select
              aria-label="Người nhận"
              className={input + " flex-1 !min-w-32"}
              value={person}
              onChange={(e) => setPerson(e.target.value)}
            >
              <option value="">Tất cả phiếu</option>
              <option value={me}>Của tôi</option>
              {data.members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          )}
        </div>
        <p className="text-xs leading-5 text-slate-600">
          Kỳ lương theo lần nghiệm thu gốc (giờ Việt Nam), kể cả phiếu tạo từ kỳ
          trước. Yêu cầu xử lý tiếp giữ nguyên kỳ, không cộng thưởng lần hai.
          Kiểm tra các việc còn bổ sung, ảnh và sổ lương trước khi chốt.
        </p>
        {q.isError ? (
          <button className={outline} onClick={() => void q.refetch()}>
            Lỗi tải phiếu · Thử lại
          </button>
        ) : !q.data ? (
          <p>Đang đối chiếu…</p>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              <button
                className={!onlyFlagged ? primary : outline}
                onClick={() => filter(false)}
              >
                Đã xong · {rows.length}
              </button>
              <button
                className={onlyFlagged ? primary : outline}
                onClick={() => filter(true)}
              >
                Cần rà · {flagged.length}
              </button>
            </div>
            <p className="text-xs text-slate-600">
              {rows.filter((t) => t.carried).length} phiếu tạo từ kỳ khác ·{" "}
              {rows.filter((t) => !t.assignee_id).length} chưa gắn tài khoản
            </p>
            {shown.length === 0 && <p>Không có phiếu trong bộ lọc này.</p>}
            {shown.map((t) => (
              <div key={t.id} className="border-t pt-2">
                <div className="break-words font-semibold">{t.title}</div>
                <div className="text-xs leading-5 text-slate-600">
                  {t.code} ·{" "}
                  {t.assignee_id === me
                    ? "Tôi"
                    : (data.members.find((m) => m.id === t.assignee_id)?.name ??
                      (t.assignee_id ? "Nhân viên" : "Chưa gắn tài khoản"))}
                  <br />
                  Tạo {shortDate(vnDateOf(t.created_at))} → Xong{" "}
                  {shortDate(vnDateOf(t.completion_time))} ·{" "}
                  {vnTime(t.completion_time)}
                </div>
                {t.flags.length > 0 && (
                  <b className="text-xs text-amber-800">
                    {t.flags.join(" · ")}
                  </b>
                )}
              </div>
            ))}
          </>
        )}
      </div>
    </WorkModal>
  );
}
