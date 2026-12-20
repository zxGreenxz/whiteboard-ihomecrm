import { useState } from "react";
import { Link } from "react-router-dom";
import { useContract } from "@/hooks/useContracts";
import { RenewDialog } from "@/components/contracts/RenewDialog";
import { MoveOutNoticeDialog } from "@/components/contracts/MoveOutNoticeDialog";
import { PostponeSheet } from "./PostponeSheet";
import {
  dateLabel,
  moveStop,
  selections,
  timeLeft,
  timeLabel,
  toggle,
  vnToday,
  workRPC,
  type WorkTask,
} from "@/lib/workBook";
import { box, btn, input, muted, primary, type Controls } from "./bookControls";
function Renewal({ task: t, c }: { task: WorkTask; c: Controls }) {
  const [mode, set] = useState(""),
    q = useContract(mode ? (t.reference ?? undefined) : undefined);
  const contract = q.data;
  const customer = contract?.contract_customers?.find((x) => x.is_representative)?.customer;
  const close = (open: boolean) => {
    if (!open) {
      set("");
      c.reload();
    }
  };
  if (!mode)
    return (
      <button className={btn} onClick={() => set("view")}>
        Liên hệ khách và xử lý
      </button>
    );
  if (q.isLoading) return <p>Đang đọc hợp đồng…</p>;
  if (
    !contract ||
    contract.id !== t.reference ||
    contract.end_date !== t.end ||
    !("organization_id" in contract) ||
    contract.organization_id !== c.org
  )
    return <p>Thông tin đã đổi hoặc chưa có quyền xem. Tải lại để kiểm tra.</p>;
  const phone = customer?.phone?.replace(/[^+0-9]/g, "");
  return (
    <div className="space-y-2">
      <p>
        {customer?.full_name ?? "Chưa có tên đại diện"}{" "}
        {phone && (
          <a className="font-semibold text-teal-800 underline" href={"tel:" + phone}>
            {phone}
          </a>
        )}
      </p>
      <button className={primary} onClick={() => set("yes")}>
        Gia hạn giữ giá
      </button>
      <button className={btn} onClick={() => set("no")}>
        Báo ngày trả
      </button>{" "}
      <button className={btn} onClick={() => set("later")}>
        Chưa trả lời · Dời
      </button>
      {mode === "yes" && <RenewDialog lockPrice open onOpenChange={close} contract={contract} />}
      {mode === "no" && (
        <MoveOutNoticeDialog
          open
          onOpenChange={close}
          contract={contract}
          roomLabel={[t.building, t.room].join(" · ")}
        />
      )}
      {mode === "later" && (
        <PostponeSheet
          jobId={t.id}
          title={t.title}
          open
          onClose={() => set("view")}
          onChanged={c.reload}
        />
      )}
    </div>
  );
}
const results: Record<string, string> = {
  ABANDONED: "Bỏ dở",
  POSTPONED: "Đã dời",
  DONE: "Xong",
  EXCLUDED: "Không tính",
};
const stages: Record<string, string> = {
  CLEAN: "Chờ vệ sinh",
  DECOR: "Đang decor",
  READY: "Sẵn sàng",
  OCCUPIED: "Đã ở",
};
function Job({ t, c }: { t: WorkTask; c: Controls }) {
  const self = c.me === c.book.person && !t.result;
  const answer = (needed: boolean) =>
    c.run((needed ? "Cần dọn " : "Không cần dọn ") + t.title + "?", () =>
      workRPC("decide_turnover_clean_v1", {
        p_job: t.id,
        p_needed: needed,
        p_expected_updated_at: t.updated,
      }),
    );
  return (
    <article className="space-y-2 border-t py-3">
      <p className="font-semibold">{t.title}</p>
      <p className={muted}>
        {t.result
          ? results[t.result]
          : t.deadline
            ? "Hạn " + new Date(t.deadline).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" })
            : "Chưa có hạn"}
        {t.end && " · Hết hợp đồng " + dateLabel(t.end)}
        {t.stage && " · " + (stages[t.stage] ?? "")}
      </p>
      {self && t.source === "ASK_CLEAN_PASS" && (
        <div className="flex flex-wrap gap-2">
          <button className={btn} onClick={() => answer(true)}>
            Cần dọn
          </button>
          <button className={btn} onClick={() => answer(false)}>
            Không cần dọn
          </button>
        </div>
      )}
      {self && (t.source === "RENEWAL_ASK" || t.source === "OVERDUE_CLOSE") && (
        <Renewal task={t} c={c} />
      )}
    </article>
  );
}
function Route({ c }: { c: Controls }) {
  const { book: b } = c;
  const [order, set] = useState(() => selections(b.tasks, b.day)),
    [note, reason] = useState("");
  const [night, choose] = useState(b.evening?.buildings ?? []);
  return (
    <>
      {order.length > 1 && (
        <section className={box}>
          <h2 className="font-bold">Thứ tự ghé toà</h2>
          {order.map((id, i) => (
            <div key={id} className="flex items-center gap-2">
              <span className="flex-1">
                {i + 1}. {b.buildings.find((x) => x.id === id)?.name}
              </span>
              <button
                className={btn}
                aria-label="Lên"
                disabled={!i}
                onClick={() => set(moveStop(order, i, -1))}
              >
                ↑
              </button>
              <button
                className={btn}
                aria-label="Xuống"
                disabled={i === order.length - 1}
                onClick={() => set(moveStop(order, i, 1))}
              >
                ↓
              </button>
            </div>
          ))}
          <input
            className={input}
            placeholder="Lý do thay đổi tuyến"
            value={note}
            maxLength={500}
            onChange={(e) => reason(e.target.value)}
          />
          <button
            className={primary}
            disabled={!note.trim()}
            onClick={() => c.save("route", { buildings: order, note }, "Lưu thứ tự ghé toà hôm nay?")}
          >
            Lưu tuyến
          </button>
        </section>
      )}
      {b.enabled && (
        <details className={box}>
          <summary className="cursor-pointer font-bold">
            Tối nay đi thu {b.evening ? "· Đã đăng ký" : ""}
          </summary>
          <p className={muted}>
            Chọn toà trước {timeLabel(b.load.end - (b.evening ? 0 : 120))} để về sớm tối đa 2 giờ. Hệ thống đối chiếu mốc
            thu tối tại toà đã chọn.
          </p>
          {b.buildings.map((x) => (
            <label className="flex min-h-11 items-center gap-3" key={x.id}>
              <input
                className="size-5"
                type="checkbox"
                checked={night.includes(x.id)}
                onChange={() => choose(toggle(night, x.id))}
              />
              {x.name}
            </label>
          ))}
          <button
            className={primary}
            disabled={!night.length && !b.evening}
            onClick={() =>
              c.save(
                "evening",
                { buildings: night },
                night.length ? "Đăng ký thu tối tại các toà đã chọn?" : "Huỷ đăng ký thu tối?",
              )
            }
          >
            {night.length ? "Đăng ký thu tối" : "Huỷ đăng ký"}
          </button>
        </details>
      )}
    </>
  );
}
export function BookTasks({
  c,
  focus,
  select,
}: {
  c: Controls;
  focus: string | null;
  select: (id: string) => void;
}) {
  const b = c.book,
    items = b.tasks.filter((t) => t.source !== "RENEWAL_ASK"),
    last = b.tasks.filter((t) => t.source === "RENEWAL_ASK");
  const target = b.tasks.find((t) => t.id === focus);
  const list = (rows: WorkTask[]) =>
    rows.filter((t) => t !== target).map((t) => <Job key={t.id} t={t} c={c} />);
  return (
    <>
      {target && (
        <section className={box}>
          <h2 className="font-bold">Việc đang xem</h2>
          <Job t={target} c={c} />
        </section>
      )}
      {b.owner && (
        <section className={box}>
          <h2 className="font-bold">Khối lượng công việc</h2>
          <p className={muted}>
            Tính việc đến hạn trong ngày, quá hạn và không có hạn. Ca đã trừ giờ nghỉ, cộng 15 phút mỗi lần đổi toà. Việc tự tạo xong trong 5 phút
            được ghi riêng để đối chiếu.
          </p>
          {b.people
            .filter((x) => !x.boss)
            .map(({ id, name, load: v }) => (
              <button
                key={id}
                className="block w-full border-t py-3 text-left"
                onClick={() => select(id)}
              >
                <b>{name}</b> · {timeLeft(v.minutes, v)}
                <p className={muted}>
                  {v.done} xong · {v.delayed} dời · {v.open} mở · {v.quick} làm nhanh · {v.gap} phút
                  trống
                </p>
                {v.previous && (
                  <p className={muted}>
                    Hôm qua xong {v.previous.done}/{v.previous.jobs} · Bỏ dở {v.previous.abandoned}
                  </p>
                )}
              </button>
            ))}
          <Link className={btn} to="/my-day/team">
            Giao việc cho thành viên →
          </Link>
        </section>
      )}
      {b.person === c.me && b.day === vnToday() && (
        <Route c={c} key={JSON.stringify([selections(b.tasks, b.day), b.evening])} />
      )}
      <section className={box}>
        <h2 className="text-lg font-bold">
          {b.day === vnToday() ? "Việc đang mở" : "Kết quả công việc"}
        </h2>
        {!b.tasks.length && !b.calendar?.length && <p>Chưa có việc để hiển thị.</p>}
        {b.calendar?.map((item) => (
          <article key={item.id} className="border-t py-3">
            <p className="font-semibold">{item.title}</p>
            <p className={muted}>
              {item.returned ? "Cần xử lý tiếp" : "Lịch công việc"}
              {item.result ? " · " + results[item.result] : item.deadline &&
                " · " + new Date(item.deadline).toLocaleString("vi-VN", {timeZone: "Asia/Ho_Chi_Minh"})}
            </p>
          </article>
        ))}
        {list(items)}
        <Link className={btn} to="/my-day">
          Mở Hôm nay →
        </Link>
      </section>
      {last.some((t) => t !== target) && (
        <section className={box}>
          <h2 className="font-bold">Nhắn khách gia hạn</h2>
          {list(last)}
        </section>
      )}
    </>
  );
}
