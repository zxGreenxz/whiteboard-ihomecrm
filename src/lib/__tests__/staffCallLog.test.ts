import { describe, expect, it } from "vitest";
import {
  CALL_TYPES, callLogDocSchema, callLogSettingsSchema, callRange, callTypeLabel, filterCalls, formatDuration, formatTalkTime,
  phoneStateLabel, telHref, type CallLogEntry,
} from "@/lib/staffCallLog";

const member = {
  id: "u1", name: "Quản lý A", role_title: "Quản lý", paired: true, call_log: "on", app_version: "1.2.0",
  last_seen_at: "2026-01-05T01:00:00Z",
  counts: { incoming: 1, outgoing: 2, missed: 3, rejected: 0, blocked: 0, voicemail: 0, answered_elsewhere: 0, other: 0, total: 6 },
  talk_seconds: 125,
};
const call = { id: 7, user_id: "u1", started_at: "2026-01-05T01:20:00+00:00", type: "missed", duration_sec: 0, number: "0901234567" };
const doc = {
  as_of: "2026-01-05T01:30:00+00:00", scope: "team", organization_id: "org", enabled: true, can_manage: true,
  range: { from: "2026-01-05", to: "2026-01-05", tz: "Asia/Ho_Chi_Minh" },
  members: [member], calls: [call], limit: 2000, truncated: false,
};

describe("hợp đồng dữ liệu nhật ký cuộc gọi", () => {
  it("nhận đúng bản máy chủ trả, kể cả số ẩn và máy chưa báo công tắc", () => {
    expect(callLogDocSchema.parse(doc).calls[0]?.type).toBe("missed");
    const hidden = callLogDocSchema.parse({ ...doc, calls: [{ ...call, number: null }], members: [{ ...member, call_log: null }] });
    expect(hidden.calls[0]?.number).toBeNull();
    expect(hidden.members[0]?.call_log).toBeNull();
    expect(callLogDocSchema.parse({ ...doc, scope: "self", organization_id: null, can_manage: false }).scope).toBe("self");
  });

  it("từ chối loại cuộc gọi lạ, phạm vi lạ, trạng thái công tắc lạ, số đếm âm", () => {
    expect(() => callLogDocSchema.parse({ ...doc, calls: [{ ...call, type: "video" }] })).toThrow();
    expect(() => callLogDocSchema.parse({ ...doc, scope: "all" })).toThrow();
    expect(() => callLogDocSchema.parse({ ...doc, members: [{ ...member, call_log: "yes" }] })).toThrow();
    expect(() => callLogDocSchema.parse({ ...doc, members: [{ ...member, talk_seconds: -1 }] })).toThrow();
    expect(() => callLogDocSchema.parse({ ...doc, range: { ...doc.range, from: "05/01/2026" } })).toThrow();
  });

  it("đọc công tắc của công ty: chưa từng đặt thì không có người đổi", () => {
    expect(callLogSettingsSchema.parse({ organization_id: "org", enabled: false, configured: false, updated_at: null, updated_by: null }).enabled).toBe(false);
    expect(callLogSettingsSchema.parse({
      organization_id: "org", enabled: true, configured: true, updated_at: "2026-01-05T01:00:00+00:00",
      updated_by: { id: "o", name: "Chủ", role_title: null },
    }).updated_by?.name).toBe("Chủ");
  });
});

describe("nhãn và định dạng", () => {
  it("đủ nhãn tiếng Việt cho cả 8 loại", () => {
    expect(CALL_TYPES.map(callTypeLabel)).toEqual([
      "Gọi đến · đã nghe", "Gọi đi", "Nhỡ", "Từ chối", "Bị chặn", "Hộp thư thoại", "Nghe ở máy khác", "Khác",
    ]);
  });

  it("thời lượng m:ss, từ một giờ là h:mm:ss", () => {
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(5)).toBe("0:05");
    expect(formatDuration(65)).toBe("1:05");
    expect(formatDuration(3599)).toBe("59:59");
    expect(formatDuration(3600)).toBe("1:00:00");
    expect(formatDuration(86_400)).toBe("24:00:00");
    expect(formatDuration(-3)).toBe("0:00");
  });

  it("tổng thời gian nói", () => {
    expect(formatTalkTime(0)).toBe("0 phút");
    expect(formatTalkTime(45)).toBe("45 giây");
    expect(formatTalkTime(125)).toBe("2 phút");
    expect(formatTalkTime(3900)).toBe("1 giờ 05 phút");
  });

  it("khoảng ngày theo giờ Việt Nam, kể cả lúc UTC còn là hôm trước", () => {
    // 23:30 UTC ngày 04/01 là 06:30 sáng 05/01 ở Việt Nam.
    const now = new Date("2026-01-04T23:30:00Z");
    expect(callRange("today", now)).toEqual({ from: "2026-01-05", to: "2026-01-05" });
    expect(callRange("yesterday", now)).toEqual({ from: "2026-01-04", to: "2026-01-04" });
    expect(callRange("7d", now)).toEqual({ from: "2025-12-30", to: "2026-01-05" });
  });

  it("trạng thái công tắc trên máy", () => {
    expect(phoneStateLabel({ paired: false, call_log: "on" }).text).toBe("Chưa ghép máy");
    expect(phoneStateLabel({ paired: true, call_log: "on" })).toEqual({ text: "Đã bật trên máy", tone: "success" });
    expect(phoneStateLabel({ paired: true, call_log: "denied" }).tone).toBe("danger");
    expect(phoneStateLabel({ paired: true, call_log: "off" }).text).toBe("Chưa bật trên máy");
    expect(phoneStateLabel({ paired: true, call_log: null }).text).toBe("App chưa báo");
  });

  it("liên kết gọi lại chỉ giữ ký tự quay số; số không có chữ số thì không gọi", () => {
    expect(telHref("+84 901-234-567")).toBe("tel:+84901234567");
    expect(telHref("*31#")).toBe("tel:*31%23");
    expect(telHref("Private")).toBeNull();
    expect(telHref(null)).toBeNull();
  });

  it("lọc theo loại", () => {
    const calls: CallLogEntry[] = [
      { ...call, id: 1, type: "missed" }, { ...call, id: 2, type: "incoming" }, { ...call, id: 3, type: "missed" },
    ] as CallLogEntry[];
    expect(filterCalls(calls, "all").map((c) => c.id)).toEqual([1, 2, 3]);
    expect(filterCalls(calls, "missed").map((c) => c.id)).toEqual([1, 3]);
    expect(filterCalls(calls, "outgoing")).toEqual([]);
  });
});
