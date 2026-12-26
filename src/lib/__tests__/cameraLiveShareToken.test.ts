// @vitest-environment jsdom
// Phiên chia sẻ camera (`cs_…`) thay đăng nhập CRM cho MỌI lời gọi cổng video của một kết nối: không hỏi phiên
// Supabase, gửi đúng Bearer; cổng báo SHARE_ENDED thì kết nối dừng và báo mã cho trang khách.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boundedSignal, CameraLiveConnection, CameraLiveError, cameraLiveCapabilities } from "@/lib/network-center/cameraLive";

const sessionId = "10000000-0000-4000-8000-000000000001";
const recorderId = "20000000-0000-4000-8000-000000000001";
// Dựng lúc chạy để máy quét bí mật không coi chuỗi giả là token thật.
const shareToken = `cs_${"Q".repeat(43)}`;
const auth = vi.hoisted(() => ({ getSession: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { auth } }));
class Peer {
  static instances: Peer[] = [];
  localDescription = { sdp: "v=0\r\nfixture-video-offer" };
  iceGatheringState = "complete";
  connectionState = "connected";
  ontrack: ((event: { track: unknown }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  close = vi.fn();
  addTransceiver = vi.fn();
  createOffer = vi.fn(async () => ({ type: "offer", sdp: this.localDescription.sdp }));
  setLocalDescription = vi.fn(async () => {});
  setRemoteDescription = vi.fn(async () => {});
  addEventListener = vi.fn(); removeEventListener = vi.fn();
  getStats = vi.fn(async () => new Map());
  constructor() { Peer.instances.push(this); }
}
class Stream { addTrack() { /* Media tracks are not exercised here. */ } }
const request = vi.fn<typeof fetch>();
const authorization = (index: number) => (request.mock.calls[index]?.[1]?.headers as Record<string, string> | undefined)?.Authorization;
const playback = { start: "2026-11-10T01:00:00.000Z", end: "2026-11-10T02:00:00.000Z", quality: "sd" as const };

beforeEach(() => {
  vi.useFakeTimers(); Peer.instances = []; vi.clearAllMocks();
  vi.stubGlobal("RTCPeerConnection", Peer);
  vi.stubGlobal("MediaStream", Stream);
  vi.stubGlobal("fetch", request);
  auth.getSession.mockResolvedValue({ data: { session: { access_token: "staff-session" } }, error: null });
  request.mockReset().mockImplementation(async (url, options) => {
    if (String(url).endsWith(`/recorders/${recorderId}`)) return Response.json({ channels: [3], maxView: 1, leaseSeconds: 75, archive: false, liveQualities: [], playback: true, playbackControl: true, playbackSpeeds: [1, 2, 4], playbackQualities: ["sd", "hd"] });
    if (String(url).endsWith("/playback") && String(url).includes("/sessions/")) return Response.json({ time: "2026-11-10T01:10:00.000Z", speed: 2, expiresAt: Date.now() + 75000 });
    return options?.method === "POST" && options.body ? Response.json({ id: sessionId, answer: "v=0\r\nanswer", expiresAt: Date.now() + 75000 }) : Response.json({ stopped: true });
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("camera gateway with a share session", () => {
  it("reads restricted capabilities with the share token and never asks for a CRM session", async () => {
    const capabilities = await cameraLiveCapabilities(recorderId, new AbortController().signal, shareToken);
    expect(capabilities).toMatchObject({ channels: [3], archive: false, liveQualities: [], playbackQualities: ["sd", "hd"] });
    expect(authorization(0)).toBe(`Bearer ${shareToken}`);
    expect(String(request.mock.calls[0]?.[0])).not.toContain(shareToken);
    expect(auth.getSession).not.toHaveBeenCalled();
  });

  it("uses the share token for playback creation, seeking, renewal and release", async () => {
    const connection = new CameraLiveConnection({ recorderId, channel: 3, accessToken: shareToken, playback, onStream: vi.fn(), onState: vi.fn() });
    await connection.start();
    expect(String(request.mock.calls[0]?.[0])).toMatch(/\/channels\/3\/playback$/u);
    expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toMatchObject({ ...playback, offer: Peer.instances[0]!.localDescription.sdp });
    await connection.seek(Date.parse("2026-11-10T01:10:00Z"), 2);
    await vi.advanceTimersByTimeAsync(4_000);
    connection.stop(); await vi.advanceTimersByTimeAsync(1);
    const paths = request.mock.calls.map(([url, init]) => `${init?.method} ${String(url).replace(/^.*\/v1/u, "")}`);
    expect(paths).toEqual([
      "POST /recorders/20000000-0000-4000-8000-000000000001/channels/3/playback",
      `POST /sessions/${sessionId}/playback`,
      `POST /sessions/${sessionId}/renew`,
      `DELETE /sessions/${sessionId}`,
    ]);
    expect(request.mock.calls.map((_, index) => authorization(index))).toEqual(Array(4).fill(`Bearer ${shareToken}`));
    expect(auth.getSession).not.toHaveBeenCalled();
  });

  it.each([
    { code: "SHARE_ENDED", status: 401, message: "Lượt chia sẻ đã hết hạn hoặc đã bị thu hồi." },
    { code: "SESSION_NOT_FOUND", status: 404, message: "Phiên xem đã đóng. Bấm xem lại để kết nối." },
  ])("stops and reports $code on renewal without releasing a closed guest session twice", async ({ code, status, message }) => {
    const onState = vi.fn(); const onErrorCode = vi.fn();
    const connection = new CameraLiveConnection({ recorderId, channel: 3, accessToken: shareToken, playback, onStream: vi.fn(), onState, onErrorCode });
    await connection.start();
    request.mockImplementation(async (url) => String(url).endsWith("/renew") ? Response.json({ code }, { status }) : Response.json({ stopped: true }));
    await vi.advanceTimersByTimeAsync(4_000);
    expect(onErrorCode).toHaveBeenCalledWith(code);
    expect(request.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
    expect(onState).toHaveBeenLastCalledWith("error", message);
    expect(Peer.instances[0]!.close).toHaveBeenCalledOnce();
    expect(new CameraLiveError("SHARE_SCOPE_DENIED").message).toBe("Lượt chia sẻ không cho phép thao tác này.");
  });

  it.each([
    { code: "SHARE_ENDED", status: 401, expectedDeletes: 0 },
    { code: "SESSION_NOT_FOUND", status: 404, expectedDeletes: 0 },
    { code: "SESSION_OWNER_MISMATCH", status: 403, expectedDeletes: 1 },
    { code: "AUTH_UNAVAILABLE", status: 503, expectedDeletes: 1 },
  ])("seeking with $code only releases a session the gateway may still hold", async ({ code, status, expectedDeletes }) => {
    const connection = new CameraLiveConnection({ recorderId, channel: 3, accessToken: shareToken, playback, onStream: vi.fn(), onState: vi.fn() });
    await connection.start();
    request.mockResolvedValueOnce(Response.json({ code }, { status }));
    await expect(connection.seek(Date.parse("2026-11-10T01:10:00Z"), 2)).rejects.toMatchObject({ code });
    await connection.stop();
    expect(request.mock.calls.filter(([, init]) => init?.method === "DELETE")).toHaveLength(expectedDeletes);
    expect(Peer.instances[0]!.close).toHaveBeenCalledOnce();
  });

  it("only checks the share while a viewer is playing and never starts overlapping renewals", async () => {
    const connection = new CameraLiveConnection({ recorderId, channel: 3, accessToken: shareToken, playback, onStream: vi.fn(), onState: vi.fn() });
    const renewals = () => request.mock.calls.filter(([url]) => String(url).endsWith("/renew")).length;
    await cameraLiveCapabilities(recorderId, new AbortController().signal, shareToken);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(renewals()).toBe(0);
    await connection.start();
    let finish!: (response: Response) => void;
    request.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }));
    await vi.advanceTimersByTimeAsync(3_999);
    expect(renewals()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(renewals()).toBe(1);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(renewals()).toBe(1);
    finish(Response.json({ expiresAt: Date.now() + 75_000 }));
    await vi.advanceTimersByTimeAsync(4_000);
    expect(renewals()).toBe(2);
    await connection.stop();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(renewals()).toBe(2);
    expect(auth.getSession).not.toHaveBeenCalled();
  });

  it.each([true, false])("keeps the staff renewal interval at 25 seconds (playback %s)", async (recorded) => {
    const connection = new CameraLiveConnection({ recorderId, channel: 3, ...(recorded ? { playback } : {}), onStream: vi.fn(), onState: vi.fn() });
    const renewals = () => request.mock.calls.filter(([url]) => String(url).endsWith("/renew")).length;
    await connection.start();
    await vi.advanceTimersByTimeAsync(24_999);
    expect(renewals()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(renewals()).toBe(1);
    await connection.stop();
  });

  it("does not retry a scope denial and refuses an empty share token without calling the gateway", async () => {
    request.mockResolvedValue(Response.json({ code: "SHARE_SCOPE_DENIED" }, { status: 403 }));
    const onErrorCode = vi.fn(); const onState = vi.fn();
    await new CameraLiveConnection({ recorderId, channel: 3, accessToken: shareToken, playback, onStream: vi.fn(), onState, onErrorCode }).start();
    expect(request).toHaveBeenCalledOnce();
    expect(onErrorCode).toHaveBeenCalledWith("SHARE_SCOPE_DENIED");
    request.mockClear();
    await expect(cameraLiveCapabilities(recorderId, new AbortController().signal, "")).rejects.toMatchObject({ code: "SHARE_ENDED" });
    expect(request).not.toHaveBeenCalled();
    expect(auth.getSession).not.toHaveBeenCalled();
  });

  it("keeps staff calls on the CRM session when no share token is given", async () => {
    await cameraLiveCapabilities(recorderId, new AbortController().signal);
    expect(auth.getSession).toHaveBeenCalledOnce();
    expect(authorization(0)).toBe("Bearer staff-session");
  });
});

describe("tín hiệu huỷ có giới hạn thời gian trên trình duyệt cũ", () => {
  const native = { any: AbortSignal.any, timeout: AbortSignal.timeout };
  afterEach(() => { AbortSignal.any = native.any; AbortSignal.timeout = native.timeout; vi.useRealTimers(); });

  it("iPhone cũ không có AbortSignal.any / AbortSignal.timeout: vẫn huỷ theo tín hiệu gốc và theo hạn giờ, không ném lỗi", () => {
    // Safari < 16 không có cả hai; Safari 16–17.3 chỉ thiếu `any`.
    for (const missing of [["any", "timeout"], ["any"]] as const) {
      AbortSignal.any = native.any; AbortSignal.timeout = native.timeout;
      for (const name of missing) (AbortSignal as unknown as Record<string, unknown>)[name] = undefined;
      vi.useFakeTimers();
      const parent = new AbortController();
      const followsParent = boundedSignal(25_000, parent.signal);
      expect(followsParent.aborted).toBe(false);
      parent.abort();
      expect(followsParent.aborted).toBe(true);
      const timesOut = boundedSignal(25_000, new AbortController().signal);
      vi.advanceTimersByTime(24_999); expect(timesOut.aborted).toBe(false);
      vi.advanceTimersByTime(2); expect(timesOut.aborted).toBe(true);
      const alreadyAborted = new AbortController(); alreadyAborted.abort();
      expect(boundedSignal(25_000, alreadyAborted.signal).aborted).toBe(true);
      vi.useRealTimers();
    }
  });
  it("trình duyệt mới giữ nguyên cách cũ: gộp tín hiệu gốc với hạn giờ", () => {
    const parent = new AbortController();
    const signal = boundedSignal(25_000, parent.signal);
    parent.abort();
    expect(signal.aborted).toBe(true);
  });
});
