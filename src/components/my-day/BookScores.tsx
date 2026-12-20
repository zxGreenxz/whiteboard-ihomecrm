import { useState } from "react";
import { Link } from "react-router-dom";
import { dateLabel, timeLabel, vnToday, type Book } from "@/lib/workBook";
import { box, btn, input, muted, primary, type Controls } from "./bookControls";

const choices: Record<string, string> = {
  travel: "Di chuyển",
  customer: "Gặp khách",
  office: "Văn phòng",
  break: "Nghỉ trưa",
  private: "Việc riêng",
};
const categories: Record<string, string> = { ...choices, work: "Có ghi nhận", gap: "Chưa rõ" };
const proof: Record<string, string> = {
  call: "Cuộc gọi",
  job_done: "Xong việc",
  inspection: "Kiểm tra nhà",
  cash: "Thu tiền",
  gps: "Vị trí",
  checkin: "Điểm danh",
  crm_action: "Thao tác CRM",
};
const isLocked = (b: Book) => b.week_locked ?? b.scores.some((s) => s.day === b.day && s.locked);

function Gap({ g, c }: { g: Book["gaps"][number]; c: Controls }) {
  const b = c.book,
    [choice, set] = useState(g.choice ?? ""),
    [note, noteSet] = useState(g.note ?? ""),
    [building, choose] = useState(g.building ?? "");
  const review = (accept: boolean) =>
    c.save(
      "review_gap",
      { minute: g.minute, accept },
      accept ? "Chấp nhận giải thích?" : "Từ chối giải thích?",
    );
  return (
    <div className="space-y-2 rounded-xl bg-amber-50 p-3">
      <b>
        {timeLabel(g.minute)} – {timeLabel(g.minute + g.minutes)} · {g.minutes} phút
      </b>
      {g.choice && (
        <p>
          {choices[g.choice]} {b.buildings.find((x) => x.id === g.building)?.name} · {g.note} ·{" "}
          {g.accepted === null
            ? isLocked(b) ? "Chưa duyệt trước khi chốt" : "Chờ xem"
            : g.accepted ? "Đã duyệt" : "Đã từ chối"}
        </p>
      )}
      {!isLocked(b) && g.accepted === null && b.person === c.me && b.day === vnToday() && (
        <>
          <select
            className={input}
            aria-label="Giải thích khoảng trống"
            value={choice}
            onChange={(e) => set(e.target.value)}
          >
            <option value="">Đã làm gì?</option>
            {Object.entries(choices).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          {choice === "customer" && (
            <select
              className={input}
              value={building}
              aria-label="Toà gặp khách"
              onChange={(e) => choose(e.target.value)}
            >
              <option value="">Chọn toà</option>
              {b.buildings.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
          )}
          <input
            className={input}
            placeholder="Ghi chú"
            value={note}
            maxLength={500}
            onChange={(e) => noteSet(e.target.value)}
          />
          <button
            className={btn}
            disabled={!choice || (choice === "customer" && !building)}
            onClick={() =>
              c.save("gap", {
                minute: g.minute,
                choice,
                building: choice === "customer" ? building : null,
                note,
              })
            }
          >
            Lưu giải thích
          </button>
        </>
      )}
      {!isLocked(b) && g.choice && b.owner && g.accepted === null && (
        <>
          <button className={btn} onClick={() => review(true)}>
            Đồng ý
          </button>{" "}
          <button className={btn} onClick={() => review(false)}>
            Từ chối
          </button>
        </>
      )}
    </div>
  );
}
export function Timeline({ c }: { c: Controls }) {
  const b = c.book;
  return (
    <section className={box}>
      <h2 className="text-lg font-bold">Khung giờ làm việc</h2>
      <p className={muted}>
        Từ {timeLabel(b.load.start)} đến {timeLabel(b.load.end)}. Được nghỉ trưa
        liên tục 90 phút. Chưa có ghi nhận không đồng nghĩa với bỏ việc. Bổ sung trước khi hết ngày.
      </p>
      {isLocked(b) && <p>Tuần đã chốt</p>}
      {b.evening && (
        <p>
          Thu tối ·{" "}
          {b.evening.buildings.map((id) => b.buildings.find((x) => x.id === id)?.name).join(", ")} ·{" "}
          {b.evening.checked === true ? "Đã đối chiếu" : (b.evening.answer ?? "Chờ đối chiếu")}
        </p>
      )}
      {!isLocked(b) && b.evening?.checked === false && !b.evening.answer && b.person === c.me &&
        Date.parse(vnToday()) - Date.parse(b.day) === 86400000 && (
        <button
          className={btn}
          onClick={() => {
            const note = window.prompt("Bổ sung tình hình thu tối")?.trim();
            if (note) c.save("confirm_evening", { note });
          }}
        >
          Bổ sung thu tối
        </button>
      )}
      {b.gaps.map((g) => (
        <Gap key={g.minute} g={g} c={c} />
      ))}
      {!b.blocks.length && <p>Chưa có khung giờ để xem.</p>}
      {b.blocks.map((x) => (
        <div key={x.m} className="flex gap-3 border-t py-2">
          <time className="shrink-0 text-sm tabular-nums text-slate-600">
            {timeLabel(x.m)} – {timeLabel(x.m + x.span)}
          </time>
          <div>
            <b>{categories[x.explanation ?? x.kind]}</b>
            <p className={muted}>
              {Array.from(new Set(x.proof?.map((k) => proof[k] ?? "Hoạt động CRM"))).join(" · ")}{" "}
              {x.detail}
            </p>
          </div>
        </div>
      ))}
      <Link to="/my-day/ai?tab=day" className={btn}>
        Xem nhận xét AI →
      </Link>
    </section>
  );
}
type See = (day: string, person?: string, target?: "timeline" | "tasks") => void;
function Score({ s, c, see }: { s: Book["scores"][number]; c: Controls; see: See }) {
  const [note, set] = useState("");
  const appeal = !s.appeal && c.me === c.book.person && Date.now() < Date.parse(s.score_time) + 86400000;
  const respond = !!s.appeal && !s.reply && c.book.owner;
  const reply = (accept: boolean) =>
    c.save(
      "reply",
      { day: s.day, accept, note },
      accept ? "Chấp nhận giải trình và khôi phục hệ số ngày?" : "Giữ điểm và phản hồi nhân viên?",
    );
  return (
    <section className={box}>
      <div className="flex items-center justify-between">
        <b>
          {dateLabel(s.day)} · {s.mode === "live" ? "Tính thật" : "Thử"}
        </b>
        <b className="text-xl text-teal-800">{Number((100 * s.factor).toFixed(2))}%</b>
      </div>
      <p>
        {s.jobs} việc · {s.done} xong · {s.postponed} dời · {s.abandoned} bỏ dở
      </p>
      <p className={muted}>
        {s.minutes} phút có ghi nhận · {s.gap} phút chưa rõ · {s.private_minutes} phút riêng
      </p>
      {s.abandoned > 0 && !s.forgiven && (
        <p className="text-rose-700">{s.mode === "live" ? "Đứt chuỗi" : "Nếu áp dụng sẽ đứt chuỗi"}</p>
      )}
      {s.abandoned > 0 && (
        <button className={btn} onClick={() => see(s.day, c.book.person, "tasks")}>
          Xem kết quả từng việc ngày {dateLabel(s.day)}
        </button>
      )}
      {s.appeal && <p>Giải trình · {s.appeal}</p>}
      {s.reply && (
        <p>
          {s.forgiven ? "Chấp nhận" : "Giữ điểm"} · {s.reply}
        </p>
      )}
      {s.locked ? (
        <p>Tuần đã chốt</p>
      ) : (
        (appeal || respond) && (
          <>
            <textarea
              className={input}
              maxLength={500}
              value={note}
              placeholder={appeal ? "Giải trình trong 24 giờ" : "Trả lời nhân viên"}
              onChange={(e) => set(e.target.value)}
            />
            {appeal ? (
              <button
                className={primary}
                disabled={!note.trim()}
                onClick={() => c.save("appeal", { day: s.day, note }, "Gửi giải trình cho chủ?")}
              >
                Gửi giải trình
              </button>
            ) : (
              <div className="flex flex-wrap gap-2">
                <button className={btn} disabled={!note.trim()} onClick={() => reply(true)}>
                  Chấp nhận
                </button>
                <button className={btn} disabled={!note.trim()} onClick={() => reply(false)}>
                  Giữ điểm
                </button>
              </div>
            )}
          </>
        )
      )}
      <button className={btn} onClick={() => see(s.day)}>
        {s.evening_pending ? "Cần xác nhận thu tối" : "Xem ngày này"}
      </button>
    </section>
  );
}
const money = (n: number | null | undefined) =>
  n == null ? "Chưa có" : n.toLocaleString("vi-VN") + " đ";
export function BookScores({ c, see }: { c: Controls; see: See }) {
  const b = c.book;
  return (
    <>
      <section className={box}>
        <h2 className="font-bold">Điểm trong 31 ngày</h2>
        <p className={muted}>
          Mỗi việc có trọng số như nhau. Hệ số ngày bằng tỷ lệ việc không bỏ dở. Thời lượng chỉ dùng để
          báo cáo. Một việc quá hạn còn tồn có thể được tính bỏ dở vào nhiều ngày.
        </p>
        {b.pay && (
          <div className="space-y-1 rounded-xl bg-teal-50 p-3">
            <b>Lương cứng tháng {dateLabel(b.day).slice(3)}</b>
            <p>Hiện tại · {money(b.pay.current?.attend_amount)}</p>
            <p>
              {b.pay.live ? "Theo điểm" : "Mô phỏng"} · {money(b.pay.preview.amount)}
            </p>
            <p className={muted}>
              {Number(b.pay.preview.equivalent.toFixed(2))} ngày quy đổi từ ngày có công
            </p>
          </div>
        )}
        {!b.scores.length && <p>Chưa có điểm trong thời gian này.</p>}
        {b.owner && !isLocked(b) && !!b.pending_gaps?.length && (
          <div className="space-y-2 rounded-xl bg-amber-50 p-3">
            <b>Còn {b.pending_gaps.length} giải thích chờ duyệt trong tuần</b>
            <p>Sau khi chốt, bạn sẽ không thể duyệt hoặc từ chối các giải thích này.</p>
            {b.pending_gaps.map((g) => (
              <button
                key={[g.day, g.person, g.minute].join("/")}
                className={btn + " block w-full text-left"}
                onClick={() => see(g.day, g.person)}
              >
                {b.people.find((p) => p.id === g.person)?.name ?? "Thành viên"} · {dateLabel(g.day)} ·{" "}
                {timeLabel(g.minute)} – {timeLabel(g.minute + g.minutes)}
              </button>
            ))}
          </div>
        )}
        {b.owner && !isLocked(b) && b.scores.length > 0 && (
          <button
            className={btn}
            onClick={() =>
              c.save(
                "lock",
                { person: c.me },
                "Chốt điểm cả công ty cho tuần chứa ngày " +
                  dateLabel(b.day) +
                  "? Chỉ chốt sau hạn giải trình. Không thể sửa điểm tuần sau đó." +
                  (b.pending_gaps?.length
                    ? ` Còn ${b.pending_gaps.length} giải thích chờ duyệt. Sau khi chốt sẽ không thể duyệt hoặc từ chối. Bạn vẫn muốn chốt?`
                    : ""),
              )
            }
          >
            Chốt điểm tuần của cả công ty
          </button>
        )}
      </section>
      {b.scores.map((x) => (
        <Score key={x.day} s={x} c={c} see={see} />
      ))}
    </>
  );
}
