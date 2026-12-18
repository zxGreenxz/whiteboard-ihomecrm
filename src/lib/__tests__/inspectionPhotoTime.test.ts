import { describe, expect, it } from "vitest";
import { formatPhotoSkew, inspectionPhotoTimeNote } from "../inspectionPhotoTime";

const SHOT = "2026-12-21T01:00:00.000Z";
const RECEIVED = "2026-12-21T01:07:00.000Z";

describe("inspectionPhotoTimeNote", () => {
  it("giờ đã so: hiện giờ chụp, không cảnh báo", () => {
    expect(inspectionPhotoTimeNote({ exif_time: SHOT, created_at: RECEIVED, time_check: "ok", time_suspect: false, time_skew_seconds: 30 }))
      .toEqual({ kind: "Chụp", at: SHOT, warning: null });
  });

  it("lệch giờ nhận: nói rõ phía lệch", () => {
    expect(inspectionPhotoTimeNote({ exif_time: SHOT, created_at: RECEIVED, time_check: "skew", time_suspect: true, time_skew_seconds: 420 }))
      .toEqual({ kind: "Chụp", at: SHOT, warning: "Nghi: chụp trước khi gửi 7 phút" });
    expect(inspectionPhotoTimeNote({ exif_time: SHOT, time_check: "skew", time_suspect: true, time_skew_seconds: -360 }).warning)
      .toBe("Nghi: giờ máy chạy trước 6 phút");
    expect(inspectionPhotoTimeNote({ exif_time: SHOT, time_check: "skew", time_suspect: true, time_skew_seconds: null }).warning)
      .toBe("Nghi: giờ chụp lệch giờ gửi");
  });

  it("trước giờ mở phiên và không gửi giờ", () => {
    expect(inspectionPhotoTimeNote({ exif_time: SHOT, time_check: "before_start", time_suspect: true, time_skew_seconds: 240 }))
      .toEqual({ kind: "Chụp", at: SHOT, warning: "Nghi: chụp trước lúc mở phiên" });
    // Máy không gửi giờ: giờ lưu là giờ nhận, nên ghi «Gửi».
    expect(inspectionPhotoTimeNote({ exif_time: RECEIVED, created_at: RECEIVED, time_check: "missing", time_suspect: true, time_skew_seconds: null }))
      .toEqual({ kind: "Gửi", at: RECEIVED, warning: "Nghi: máy không gửi giờ chụp" });
  });

  it("ảnh cũ chưa so (hoặc máy chủ chưa lên bản mới): giờ gửi, không cảnh báo", () => {
    expect(inspectionPhotoTimeNote({ exif_time: SHOT, created_at: RECEIVED, time_check: null, time_suspect: null }))
      .toEqual({ kind: "Gửi", at: RECEIVED, warning: null });
    expect(inspectionPhotoTimeNote({ exif_time: SHOT })).toEqual({ kind: "Gửi", at: SHOT, warning: null });
    expect(inspectionPhotoTimeNote({ exif_time: SHOT, time_check: "khac", time_suspect: true }).warning).toBe("Nghi: giờ chụp chưa rõ");
  });
});

describe("formatPhotoSkew", () => {
  it("phút, giờ, ngày; sát ngưỡng ghi «hơn 5 phút»", () => {
    expect(formatPhotoSkew(301)).toBe("hơn 5 phút");
    expect(formatPhotoSkew(-320)).toBe("hơn 5 phút");
    expect(formatPhotoSkew(330)).toBe("6 phút");
    expect(formatPhotoSkew(6 * 60)).toBe("6 phút");
    expect(formatPhotoSkew(89 * 60)).toBe("89 phút");
    expect(formatPhotoSkew(3 * 3600)).toBe("3 giờ");
    expect(formatPhotoSkew(-5 * 86_400)).toBe("5 ngày");
  });
});
