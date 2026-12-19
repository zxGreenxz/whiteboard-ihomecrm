import { QueryRegion } from '@/components/errors/QueryRegion';
import { LoadingState } from '@/components/loading/LoadingState';
import { actionErrorMessage, notifyActionError } from '@/lib/actionFeedback';
import { focusFirstError } from '@/lib/formErrors';
import { StorageImage } from '@/components/ui/storage-image';
// InspectionRunner — chạy MỘT phiên kiểm tra nhà (FULL/QUICK) theo checklist.
// Tái dùng NGUYÊN pipeline camera JobCaptureCamera (camera-only + watermark + GPS)
// — không fork pipeline (US-2.1). Gate chấm TẠI TOÀ, fail = gain-framing.
// Dwell = đồng hồ THẬT từ lúc bấm Kiểm tra (server chốt, FE hiển thị live);
// mỗi mục chụp KHÔNG giới hạn ảnh — mục đã ✓ vẫn bấm chụp bổ sung được.
import { useEffect, useMemo, useRef, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Camera, Check, MapPin, RefreshCw, ShieldAlert, Wrench } from "lucide-react";
import { toast } from "sonner";
import JobCaptureCamera, { type JobCaptureResult } from "@/components/tasks/JobCaptureCamera";
import { useAcceptanceGeofenceConfig } from "@/hooks/useAcceptanceGeofence";
import { v5Copy } from "@/lib/v5Copy";
import {
  fullStartBlock,
  fullStartBlockCopy,
  groupChecklist,
  locateForFullStart,
  startCheckNote,
  type FullStartBlock,
} from "@/lib/inspectionStart";
import {
  fetchGeoOkCount,
  type InspectionSessionState,
  sha256File,
  useCompleteInspection,
  useReportDeviceIssue,
  useStartInspection,
  useSubmitInspectionPhoto,
} from "@/hooks/useMyDay";

/** Dòng "còn thiếu" do server trả về khi chưa có ảnh nào trong bán kính toà. */
const GEO_MISSING = "Cần ≥1 ảnh trong bán kính toà";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  buildingId: string;
  buildingName: string;
  buildingCoords?: { latitude?: number | null; longitude?: number | null } | null;
  type: "FULL" | "QUICK";
  pairedIncomeExpenseId?: string;
  onDone?: () => void;
}

export default function InspectionRunner({
  open, onOpenChange, buildingId, buildingName, buildingCoords, type, pairedIncomeExpenseId, onDone,
}: Props) {
  const geofenceQuery = useAcceptanceGeofenceConfig();
  const { data: geofence } = geofenceQuery;
  const startM = useStartInspection();
  const photoM = useSubmitInspectionPhoto();
  const completeM = useCompleteInspection();
  const deviceM = useReportDeviceIssue();

  const [sess, setSess] = useState<InspectionSessionState | null>(null);
  const [slotCounts, setSlotCounts] = useState<Record<string, number>>({});
  const [cameraSlot, setCameraSlot] = useState<string | null>(null);
  const [hasIssue, setHasIssue] = useState(false);
  const [issueNote, setIssueNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [missing, setMissing] = useState<string[] | null>(null);
  const [nowTs, setNowTs] = useState(() => Date.now());
  /** Số ảnh đã được chấm "trong bán kính toà" — server đòi ≥1 mới chốt ngày công. */
  const [geoOkCount, setGeoOkCount] = useState<number | null>(null);
  const [feedback, setFeedback] = useState("");
  const [uploadedPhoto, setUploadedPhoto] = useState<string | null>(null);
  const [unknownOutcome, setUnknownOutcome] = useState(false);
  const [noteError, setNoteError] = useState(false);
  const finishJob = useRef<ReturnType<typeof locateForFullStart> | null>(null);
  const [finishError, setFinishError] = useState("");
  const [clockBase, setClockBase] = useState(0);
  /** Đang lấy vị trí trước khi gửi lệnh bắt đầu (máy chủ tự đo khoảng cách tới toà). */
  const [locating, setLocating] = useState(false);
  /** Máy chủ từ chối bắt đầu vì vị trí — lỗi xác định, không phải "chưa rõ kết quả". */
  const [startBlock, setStartBlock] = useState<FullStartBlock | null>(null);
  /** Tăng khi bấm Thử lại: lấy vị trí mới (bỏ toạ độ cũ) rồi gửi lại. */
  const [startAttempt, setStartAttempt] = useState(0);

  useEffect(() => {
    setFinishError("");
    setBusy(false);
    setSess(null);
    if (!open) { setSlotCounts({}); setMissing(null); setHasIssue(false); setIssueNote(""); setGeoOkCount(null); setFeedback(""); setUploadedPhoto(null); setUnknownOutcome(false); setNoteError(false); setLocating(false); setStartBlock(null); setStartAttempt(0); return; }
    let cancelled = false;
    let cancelLocate = () => {};
    const run = async () => {
      setLocating(true);
      const job = locateForFullStart({ maxCacheAgeMs: 0, maximumAgeMs: 0 });
      cancelLocate = job.cancel;
      const location = await job.promise;
      if (cancelled) return;
      setLocating(false);
      try {
        const s = await startM.mutateAsync({ buildingId, type, pairedIncomeExpenseId, location });
        if (cancelled) return;
        setStartBlock(null);
        const received = Date.now();
        setClockBase(received);
        setNowTs(received);
        setSess(s);
        setSlotCounts(s.slot_counts ?? {});
        const count = await fetchGeoOkCount(s.session_id).catch(() => {
          // null means unverified: the persistent alert below offers a read-only retry; it never means zero photos.
          return null;
        });
        if (!cancelled) setGeoOkCount(count);
      } catch (error) {
        if (cancelled) return;
        const block = fullStartBlock(error);
        if (block) setStartBlock(block);
        else { setFeedback(actionErrorMessage(error, "Chưa xác nhận được kết quả mở phiên kiểm tra")); setUnknownOutcome(true); }
      }
    };
    void run();
    return () => {
      cancelled = true;
      cancelLocate();
      finishJob.current?.cancel();
      finishJob.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, buildingId, type, startAttempt]);

  // Đồng hồ dwell live: tick mỗi giây để "đã ở X phút / còn Y phút" tự chạy, không cần bấm lại
  useEffect(() => {
    if (!open || !sess || sess.type !== "FULL") return;
    const t = setInterval(() => setNowTs(Date.now()), 1_000);
    return () => clearInterval(t);
  }, [open, sess]);

  const doneCount = useMemo(
    () => (sess?.checklist ?? []).filter((c) => c.done).length,
    [sess],
  );
  const checklistGroups = useMemo(() => groupChecklist(sess?.checklist ?? []), [sess]);
  const startNote = startCheckNote(sess?.start_check ?? undefined);
  const blockCopy = startBlock ? fullStartBlockCopy(startBlock) : null;

  // Lấy số giây từ máy chủ làm gốc, tránh lệch đồng hồ giữa điện thoại và máy chủ.
  const dwellLiveSec = (sess?.dwell_seconds ?? 0) + Math.max(0, Math.floor((nowTs - clockBase) / 1000));
  const dwellRemainMin = sess ? Math.max(0, Math.ceil((sess.reqs.dwell_min_seconds - dwellLiveSec) / 60)) : 0;

  // Banner "còn thiếu" cập nhật LIVE theo việc vừa làm: dwell đếm lùi theo giờ
  // thật, mục vừa chụp thì rụng khỏi danh sách, có ảnh trong bán kính thì dòng
  // GPS tự biến mất — người dùng thấy mình đang tiến tới đâu, không phải bấm
  // Hoàn tất lại mới biết.
  const missingLive = useMemo(() => {
    if (!missing) return null;
    const doneLabels = new Set((sess?.checklist ?? []).filter((c) => c.done).map((c) => c.label));
    return missing
      .map((m) => {
        if (m.startsWith("Ở lại thêm")) return dwellRemainMin > 0 ? `Ở lại thêm ${dwellRemainMin} phút nữa` : null;
        if (m === GEO_MISSING) return geoOkCount !== null && geoOkCount > 0 ? null : m;
        if (m.startsWith("Còn ") && m.endsWith("ảnh nữa")) {
          const need = (sess?.reqs.photos_min ?? 0) - (sess?.photos_count ?? 0);
          return need > 0 ? `Còn ${need} ảnh nữa` : null;
        }
        return doneLabels.has(m) ? null : m;
      })
      .filter((m): m is string => !!m);
  }, [missing, dwellRemainMin, geoOkCount, sess]);

  const handleCaptured = async (result: JobCaptureResult, { url }: { url: string }) => {
    if (!sess || !cameraSlot || unknownOutcome) return;
    setBusy(true);
    try {
      setUploadedPhoto(url);
      const hash = await sha256File(result.file);
      const res = await photoM.mutateAsync({
        sessionId: sess.session_id, slot: cameraSlot, storagePath: url, sha256: hash,
        lat: result.lat, lng: result.lng, capturedAt: result.capturedAt,
      });
      if (!res.accepted) {
        toast.warning(res.reason === "duplicate_hash" ? "Ảnh này đã dùng hôm nay. Chụp ảnh mới tại chỗ để tiếp tục."
          : res.reason === "unknown_slot" ? "Mục này không còn trong danh sách kiểm tra của phiên. Đóng rồi mở lại phiên để tải danh sách mới."
            : "Ảnh này chưa được chấp nhận cho phiên kiểm tra. Chụp ảnh mới để tiếp tục.");
      } else {
        const slot = cameraSlot;
        setSlotCounts((c) => ({ ...c, [slot]: (c[slot] ?? 0) + 1 }));
        setSess((s) => s ? {
          ...s,
          photos_count: s.photos_count + 1,
          checklist: s.checklist.map((c) => (c.key === slot ? { ...c, done: true } : c)),
        } : s);
        // Báo NGAY nếu ảnh không có bằng chứng vị trí — đừng để tới lúc bấm
        // Hoàn tất mới biết, khi mọi mục đã ✓ và không còn gì để bấm chụp.
        if (res.geofence_status === "ok") {
          setGeoOkCount((n) => (n ?? 0) + 1);
        } else if (res.geofence_status === "out_of_range") {
          toast.warning(
            `Ảnh này cách toà ${Math.round(res.distance_m ?? 0)}m — ngoài bán kính. Cần ≥1 ảnh chụp sát toà để chốt ngày công.`,
            { duration: 7000 },
          );
        } else {
          toast.warning(
            "Ảnh đã lưu nhưng CHƯA bắt được vị trí. Ra chỗ thoáng (sân/vỉa hè) chụp thêm 1 tấm — cả buổi chỉ cần 1 ảnh có vị trí.",
            { duration: 7000 },
          );
        }
      }
    } catch (e: any) {
      setFeedback(`Chưa xác nhận được toàn bộ bước lưu ảnh cho phiên ${sess.session_id}. Ảnh đã tải lên (nếu có) được giữ ở dưới. Kiểm tra lại phiên trước khi gửi thêm để tránh ảnh trùng.`);
      setUnknownOutcome(true);
    } finally {
      setBusy(false);
      setCameraSlot(null);
    }
  };

  const handleComplete = async () => {
    if (!sess || unknownOutcome || busy || finishJob.current) return;
    if (hasIssue && !issueNote.trim()) { setNoteError(true); void focusFirstError({issueNote:"Mô tả vấn đề cần sửa chữa."}); return; }
    setNoteError(false);
    setFinishError("");
    setBusy(true);
    const job = locateForFullStart({ maxCacheAgeMs: 0, maximumAgeMs: 0 });
    finishJob.current = job;
    setLocating(true);
    try {
      const location = await job.promise;
      if (finishJob.current !== job) return;
      setLocating(false);
      const res = await completeM.mutateAsync({
        location,
        sessionId: sess.session_id,
        conditionNote: hasIssue && issueNote.trim() ? issueNote.trim() : "OK",
      });
      if (finishJob.current !== job) return;
      if (res.status === "passed" || res.status === "quick_done") {
        const t = res.tick;
        if (res.message === 'Phiên đã đóng trước đó') {
          toast.info(`Phiên kiểm tra tòa ${buildingName} đã hoàn tất trước đó.`);
        } else {
          const resultMessage = t?.ticked && typeof t.day_rate === 'number'
            ? t.streak?.next
              ? v5Copy.tickedToast(t.day_rate, t.streak.current, t.streak.next.days_to_go, t.streak.next.delta)
              : t.streak ? v5Copy.tickedToastNoNext(t.day_rate, t.streak.current)
                : `Đã hoàn tất kiểm tra tòa ${buildingName} và ghi nhận ngày công.`
            : res.status === 'quick_done' ? v5Copy.quickCheckDone
              : `Đã hoàn tất kiểm tra tòa ${buildingName}. Chưa xác nhận thêm ngày công từ phiên này.`;
          const namedResult = resultMessage.includes(buildingName) ? resultMessage : `${buildingName} · ${resultMessage}`;
          toast.success(res.spawned_job_id ? `${namedResult} Đã tạo công việc sửa chữa ${res.spawned_job_id}.` : namedResult, {duration:6000});
        }
        onDone?.();
        onOpenChange(false);
      } else if (res.status === "presence") {
        setMissing(res.missing ?? []);
        toast.info(`${buildingName} · ${v5Copy.presenceSaved}`, { duration: 6000 });
      } else {
        setFeedback("Chưa xác nhận được trạng thái hoàn tất của phiên kiểm tra. Giữ phiên này và kiểm tra ngày công trước khi thao tác tiếp.");
        setUnknownOutcome(true);
      }
    } catch (error) {
      if (finishJob.current !== job) return;
      const block = fullStartBlock(error);
      if (block) {
        setFinishError(block.message || fullStartBlockCopy(block).body);
        return;
      }
      setFeedback(actionErrorMessage(error, "Chưa xác nhận được kết quả hoàn tất phiên kiểm tra"));
      setUnknownOutcome(true);
    } finally {
      if (finishJob.current === job) {
        finishJob.current = null;
        setBusy(false);
        setLocating(false);
      }
    }
  };

  const reportDevice = async () => {
    if (!sess) return;
    try {
      await deviceM.mutateAsync({ sessionId: sess.session_id, reason: "GPS/thiết bị trục trặc tại toà" });
      toast.success("Đã gửi báo cáo sự cố thiết bị. Ngày công đang chờ người có quyền xem xét.");
    } catch (error) {
      notifyActionError(error, "Chưa xác nhận được kết quả gửi báo cáo sự cố thiết bị");
    }
  };

  return (
    <>
      <Dialog open={open && !cameraSlot} onOpenChange={onOpenChange}>
        {/* Danh sách FULL theo tầng dài hơn màn điện thoại (11 mục ở toà 10–19 phòng ≈ 1.160 px) — hộp phải cuộn,
            nếu không tiêu đề và nút Hoàn tất nằm ngoài màn, không bấm được. */}
        <DialogContent aria-describedby={undefined} className="max-w-md max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {type === "FULL" ? "Kiểm tra nhà" : "Kiểm tra nhanh"} · {buildingName}
            </DialogTitle>
          </DialogHeader>

          <QueryRegion label="cấu hình kiểm tra vị trí" queries={[geofenceQuery]} skeleton="none">{null}</QueryRegion>
          {feedback && <p role="alert" className="rounded border border-amber-500 p-3 text-sm">{feedback}</p>}
          {uploadedPhoto && <div><p className="text-xs">Ảnh đã tải lên</p><StorageImage value={uploadedPhoto} className="h-20 w-20 rounded object-cover" /></div>}
          {!sess ? (
            blockCopy ? (
              <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm" data-testid="full-start-block">
                <div className="flex items-start gap-2 font-medium"><MapPin className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" /><span className="min-w-0">{blockCopy.title}</span></div>
                {blockCopy.body && <p className="mt-1 break-words">{blockCopy.body}</p>}
                <ul className="mt-2 list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">
                  {blockCopy.steps.map((step) => <li key={step}>{step}</li>)}
                </ul>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => { setStartBlock(null); setStartAttempt((n) => n + 1); }}>
                    <RefreshCw className="mr-1 h-3.5 w-3.5" /> Thử lại
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => onOpenChange(false)}>Đóng</Button>
                </div>
              </div>
            ) : unknownOutcome
              ? <div className="py-8 text-center text-sm text-muted-foreground">Chưa xác nhận được phiên kiểm tra.</div>
              // Chờ mở/nối lại phiên: khối xám đúng chỗ danh sách mục kiểm, không chữ
              // "Đang mở phiên…" — chủ chốt 02/10/2026. Riêng bước lấy vị trí có thể mất
              // tới 15 giây nên nói rõ đang chờ gì.
              : <>
                  {locating && <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><MapPin className="h-3.5 w-3.5 shrink-0" /> Đang lấy vị trí để xác nhận bạn đang ở toà…</p>}
                  <LoadingState label="phiên kiểm tra" variant="lines" rows={5} className="py-6" />
                </>
          ) : (
            <div className="space-y-3">
              <div className="text-xs text-muted-foreground">
                Cần ≥{type === "QUICK" ? 2 : sess.reqs.photos_min} ảnh
                {type === "FULL" && <> · tại toà ≥{Math.round(sess.reqs.dwell_min_seconds / 60)} phút (đã ở {Math.floor(dwellLiveSec / 60)} phút {dwellLiveSec % 60} giây)</>}
                {type === "QUICK" && " · Không cần chờ"}
                <p>Hãy ở đúng tòa khi bấm Hoàn tất để xác nhận vị trí.</p>
                {" · "}đã chụp {sess.photos_count} ảnh · {doneCount}/{sess.checklist.length} mục
                {geoOkCount !== null && geoOkCount > 0 && <> · <span className="text-emerald-600">{geoOkCount} ảnh có vị trí ✓</span></>}
              </div>

              {geoOkCount === null && <div role="alert" className="rounded border p-3 text-sm">Chưa kiểm tra được số ảnh có vị trí hợp lệ. <Button size="sm" variant="outline" onClick={() => { void fetchGeoOkCount(sess.session_id).then(setGeoOkCount).catch(() => setGeoOkCount(null)); }}>Kiểm tra lại ảnh</Button></div>}
              {/* Thiếu bằng chứng vị trí — hiện NGAY từ ảnh đầu tiên, kèm việc cần làm */}
              {!missing && sess.photos_count > 0 && geoOkCount === 0 && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">
                  <div className="font-medium">Còn thiếu 1 ảnh có vị trí tại toà</div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Ảnh đã chụp chưa bắt được GPS (hay gặp khi đứng trong nhà/hầm bơm). Ra chỗ
                    thoáng — sân, vỉa hè, cạnh cửa sổ — chụp thêm 1 tấm bất kỳ là đủ. Mục đã ✓ vẫn
                    chụp thêm được.
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button size="sm" disabled={busy || unknownOutcome} onClick={() => setCameraSlot(sess.checklist[0]?.key ?? "gps")}>
                      <Camera className="mr-1 h-3.5 w-3.5" /> Chụp ảnh có vị trí
                    </Button>
                    <Button size="sm" variant="outline" disabled={busy || unknownOutcome} onClick={reportDevice}>
                      <ShieldAlert className="mr-1 h-3.5 w-3.5" /> GPS trục trặc — báo chủ duyệt
                    </Button>
                  </div>
                </div>
              )}

              {startNote && <p className="text-xs text-muted-foreground" data-testid="full-start-note">{startNote}</p>}

              <div className="space-y-3">
                {checklistGroups.map((group) => (
                  <section key={group.kind} aria-label={group.title || undefined} className="space-y-2">
                    {group.title && (
                      <div className="flex items-baseline justify-between gap-2 text-xs font-medium text-muted-foreground">
                        <span className="min-w-0">{group.title}</span>
                        <span className="shrink-0 tabular-nums">{group.done}/{group.items.length}</span>
                      </div>
                    )}
                {group.items.map((item) => (
                  <button
                    key={item.key}
                    className={`flex w-full items-center justify-between rounded-lg border px-3 py-2.5 text-left text-sm ${
                      item.done ? "border-emerald-300 bg-emerald-50" : "border-border bg-background"
                    }`}
                    disabled={busy || unknownOutcome}
                    onClick={() => setCameraSlot(item.key)}
                  >
                    <span className="min-w-0 flex-1 break-words pr-2">
                      {item.label}
                      {(slotCounts[item.key] ?? 0) > 0 && (
                        <span className="ml-1.5 rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                          {slotCounts[item.key]} ảnh
                        </span>
                      )}
                    </span>
                    {item.done ? (
                      <span className="flex shrink-0 items-center gap-1.5">
                        <Check className="h-4 w-4 text-emerald-600" />
                        <Camera className="h-3.5 w-3.5 text-emerald-500" />
                      </span>
                    ) : (
                      <Camera className="h-4 w-4 shrink-0 text-muted-foreground" />
                    )}
                  </button>
                ))}
                  </section>
                ))}
              </div>
              <p className="-mt-1 text-[11px] text-muted-foreground">
                Mục đã ✓ vẫn bấm chụp thêm được — không giới hạn số ảnh.
              </p>

              {missingLive && missingLive.length > 0 && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">
                  <div className="font-medium">{v5Copy.failBanner(missingLive.length)}</div>
                  <ul className="mt-1 list-inside list-disc text-xs text-muted-foreground">
                    {missingLive.map((m) => <li key={m}>{m}</li>)}
                  </ul>
                  {/* Dòng "cần ≥1 ảnh trong bán kính" KHÔNG ứng với mục checklist nào —
                      không có nút thì người dùng bí thật sự (mọi mục đã ✓). */}
                  {missingLive.includes(GEO_MISSING) && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button size="sm" disabled={busy || unknownOutcome} onClick={() => setCameraSlot(sess.checklist[0]?.key ?? "gps")}>
                        <Camera className="mr-1 h-3.5 w-3.5" /> Chụp ảnh có vị trí
                      </Button>
                      <Button size="sm" variant="outline" disabled={busy || unknownOutcome} onClick={reportDevice}>
                        <ShieldAlert className="mr-1 h-3.5 w-3.5" /> GPS trục trặc — báo chủ duyệt
                      </Button>
                    </div>
                  )}
                </div>
              )}
              {missing && missingLive && missingLive.length === 0 && (
                <div className="rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm font-medium text-emerald-700">
                  Đã đủ điều kiện — bấm Hoàn tất để chốt ngày công ✅
                </div>
              )}

              {type === "FULL" && (
                <div className="rounded-lg border p-3">
                  <div className="mb-2 text-sm font-medium">Tình trạng nhà</div>
                  <div className="flex gap-2">
                    <Button size="sm" variant={hasIssue ? "outline" : "default"} onClick={() => setHasIssue(false)}>
                      Tốt
                    </Button>
                    <Button size="sm" variant={hasIssue ? "default" : "outline"} onClick={() => setHasIssue(true)}>
                      <Wrench className="mr-1 h-3.5 w-3.5" /> Có vấn đề
                    </Button>
                  </div>
                  {noteError && <p role="alert" className="text-sm text-destructive">Mô tả vấn đề cần sửa chữa.</p>}
                  {hasIssue && (
                    <textarea
                      className="mt-2 w-full rounded-md border p-2 text-sm"
                      name="issueNote" aria-invalid={noteError} style={noteError ? {borderColor:"hsl(var(--destructive))"} : undefined}
                      rows={2}
                      placeholder="Mô tả ngắn (sẽ tự tạo việc sửa chữa)"
                      value={issueNote}
                      onChange={(e) => setIssueNote(e.target.value)}
                    />
                  )}
                </div>
              )}

              {finishError && (
                <p role="alert" data-testid="finish-location-error" className="rounded-lg border border-amber-400 p-3 text-sm">
                  <strong>{buildingName} · Chưa hoàn tất.</strong> {finishError} Ảnh đã ghi nhận vẫn được giữ.
                </p>
              )}
              <div className="flex items-center gap-2 pt-1">
                <Button className="flex-1" disabled={busy || unknownOutcome} onClick={handleComplete}>
                  {locating ? "Đang kiểm tra vị trí…" : "Hoàn tất"}
                </Button>
                <Button variant="ghost" size="sm" disabled={busy || unknownOutcome} onClick={reportDevice} title="GPS/máy trục trặc">
                  <ShieldAlert className="h-4 w-4" />
                </Button>
              </div>
              <p className="text-center text-[11px] text-muted-foreground">
                Chưa đủ mục? Cứ Hoàn tất — hệ ghi nhận có mặt và bạn bổ sung được tới 23:59 hôm nay.
                Tắt app cũng không mất: phiên được lưu, mở lại từ "Ngày hôm nay của tôi".
              </p>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <JobCaptureCamera
        key={sess?.session_id}
        open={open && !!cameraSlot && !!sess}
        photoScope={JSON.stringify(['inspection', sess?.session_id, cameraSlot])}
        pathForPhoto={uid => `${uid}/inspections/${sess!.session_id}/${Date.now()}-${cameraSlot}.jpg`}
        onOpenChange={(o) => { if (!o) setCameraSlot(null); }}
        building={buildingCoords ?? null}
        geofenceEnabled={geofence?.enabled ?? true}
        radiusM={geofence?.radiusM ?? 70}
        onCaptured={handleCaptured}
      />
    </>
  );
}
