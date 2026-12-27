import { CrewPlayback, useLocalMedia, voiceTag } from "./CrewAudio";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { dateLabel, flagLabels, settings, toggle, vnToday, workRPC, type Book } from "@/lib/workBook";
import { box, btn, input, muted, primary, type Controls } from "./bookControls";

function Flags({ data, controls: c }: { data: z.infer<typeof settings>; controls: Controls }) {
  const [flags, setFlags] = useState(data.settings.flags);
  const [mode, setMode] = useState(data.settings.decor_mode ?? ""),
    [person, setPerson] = useState(data.settings.decor_user_id ?? ""),
    [limit, setLimit] = useState(data.settings.decor_capacity_per_person_day);
  const valid = (!flags.decor || !!mode) && (mode !== "SINGLE" || !!person);
  if (!data.can_edit) return null;
  return (
    <section className={box}>
      <h2 className="text-lg font-bold">Nguồn việc</h2>
      <p className={muted}>
        Bật Tự sinh việc cùng nguồn muốn dùng. Đợt đầu có thể tạo nhiều việc. Chọn người phụ trách trước
        khi lưu.
      </p>
      <Link to="/my-day/team" className="block font-semibold text-teal-800 underline">
        Phân công theo toà và đội vệ sinh →
      </Link>
      <div className="grid gap-x-2 sm:grid-cols-2">
        {Object.entries(flagLabels).map(([k, v]) => (
          <label key={k} className="flex min-h-12 items-center gap-3 border-b">
            <input
              type="checkbox"
              className="size-5 shrink-0 accent-teal-700"
              checked={!!flags[k]}
              onChange={(e) => setFlags({ ...flags, [k]: e.target.checked })}
            />
            {v}
          </label>
        ))}
      </div>
      <label className="block">
        Phân công decor
        <select className={input} value={mode} onChange={(e) => setMode(e.target.value)}>
          <option value="">Chưa thiết lập</option>
          <option value="BUILDING_MANAGER">Theo quản lý toà</option>
          <option value="SINGLE">Một người cho mọi toà</option>
        </select>
      </label>
      {mode === "SINGLE" && (
        <select
          aria-label="Người decor"
          className={input}
          value={person}
          onChange={(e) => setPerson(e.target.value)}
        >
          <option value="">Chọn người</option>
          {c.book.people
            .filter((p) => !p.boss)
            .map((p) => (
              <option value={p.id} key={p.id}>
                {p.name}
              </option>
            ))}
        </select>
      )}
      <label className="block">
        Số phòng decor mỗi ngày
        <select className={input} value={limit} onChange={(e) => setLimit(Number(e.target.value))}>
          <option>2</option>
          <option>3</option>
        </select>
      </label>
      <button
        className={primary}
        disabled={!valid}
        onClick={() =>
          c.run("Áp dụng nguồn việc vừa chọn cho công ty?", () =>
            workRPC("set_org_work_settings_v1", {
              p_org: c.org,
              p_expected_version: data.version,
              p_patch: {
                flags,
                decor_mode: mode || null,
                decor_user_id: mode === "SINGLE" ? person : null,
                decor_capacity_per_person_day: limit,
              },
            }),
          )
        }
      >
        Lưu nguồn việc
      </button>
    </section>
  );
}
const standardLabels: Record<string, [string, number]> = {
  kiem_tra_nha: ["Kiểm tra nhà", 20],
  sua_chua: ["Sửa chữa", 45],
  nhan_phong: ["Nhận phòng", 45],
  tam_tru: ["Tạm trú", 15],
  hoi_gia_han: ["Gia hạn", 10],
  ve_sinh: ["Vệ sinh", 120],
  decor: ["Decor", 120],
};
const times = (from: number, to: number) =>
  Array.from({ length: 1 + (to - from) / 15 }, (_, i) => from + i * 15).map((m) => (
    <option key={m} value={m}>
      {Math.floor(m / 60)}h{String(m % 60).padStart(2, "0")}
    </option>
  ));
const modes: Record<string, string> = { trial: "Thử tính", off: "Tắt", live: "Tính thật" };
function Rules({ c }: { c: Controls }) {
  const rule = c.book.rules[0];
  const [starts, startAt] = useState(rule?.starts ?? 540),
    [ends, endAt] = useState(rule?.ends ?? 1020);
  const [standards, setStandards] = useState<Record<string, number>>(rule?.standards ?? {});
  const [people, setPeople] = useState(rule?.people ?? []),
    [choice, setChoice] = useState("trial"),
    [threshold, setThreshold] = useState(rule?.threshold ?? 60),
    [confirmed, setConfirmed] = useState(false);
  const min = [vnToday(), rule?.first_day ?? "", choice === "live" ? "2027-03-01" : "2027-01-25"]
    .sort()
    .at(-1)!;
  const [day, setDay] = useState(min);
  const live = choice === "live";
  return (
    <section className={box}>
      <h2 className="text-lg font-bold">Chấm ngày và lương cứng</h2>
      <p className={muted}>
        Kế hoạch thử từ 25/01 đến 28/02/2027. Thử tính chỉ để so sánh. Tính thật cần phiên bản riêng từ
        đầu tháng, sớm nhất 01/03/2027.
      </p>
      {c.book.rules.map((x) => (
        <p key={x.rev} className="rounded-lg bg-slate-100 p-2">
          {dateLabel(x.first_day)} · {modes[x.mode]} · {x.people.length} người · {x.threshold} phút
        </p>
      ))}
      <label className="block">
        Phiên bản mới
        <select
          className={input}
          value={choice}
          onChange={(e) => {
            setChoice(e.target.value);
            setConfirmed(false);
          }}
        >
          {Object.entries(modes).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </label>
      <label className="block">
        Bắt đầu
        <input
          type="date"
          className={input}
          min={min}
          value={day}
          onChange={(e) => setDay(e.target.value)}
        />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label>
          Vào ca
          <select className={input} value={starts} onChange={(e) => startAt(Number(e.target.value))}>
            {times(360, 720)}
          </select>
        </label>
        <label>
          Hết ca
          <select className={input} value={ends} onChange={(e) => endAt(Number(e.target.value))}>
            {times(870, 1260)}
          </select>
        </label>
      </div>
      <details>
        <summary className="min-h-11 cursor-pointer font-semibold">
          Thời gian chuẩn theo loại việc
        </summary>
        <p className={muted}>Dùng để xếp việc và báo cáo, tính theo phút.</p>
        <div className="grid grid-cols-2 gap-3">
          {Object.entries(standardLabels).map(([key, [label, value]]) => (
            <label key={key}>
              {label}
              <input
                type="number"
                min={1}
                max={480}
                className={input}
                value={standards[key] ?? value}
                onChange={(e) => setStandards({ ...standards, [key]: Number(e.target.value) })}
              />
            </label>
          ))}
        </div>
      </details>
      <label className="block">
        Hỏi khi trống bao nhiêu phút (30 – 120)
        <input
          className={input}
          type="number"
          min={30}
          max={120}
          value={threshold}
          onChange={(e) => setThreshold(Number(e.target.value))}
        />
      </label>
      {choice !== "off" &&
        c.book.people
          .filter((x) => !x.boss)
          .map((x) => (
            <label key={x.id} className="flex min-h-11 items-center gap-3">
              <input
                type="checkbox"
                className="size-5"
                checked={people.includes(x.id)}
                onChange={() => setPeople(toggle(people, x.id))}
              />
              {x.name}
            </label>
          ))}
      {live && (
        <label className="flex gap-3 text-red-800">
          <input
            className="size-6 shrink-0"
            type="checkbox"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
          />
          Tôi xác nhận thay đổi cách tính lương cứng và chuỗi ngày công cho những người đã chọn.
        </label>
      )}
      <button
        className={primary}
        disabled={
          day < min ||
          threshold < 30 ||
          threshold > 120 ||
          ends - starts < 300 ||
          Object.values(standards).some((t) => !Number.isInteger(t) || t < 1 || t > 480) ||
          !Number.isInteger(threshold) ||
          (choice !== "off" && !people.length) ||
          (live && (!confirmed || !day.endsWith("-01") || day <= vnToday()))
        }
        onClick={() =>
          c.save(
            "rules",
            {
              day,
              choice,
              people: choice === "off" ? [] : people,
              threshold,
              starts,
              ends,
              standards,
              rev: rule?.rev ?? 0,
              confirmed,
              person: c.me,
            },
            "Lưu " + modes[choice] + " từ " + dateLabel(day) + "?",
          )
        }
      >
        Lưu phiên bản
      </button>
    </section>
  );
}
export function WorkSettings({ c }: { c: Controls }) {
  const q = useQuery({
    queryKey: ["book-settings", c.org, c.me],
    queryFn: async () => settings.parse(await workRPC("get_org_work_settings_v1", { p_org: c.org })),
    retry: false,
  });
  return (
    <>
      <Link to="/my-day/ai?tab=settings" className={btn}>
        Gán nick Zalo và cài đặt AI →
      </Link>
      {q.data ? (
        <Flags controls={c} key={q.data.version} data={q.data} />
      ) : (
        <p>{q.isError ? "Chưa đọc được cài đặt." : "Đang tải…"}</p>
      )}
      <Rules c={c} key={c.book.rules[0]?.rev ?? 0} />
    </>
  );
}
function Crew({ c, item }: { c: Controls; item: Book["crews"][number] }) {
  const [url, setUrl] = useState(""),
    [copied, setCopied] = useState(false);
  const change = (issue: boolean) =>
    c.run(
      (issue ? "Cấp link 30 ngày và vô hiệu link cũ của " : "Thu hồi link của ") + item.name + "?",
      async () => {
        const value = await workRPC("crew_link_v1", { p_org: c.org, p_crew: item.id, p_issue: issue });
        setCopied(false);
        setUrl(
          issue
            ? location.origin + "/vs#" + z.object({ token: z.string().length(72) }).parse(value).token
            : "",
        );
      },
    );
  return (
    <div className="space-y-2 border-t py-3">
      <b>{item.name}</b>
      <p className={muted}>{item.expires ? "Hết hạn " + dateLabel(item.expires) : "Chưa cấp link"}</p>
      <button className={btn} onClick={() => change(true)}>
        Cấp link
      </button>{" "}
      {item.expires && (
        <button className={btn} onClick={() => change(false)}>
          Thu hồi
        </button>
      )}
      {url && (
        <>
          <input
            readOnly
            aria-label="Link đội vệ sinh"
            value={url}
            className={input}
            onFocus={(e) => e.target.select()}
          />
          <button
            className={btn}
            onClick={() =>
              void navigator.clipboard
                ?.writeText(url)
                .then(() => setCopied(true))
                .catch(() => setCopied(false))
            }
          >
            {copied ? "Đã sao chép" : "Sao chép"}
          </button>
        </>
      )}
    </div>
  );
}
function CrewVoiceReport({ name }: { name: string }) {
  const [file, setFile] = useState<Blob>();
  const [status, setStatus] = useState<"idle" | "loading" | "failed">("idle");
  const url = useLocalMedia(file);
  if (url) return <div className="flex flex-wrap gap-2"><CrewPlayback url={url} /></div>;
  return <button type="button" className={btn} disabled={status === "loading"} onClick={async () => {
    setStatus("loading");
    try {
      const {data,error} = await supabase.storage.from("cleaning-evidence").download(name + ".voice");
      if(error || !data) throw Error();
      setFile(data);
      setStatus("idle");
    } catch {
      setStatus("failed");
    }
  }}>{status==="loading"?"Đang tải ghi âm…":status==="failed"?"Tải lại ghi âm":"Mở ghi âm báo hư"}</button>;
}
function Photo({ item }: { item: Book["photos"][number] }) {
  const [url, setUrl] = useState(""),
    [error, setError] = useState(false);
  return (
    <div className="space-y-2 border-t py-3">
      <b>
        {item.action === "issue" ? "Báo hư" : "Đã dọn"} · {item.title}
      </b>
      <p>
        {dateLabel(item.date)} {item.note?.replace(voiceTag, "").trim()}
      </p>
      {item.action === "issue" && item.note?.endsWith(voiceTag) && <CrewVoiceReport name={item.name} />}
      {url ? (
        <img
          referrerPolicy="no-referrer"
          className="max-h-96 rounded-xl"
          src={url}
          alt="Ảnh vệ sinh"
          onError={() => {
            setUrl("");
            setError(true);
          }}
        />
      ) : (
        <button
          className={btn}
          onClick={async () => {
            const { data } = await supabase.storage
              .from("cleaning-evidence")
              .createSignedUrl(item.name, 120);
            if (data) setUrl(data.signedUrl);
            else setError(true);
          }}
        >
          {error ? "Thử lại" : "Xem ảnh"}
        </button>
      )}
    </div>
  );
}
export function CrewSection({ c }: { c: Controls }) {
  const [params] = useSearchParams();
  const exit = params.get("exit");
  const review = useRef<HTMLElement>(null);
  useEffect(() => {
    if (exit) review.current?.scrollIntoView?.({ block: "start" });
  }, [exit]);
  const exits = exit ? c.book.exits.filter(item => item.id === exit) : c.book.exits;
  return (
    <>
      <section className={box}>
        <h2 className="text-lg font-bold">Đội vệ sinh</h2>
        <p className={muted}>
          Mỗi đội dùng một link riêng. Chỉ sao chép được ngay khi cấp. Ai có link đều có thể báo dọn cho
          đội này.
        </p>
        {!c.book.crews.length && <p>Chưa có đội vệ sinh.</p>}
        {c.book.crews.map((x) => (
          <Crew key={x.id} c={c} item={x} />
        ))}
      </section>
      <section className={box}>
        <h2 className="font-bold">Ảnh và ghi âm trong 7 ngày</h2>
        {!c.book.photos.length && <p>Chưa nhận ảnh.</p>}
        {c.book.photos.map((x) => (
          <Photo key={x.name} item={x} />
        ))}
      </section>
      <section className={box} ref={review}>
        <h2 className="font-bold">Kiểm tra thanh lý nhầm</h2>
        <p className={muted}>
          Chỉ có thể khôi phục khi phòng, hợp đồng và các việc liên quan còn đủ điều kiện.
        </p>
        {exit && !exits.length && <p role="status">Hồ sơ này không còn trong danh sách kiểm tra. Hãy mở lại hợp đồng để đối chiếu.</p>}
        {exit && <Link to="/my-day/so-ngay?tab=crews" className="text-sm text-teal-800 underline">Xem tất cả hồ sơ</Link>}
        {exits.map((x) => (
          <div key={x.id} className="flex flex-wrap items-center justify-between gap-2 border-t py-2">
            {x.title} · {x.day && dateLabel(x.day)}
            <button
              className={btn}
              onClick={() => {
                const reason = window.prompt("Nhập lý do huỷ thanh lý")?.trim();
                if (reason)
                  c.run("Huỷ thanh lý " + x.title + " và khôi phục trạng thái cũ?", () =>
                    workRPC("cancel_contract_exit_case_v1", {
                      p_case: x.id,
                      p_expected_version: x.version,
                      p_reason: reason,
                    }),
                  );
              }}
            >
              Huỷ thanh lý nhầm
            </button>
          </div>
        ))}
      </section>
    </>
  );
}
