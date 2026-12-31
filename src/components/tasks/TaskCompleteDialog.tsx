import { JobMaterials } from "./JobMaterials";
import { JobAttachmentLink } from "./JobAttachmentLink";
import { QueryRegion } from '@/components/errors/QueryRegion';
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Camera, Clock, Loader2, MapPin } from "lucide-react";
import { toast } from "sonner";
import { useCompleteJob } from "@/hooks/useJobs";
import { useIsMobile } from "@/hooks/use-mobile";
import { useAcceptanceGeofenceConfig } from "@/hooks/useAcceptanceGeofence";
import { StorageImage } from "@/components/ui/storage-image";
import JobCaptureCamera, {
  type JobCaptureResult,
} from "@/components/tasks/JobCaptureCamera";
import { awardAndNotifyJobBonus } from "@/lib/salaryBonusNotify";
import { scrollToNotice } from "@/lib/formErrors";
import { jsonProp } from "@/lib/jsonValue";
import { v5TickFromJob } from "@/hooks/useV5TickFromJob";
import { useJobFacts, useWorkSwitches } from "@/hooks/staff-day/useJobRules";
import { jobPhotoPath, needsServerComplete } from "@/lib/jobRules";
import JobStepCapture from "@/components/tasks/JobStepCapture";
import FullQuestionCard from "@/components/tasks/FullQuestionCard";
import { useFullQuestion } from "@/hooks/staff-day/useFullQuestion";
import type { Mission } from "@/hooks/useMyDay";
import { confirmLeaveFull } from "@/lib/fullInspection";
import type { JobWithRelations } from "@/types/jobs";

const InspectionRunner = lazy(() => import("@/components/inspections/InspectionRunner"));

interface TaskCompleteDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  job: JobWithRelations | null;
  onSuccess: () => void;
}

/**
 * Đồng hồ hiển thị theo GIỜ VIỆT NAM — chỉ để nhân viên thấy mốc sắp được ghi.
 * KHÔNG còn ô nhập tay: `completion_time` do SERVER đóng dấu `now()` qua trigger
 * `jobs_stamp_completion_time` (migration 20260720181000). Trước đây ô
 * <input type="datetime-local"> cho phép nhân viên tự chọn kỳ lương và hệ số
 * nhân (ngoài giờ / CN / Lễ) — xem audit 2026-07-20.
 */
function vnClockLabel(d: Date): string {
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

export default function TaskCompleteDialog({
  open,
  onOpenChange,
  job,
  onSuccess,
}: TaskCompleteDialogProps) {
  const queryClient = useQueryClient();
  const completeJob = useCompleteJob({ silent: true });
  const isMobile = useIsMobile();
  const geofenceQuery = useAcceptanceGeofenceConfig();
  const { data: geofence } = geofenceQuery;
  const [nowTick, setNowTick] = useState(() => new Date());
  const [cameraOpen, setCameraOpen] = useState(false);
  const [finished,setFinished]=useState(false);
  const [processing, setProcessing] = useState(false);
  const [materialBusy, setMaterialBusy] = useState(false);
  const [savedPhoto, setSavedPhoto] = useState<string | null>(null);
  const [outcomeMessage, setOutcomeMessage] = useState<string | null>(null);
  const [outcomeBlocked, setOutcomeBlocked] = useState(false);
  const [inspecting, setInspecting] = useState<Mission | null>(null);
  /** Lúc mở máy ảnh: ảnh chỉ chứng minh cho toà đó, và chỉ dùng được trong lượt hỏi FULL đó. */
  const [shot, setShot] = useState<{ building: string | null; turn?: number }>({ building: null });
  // Đợt 2a: công tắc bật ⇒ việc máy giao / loại việc có bước bấm Xong qua máy chủ. Công tắc tắt ⇒ chỉ đọc việc có toà, để hỏi FULL.
  const switches = useWorkSwitches();
  const readFacts = open && (switches.postpone || !!job?.building_id);
  const facts = useJobFacts(job?.id, readFacts);
  const serverMode = switches.postpone ? (facts.data ? needsServerComplete(facts.data) : null) : false;
  const question = useFullQuestion(job, open, { ...facts, on: readFacts, sent: !!serverMode });
  // Máy ảnh gọi lại bằng hàm của lúc bấm gửi, nên câu hỏi lúc ảnh tải xong phải đọc qua đây.
  const questionNow = useRef(question);
  questionNow.current = question;

  useEffect(() => {
    if (open) {
      setFinished(false);
      setNowTick(new Date());
      setCameraOpen(false);
      setProcessing(false);
      setMaterialBusy(false);
      setSavedPhoto(null);
      setOutcomeMessage(null);
      setOutcomeBlocked(false);
      setInspecting(null);
    }
  }, [open, job?.id]);

  // Đồng hồ chạy để mốc hiển thị không bị "đứng hình" khi dialog mở lâu.
  useEffect(() => {
    if (!open) return;
    const t = setInterval(() => setNowTick(new Date()), 30_000);
    return () => clearInterval(t);
  }, [open]);

  if (!job) return null;

  const existingAttachments = job.attachments ?? [];
  // Việc đã rời toà trên phiếu thì đo khoảng cách tới toà mới, lấy toạ độ từ tuyến.
  const site = question.building === (job.building_id ?? null) ? job.buildings : question.stop;

  // Sau khi máy chủ nhận Xong (đường cũ hay complete_job_v1): thưởng rồi ngày công, đúng thứ tự cũ để lương không đổi.
  const afterCompleted = async () => {
    setFinished(true);
    setCameraOpen(false);
    const followups = await Promise.allSettled([
      awardAndNotifyJobBonus(job.id, { throwOnError: true }),
      v5TickFromJob(job.id, { throwOnError: true }),
    ]);
    void queryClient.invalidateQueries({ queryKey: ["notifications"] });
    void queryClient.invalidateQueries({ queryKey: ["v5-my-day-summary"] });
    void queryClient.invalidateQueries({ queryKey: ["v5-my-missions"] });
    const missing = followups.flatMap((result, index) => result.status === 'rejected' ? [index === 0 ? 'thưởng' : 'ngày công'] : []);
    if (missing.length) {
      setOutcomeBlocked(true);
      setOutcomeMessage(`Đã ghi nhận hoàn thành công việc ${job.code || job.id} và lưu ảnh. Chưa xác nhận được ${missing.join(' và ')}. Kiểm tra bảng lương/ngày công; không hoàn thành lại công việc.`);
      return;
    }
    toast.success(`Đã ghi nhận hoàn thành công việc ${job.code || job.title}.`);
  };

  // Camera đã nhận biên nhận tải ảnh. Lúc này mới gửi lệnh hoàn thành.
  // Đây là con đường DUY NHẤT để hoàn thành: chưa chụp ảnh thì không xong được.
  const handleCaptured = async (result: JobCaptureResult, { url }: { url: string }) => {
    if (finished || outcomeBlocked || processing) return;
    // Từ lúc mở máy ảnh, việc đã đổi toà (có khi đã quay về toà cũ với hạn FULL khác), hoặc chính toà này vừa phải hỏi FULL.
    const { turn, locked } = questionNow.current;
    if (turn !== shot.turn || locked) {
      setOutcomeMessage(turn === shot.turn
        ? "Chưa hoàn thành: hãy chọn kiểm tra FULL luôn hay để sau, rồi chụp lại ảnh."
        : "Chưa hoàn thành: việc vừa đổi tòa trong lúc chụp. Hãy chụp lại ảnh.");
      return;
    }
    setProcessing(true);
    setOutcomeMessage(null);
    setSavedPhoto(url);

    try {
      const merged = [...existingAttachments, url];
      await completeJob.mutateAsync({
        id: job.id,
        building_id: shot.building,
        completion_captured_at: result.capturedAt,
        completion_attachments: merged,
        completion_lat: result.lat,
        completion_lng: result.lng,
        completion_distance_m: result.distanceM,
        completion_geofence_status: result.status,
        completion_address: result.address,
      });
    } catch (error) {
      const moved = error as { code?: string; building_id?: string | null } | null;
      if (moved?.code === "JOB_MOVED") {
        // Máy chủ đã báo toà mới: ảnh sau tính cho toà đó, và câu hỏi FULL tính lại từ đầu cho toà đó.
        question.moved(moved.building_id ?? null);
        setSavedPhoto(null);
        setOutcomeMessage("Chưa hoàn thành: việc vừa chuyển sang tòa khác. Hãy chụp lại ảnh tại tòa mới.");
      } else {
        setOutcomeBlocked(true);
        setOutcomeMessage(`Ảnh đã tải lên. Chưa xác nhận được kết quả hoàn thành công việc ${job.code || job.id}. Kiểm tra trạng thái công việc trước khi thao tác tiếp; không chụp và gửi lại chỉ vì chưa thấy phản hồi.`);
      }
      setProcessing(false);
      return;
    }
    try {
      await afterCompleted();
    } catch (error) {
      setOutcomeBlocked(true);
      setOutcomeMessage(`Ảnh đã tải lên. Chưa xác nhận được kết quả hoàn thành công việc ${job.code || job.id}. Kiểm tra trạng thái công việc trước khi thao tác tiếp; không chụp và gửi lại chỉ vì chưa thấy phản hồi.`);
    } finally {
      setProcessing(false);
    }
  };

  // Chặn đóng dialog khi đang lưu để tránh race.
  const handleDialogOpenChange = (o: boolean) => {
    if (!o && processing) return;
    onOpenChange(o);
  };

  if(finished){
    const close=(force = false)=>{if(!force && (processing || materialBusy))return;onSuccess();onOpenChange(false);};
    const {start}=question;
    if(inspecting) return <Suspense fallback={null}>
      <InspectionRunner open type="FULL" buildingId={inspecting.building_id} buildingName={inspecting.building_name} buildingCoords={inspecting}
        onOpenChange={v=>{
          if(v)return;
          // Phiên vừa mở nằm lại trong «Hôm nay» để làm tiếp.
          void queryClient.invalidateQueries({ queryKey: ["v5-open-inspections"] });
          close();
        }}/>
    </Suspense>;
    return <Dialog open={open} onOpenChange={v=>{if(!v)close();}}>
      <DialogContent aria-describedby={undefined} className="max-h-[90dvh] w-[calc(100%-1rem)] max-w-md overflow-y-auto rounded-xl">
        <DialogTitle>Đã hoàn thành công việc</DialogTitle>
        <p className="break-words text-sm">{job.code} · {job.title}</p>
        {processing&&<p role="status" className="text-xs">Đang cập nhật ngày công và thưởng…</p>}
        {outcomeMessage&&<p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{outcomeMessage}</p>}
        {start&&<Button type="button" className="h-auto min-h-11 w-full whitespace-normal" disabled={processing}
          onClick={()=>{if(confirmLeaveFull(question.sessions,start.building_id))setInspecting(start);}}>Bắt đầu kiểm tra FULL {start.building_name}</Button>}
        <div className="flex flex-wrap justify-end gap-2">
          <JobMaterials
            id={job.id}
            disabled={processing}
            onBusyChange={setMaterialBusy}
            onDone={() => close(true)}
          />
          <Button type="button" variant={start ? "outline" : "default"} onClick={() => close()} disabled={processing || materialBusy}>Xong</Button>
        </div>
      </DialogContent>
    </Dialog>;
  }

  const formBody = (
    <>
      <FullQuestionCard question={question} disabled={processing} />
      {outcomeMessage && <div key={outcomeMessage} ref={scrollToNotice} role="alert" className="rounded border border-amber-500 p-3 text-sm">{outcomeMessage}</div>}
      {savedPhoto && <div className="space-y-1"><p className="text-sm">Ảnh đã tải lên</p><StorageImage value={savedPhoto} className="h-24 w-24 rounded object-cover" /></div>}
      <div className="text-[12px] text-muted-foreground">
        {job.code} — {job.title}
      </div>
      <div className="space-y-1">
        <label className="text-[13px] font-medium block">Thời gian hoàn thành</label>
        <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2">
          <Clock className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="text-[13px] font-medium tabular-nums">{vnClockLabel(nowTick)}</span>
          <span className="ml-auto text-[11px] text-muted-foreground">giờ hệ thống</span>
        </div>
        <p className="text-[11px] text-muted-foreground">
          Mốc này do máy chủ ghi lúc bấm hoàn thành — dùng để tính lương, thưởng ngoài giờ và CN/Lễ.
        </p>
      </div>

      {existingAttachments.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-[13px] font-medium">Tệp đã có</p>
          <div className="grid grid-cols-3 gap-2">
            {existingAttachments.map((url) => (
              <div
                key={`old-${url}`}
                className="grid aspect-square rounded-lg overflow-hidden border bg-muted"
              >
                <JobAttachmentLink jobId={job.id} url={url} className="w-full h-full object-cover" alt="Ảnh công việc" />
              </div>
            ))}
          </div>
        </div>
      )}

      <QueryRegion label="cấu hình kiểm tra vị trí" queries={[geofenceQuery]} skeleton="inline">
      <p className="text-[11px] text-muted-foreground flex items-start gap-1">
        <MapPin className="h-3 w-3 mt-0.5 shrink-0" />
        <span>
          Phải <b>chụp ảnh trực tiếp</b> mới hoàn thành được — ảnh gắn ngày giờ + địa chỉ GPS thực tế
          {geofence?.enabled ? `; cảnh báo nếu cách tòa quá ${geofence.radiusM}m.` : "."}
        </span>
      </p>
      </QueryRegion>
    </>
  );

  // Đợt 2a (công tắc bật): đọc việc xong mới biết đi đường nào; việc máy giao / có bước ⇒ chụp theo bước rồi bấm Xong.
  const serverBody = serverMode === false ? null : (
    <QueryRegion label="việc cần bấm Xong" queries={[facts]} skeleton="inline">
      {facts.data && serverMode ? (
        <>
          <div className="text-[12px] text-muted-foreground">
            {job.code} — {job.title}
          </div>
          <FullQuestionCard question={question} disabled={processing} />
          <JobStepCapture
            job={job}
            facts={facts.data}
            site={site}
            key={job.id}
            geofence={geofence}
            locked={question.locked}
            onCompleted={async () => {
              setProcessing(true);
              try {
                await afterCompleted();
              } finally {
                setProcessing(false);
              }
            }}
            onStale={() => void facts.refetch()}
            onCancel={() => onOpenChange(false)}
            onBusyChange={setProcessing}
          />
        </>
      ) : null}
    </QueryRegion>
  );

  // Nút chính: mở camera; chụp xong tự hoàn thành.
  const primaryButton = (className: string) => (
    <Button
      type="button"
      className={`bg-green-600 hover:bg-green-700 text-white ${className}`}
      disabled={processing || outcomeBlocked || question.locked}
      onClick={() => {
        setShot({ building: question.building, turn: question.turn });
        setCameraOpen(true);
      }}
    >
      {processing ? (
        <>
          <Loader2 className="h-4 w-4 mr-2 animate-spin" /> Đang lưu…
        </>
      ) : (
        <>
          <Camera className="h-4 w-4 mr-2" /> Chụp ảnh & hoàn thành
        </>
      )}
    </Button>
  );

  return (
    <>
      <Dialog open={open} onOpenChange={handleDialogOpenChange}>
        <DialogContent
          aria-describedby={undefined}
          className={
            isMobile
              ? "max-w-full w-full h-[100dvh] !top-auto !bottom-0 !left-0 !translate-x-0 !translate-y-0 rounded-t-2xl rounded-b-none flex flex-col p-0 gap-0 data-[state=open]:!slide-in-from-bottom data-[state=closed]:!slide-out-to-bottom"
              : "sm:max-w-[520px] max-h-[90dvh] flex flex-col"
          }
        >
          {isMobile ? (
            <>
              <div className="shrink-0 pt-2 pb-1 flex justify-center">
                <div className="w-10 h-1 bg-zinc-300 rounded-full" />
              </div>
              <DialogHeader className="shrink-0 px-4 pb-2.5 border-b">
                <DialogTitle className="text-green-600 uppercase font-semibold text-base">
                  Hoàn thành công việc
                </DialogTitle>
              </DialogHeader>
              <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
                {serverBody ?? formBody}
              </div>
              {!serverBody && <DialogFooter className="shrink-0 px-4 py-3 border-t flex flex-col gap-2 bg-background">
                {primaryButton("w-full h-11")}
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onOpenChange(false)}
                  disabled={processing || outcomeBlocked}
                  className="w-full h-11"
                >
                  Huỷ
                </Button>
              </DialogFooter>}
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle className="text-green-600 uppercase font-semibold">
                  Hoàn thành công việc
                </DialogTitle>
              </DialogHeader>
              <div className="min-h-0 space-y-4 overflow-y-auto">{serverBody ?? formBody}</div>
              {!serverBody && <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onOpenChange(false)}
                  disabled={processing || outcomeBlocked}
                >
                  Huỷ
                </Button>
                {primaryButton("")}
              </DialogFooter>}
            </>
          )}
        </DialogContent>
      </Dialog>

      <JobCaptureCamera
        key={job.id}
        open={open && cameraOpen}
        photoScope={`complete:${job.id}:${shot.building ?? 'none'}`}
        pathForPhoto={uid => jobPhotoPath(uid, job.id)}
        onOpenChange={setCameraOpen}
        building={site}
        geofenceEnabled={geofence?.enabled ?? true}
        radiusM={geofence?.radiusM ?? 70}
        onCaptured={handleCaptured}
      />
    </>
  );
}
