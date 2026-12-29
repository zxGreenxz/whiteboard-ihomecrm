// Xong theo ảnh (đợt 2a, hình mẫu ViecChiTiet / Decor): việc máy giao hoặc loại việc có bước phải chụp đủ ảnh từng bước,
// tải ảnh vào đúng thư mục `<người chụp>/jobs/<việc>/`, rồi bấm «Xác nhận xong» ⇒ complete_job_v1. Máy chủ kiểm lại số ảnh,
// đường dẫn và phiên bản việc; câu từ chối của máy chủ hiện nguyên văn.
import { useState } from "react";
import { Camera, CheckCircle2, Loader2, Trash2 } from "lucide-react";
import JobCaptureCamera, { type JobCaptureBuilding, type JobCaptureResult } from "@/components/tasks/JobCaptureCamera";
import { StorageImage } from "@/components/ui/storage-image";
import { useCompleteJobV1 } from "@/hooks/staff-day/useJobRules";
import { scrollToNotice } from "@/lib/formErrors";
import { jobRuleReason } from "@/lib/friendlyError";
import {
  jobPhotoPath,
  photoSlots,
  photosMissing,
  serverRuleMessage,
  type JobFacts,
  type TakenPhoto,
} from "@/lib/jobRules";
import type { JobWithRelations } from "@/types/jobs";

const btn =
  "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-[10px] px-3 text-sm font-semibold disabled:opacity-50";

export default function JobStepCapture({
  job,
  facts,
  site,
  geofence,
  locked = false,
  onCompleted,
  onStale,
  onCancel,
  onBusyChange,
}: {
  job: JobWithRelations;
  facts: JobFacts;
  /** Toạ độ toà của việc, để đo khoảng cách lúc chụp. */
  site: JobCaptureBuilding | null | undefined;
  geofence: { enabled: boolean; radiusM: number } | undefined;
  /** Chưa chọn «Kiểm tra FULL luôn» hay «Để sau» ở đầu phiếu: chụp ảnh được, chưa bấm xong được. */
  locked?: boolean;
  /** Máy chủ đã nhận Xong: nơi gọi chạy thưởng + ngày công như đường cũ. */
  onCompleted: () => Promise<void>;
  /** PT409: việc vừa đổi ở nơi khác ⇒ đọc lại. */
  onStale: () => void;
  onCancel: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const complete = useCompleteJobV1();
  const slots = photoSlots(facts.job_type);
  // Ảnh chỉ tính cho toà lúc mở máy ảnh: chủ chuyển việc sang toà khác thì phải chụp lại.
  const place = facts.building_id ?? null;
  const [taken, setTaken] = useState<(TakenPhoto & { place: string | null })[]>([]);
  const photos = taken.filter((p) => p.place === place);
  const moved = taken.length > 0 && photos.length === 0;
  const [camera, setCamera] = useState<{ step: string | null; place: string | null; version: string } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [unknown, setUnknown] = useState(false);
  const missing = photosMissing(slots, photos);
  const busy = complete.isPending;

  const captured = (result: JobCaptureResult, stored: { path: string; url: string }) => {
    const { step, place: at } = camera ?? { step: null, place };
    setCamera(null);
    setMessage(null);
    setTaken((prev) => [
      ...prev,
      { ...stored, step, place: at, capturedAt: result.capturedAt, lat: result.lat, lng: result.lng },
    ]);
  };

  const confirm = async () => {
    if (busy || locked || missing > 0 || unknown) return;
    setMessage(null);
    onBusyChange(true);
    const last = [...photos].reverse().find((p) => p.lat !== null && p.lng !== null);
    try {
      await complete.mutateAsync({
        jobId: job.id,
        photos,
        lat: last?.lat ?? null,
        lng: last?.lng ?? null,
        expectedUpdatedAt: facts.updated_at,
      });
    } catch (error) {
      const code = String((error as { code?: unknown } | null)?.code ?? "");
      if (code === "PT409") onStale();
      if (code || jobRuleReason(error)) {
        setMessage(serverRuleMessage(error, "Chưa bấm Xong được."));
      } else {
        // Không có mã lỗi: có thể máy chủ đã nhận mà mạng rớt. Không cho bấm lại mù.
        setUnknown(true);
        setMessage(
          `Ảnh đã tải lên. Chưa xác nhận được kết quả bấm Xong việc ${job.code || job.title}. ` +
            "Tải lại danh sách xem việc đã xong chưa; không chụp lại chỉ vì chưa thấy phản hồi.",
        );
      }
      onBusyChange(false);
      return;
    }
    onBusyChange(false);
    await onCompleted();
  };

  return (
    <div className="flex flex-col gap-3">
      {(moved || message) && (
        <p key={moved ? "moved" : message} ref={scrollToNotice} role="alert" className="rounded-[10px] border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          {moved ? "Việc vừa chuyển sang tòa khác. Hãy chụp lại ảnh tại tòa mới." : message}
        </p>
      )}
      {slots.length === 0 ? (
        <p className="rounded-[10px] bg-slate-50 p-3 text-sm text-slate-700">
          Việc này chỉ cần bấm xác nhận, không cần ảnh.
        </p>
      ) : (
        <>
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-[15px] font-bold">Chụp ảnh bằng chứng</h3>
            <span className="text-xs font-semibold text-slate-600">
              {photos.length}/{slots.reduce((n, s) => n + s.need, 0)} ảnh
            </span>
          </div>
          <ol className="flex flex-col gap-2">
            {slots.map((slot, i) => {
              const mine = photos.filter((p) => p.step === slot.key);
              const enough = mine.length >= slot.need;
              return (
                <li key={slot.key ?? "anh"} className="rounded-xl border bg-white p-3">
                  <div className="flex items-center gap-2">
                    <span
                      className={
                        "grid size-7 shrink-0 place-items-center rounded-full text-xs font-bold " +
                        (enough ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-700")
                      }
                    >
                      {enough ? <CheckCircle2 className="size-4" aria-hidden="true" /> : i + 1}
                    </span>
                    <span className="min-w-0 flex-1 break-words text-sm font-semibold">{slot.label}</span>
                    <span className="shrink-0 text-xs text-slate-600">
                      {mine.length}/{slot.need} ảnh
                    </span>
                  </div>
                  {mine.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {mine.map((p) => (
                        <div key={p.path} className="relative">
                          <StorageImage value={p.url} alt={"Ảnh " + slot.label} className="size-16 rounded-lg object-cover" />
                          <button
                            type="button"
                            disabled={busy}
                            aria-label={"Bỏ ảnh này, chụp lại: " + slot.label}
                            onClick={() => setTaken((prev) => prev.filter((x) => x.path !== p.path))}
                            className="absolute -right-2 -top-2 grid size-11 place-items-center rounded-full"
                          >
                            <span className="grid size-6 place-items-center rounded-full bg-white shadow">
                              <Trash2 className="size-3.5 text-slate-700" aria-hidden="true" />
                            </span>
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  <button
                    type="button"
                    disabled={busy || unknown}
                    onClick={() => setCamera({ step: slot.key, place, version: facts.updated_at })}
                    className={btn + " mt-2 w-full border bg-white text-slate-900"}
                  >
                    <Camera className="size-4" aria-hidden="true" />
                    {enough ? "Chụp thêm" : "Chụp ảnh"}
                  </button>
                </li>
              );
            })}
          </ol>
        </>
      )}
      <div className="flex flex-col gap-2">
        <button
          type="button"
          disabled={busy || locked || missing > 0 || unknown}
          onClick={() => void confirm()}
          className={btn + " min-h-14 w-full bg-emerald-700 text-base text-white"}
        >
          {complete.isPending ? <Loader2 className="size-5 animate-spin" aria-hidden="true" /> : null}
          {complete.isPending ? "Đang gửi…" : "Xác nhận xong"}
        </button>
        {missing > 0 && <p className="text-center text-xs text-slate-600">Còn {missing} ảnh nữa thì nút mới bấm được.</p>}
        {locked && <p className="text-center text-xs text-slate-600">Chọn kiểm tra FULL luôn hay để sau ở đầu phiếu thì nút mới bấm được.</p>}
        <button type="button" disabled={busy} onClick={onCancel} className={btn + " w-full border bg-white"}>
          Huỷ
        </button>
      </div>
      <JobCaptureCamera
        open={camera !== null}
        onOpenChange={(open) => {
          if (!open) setCamera(null);
        }}
        building={site}
        geofenceEnabled={geofence?.enabled ?? true}
        radiusM={geofence?.radiusM ?? 70}
        photoScope={JSON.stringify(['step', job.id, camera?.place, camera?.version, camera?.step])}
        pathForPhoto={uid => jobPhotoPath(uid, job.id)}
        onCaptured={captured}
      />
    </div>
  );
}
