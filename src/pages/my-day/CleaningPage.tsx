import { holdUploadScreen } from '@/lib/storage/uploadScreen';
import { listPhotos, purgePhotos, removePhotos, savePhotos, type CrewPhoto } from '@/lib/storage/photoStore';
import { compressImage } from "@/lib/imageCompress";
import { patientUploadDeadlineMs, UploadTimeoutError } from "@/lib/uploadDeadline";
import { useEffect, useRef, useState } from "react";
import { crewAction as call, vnToday } from "@/lib/workBook";
import {
  ArrowLeft,
  Building2,
  CalendarClock,
  CalendarDays,
  Camera,
  CheckCircle2,
  Images,
  RefreshCw,
  Send,
  Trash2,
  Wrench,
} from "lucide-react";
import { CrewRecorder, useLocalMedia, voiceTag } from "@/components/my-day/CrewAudio";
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
  const image = await compressImage(file, { reencodeJpeg: true, quality: 0.83, targetBytes: 420 * 1024 });
  if (image === file || !image.size || image.type !== "image/jpeg" || image.size > 5 * 1024 * 1024) throw Error();
  return image;
}

// Edge cấp đường dẫn mới cho từng lượt. Giữ ảnh và ghi âm trong biểu mẫu, không tự gửi lần hai.
async function uploadCleaning(body: Blob | FormData, headers: Record<string, string>, bytes: number) {
  const controller = new AbortController();
  const ms = patientUploadDeadlineMs(bytes);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new UploadTimeoutError(ms));
    }, ms);
  });
  try {
    return await Promise.race([
      supabase.functions.invoke("cleaning-portal-upload", { body, headers, signal: controller.signal }),
      deadline,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const days = ["Chủ nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy"];
export function crewDate(value: string) {
  const d = new Date(value.slice(0, 10) + "T00:00:00Z");
  return Number.isNaN(d.getTime())
    ? "Chưa có ngày"
    : days[d.getUTCDay()] + ", ngày " + d.getUTCDate() + " tháng " + (d.getUTCMonth() + 1);
}
type Draft = { photo?: File; voice?: Blob; note: string; upload?: { path: string; at: number }; waiting?: boolean };
async function crewScope(token: string, job: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return 'crew:' + Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('') + ':' + job;
}
const empty = (): Draft => ({ note: "" });
const action =
  "inline-flex min-h-16 w-full items-center justify-center gap-2 rounded-2xl px-3 py-3 text-xl font-bold leading-tight disabled:opacity-60";
function Room({ token, item, refresh }: { token: string; item: Work; refresh: (s: string) => void }) {
  const [issue, setIssue] = useState(false);
  const [clean, setClean] = useState<Draft>(empty);
  const [damage, setDamage] = useState<Draft>(empty);
  const value = issue ? damage : clean, update = issue ? setDamage : setClean;
  const [busy, setBusy] = useState(false), [recording, setRecording] = useState(false);
  const [error, setError] = useState("");
  const camera = useRef<HTMLInputElement>(null), gallery = useRef<HTMLInputElement>(null);
  const [notice, setNotice] = useState('');
  const touched = useRef(false);
  const writes = useRef(Promise.resolve());
  const remember = (draft: Draft, state: 'draft' | 'waiting' | 'uploading' | 'submitted') => {
    const mode = issue ? ':issue' : ':clean';
    writes.current = writes.current.then(async () => {
      const owner = await crewScope(token, item.id);
      const id = owner + mode;
      if (!draft.photo) { await removePhotos([id]); return; }
      await savePhotos([{
        kind: 'crew', id, owner, createdAt: Date.now(), file: draft.photo, voice: draft.voice,
        note: draft.note, upload: draft.upload, submitted: state === 'submitted',
        confirmed: state === 'waiting', uploading: state === 'uploading',
      }]);
    }).catch(() => setNotice('Không giữ được ảnh tạm trên máy. Hãy giữ màn hình này mở khi gửi.'));
    return writes.current;
  };
  useEffect(() => {
    let live = true;
    void crewScope(token, item.id).then(listPhotos).then(items => {
      if (!live || touched.current) return;
      const drafts = items.filter((row): row is CrewPhoto => row.kind === 'crew');
      const latest = drafts.sort((a, b) => b.createdAt - a.createdAt)[0];
      if (!latest) return;
      for (const row of drafts) {
        const restore = row.id.endsWith(':issue') ? setDamage : setClean;
        restore({ photo: row.file, note: row.note, voice: row.voice, upload: row.upload, waiting: row.confirmed });
      }
      setIssue(latest.id.endsWith(':issue'));
      setNotice(latest.submitted ? 'Đã giữ lại ảnh. Kiểm tra với quản lý trước khi gửi lại.'
        : latest.uploading ? 'Đã giữ lại ảnh nhưng chưa nhận được xác nhận tải. Kiểm tra trước khi gửi lại.'
        : 'Đã khôi phục ảnh của phòng này. Kiểm tra trước khi xác nhận.');
    }).catch(() => { if (live) setNotice('Máy chưa đọc được ảnh tạm. Hãy giữ trang mở trong khi gửi.'); });
    return () => { live = false; };
  }, [token, item.id]);
  const confirm = useRef<HTMLDialogElement>(null), top = useRef<HTMLElement>(null);
  const preview = useLocalMedia(value.photo);
  const today = vnToday();
  const canSend = !!value.photo && (!issue || !!value.voice || value.note.trim().length >= 2);
  const verb = issue ? "Gửi báo hư" : "Xác nhận đã dọn";
  const changeMode = (next: boolean) => {
    touched.current = true;
    setIssue(next);
    setError("");
    top.current?.scrollIntoView?.({ block: "start" });
  };
  function choose(input: HTMLInputElement) {
    const chosen = input.files?.[0];
    input.value = "";
    if (!chosen) return;
    if (!chosen.type.startsWith("image/") || chosen.size > 20 * 1024 * 1024) {
      setError("Hãy chọn ảnh dưới 20 MB hoặc chụp ảnh khác.");
      return;
    }
    setError("");
    touched.current = true;
    setNotice('');
    const next = { ...value, photo: chosen, upload: undefined, waiting: false };
    update(next);
    void remember(next, 'draft');
  }
  const sending = useRef(false);
  async function send(onlyPhoto = false) {
    confirm.current?.close();
    if (!canSend || !value.photo || sending.current || recording) return;
    sending.current = true;
    setBusy(true);
    setError("");
    let submitted = false;
    const release = holdUploadScreen();
    try {
      if (!navigator.onLine) {
        await remember(value, 'waiting');
        update(old => ({ ...old, waiting: true }));
        setNotice('Đang chờ có mạng để tải ảnh. Khi tải xong cần xác nhận lại.');
        return;
      }
      update(old => ({ ...old, waiting: false }));
      await remember(value, 'waiting');
      let saved = value.upload;
      if (!saved || Date.now() - saved.at > 13 * 60 * 1000) {
        let photo: Blob;
        try {
          photo = await jpeg(value.photo);
        } catch {
          setError("Không đọc được ảnh. Xin chụp lại hoặc chọn ảnh khác.");
          return;
        }
        const headers: Record<string, string> = { "x-crew-job": item.id, "x-crew-link": token };
        let body: Blob | FormData = photo;
        if (issue && value.voice) {
          body = new FormData();
          body.append("photo", photo, "phong.jpg");
          body.append("voice", value.voice, "bao-hu");
        } else headers["Content-Type"] = "image/jpeg";
        await remember(value, 'uploading');
        const response = await uploadCleaning(body, headers, photo.size + (value.voice?.size ?? 0));
        if (response.error) throw Error();
        saved = { path: z.object({ path: z.string().regex(/^[a-f0-9-]{36}\/[a-f0-9-]{36}\.jpg$/i) }).parse(response.data).path, at: Date.now() };
        update((old) => ({ ...old, upload: saved }));
      }
      await remember({ ...value, upload: saved }, onlyPhoto ? 'draft' : 'submitted');
      if (onlyPhoto) {
        setNotice('Đã tải lại ảnh. Kiểm tra và xác nhận để gửi.');
        return;
      }
      const note = [value.note.trim(), value.voice ? voiceTag : ""].filter(Boolean).join(" ");
      submitted = true;
      z.object({ ok: z.literal(true) }).parse(
        await call(token, issue ? "issue" : "finish", item.id, saved.path, issue ? note : undefined),
      );
      await remember(empty(), 'draft');
      setNotice('');
      if (issue) {
        setDamage(empty());
        setIssue(false);
      } else setClean(empty());
      refresh((issue ? "Đã báo hư phòng " : "Đã dọn phòng ") + item.room + " · Tòa " + item.building);
    } catch {
      setError(submitted
        ? "Chưa xác nhận được kết quả. Kiểm tra với quản lý trước khi gửi lại."
        : "Chưa tải xong. Ảnh và ghi âm vẫn được giữ ở đây. Kiểm tra mạng rồi bấm gửi lại.");
    } finally {
      release();
      sending.current = false;
      setBusy(false);
    }
  }

  const sendOnReconnect = useRef(send);
  useEffect(() => { sendOnReconnect.current = send; });
  useEffect(() => {
    if (!value.waiting || !canSend || busy) return;
    const resume = () => { if (navigator.onLine && document.visibilityState === 'visible') void sendOnReconnect.current(true); };
    window.addEventListener('online', resume);
    document.addEventListener('visibilitychange', resume);
    resume();
    return () => {
      window.removeEventListener('online', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [value.waiting, canSend, busy, issue]);

  return (
    <article
      ref={top}
      className={"scroll-mt-3 overflow-hidden rounded-[26px] border-2 bg-white shadow-[0_5px_16px_rgba(10,50,55,0.09)] " +
        (issue ? "border-orange-400" : "border-teal-700/25")}
    >
      <div
        className={"space-y-2 border-b px-5 py-4 " +
          (issue ? "border-orange-200 bg-orange-50" : "border-teal-100 bg-teal-50")}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-2 break-all text-xl font-bold">
            <Building2 aria-hidden /> Tòa {item.building}
          </span>
          {item.due && item.due <= today && (
            <span
              className={"rounded-xl px-3 py-1 font-bold text-white " +
                (item.due === today ? "bg-teal-800" : "bg-red-700")}
            >
              {item.due === today ? "Hôm nay" : "Quá hạn"}
            </span>
          )}
        </div>
        <h3 className="break-words text-[36px] font-extrabold leading-tight tracking-tight text-slate-950">
          Phòng {item.room}
        </h3>
        <p className="flex items-start gap-2 font-semibold">
          <CalendarDays className="mt-0.5 shrink-0" aria-hidden />
          {item.due ? crewDate(item.due) : "Chưa hẹn ngày dọn"}
        </p>
      </div>
      <fieldset disabled={busy} className="min-w-0 space-y-4 p-4">
        {issue
          ? (
            <div className="space-y-2">
              <button
                type="button"
                disabled={recording}
                className="flex min-h-12 items-center gap-1 font-bold text-teal-800"
                onClick={() => changeMode(false)}
              >
                <ArrowLeft /> Về phần dọn phòng
              </button>
              <h4 className="flex items-center gap-2 text-2xl font-extrabold text-orange-900">
                <Wrench /> Báo món hư cần sửa
              </h4>
              <p>Chụp rõ chỗ bị hư, rồi ghi âm hoặc viết lời nhắn.</p>
            </div>
          )
          : <p className="font-semibold">Dọn xong, gửi ảnh phòng ở đây.</p>}
        {notice && <p role="status" className="rounded-xl bg-teal-50 p-3 text-sm text-teal-900">{notice}</p>}
        {preview && (
          <div className="space-y-2">
            <img
              src={preview}
              className="max-h-64 w-full rounded-2xl bg-slate-100 object-contain"
              alt={issue ? "Ảnh món hư" : "Ảnh phòng đã dọn"}
            />
            <button
              type="button"
              disabled={recording}
              className="flex min-h-12 items-center gap-2 font-bold text-red-800"
              onClick={() => {
                touched.current = true;
                update(old => ({ ...old, photo: undefined, upload: undefined, waiting: false }));
                setNotice('');
                void remember(empty(), 'draft');
              }}
            >
              <Trash2 size={22} /> Bỏ ảnh này
            </button>
          </div>
        )}
        <input
          hidden
          ref={camera}
          type="file"
          accept="image/*"
          capture="environment"
          aria-label="Máy ảnh"
          onChange={(e) => choose(e.currentTarget)}
        />
        <input
          hidden
          ref={gallery}
          type="file"
          accept="image/*"
          aria-label="Thư viện ảnh"
          onChange={(e) => choose(e.currentTarget)}
        />
        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            disabled={recording}
            onClick={() => camera.current?.click()}
            className={action + " flex-col bg-teal-800 text-white"}
          >
            <Camera size={33} aria-hidden />Chụp Ảnh
          </button>
          <button
            type="button"
            disabled={recording}
            onClick={() => gallery.current?.click()}
            className={action + " flex-col border-2 border-teal-700 bg-teal-50 text-teal-900"}
          >
            <Images size={33} aria-hidden />Chọn Ảnh
          </button>
        </div>
        <p className="text-slate-600">Tránh chụp người và giấy tờ.</p>
        {issue && (
          <div className="space-y-3 rounded-2xl bg-orange-50 p-3">
            <p className="text-xl font-bold">Nói món gì bị hư</p>
            <p>Ghi âm tối đa 1 phút. Có thể nghe lại trước khi gửi.</p>
            <CrewRecorder
              voice={value.voice}
              onChange={voice => {
                const next = { ...damage, voice, upload: undefined, waiting: false };
                setDamage(next);
                if (next.photo) void remember(next, 'draft');
              }}
              onBusy={setRecording}
            />
            <label className="block font-semibold">
              Hoặc viết lời nhắn
              <textarea
                disabled={recording}
                className="mt-2 block w-full resize-y rounded-xl border-2 border-orange-200 bg-white px-3 py-2 !text-lg font-normal placeholder:text-slate-500"
                placeholder="Ví dụ, vòi nước bị rò"
                rows={2}
                maxLength={380}
                value={value.note}
                onChange={(e) => {
                  const note = e.target.value;
                  setDamage((old) => ({ ...old, note }));
                }}
              />
            </label>
            {value.voice && !value.photo && <p>Thêm ảnh món hư để gửi.</p>}
          </div>
        )}
        {error && <p role="alert" className="rounded-xl bg-red-50 p-3 font-bold text-red-800">{error}</p>}
        {(issue || value.photo) && (
          <button
            type="button"
            disabled={!canSend || recording || busy}
            onClick={() => confirm.current?.showModal()}
            className={action + (issue ? " bg-orange-800" : " bg-teal-800") + " text-white"}
          >
            {issue ? <Send /> : <CheckCircle2 />}
            {busy ? "Đang gửi…" : verb}
          </button>
        )}
        {!issue && (
          <div className="border-t-2 border-slate-100 pt-4">
            <button
              type="button"
              className={action + " border-2 border-orange-300 bg-orange-50 text-orange-900"}
              onClick={() => changeMode(true)}
            >
              <Wrench className="shrink-0" aria-hidden /> Báo món hư cần sửa
            </button>
          </div>
        )}
      </fieldset>
      <dialog
        ref={confirm}
        aria-label={verb}
        className="m-auto w-[92vw] max-w-md rounded-3xl p-6 text-lg text-slate-900 shadow-2xl backdrop:bg-slate-950/60"
      >
        <h3 className="text-2xl font-bold">{verb}?</h3>
        <p className="my-4 text-2xl font-semibold">Tòa {item.building} · Phòng {item.room}</p>
        {issue && <p className="mb-4">Sau khi báo hư, vẫn cần xác nhận khi đã dọn xong.</p>}
        <button type="button" className={action + " bg-teal-800 text-white"} onClick={() => void send()}>
          Đồng ý gửi
        </button>
        <button
          type="button"
          className={action + " mt-3 bg-slate-100"}
          onClick={() => confirm.current?.close()}
        >
          Quay lại
        </button>
      </dialog>
    </article>
  );
}

function CrewList({ token }: { token: string }) {
  useEffect(() => { void purgePhotos().catch(() => { /* Khi không có bộ nhớ, từng phòng hiển thị cảnh báo lưu tạm. */ }); }, []);
  const [items, setItems] = useState<Work[]>();
  const [future, setFuture] = useState<z.infer<typeof upcoming>>([]);
  const [error, setError] = useState(false), [futureError, setFutureError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(false);
    setFutureError(false);
    if (token.length !== 72) {
      setError(true);
      setLoading(false);
      return;
    }
    void call(token, "upcoming").then((result) => {
      if (active) setFuture(upcoming.parse(result));
    }).catch(() => {
      if (active) {
        setFuture([]);
        setFutureError(true);
      }
    });
    void call(token, "list").then((result) => {
      if (active) setItems(tasks.parse(result));
    }).catch(() => {
      if (active) {
        setItems(undefined);
        setError(true);
      }
    })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token, tick]);
  const refresh = (s: string) => {
    setMessage(s);
    setTick((t) => t + 1);
    window.scrollTo({ top: 0, behavior: "instant" });
  };
  const grouped = new Map<string, z.infer<typeof upcoming>>();
  for (const r of future) {
    const rows = grouped.get(r.due) ?? [];
    rows.push(r);
    grouped.set(r.due, rows);
  }
  return (
    <main lang="vi" className="min-h-screen bg-[#eef5f4] pb-12 text-[18px] leading-[1.5] text-slate-900">
      <header className="bg-[#064c47] text-white">
        <div className="mx-auto flex max-w-xl flex-wrap items-center justify-between gap-2 px-4 py-5">
          <h1 className="text-[28px] font-extrabold leading-tight">Đội vệ sinh</h1>
          <button
            className="flex min-h-12 items-center gap-2 rounded-2xl border border-teal-300/60 px-3 font-bold"
            disabled={loading}
            onClick={() =>
              refresh("")}
          >
            <RefreshCw size={21} aria-hidden className={loading ? "animate-spin" : ""} />Tải lại
          </button>
        </div>
      </header>
      <div className="mx-auto max-w-xl px-3.5 pt-5">
        {message && (
          <div
            role="status"
            className="mb-4 rounded-2xl border-2 border-teal-600 bg-teal-100 p-4 text-xl font-bold text-teal-950"
          >
            <CheckCircle2 size={28} className="mb-2" />
            {message}
            {message.startsWith("Đã báo hư") && (
              <p className="mt-1 text-lg font-medium">Dọn xong, nhớ gửi ảnh xác nhận.</p>
            )}
          </div>
        )}
        {error
          ? (
            <div role="alert" className="space-y-4 rounded-3xl border-2 border-orange-200 bg-white p-5">
              <h2 className="text-2xl font-bold">Chưa mở được danh sách</h2>
              <p>
                Kiểm tra mạng rồi bấm “Tải lại”. Nếu vẫn chưa mở được, hãy xin đường dẫn mới từ người phụ
                trách.
              </p>
            </div>
          )
          : !items
          ? <p role="status">Đang tải danh sách phòng…</p>
          : (
            <>
              <section aria-label="Phòng cần dọn">
                <h2 className="mb-4 flex flex-wrap items-center gap-3 text-[26px] font-extrabold leading-tight text-teal-950">
                  Phòng cần dọn{" "}
                  <span className="flex min-h-10 min-w-10 items-center justify-center rounded-2xl bg-teal-800 px-3 text-2xl text-white">
                    {items.length}
                  </span>
                </h2>
                {items.length
                  ? (
                    <div className="space-y-7">
                      {items.map((item) => (
                        <Room key={item.id} token={token} item={item} refresh={refresh} />
                      ))}
                    </div>
                  )
                  : (
                    <p className="rounded-3xl border-2 border-teal-100 bg-white p-5 text-xl font-semibold">
                      Hiện chưa có phòng cần dọn.
                    </p>
                  )}
              </section>
              {(future.length > 0 || futureError) && (
                <section aria-label="Sắp tới" className="mt-9 overflow-hidden rounded-[26px] border-2 border-indigo-200 bg-indigo-50">
                  <div className="space-y-2 bg-indigo-900 px-5 py-5 text-white">
                    <h2 className="flex items-center gap-3 text-[28px] font-extrabold">
                      <CalendarClock size={32} /> Sắp tới
                    </h2>
                    <p className="text-xl font-bold">Chờ giao phòng rồi mới dọn.</p>
                    <p>Lịch dự kiến trong 7 ngày.</p>
                  </div>
                  {futureError
                    ? <p className="p-4">Chưa xem được lịch. Xin bấm “Tải lại”.</p>
                    : (
                      <div className="space-y-6 px-3 pb-5 pt-4">
                        {Array.from(grouped, ([date, rows]) => (
                          <div key={date} className="space-y-3">
                            <h3 className="px-1 text-xl font-bold text-indigo-950">{crewDate(date)}</h3>
                            {rows.map((r, i) => (
                              <div
                                key={i}
                                className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border-2 border-indigo-200 bg-white px-4 py-4 text-indigo-950"
                              >
                                <strong className="break-all text-2xl font-extrabold">
                                  Phòng {r.room}
                                </strong>
                                <span className="break-all text-xl font-bold">Tòa {r.building}</span>
                              </div>
                            ))}
                          </div>
                        ))}
                      </div>
                    )}
                </section>
              )}
            </>
          )}
      </div>
    </main>
  );
}

export default function CleaningPage() {
  const [token, setToken] = useState(() => location.hash.slice(1));
  useEffect(() => {
    const change = () => setToken(location.hash.slice(1));
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  return <CrewList key={token} token={token} />;
}
