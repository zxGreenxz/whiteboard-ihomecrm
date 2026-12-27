/**
 * Dòng giờ dưới ảnh kiểm tra nhà ở màn của chủ. Máy chủ so giờ chụp máy gửi với giờ nhận và giờ mở
 * phiên (migration 20261218092123_khoa_anh_kiem_tra_va_gio_chup), ghi `time_check`; ở đây chỉ đổi kết
 * quả đó ra chữ. Cờ nghi chỉ để chủ xem, không chặn gì.
 */
export interface InspectionPhotoTimeFields {
  exif_time: string | null;
  /** Giờ máy chủ nhận ảnh. */
  created_at?: string | null;
  /** ok · skew · before_start · missing; NULL/thiếu: ảnh trước khi có phép so (hoặc máy chủ chưa lên bản mới). */
  time_check?: string | null;
  time_suspect?: boolean | null;
  /** Giờ nhận trừ giờ chụp, giây; dương = chụp trước lúc gửi. */
  time_skew_seconds?: number | null;
}

export interface InspectionPhotoTimeNote {
  /** «Chụp» khi có giờ chụp máy chủ đã so; «Gửi» khi chỉ có giờ máy chủ nhận. */
  kind: "Chụp" | "Gửi";
  at: string | null;
  warning: string | null;
}

/** Ảnh có giờ chụp thật máy gửi lên (đã so). Ảnh cũ và ảnh không gửi giờ chỉ có giờ nhận. */
const HAS_CAPTURE_TIME = new Set(["ok", "skew", "before_start"]);
const SKEW_LIMIT_MINUTES = 5;

export function formatPhotoSkew(seconds: number): string {
  const s = Math.abs(seconds);
  const minutes = Math.round(s / 60);
  if (minutes <= SKEW_LIMIT_MINUTES) return `hơn ${SKEW_LIMIT_MINUTES} phút`;
  if (minutes < 90) return `${minutes} phút`;
  if (s < 48 * 3600) return `${Math.round(s / 3600)} giờ`;
  return `${Math.round(s / 86_400)} ngày`;
}

export function inspectionPhotoTimeNote(p: InspectionPhotoTimeFields): InspectionPhotoTimeNote {
  const check = p.time_check ?? null;
  const captured = check !== null && HAS_CAPTURE_TIME.has(check);
  let warning: string | null = null;
  if (check === "skew") {
    const skew = p.time_skew_seconds;
    warning = typeof skew !== "number" ? "Nghi: giờ chụp lệch giờ gửi"
      : skew >= 0 ? `Nghi: chụp trước khi gửi ${formatPhotoSkew(skew)}`
        : `Nghi: giờ máy chạy trước ${formatPhotoSkew(skew)}`;
  } else if (check === "before_start") {
    warning = "Nghi: chụp trước lúc mở phiên";
  } else if (check === "missing") {
    warning = "Nghi: máy không gửi giờ chụp";
  } else if (p.time_suspect === true) {
    warning = "Nghi: giờ chụp chưa rõ";
  }
  return {
    kind: captured ? "Chụp" : "Gửi",
    at: captured ? p.exif_time : (p.created_at ?? p.exif_time),
    warning,
  };
}
