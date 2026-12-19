import { useEffect, useState } from "react";
import { vnToday, dateLabel, crewAction as call } from "@/lib/workBook";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";

const tasks = z.array(
  z.object({
    id: z.string().uuid(),
    room: z.string(),
    building: z.string(),
    due: z.string().nullable(),
  }),
);
const upcoming = z.array(z.object({ building: z.string(), room: z.string(), due: z.string() }));
type Work = z.infer<typeof tasks>[number];

export async function jpeg(file: File) {
  if (!file.type.startsWith("image/") || file.size > 20 * 1024 * 1024) throw Error();
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const image = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.83),
    );
    if (!image || image.size > 5 * 1024 * 1024) throw Error();
    return image;
  } finally {
    bitmap.close();
  }
}

function Room({ token, item, refresh }: { token: string; item: Work; refresh: (s: string) => void }) {
  const [issue, setIssue] = useState(false),
    [note, setNote] = useState(""),
    [busy, setBusy] = useState(false),
    [file, setFile] = useState<File>(),
    [error, setError] = useState("");
  const [path, setPath] = useState("");
  async function send() {
    if (
      !file ||
      busy ||
      !window.confirm((issue ? "Báo hư " : "Xác nhận đã dọn ") + item.building + " · " + item.room + "?")
    )
      return;
    setBusy(true);
    setError("");
    try {
      let key = path;
      if (!key) {
        const blob = await jpeg(file);
        const response = await supabase.functions.invoke("cleaning-portal-upload", {
          body: blob,
          headers: { "x-crew-job": item.id, "x-crew-link": token, "Content-Type": "image/jpeg" },
        });
        if (response.error) throw Error();
        key = z.object({ path: z.string().min(1) }).parse(response.data).path;
        setPath(key);
      }
      z.object({ ok: z.literal(true) }).parse(
        await call(token, issue ? "issue" : "finish", item.id, key, issue ? note.trim() : undefined),
      );
      refresh((issue ? "Đã báo hư phòng " : "Đã dọn phòng ") + item.room);
    } catch {
      setError("Chưa xác nhận được. Kiểm tra mạng, chọn lại ảnh hoặc xin link mới rồi thử lại.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="space-y-3 rounded-2xl border bg-white p-4 shadow-sm">
      <h2 className="text-2xl font-bold">
        {item.building} · {item.room}
      </h2>
      <p>
        {item.due === vnToday() ? "Hạn hôm nay" : item.due ? "Hạn " + dateLabel(item.due) : "Chưa hẹn"}
      </p>
      <fieldset disabled={busy} className="space-y-4">
        <label className="flex min-h-12 items-center gap-2">
          <input
            className="size-6"
            checked={issue}
            type="checkbox"
            onChange={(e) => {
              setIssue(e.target.checked);
              setPath("");
            }}
          />
          Báo món hư cần sửa
        </label>
        {issue && (
          <textarea
            className="w-full rounded-xl border p-3"
            aria-label="Vướng mắc"
            placeholder="Mô tả món hư"
            maxLength={400}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        )}
        <label className="block rounded-xl bg-slate-100 p-3">
          Chụp ảnh phòng, tránh người và giấy tờ
          <input
            className="mt-2 block min-h-12 w-full text-base"
            type="file"
            accept="image/*"
            capture="environment"
            onChange={(e) => {
              setFile(e.currentTarget.files?.[0]);
              setPath("");
              setError("");
            }}
          />
        </label>
        {error && (
          <p role="alert" className="text-red-700">
            {error}
          </p>
        )}
        <button
          className="min-h-16 w-full rounded-xl bg-teal-800 text-xl font-bold text-white disabled:opacity-50"
          disabled={!file || busy || (issue && note.trim().length < 2)}
          onClick={() => void send()}
        >
          {busy ? "Đang gửi…" : issue ? "Gửi báo hư" : "Xác nhận đã dọn"}
        </button>
      </fieldset>
    </section>
  );
}

export default function CleaningPage() {
  const [token, setToken] = useState(() => location.hash.slice(1));
  const [future, setFuture] = useState<z.infer<typeof upcoming>>([]);
  const [items, setItems] = useState<Work[]>(),
    [error, setError] = useState(false),
    [message, setMessage] = useState(""),
    [tick, setTick] = useState(0);
  useEffect(() => {
    const change = () => {
      if (location.hash.slice(1) === token) return;
      setToken(location.hash.slice(1));
      setItems(undefined);
      setMessage("");
    };
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, [token]);
  useEffect(() => {
    let active = true;
    setError(false);
    setItems(undefined);
    if (token.length !== 72) {
      setError(true);
      return;
    }
    setFuture([]);
    void call(token, "upcoming")
      .then((x) => {
        if (active) setFuture(upcoming.parse(x));
      })
      .catch(() => {
        if (active) setFuture([]);
      });
    void call(token, "list")
      .then((value) => {
        if (active) setItems(tasks.parse(value));
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [tick, token]);
  const refresh = (s: string) => {
    setMessage(s);
    setTick((t) => t + 1);
  };
  return (
    <main className="min-h-screen bg-slate-50 text-lg text-slate-900">
      <div className="mx-auto max-w-lg space-y-4 p-4">
        <div className="flex items-center justify-between">
          <h1 className="text-2xl font-bold">Phòng cần dọn</h1>
          <button className="min-h-14 font-semibold text-teal-800" onClick={() => refresh("")}>
            Tải lại
          </button>
        </div>
        {message && (
          <p role="status" className="rounded-xl bg-teal-100 p-4">
            {message}
          </p>
        )}
        {error ? (
          <p role="alert">
            Không mở được danh sách. Kiểm tra mạng hoặc xin lại link từ người phụ trách.
          </p>
        ) : !items ? (
          <p>Đang tải…</p>
        ) : !items.length ? (
          <p>Hiện chưa có phòng cần dọn.</p>
        ) : (
          items.map((x) => <Room key={x.id} token={token} item={x} refresh={refresh} />)
        )}
        {!error && !!items && future.length > 0 && (
          <section className="space-y-2 rounded-xl bg-white p-4">
            <h2 className="text-xl font-semibold">Sắp tới</h2>
            <p className="text-base">Lịch dự kiến trong 7 ngày. Chờ giao phòng rồi mới dọn.</p>
            {future.map((x, i) => (
              <p className="border-t py-2" key={i}>
                {x.building} · {x.room} · {dateLabel(x.due)}
              </p>
            ))}
          </section>
        )}
      </div>
    </main>
  );
}
