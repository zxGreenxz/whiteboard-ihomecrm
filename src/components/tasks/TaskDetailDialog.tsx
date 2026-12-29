import { JobAttachmentSource } from "./JobAttachmentLink";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { format } from "date-fns";
import { FileText, X, ChevronLeft, ChevronRight } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useIsMobile } from "@/hooks/use-mobile";
import { PdfPreview } from "@/components/ui/attachment-lightbox";
import { isPdfAttachment as isPdf } from "@/lib/postingEvidenceItems";
import { isUnavailableTestMedia } from '@/lib/storage/testMedia';
import { TestMediaPlaceholder } from '@/components/ui/test-media-placeholder';
import { StorageImage } from "@/components/ui/storage-image";
import type { JobWithRelations } from "@/types/jobs";
import { getStatusColor, getStatusLabel } from "@/lib/jobValidation";
import { JobMaterials } from "./JobMaterials";
import { AutoInspectionNotice } from "./AutoInspectionNotice";
import { isAutoInspectionJob } from "@/lib/autoInspectionJob";

type TaskDetailDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  job: JobWithRelations | null;
  /** Trang việc (/tasks): việc kiểm tra nhà máy sinh không có nút Hoàn thành, chỉ đường sang lượt kiểm tra. */
  gateAutoInspection?: boolean;
} & ({
  readOnly: true;
  onComplete?: never;
  onEdit?: never;
  onAddNotes?: never;
  onDelete?: never;
} | {
  readOnly?: false;
  onComplete: () => void;
  onEdit: () => void;
  onAddNotes: () => void;
  onDelete?: () => void;
});

function formatDateTime(dateStr: string | null): string {
  if (!dateStr) return "—";
  try {
    return format(new Date(dateStr), "dd/MM/yyyy HH:mm");
  } catch {
    return "—";
  }
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[110px_1fr] border-b border-zinc-200 last:border-b-0">
      <div className="px-3 py-2 bg-zinc-50 text-[13px] text-muted-foreground border-r border-zinc-200">
        {label}
      </div>
      <div className="min-w-0 break-words px-3 py-2 text-[14px]">{value || "—"}</div>
    </div>
  );
}

export default function TaskDetailDialog({
  open,
  readOnly,
  onOpenChange,
  job,
  gateAutoInspection = false,
  onComplete,
  onEdit,
  onAddNotes,
  onDelete,
}: TaskDetailDialogProps) {
  const autoInspection = gateAutoInspection && isAutoInspectionJob(job);
  const isMobile = useIsMobile();
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  // Khi đối chiếu khoá ảnh, khung phóng có thể xuất hiện sau khi URL đã đổi.
  const [zoomWrap, setZoomWrap] = useState<HTMLDivElement | null>(null);

  const attachments = job?.attachments ?? [];
  const isLightboxOpen = lightboxIdx !== null;
  const lightboxUrl =
    lightboxIdx !== null ? attachments[lightboxIdx] ?? null : null;
  const hasMultiple = attachments.length > 1;

  const closeLightbox = () => setLightboxIdx(null);
  const goPrev = () =>
    setLightboxIdx((i) =>
      i === null || attachments.length === 0
        ? i
        : (i - 1 + attachments.length) % attachments.length,
    );
  const goNext = () =>
    setLightboxIdx((i) =>
      i === null || attachments.length === 0 ? i : (i + 1) % attachments.length,
    );

  useEffect(() => {
    if (!open) setLightboxIdx(null);
  }, [open]);

  useEffect(() => {
    if (!isLightboxOpen) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopImmediatePropagation();
        e.preventDefault();
        closeLightbox();
      } else if (e.key === "ArrowLeft" && hasMultiple) {
        e.preventDefault();
        goPrev();
      } else if (e.key === "ArrowRight" && hasMultiple) {
        e.preventDefault();
        goNext();
      }
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [isLightboxOpen, hasMultiple]);

  // Pinch/kéo để phóng to ảnh trong lightbox (chỉ ảnh, không áp cho PDF).
  // Dùng listener native passive:false để preventDefault ăn (React gắn passive).
  useEffect(() => {
    const el = zoomWrap;
    if (!el || !lightboxUrl || isPdf(lightboxUrl)) return;

    const MAX = 6;
    const cur = { s: 1, tx: 0, ty: 0 };
    const geo = { cx: 0, cy: 0, vw: 0, vh: 0, ow: 0, oh: 0 };
    let mode: "none" | "pinch" | "pan" = "none";
    let startDist = 1;
    let startScale = 1;
    let startTx = 0;
    let startTy = 0;
    let panStartX = 0;
    let panStartY = 0;
    let moved = false;
    let lastTap = 0;
    let lastTapX = 0;
    let lastTapY = 0;

    const readGeom = () => {
      const b = backdropRef.current?.getBoundingClientRect();
      if (b) {
        geo.cx = b.left + b.width / 2;
        geo.cy = b.top + b.height / 2;
        geo.vw = b.width;
        geo.vh = b.height;
      }
      geo.ow = el.offsetWidth;
      geo.oh = el.offsetHeight;
    };

    const clampT = (s: number, tx: number, ty: number) => {
      const maxX = Math.max(0, (s * geo.ow - geo.vw) / 2);
      const maxY = Math.max(0, (s * geo.oh - geo.vh) / 2);
      return {
        tx: Math.min(maxX, Math.max(-maxX, tx)),
        ty: Math.min(maxY, Math.max(-maxY, ty)),
      };
    };

    const apply = (smooth = false) => {
      el.style.transition = smooth ? "transform 140ms ease-out" : "none";
      el.style.transform = `translate(${cur.tx}px, ${cur.ty}px) scale(${cur.s})`;
      el.style.cursor = cur.s > 1 ? "grab" : "zoom-in";
    };

    // Phóng quanh 1 điểm màn hình (mx,my) từ s0→s1, giữ điểm đó cố định.
    const zoomAround = (mx: number, my: number, s1: number, smooth = false) => {
      const s0 = cur.s;
      s1 = Math.min(MAX, Math.max(1, s1));
      const dx = mx - geo.cx;
      const dy = my - geo.cy;
      const tx = dx * (1 - s1 / s0) + (s1 / s0) * cur.tx;
      const ty = dy * (1 - s1 / s0) + (s1 / s0) * cur.ty;
      cur.s = s1;
      const c = clampT(s1, tx, ty);
      cur.tx = s1 <= 1.001 ? 0 : c.tx;
      cur.ty = s1 <= 1.001 ? 0 : c.ty;
      apply(smooth);
    };

    const onTouchStart = (e: TouchEvent) => {
      readGeom();
      moved = false;
      if (e.touches.length === 2) {
        const [a, b] = [e.touches[0], e.touches[1]];
        mode = "pinch";
        startDist =
          Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1;
        startScale = cur.s;
        startTx = cur.tx;
        startTy = cur.ty;
      } else if (e.touches.length === 1) {
        mode = cur.s > 1 ? "pan" : "none";
        panStartX = e.touches[0].clientX;
        panStartY = e.touches[0].clientY;
        startTx = cur.tx;
        startTy = cur.ty;
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (mode === "pinch" && e.touches.length >= 2) {
        e.preventDefault();
        const [a, b] = [e.touches[0], e.touches[1]];
        const dist =
          Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1;
        const mx = (a.clientX + b.clientX) / 2;
        const my = (a.clientY + b.clientY) / 2;
        const s1 = Math.min(MAX, Math.max(1, (startScale * dist) / startDist));
        const dx = mx - geo.cx;
        const dy = my - geo.cy;
        const tx = dx * (1 - s1 / startScale) + (s1 / startScale) * startTx;
        const ty = dy * (1 - s1 / startScale) + (s1 / startScale) * startTy;
        cur.s = s1;
        const c = clampT(s1, tx, ty);
        cur.tx = c.tx;
        cur.ty = c.ty;
        apply();
        moved = true;
      } else if (mode === "pan" && e.touches.length === 1) {
        e.preventDefault();
        const dx = e.touches[0].clientX - panStartX;
        const dy = e.touches[0].clientY - panStartY;
        const c = clampT(cur.s, startTx + dx, startTy + dy);
        cur.tx = c.tx;
        cur.ty = c.ty;
        apply();
        if (Math.abs(dx) > 4 || Math.abs(dy) > 4) moved = true;
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length === 1) {
        // Từ pinch (2 ngón) rớt còn 1 ngón → chuyển sang kéo.
        readGeom();
        mode = cur.s > 1 ? "pan" : "none";
        panStartX = e.touches[0].clientX;
        panStartY = e.touches[0].clientY;
        startTx = cur.tx;
        startTy = cur.ty;
        return;
      }
      if (e.touches.length > 0) return;

      const t = e.changedTouches[0];
      if (!moved && mode !== "pinch" && t) {
        const now = Date.now();
        if (
          now - lastTap < 300 &&
          Math.abs(t.clientX - lastTapX) < 30 &&
          Math.abs(t.clientY - lastTapY) < 30
        ) {
          // Không để trình duyệt phát thêm dblclick rồi thu nhỏ ngay sau hai lần chạm.
          if (e.cancelable) e.preventDefault();
          readGeom();
          zoomAround(t.clientX, t.clientY, cur.s > 1 ? 1 : 2.5, true);
          lastTap = 0;
        } else {
          lastTap = now;
          lastTapX = t.clientX;
          lastTapY = t.clientY;
        }
      }
      if (cur.s <= 1.02) {
        cur.s = 1;
        cur.tx = 0;
        cur.ty = 0;
        apply(true);
      }
      mode = "none";
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      readGeom();
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      zoomAround(e.clientX, e.clientY, cur.s * factor);
    };

    const onDblClick = (e: MouseEvent) => {
      readGeom();
      zoomAround(e.clientX, e.clientY, cur.s > 1 ? 1 : 2.5, true);
    };

    // Kéo ảnh bằng chuột khi đã phóng to (desktop).
    const onMouseDown = (e: MouseEvent) => {
      if (cur.s <= 1 || e.button !== 0) return;
      e.preventDefault();
      const sx = e.clientX;
      const sy = e.clientY;
      const baseTx = cur.tx;
      const baseTy = cur.ty;
      readGeom();
      el.style.cursor = "grabbing";
      const move = (ev: MouseEvent) => {
        const c = clampT(cur.s, baseTx + (ev.clientX - sx), baseTy + (ev.clientY - sy));
        cur.tx = c.tx;
        cur.ty = c.ty;
        apply();
      };
      const up = () => {
        el.style.cursor = cur.s > 1 ? "grab" : "zoom-in";
        window.removeEventListener("mousemove", move);
        window.removeEventListener("mouseup", up);
      };
      window.addEventListener("mousemove", move);
      window.addEventListener("mouseup", up);
    };

    apply();
    el.addEventListener("touchstart", onTouchStart, { passive: false });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", onTouchEnd, { passive: false });
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("dblclick", onDblClick);
    el.addEventListener("mousedown", onMouseDown);
    return () => {
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("dblclick", onDblClick);
      el.removeEventListener("mousedown", onMouseDown);
    };
  }, [lightboxUrl, zoomWrap]);

  if (!job) return null;

  const isInProgress = job.status === "IN_PROGRESS";
  const isCompleted = job.status === "COMPLETED";
  const location = job.buildings?.name
    ? `${job.rooms?.name ?? "Toàn nhà"} - ${job.buildings.name}`
    : (job.rooms?.name ?? (job.building_id === null && job.room_id === null ? "Việc chung" : ""));
  const assignee = job.profiles?.full_name || job.assignee_name || null;

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          className={
            isMobile
              ? "max-w-full w-full h-[100dvh] !top-auto !bottom-0 !left-0 !translate-x-0 !translate-y-0 rounded-t-2xl rounded-b-none flex flex-col p-0 gap-0 data-[state=open]:!slide-in-from-bottom data-[state=closed]:!slide-out-to-bottom"
              : "sm:max-w-[600px] max-h-[90vh] overflow-y-auto"
          }
          onPointerDownOutside={(e) => {
            if (isLightboxOpen) e.preventDefault();
          }}
          onInteractOutside={(e) => {
            if (isLightboxOpen) e.preventDefault();
          }}
          onEscapeKeyDown={(e) => {
            if (isLightboxOpen) e.preventDefault();
          }}
        >
          {isMobile ? (
            <>
              <div className="shrink-0 pt-2 pb-1 flex justify-center">
                <div className="w-10 h-1 bg-zinc-300 rounded-full" />
              </div>
              <DialogHeader className="shrink-0 px-4 pb-2.5 border-b">
                <DialogTitle className="text-primary uppercase tracking-wide text-base">
                  Chi tiết công việc
                </DialogTitle>
                <DialogDescription className="sr-only">
                  Thông tin chi tiết công việc {job.code}
                </DialogDescription>
              </DialogHeader>
              <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
                <div className="rounded-md border border-zinc-200 overflow-hidden">
                  <Row label="Phòng - Căn hộ" value={location || "—"} />
                  <Row label="Tiêu đề" value={job.title} />
                  <Row
                    label="Trạng thái"
                    value={
                      <Badge className={getStatusColor(job.status)}>
                        {getStatusLabel(job.status)}
                      </Badge>
                    }
                  />
                  <Row label="Ngày tạo" value={formatDateTime(job.created_at)} />
                  <Row
                    label="Ngày hoàn thành"
                    value={formatDateTime(job.completion_time)}
                  />
                  {assignee && <Row label="Người thực hiện" value={assignee} />}
                  {isCompleted && job.completion_description && (
                    <Row
                      label="Ghi chú đánh giá"
                      value={
                        <span className="whitespace-pre-wrap">
                          {job.completion_description}
                        </span>
                      }
                    />
                  )}
                </div>

                {!readOnly && <JobMaterials id={job.id} />}

                {attachments.length > 0 && (
                  <div>
                    <h3 className="text-[13px] font-semibold mb-1.5 text-muted-foreground">
                      Ảnh đính kèm
                    </h3>
                    <div className="flex flex-wrap gap-2">
                      {attachments.map((url, idx) => (
                        <JobAttachmentSource key={url} url={url} jobId={job.id}>
                          {source => (
                            <button
                              type="button"
                              onClick={() => setLightboxIdx(idx)}
                              className="group relative w-20 h-20 rounded-md border border-zinc-200 overflow-hidden bg-zinc-50 active:scale-95 transition-transform"
                            >
                              {isPdf(source) ? (
                                <div className="flex items-center justify-center w-full h-full">
                                  <FileText className="h-8 w-8 text-muted-foreground" />
                                </div>
                              ) : (
                                <StorageImage
                                  value={source}
                                  alt="Đính kèm"
                                  className="w-full h-full object-cover"
                                />
                              )}
                            </button>
                          )}
                        </JobAttachmentSource>
                      ))}
                    </div>
                  </div>
                )}
              </div>
              {!readOnly && <DialogFooter className="shrink-0 px-4 py-3 border-t flex flex-col gap-2 bg-background">
                {isInProgress && (
                  <>
                    {autoInspection ? (
                      <AutoInspectionNotice />
                    ) : (
                      <Button
                        className="bg-green-600 hover:bg-green-700 text-white w-full h-11"
                        onClick={onComplete}
                      >
                        Hoàn thành
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      onClick={onEdit}
                      className="w-full h-11"
                    >
                      Sửa phiếu
                    </Button>
                  </>
                )}
                {isCompleted && (
                  <Button
                    className="bg-green-600 hover:bg-green-700 text-white w-full h-11"
                    onClick={onAddNotes}
                  >
                    Ghi chú đánh giá
                  </Button>
                )}
                {onDelete && !isCompleted && (
                  <Button
                    variant="outline"
                    onClick={onDelete}
                    className="w-full h-11 border-red-300 text-red-600 hover:bg-red-50 hover:text-red-700"
                  >
                    Xoá phiếu
                  </Button>
                )}
              </DialogFooter>}
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle className="text-primary uppercase tracking-wide">
                  Chi tiết công việc
                </DialogTitle>
                <DialogDescription className="sr-only">
                  Thông tin chi tiết công việc {job.code}
                </DialogDescription>
              </DialogHeader>

              <div className="rounded-md border border-zinc-200 overflow-hidden mt-2">
                <Row label="Phòng - Căn hộ" value={location || "—"} />
                <Row label="Tiêu đề" value={job.title} />
                <Row
                  label="Trạng thái"
                  value={
                    <Badge className={getStatusColor(job.status)}>
                      {getStatusLabel(job.status)}
                    </Badge>
                  }
                />
                <Row label="Ngày tạo" value={formatDateTime(job.created_at)} />
                <Row
                  label="Ngày hoàn thành"
                  value={formatDateTime(job.completion_time)}
                />
                {assignee && <Row label="Người thực hiện" value={assignee} />}
                {isCompleted && job.completion_description && (
                  <Row
                    label="Ghi chú đánh giá"
                    value={
                      <span className="whitespace-pre-wrap">
                        {job.completion_description}
                      </span>
                    }
                  />
                )}
              </div>

              {!readOnly && <div className="mt-3"><JobMaterials id={job.id} /></div>}

              {attachments.length > 0 && (
                <div className="mt-3">
                  <h3 className="text-sm font-semibold mb-2">Ảnh đính kèm</h3>
                  <div className="flex flex-wrap gap-3">
                    {attachments.map((url, idx) => (
                      <JobAttachmentSource key={url} url={url} jobId={job.id}>
                        {source => (
                          <button
                            type="button"
                            onClick={() => setLightboxIdx(idx)}
                            className="group relative w-24 h-24 rounded-md border border-zinc-200 overflow-hidden bg-zinc-50 hover:border-primary hover:shadow-md transition-all cursor-zoom-in"
                            title="Click để xem lớn"
                          >
                            {isPdf(source) ? (
                              <div className="flex items-center justify-center w-full h-full">
                                <FileText className="h-10 w-10 text-muted-foreground" />
                              </div>
                            ) : (
                              <StorageImage
                                value={source}
                                alt="Đính kèm"
                                className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-110"
                              />
                            )}
                          </button>
                        )}
                      </JobAttachmentSource>
                    ))}
                  </div>
                </div>
              )}

              {!readOnly && <DialogFooter className="mt-4">
                {isInProgress && (
                  <>
                    {autoInspection && <AutoInspectionNotice className="sm:mr-auto sm:max-w-sm" />}
                    <Button variant="outline" onClick={onEdit}>
                      Sửa phiếu
                    </Button>
                    {!autoInspection && (
                      <Button
                        className="bg-green-600 hover:bg-green-700 text-white"
                        onClick={onComplete}
                      >
                        Hoàn thành
                      </Button>
                    )}
                  </>
                )}
                {isCompleted && (
                  <Button
                    className="bg-green-600 hover:bg-green-700 text-white"
                    onClick={onAddNotes}
                  >
                    Ghi chú đánh giá
                  </Button>
                )}
              </DialogFooter>}
            </>
          )}
        </DialogContent>
      </Dialog>

      {lightboxUrl &&
        createPortal(
          <div
            ref={backdropRef}
            className="fixed inset-0 z-[100] bg-black/85 flex items-center justify-center overflow-hidden pointer-events-auto"
            onClick={closeLightbox}
          >
          <button
            type="button"
            className="absolute top-4 right-4 z-10 text-white bg-black/50 hover:bg-black/70 rounded-full p-2"
            onClick={(e) => {
              e.stopPropagation();
              closeLightbox();
            }}
            title="Đóng (Esc)"
          >
            <X className="h-5 w-5" />
          </button>
          {hasMultiple && (
            <>
              <button
                type="button"
                className="absolute left-4 top-1/2 z-10 -translate-y-1/2 text-white bg-black/50 hover:bg-black/70 rounded-full p-2"
                onClick={(e) => {
                  e.stopPropagation();
                  goPrev();
                }}
                title="Ảnh trước (←)"
              >
                <ChevronLeft className="h-6 w-6" />
              </button>
              <button
                type="button"
                className="absolute right-4 top-1/2 z-10 -translate-y-1/2 text-white bg-black/50 hover:bg-black/70 rounded-full p-2"
                onClick={(e) => {
                  e.stopPropagation();
                  goNext();
                }}
                title="Ảnh sau (→)"
              >
                <ChevronRight className="h-6 w-6" />
              </button>
              <div className="absolute bottom-4 left-1/2 z-10 -translate-x-1/2 text-white/90 text-sm bg-black/50 rounded-full px-3 py-1">
                {(lightboxIdx ?? 0) + 1} / {attachments.length}
              </div>
            </>
          )}
          <JobAttachmentSource url={lightboxUrl} jobId={job.id}>
            {source => isUnavailableTestMedia(source) ? <TestMediaPlaceholder className="max-w-sm rounded-md p-6" /> : isPdf(source) ? (
              <PdfPreview url={source} title="PDF đính kèm công việc" />
            ) : (
              <div
                ref={setZoomWrap}
                className="inline-flex"
                style={{
                  transformOrigin: "center center",
                  touchAction: "none",
                  willChange: "transform",
                }}
                onClick={(e) => e.stopPropagation()}
              >
                <StorageImage
                  value={source}
                  alt="Đính kèm phóng lớn"
                  draggable={false}
                  className="max-w-[95vw] max-h-[90vh] object-contain rounded-md shadow-2xl select-none pointer-events-none"
                />
              </div>
            )}
          </JobAttachmentSource>
          </div>,
          document.body,
        )}
    </>
  );
}
