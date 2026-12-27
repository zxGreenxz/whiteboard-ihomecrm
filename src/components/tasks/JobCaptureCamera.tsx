import { holdUploadScreen } from '@/lib/storage/uploadScreen';
import type { JobCaptureResult, SavedPhoto } from '@/lib/storage/photoStore';
import { recoveredPhotos, subscribePhotos, assertPhotoOwner, claimPhoto, forgetPhoto, persistPhoto, stagePhotos } from '@/lib/storage/photoResume';
// =============================================================================
// JobCaptureCamera — chụp ảnh TRỰC TIẾP (không cho chọn từ thư viện) cho bước
// "Hoàn thành công việc". Burn watermark ngày/giờ/thứ + ĐỊA CHỈ QUY ĐỔI TỪ GPS
// (reverse-geocode, KHÔNG phải địa chỉ tòa) vào ảnh — Timemark-style. Chốt toạ
// độ + khoảng cách tới tòa lúc bấm chụp. Không bao giờ CHẶN — chỉ ghi audit.
// =============================================================================

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useAuth } from '@/hooks/useAuth';
import { compressImage } from '@/lib/imageCompress';
import { getPublicUrl } from '@/lib/storage';
import { createJobPhotoSender, uploadProgressText, UploadRejectedError, warmUploadConnection } from '@/lib/storage/resilientUpload';
import { Button } from '@/components/ui/button';
import { InlineSkeleton } from '@/components/loading/LoadingState';
import { Camera, X, MapPin, Loader2, RotateCcw, Check, AlertTriangle } from 'lucide-react';
import {
  buildWatermarkLines,
  type GeofenceStatus,
  type WatermarkModel,
} from '@/lib/captureWatermark';
import { distanceMeters, isValidLatLng } from '@/lib/geo';
import { acquireGpsFix, type GpsPhase } from '@/lib/gpsFix';
import { reverseGeocode, GEOCODE_ATTRIBUTION } from '@/lib/reverseGeocode';

export interface JobCaptureBuilding {
  latitude?: number | null;
  longitude?: number | null;
}

export type { JobCaptureResult } from '@/lib/storage/photoStore';

interface JobCaptureCameraProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  building?: JobCaptureBuilding | null;
  geofenceEnabled: boolean;
  radiusM: number;
  photoScope?: string;
  pathForPhoto: (userId: string) => string;
  onCaptured: (result: JobCaptureResult, stored: { path: string; url: string }) => void;
}

type GeoState = GpsPhase;
type CamState = 'starting' | 'live' | 'error';

interface Gps {
  lat: number;
  lng: number;
  accuracy: number;
}

function computeStatus(
  geofenceEnabled: boolean,
  buildingHasCoords: boolean,
  gps: Gps | null,
  distanceM: number | null,
  radiusM: number,
): GeofenceStatus {
  if (!geofenceEnabled) return 'disabled';
  if (!gps) return 'gps_denied';
  if (!buildingHasCoords) return 'no_building_coords';
  return distanceM != null && distanceM > radiusM ? 'out_of_range' : 'ok';
}

/** Overlay watermark hiển thị live (trùng dữ liệu với bản burn vào canvas). */
function WatermarkOverlay({
  model,
  addrLoading,
}: {
  model: WatermarkModel;
  addrLoading: boolean;
}) {
  return (
    <div className="absolute inset-x-0 bottom-0 p-4 pb-6 bg-gradient-to-t from-black/80 via-black/45 to-transparent text-white pointer-events-none">
      <div className="flex items-end gap-3">
        <div className="text-4xl font-bold leading-none tabular-nums">{model.time}</div>
        <div className="w-0.5 self-stretch bg-yellow-400 rounded" />
        <div className="leading-tight">
          <div className="text-sm font-semibold">{model.dateLine}</div>
          <div className="text-xs opacity-90">{model.weekday}</div>
        </div>
      </div>
      <div className="mt-1.5 text-sm text-zinc-100 leading-snug min-h-[1.1rem]">
        {/* Chờ địa chỉ: vạch xám ngay dòng địa chỉ, không chữ "Đang lấy…" (chủ chốt 02/10/2026).
            Overlay chỉ để xem; bản đóng dấu vào ảnh dựng riêng từ model. */}
        {model.address || (addrLoading ? <InlineSkeleton label="địa chỉ" width="12rem" /> : '')}
      </div>
      {model.gpsLine && (
        <div
          className={`mt-0.5 text-xs font-semibold ${
            model.gpsAlert ? 'text-red-400' : 'text-green-300'
          }`}
        >
          {model.gpsLine}
        </div>
      )}
      {model.address && (
        <div className="mt-0.5 text-[10px] text-zinc-400">{GEOCODE_ATTRIBUTION}</div>
      )}
    </div>
  );
}

export default function JobCaptureCamera({
  open,
  onOpenChange,
  building,
  geofenceEnabled,
  radiusM,
  pathForPhoto,
  photoScope,
  onCaptured,
}: JobCaptureCameraProps) {
  const { data: authUser } = useAuth();
  const capturing = useRef<AbortController | null>(null);
  const sending = useRef<AbortController | null>(null);
  const saved = useRef<SavedPhoto | undefined>(undefined);
  const restored = useSyncExternalStore(subscribePhotos, recoveredPhotos).find(p => photoScope && p.field === photoScope && p.capture && p.ready);
  const pending = useRef<{ send: ReturnType<typeof createJobPhotoSender>; file: File; path: string } | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<{ message: string; retakeOnly?: boolean } | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [camState, setCamState] = useState<CamState>('starting');
  const [camError, setCamError] = useState('');
  const [captureError, setCaptureError] = useState('');
  const [geoState, setGeoState] = useState<GeoState>('locating');
  const [gps, setGps] = useState<Gps | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [geoAddress, setGeoAddress] = useState<string | null>(null);
  const [addrLoading, setAddrLoading] = useState(false);
  const lastGeoRef = useRef<{ lat: number; lng: number } | null>(null);
  const [preview, setPreview] = useState<{ url: string; result: JobCaptureResult; restored?: SavedPhoto } | null>(null);
  /** Tăng lên để bắt lại vị trí từ đầu (nút "Thử lấy vị trí lại"). */
  const [retryGeoTick, setRetryGeoTick] = useState(0);
  /** Đã bấm chụp 1 lần khi chưa có vị trí → lần bấm sau mới cho chụp (không CHẶN). */
  const [noGpsArmed, setNoGpsArmed] = useState(false);

  const buildingHasCoords = isValidLatLng(building?.latitude, building?.longitude);
  const liveDistance =
    gps && geofenceEnabled && buildingHasCoords
      ? distanceMeters(gps.lat, gps.lng, building!.latitude!, building!.longitude!)
      : null;
  const liveStatus = computeStatus(geofenceEnabled, buildingHasCoords, gps, liveDistance, radiusM);

  const liveModel = buildWatermarkLines({
    at: now,
    address: geoAddress,
    gps,
    distanceM: liveDistance,
    status: liveStatus,
  });

  // ---- Camera lifecycle ----
  useEffect(() => {
    setPreview(null);
    setProgress(null);
    setUploadError(null);
    if (!open) return;
    warmUploadConnection();
    let cancelled = false;
    setCamState('starting');
    setCamError('');
    setCaptureError('');

    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error('Trình duyệt không hỗ trợ camera');
        }
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play().catch(() => {});
        }
        setCamState('live');
      } catch (e) {
        if (cancelled) return;
        const msg =
          e instanceof Error
            ? e.name === 'NotAllowedError'
              ? 'Bạn cần cho phép truy cập camera để chụp ảnh nghiệm thu'
              : e.name === 'NotFoundError'
                ? 'Không tìm thấy camera trên thiết bị'
                : e.message
            : 'Không mở được camera';
        setCamError(msg);
        setCamState('error');
      }
    })();

    return () => {
      cancelled = true;
      capturing.current?.abort();
      capturing.current = null;
      sending.current?.abort();
      sending.current = null;
      pending.current = null;
      if (saved.current) void forgetPhoto(saved.current);
      saved.current = undefined;
      const stream = streamRef.current;
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      const video = videoRef.current;
      if (video) video.srcObject = null;
    };
  }, [open]);

  // ---- Geolocation (LUÔN chạy để lấy địa chỉ; geofence chỉ điều khiển việc so
  //      khoảng cách). Dùng acquireGpsFix: tái dùng fix của lần mở camera trước
  //      + tự hạ chuẩn sang định vị wifi/cell khi GPS timeout trong nhà, nếu
  //      không thì chụp nhanh 6 mục = 6 ảnh KHÔNG toạ độ (bug 158PVC 27/07). ----
  useEffect(() => {
    if (!open) return;
    setGeoAddress(null);
    lastGeoRef.current = null;
    setGeoState('locating');
    setGps(null);
    const stop = acquireGpsFix((fix, phase) => {
      setGeoState(phase);
      if (fix) setGps({ lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy });
    });
    return stop;
  }, [open, retryGeoTick]);

  // ---- Reverse-geocode địa chỉ từ GPS (debounce + ngưỡng dịch chuyển 20m) ----
  useEffect(() => {
    if (!open || !gps) return;
    if (
      lastGeoRef.current &&
      distanceMeters(gps.lat, gps.lng, lastGeoRef.current.lat, lastGeoRef.current.lng) < 20
    ) {
      return; // đã có địa chỉ cho điểm gần đây
    }
    let cancelled = false;
    const t = setTimeout(async () => {
      setAddrLoading(true);
      const addr = await reverseGeocode(gps.lat, gps.lng);
      if (cancelled) return;
      setAddrLoading(false);
      lastGeoRef.current = { lat: gps.lat, lng: gps.lng }; // đánh dấu đã thử (kể cả null)
      if (addr) setGeoAddress(addr);
    }, 700);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [open, gps]);

  // ---- Đồng hồ live ----
  useEffect(() => {
    if (!open || preview) return;
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, [open, preview]);

  // Có vị trí rồi thì bỏ trạng thái "đã cảnh báo thiếu GPS"
  useEffect(() => {
    if (gps) setNoGpsArmed(false);
  }, [gps]);
  useEffect(() => {
    if (!open) setNoGpsArmed(false);
  }, [open]);

  /** Ảnh chụp lúc này sẽ KHÔNG được tính là bằng chứng tại toà (server đòi ≥1 ảnh 'ok'). */
  const gpsMissing = !gps && geofenceEnabled;

  // ---- Chụp ----
  const handleCapture = useCallback(async (signal: AbortSignal) => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) {
      setCaptureError('Camera chưa có hình. Đợi vài giây rồi chụp lại hoặc mở lại camera.');
      return;
    }
    // Chưa có toạ độ: lần bấm ĐẦU chỉ cảnh báo + bắt lại vị trí, lần bấm sau vẫn
    // cho chụp (luật: không bao giờ CHẶN, chỉ để người dùng biết mình đang mất
    // bằng chứng tại toà thay vì phát hiện lúc bấm Hoàn tất).
    if (gpsMissing && !noGpsArmed) {
      setNoGpsArmed(true);
      setRetryGeoTick((t) => t + 1);
      return;
    }
    const at = new Date();
    const frozenGps = gps;
    const frozenDistance =
      frozenGps && geofenceEnabled && buildingHasCoords
        ? distanceMeters(frozenGps.lat, frozenGps.lng, building!.latitude!, building!.longitude!)
        : null;
    const status = computeStatus(
      geofenceEnabled,
      buildingHasCoords,
      frozenGps,
      frozenDistance,
      radiusM,
    );

    // Bảo đảm có địa chỉ trên ảnh: nếu chưa kịp geocode, thử lấy ngay (có timeout).
    let address = geoAddress;
    if (!address && frozenGps) {
      address = await reverseGeocode(frozenGps.lat, frozenGps.lng);
      if (signal.aborted) return;
      if (address) setGeoAddress(address);
    }

    const model = buildWatermarkLines({ at, address, gps: frozenGps, distanceM: frozenDistance, status });

    const w = video.videoWidth;
    const h = video.videoHeight;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Camera canvas unavailable');
    ctx.drawImage(video, 0, 0, w, h);
    const { drawWatermark } = await import('@/lib/captureWatermark');
    drawWatermark(ctx, w, h, model);

    const blob: Blob | null = await new Promise((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.9),
    );
    if (signal.aborted) return;
    if (!blob?.size) throw new Error('Camera image unavailable');
    const file = new File([blob], `cong-viec-${Date.now()}.jpg`, { type: 'image/jpeg' });
    const url = URL.createObjectURL(blob);
    setPreview({
      url,
      result: {
        file,
        lat: frozenGps?.lat ?? null,
        lng: frozenGps?.lng ?? null,
        distanceM: frozenDistance,
        status,
        address: address ?? null,
        capturedAt: at.toISOString(), // cùng `at` đã vẽ watermark ở dòng trên
      },
    });
  }, [gps, geoAddress, building, buildingHasCoords, geofenceEnabled, radiusM, gpsMissing, noGpsArmed]);

  const takePhoto = async () => {
    if (capturing.current || preview) return;
    const controller = new AbortController();
    capturing.current = controller;
    setCaptureError('');
    try {
      await handleCapture(controller.signal);
    } catch {
      if (!controller.signal.aborted) setCaptureError('Không tạo được ảnh. Hãy chụp lại hoặc mở lại camera.');
    } finally {
      if (capturing.current === controller) capturing.current = null;
    }
  };

  const handleRetake = () => {
    if (sending.current) return;
    pending.current = null;
    if (saved.current) void forgetPhoto(saved.current);
    saved.current = undefined;
    if (preview?.restored) void forgetPhoto(preview.restored);
    setUploadError(null);
    setPreview(null);
  };

  const handleConfirm = async () => {
    if (!preview || sending.current) return;
    const controller = new AbortController();
    sending.current = controller;
    setUploadError(null);
    setProgress('Đang chuẩn bị ảnh…');
    const release = holdUploadScreen();
    const cancel = () => controller.abort();
    let session: AbortSignal | undefined;
    let stored: { path: string; url: string };
    try {
      if (preview.restored) {
        const photo = await claimPhoto(preview.restored);
        if (!photo || controller.signal.aborted || photo.field !== photoScope || !photo.capture) {
          setPreview(null);
          return;
        }
        setPreview(null);
        onCaptured(photo.capture, { path: photo.path, url: getPublicUrl('job-attachments', photo.path) });
        onOpenChange(false);
        return;
      }
      if (!pending.current) {
        const uid = authUser?.id;
        if (!uid) throw new UploadRejectedError(401, 'Thiếu phiên đăng nhập');
        const key = pathForPhoto(uid);
        if (photoScope && !saved.current) {
          const [item] = await stagePhotos([{ bucket: 'job-attachments', path: key, field: photoScope,
            file: preview.result.file, capture: preview.result }]);
          if (controller.signal.aborted) { if (item) void forgetPhoto(item); return; }
          saved.current = item;
        }
        // Giữ ảnh gốc để đối chiếu giờ chụp, GPS và mã ảnh kiểm tra nhà.
        // Nén một lần. Giữ cạnh dài 1.600 px để vẫn đọc được chữ trên ảnh.
        const file = await compressImage(preview.result.file, {
          minBytes: 160 * 1024, targetBytes: 160 * 1024, signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        const path = (saved.current?.path ?? key).replace(/\.jpg$/, file.type === 'image/webp' ? '.webp' : '.jpg');
        if (saved.current) {
          Object.assign(saved.current, { path, file, prepared: true });
          await persistPhoto(saved.current);
          if (controller.signal.aborted) return;
        }
        pending.current = { send: createJobPhotoSender(path, file, undefined, uid), file, path };
      } else if (photoScope && !saved.current) {
        // Sau khi người dùng dừng rồi chọn gửi lại, vẫn dùng chính khoá và byte cũ.
        const { path, file } = pending.current;
        const [item] = await stagePhotos([{ bucket: 'job-attachments', path, field: photoScope,
          file, capture: preview.result, prepared: true }]);
        if (controller.signal.aborted) { if (item) void forgetPhoto(item); return; }
        saved.current = item;
      }
      if (saved.current) {
        session = assertPhotoOwner(saved.current).controller.signal;
        session.addEventListener('abort', cancel, { once: true });
      }
      const { path } = await pending.current.send(p => setProgress(uploadProgressText(p)), controller.signal);
      if (controller.signal.aborted) return;
      if (saved.current) {
        assertPhotoOwner(saved.current);
        await forgetPhoto(saved.current);
        saved.current = undefined;
        if (controller.signal.aborted) return;
      }
      stored = { path, url: getPublicUrl('job-attachments', path) };
    } catch (error) {
      if (controller.signal.aborted) return;
      const status = error instanceof UploadRejectedError ? error.statusCode : 0;
      if (status === 409) {
        if (saved.current) void forgetPhoto(saved.current);
        saved.current = undefined;
        setUploadError({ message: 'Ảnh trong kho không khớp. Hãy chụp ảnh mới.', retakeOnly: true });
      } else {
        setUploadError({ message: status === 401 || status === 403
          ? 'Chưa có quyền lưu ảnh. Kiểm tra tài khoản hoặc liên hệ quản lý.'
          : 'Chưa xác nhận được ảnh. Khi mạng ổn, bấm Gửi lại ảnh. Bạn không cần chụp lại.' });
      }
      return;
    } finally {
      session?.removeEventListener('abort', cancel);
      release();
      if (sending.current === controller) {
        sending.current = null;
        setProgress(null);
      }
    }
    // Chỉ nhánh đã có biên nhận mới được ghi nghiệp vụ. Không lặp lại bước này khi mạng lỗi.
    pending.current = null;
    onCaptured(preview.result, stored);
    setPreview(null);
    onOpenChange(false);
  };

  useEffect(() => {
    if (!preview) return;
    return () => URL.revokeObjectURL(preview.url);
  }, [preview]);

  const geoChip = (() => {
    if (geoState === 'locating')
      return { icon: <Loader2 className="h-3.5 w-3.5 animate-spin" />, text: 'Đang lấy vị trí…', cls: 'bg-black/60' };
    if (geoState === 'ok' && liveStatus === 'out_of_range')
      return { icon: <AlertTriangle className="h-3.5 w-3.5" />, text: `Ngoài phạm vi ${Math.round(liveDistance ?? 0)}m`, cls: 'bg-red-600/80' };
    if (geoState === 'ok' && liveStatus === 'ok')
      return { icon: <MapPin className="h-3.5 w-3.5" />, text: `Trong phạm vi · ${Math.round(liveDistance ?? 0)}m`, cls: 'bg-green-600/80' };
    if (geoState === 'ok' && liveStatus === 'no_building_coords')
      return { icon: <MapPin className="h-3.5 w-3.5" />, text: 'Tòa chưa có toạ độ', cls: 'bg-amber-600/80' };
    if (geoState === 'ok' && liveStatus === 'disabled')
      return { icon: <MapPin className="h-3.5 w-3.5" />, text: 'Đã ghi vị trí', cls: 'bg-black/60' };
    if (geoState === 'denied')
      return { icon: <AlertTriangle className="h-3.5 w-3.5" />, text: 'Không có quyền vị trí', cls: 'bg-amber-600/80' };
    if (geoState === 'unavailable')
      return { icon: <AlertTriangle className="h-3.5 w-3.5" />, text: 'GPS không khả dụng', cls: 'bg-amber-600/80' };
    return null;
  })();

  return (
    <Dialog open={open} onOpenChange={value => { if (!sending.current) onOpenChange(value); }}>
      <DialogContent
        hideClose
        aria-describedby={undefined}
        className="max-w-full w-screen h-[100dvh] p-0 gap-0 border-0 rounded-none !top-0 !left-0 !translate-x-0 !translate-y-0 bg-black"
        onInteractOutside={(e) => e.preventDefault()}
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        <DialogTitle className="sr-only">Chụp ảnh nghiệm thu công việc</DialogTitle>

        <div className="relative w-full h-full overflow-hidden bg-black">
          {/* Video live */}
          <video
            ref={videoRef}
            playsInline
            muted
            autoPlay
            className={`absolute inset-0 w-full h-full object-cover ${preview ? 'hidden' : ''}`}
          />

          {/* Ảnh preview sau khi chụp */}
          {preview && (
            <img src={preview.url} alt="Ảnh vừa chụp" className="absolute inset-0 w-full h-full object-contain bg-black" />
          )}

          {/* Overlay watermark live */}
          {!preview && camState === 'live' && (
            <WatermarkOverlay model={liveModel} addrLoading={addrLoading} />
          )}

          {/* Chip trạng thái GPS (top center) */}
          {!preview && geoChip && (
            <div className={`absolute top-4 left-1/2 -translate-x-1/2 px-3 py-1.5 rounded-full text-white text-xs flex items-center gap-1.5 backdrop-blur-sm ${geoChip.cls}`}>
              {geoChip.icon}
              <span>{geoChip.text}</span>
            </div>
          )}

          {/* Cảnh báo THIẾU VỊ TRÍ ngay tại chỗ chụp — để không phát hiện muộn
              lúc bấm Hoàn tất khi mọi mục đã ✓ (bug 158PVC 27/07). */}
          {!preview && camState === 'live' && gpsMissing && (
            <div className="absolute top-16 left-1/2 -translate-x-1/2 w-[86%] max-w-sm rounded-xl bg-amber-500/95 px-3 py-2.5 text-[13px] leading-snug text-white shadow-lg">
              <div className="font-semibold">Chưa bắt được vị trí</div>
              <div className="mt-0.5 text-white/95">
                Ảnh chụp lúc này KHÔNG tính là bằng chứng tại toà. Ra chỗ thoáng (sân, vỉa hè,
                cạnh cửa sổ) vài giây rồi chụp — cả buổi chỉ cần bắt được 1 lần.
              </div>
              <button
                type="button"
                onClick={() => setRetryGeoTick((t) => t + 1)}
                className="mt-2 rounded-lg bg-white/20 px-2.5 py-1 text-xs font-medium hover:bg-white/30"
              >
                Thử lấy vị trí lại
              </button>
            </div>
          )}

          {/* Nút đóng */}
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="absolute top-4 right-4 z-20 size-12 rounded-full bg-black/60 text-white disabled:opacity-40 flex items-center justify-center backdrop-blur-sm hover:bg-black/80"
            disabled={!!progress}
            aria-label="Đóng"
          >
            <X className="h-5 w-5" />
          </button>

          {/* Trạng thái đang mở camera */}
          {camState === 'starting' && !preview && (
            <div className="absolute inset-0 flex items-center justify-center text-white gap-2">
              <Loader2 className="h-5 w-5 animate-spin" />
              <span>Đang mở camera…</span>
            </div>
          )}

          {/* Lỗi camera */}
          {camState === 'error' && !preview && (
            <div className="absolute inset-0 flex flex-col items-center justify-center text-white gap-3 px-8 text-center">
              <AlertTriangle className="h-8 w-8 text-amber-400" />
              <p className="text-sm">{camError}</p>
              <Button variant="secondary" onClick={() => onOpenChange(false)}>
                Đóng
              </Button>
            </div>
          )}

          {!preview && restored?.capture && (
            <button type="button" className="absolute inset-x-4 bottom-32 z-10 rounded-xl bg-emerald-700 p-3 text-base text-white"
              onClick={() => {
                if (capturing.current || !restored.capture) return;
                setPreview({ url: URL.createObjectURL(restored.capture.file), result: restored.capture, restored });
              }}>
              Xem ảnh đã khôi phục · {new Date(restored.capture.capturedAt).toLocaleString('vi-VN')}
            </button>
          )}
          {/* Thanh hành động dưới cùng */}
          {preview ? (
            <div className="absolute inset-x-0 bottom-0 space-y-3 bg-black/90 p-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] text-white">
              {progress ? (
                <>
                  <div role="status" className="flex min-h-12 items-center justify-center gap-2 text-center text-base font-semibold">
                    <Loader2 className="size-5 shrink-0 animate-spin" /> {progress}
                  </div>
                  <Button type="button" variant="outline" className="min-h-12 w-full bg-transparent text-base text-white"
                    onClick={() => {
                      if (saved.current) void forgetPhoto(saved.current);
                      saved.current = undefined;
                      sending.current?.abort();
                      sending.current = null;
                      setProgress(null);
                      setUploadError({ message: 'Đã dừng gửi. Ảnh vẫn còn ở đây.' });
                    }}>
                    Dừng gửi
                  </Button>
                </>
              ) : (
                <>
                  {uploadError && <p role="alert" className="text-base font-medium text-amber-200">{uploadError.message}</p>}
                  <div className="flex flex-wrap gap-3">
                    <Button type="button" variant="outline"
                      className="min-h-12 flex-1 border-white/50 bg-white/10 text-base text-white hover:bg-white/20 hover:text-white"
                      onClick={handleRetake}>
                      <RotateCcw className="size-5" /> Chụp lại
                    </Button>
                    {!uploadError?.retakeOnly && (
                      <Button type="button" className="min-h-12 flex-1 bg-green-700 text-base text-white hover:bg-green-800"
                        onClick={() => void handleConfirm()}>
                        <Check className="size-5" /> {uploadError ? 'Gửi lại ảnh' : 'Dùng ảnh này'}
                      </Button>
                    )}
                  </div>
                </>
              )}
            </div>
          ) : (
            camState === 'live' && (
              <div className="absolute inset-x-0 bottom-0 h-28 flex flex-col items-center justify-center gap-1.5 pointer-events-none">
                {captureError && (
                  <p role="alert" className="absolute bottom-full mx-3 rounded-lg bg-black/90 px-3 py-2 text-center text-sm text-amber-200">
                    {captureError}
                  </p>
                )}
                {gpsMissing && noGpsArmed && (
                  <span className="rounded-full bg-black/70 px-3 py-1 text-[11px] text-amber-200">
                    Bấm lần nữa để chụp dù chưa có vị trí
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => void takePhoto()}
                  className={`pointer-events-auto rounded-full flex items-center justify-center active:scale-95 transition-transform shadow-lg ${
                    gpsMissing ? 'bg-amber-300 ring-4 ring-amber-400/40' : 'bg-white/95 ring-4 ring-white/40'
                  }`}
                  style={{ height: '4.5rem', width: '4.5rem' }}
                  aria-label="Chụp ảnh"
                >
                  <Camera className="h-7 w-7 text-zinc-900" />
                </button>
              </div>
            )
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
