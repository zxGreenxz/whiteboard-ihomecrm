// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boundedSignal, CameraLiveConnection } from "@/lib/network-center/cameraLive";

const sessionId = "10000000-0000-4000-8000-000000000001";
const auth = vi.hoisted(() => ({ getSession: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { auth } }));
class Peer {
  static instances: Peer[] = [];
  localDescription = { sdp: "v=0\r\nfixture-video-offer" };
  iceGatheringState = "complete";
  connectionState = "connected";
  frames = 0;
  ontrack: ((event: { track: unknown }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  close = vi.fn();
  addTransceiver = vi.fn();
  createOffer = vi.fn(async () => ({ type: "offer", sdp: this.localDescription.sdp }));
  setLocalDescription = vi.fn(async () => {});
  setRemoteDescription = vi.fn(async () => {});
  addEventListener = vi.fn(); removeEventListener = vi.fn();
  getStats = vi.fn(async () => new Map([["video", { type: "inbound-rtp", kind: "video", framesDecoded: this.frames }]]));
  constructor() { Peer.instances.push(this); }
}
const request = vi.fn<typeof fetch>();
class Stream { readonly tracks: unknown[] = []; addTrack(track: unknown) { this.tracks.push(track); } }
beforeEach(() => {
  vi.useFakeTimers(); Peer.instances = []; vi.clearAllMocks();
  vi.stubGlobal("RTCPeerConnection", Peer);
  vi.stubGlobal("MediaStream", Stream);
  vi.stubGlobal("fetch", request);
  auth.getSession.mockResolvedValue({ data: { session: { access_token: "user-token" } }, error: null });
  request.mockImplementation(async (_url, options) => options?.method === "POST" && options.body ? Response.json({ id: sessionId, answer: "v=0\r\nanswer", expiresAt: Date.now() + 75000 }) : Response.json({ stopped: true }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
const options = () => ({ recorderId: "20000000-0000-4000-8000-000000000001", channel: 1, onStream: vi.fn(), onState: vi.fn() });

describe("live camera browser lifecycle", () => {
  it("removes fallback timeout listeners from long-running parent signals", async () => {
    const any = AbortSignal.any;
    try {
      Object.defineProperty(AbortSignal, "any", { configurable: true, writable: true, value: undefined });
      const controller = new AbortController();
      const remove = vi.spyOn(controller.signal, "removeEventListener");
      const signal = boundedSignal(1_000, controller.signal);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(signal.aborted).toBe(true);
      expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
      expect(controller.signal.aborted).toBe(false);
    } finally { AbortSignal.any = any; }
  });
  it("does not wait for ICE after a stop during local description setup", async () => {
    const connection = new CameraLiveConnection(options());
    const starting = connection.start();
    const peer = Peer.instances[0]!;
    peer.iceGatheringState = "gathering";
    let finish!: () => void;
    peer.setLocalDescription.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    await vi.advanceTimersByTimeAsync(1);
    const stopped = connection.stop();
    finish();
    await vi.advanceTimersByTimeAsync(1);
    expect(vi.getTimerCount()).toBe(0);
    await Promise.all([starting, stopped]);
    expect(request).not.toHaveBeenCalled();
  });
  it.each(["video", "audio"])("attaches one stable stream when %s arrives first, without microphone access", async (first) => {
    const callbacks = { ...options(), onAudio: vi.fn() }; const connection = new CameraLiveConnection(callbacks); await connection.start();
    const peer = Peer.instances[0]!;
    expect(peer.addTransceiver).toHaveBeenCalledWith("audio", { direction: "recvonly" });
    const video = { id: "v", kind: "video" }, audio = Object.assign(new EventTarget(), { id: "a", kind: "audio", readyState: "live", muted: true });
    const tracks = first === "video" ? [video, audio] : [audio, video];
    for (const track of tracks) peer.ontrack!({ track });
    peer.ontrack!({ track: video });
    expect(callbacks.onStream).toHaveBeenCalledOnce();
    expect(callbacks.onStream.mock.calls[0]?.[0].tracks).toEqual(tracks);
    expect(callbacks.onAudio).toHaveBeenLastCalledWith(false);
    audio.muted = false; audio.dispatchEvent(new Event("unmute")); expect(callbacks.onAudio).toHaveBeenLastCalledWith(true);
    await connection.stop();
  });
  it.each(["fullhd", "original"] as const)("requests the selected %s live profile", async (quality) => {
    const connection = new CameraLiveConnection({ ...options(), liveQuality: quality }); await connection.start();
    expect(String(request.mock.calls[0]?.[0])).toContain(`?quality=${quality}`); await connection.stop();
  });
  it("automatically recovers a transient 8x startup failure without another peer or manual retry", async () => {
    request.mockResolvedValueOnce(Response.json({ code: "CAMERA_UNAVAILABLE" }, { status: 502 }));
    const callbacks = options(); const connection = new CameraLiveConnection({ ...callbacks, playback: { start: "2026-10-20T01:00:00Z", end: "2026-10-20T02:00:00Z", quality: "sd", speed: 8 } });
    const started = connection.start(); await vi.advanceTimersByTimeAsync(401); await started;
    expect(request).toHaveBeenCalledTimes(2); expect(Peer.instances).toHaveLength(1); expect(Peer.instances[0]!.setRemoteDescription).toHaveBeenCalledOnce();
    expect(callbacks.onState.mock.calls.some(([state]) => state === "error")).toBe(false); await connection.stop();
  });
  it("đầu ghi gửi hình không giải mã được (mã hoá luồng): báo đúng mã lỗi và câu hướng dẫn, không thử lại", async () => {
    request.mockImplementation(async () => Response.json({ code: "LIVE_STREAM_UNDECODABLE" }, { status: 503 }));
    const callbacks = { ...options(), onErrorCode: vi.fn() }; await new CameraLiveConnection(callbacks).start();
    expect(request).toHaveBeenCalledOnce(); expect(callbacks.onErrorCode).toHaveBeenCalledWith("LIVE_STREAM_UNDECODABLE");
    expect(callbacks.onState).toHaveBeenLastCalledWith("error", expect.stringContaining("mã hoá luồng"));
    expect(Peer.instances[0]!.setRemoteDescription).not.toHaveBeenCalled();
  });
  it("đường truyền hỏng sau khi đã mở: hỏi cổng trước, cổng nói phiên đã đóng thì báo theo mã đó chứ không đổ cho mạng", async () => {
    const fail = async (probe: () => Promise<Response>) => {
      request.mockImplementation(async (_url, init) => init?.method === "POST" && init.body ? Response.json({ id: sessionId, answer: "v=0\r\nanswer", expiresAt: Date.now() + 75000 }) : Response.json({ stopped: true }));
      const callbacks = { ...options(), onErrorCode: vi.fn() }; const connection = new CameraLiveConnection(callbacks); await connection.start();
      request.mockClear().mockImplementation(async (url) => String(url).endsWith(`/sessions/${sessionId}/renew`) ? probe() : Response.json({ stopped: true }));
      const peer = Peer.instances.at(-1)!; peer.connectionState = "failed"; peer.onconnectionstatechange!();
      await vi.advanceTimersByTimeAsync(1);
      expect(request.mock.calls.filter(([url]) => String(url).endsWith("/renew"))).toHaveLength(1);
      return callbacks;
    };
    // Máy khác thay chỗ ⇒ cổng đã xoá phiên: người xem phải thấy lý do thật.
    const displaced = await fail(async () => Response.json({ code: "SESSION_NOT_FOUND" }, { status: 404 }));
    expect(displaced.onErrorCode).toHaveBeenCalledWith("SESSION_NOT_FOUND");
    expect(displaced.onState).toHaveBeenLastCalledWith("error", "Phiên xem đã đóng. Bấm xem lại để kết nối.");
    // Cổng vẫn giữ phiên, cổng bận / chưa xác minh được, hoặc không gọi được cổng ⇒ vẫn là đường truyền của người xem.
    for (const probe of [async () => Response.json({ expiresAt: Date.now() + 75000 }), async () => Response.json({ code: "CAMERA_BUSY" }, { status: 429 }), async () => Response.json({ code: "AUTH_UNAVAILABLE" }, { status: 503 }), () => Promise.reject(new Error("network"))]) {
      const network = await fail(probe);
      expect(network.onErrorCode).not.toHaveBeenCalled();
      expect(network.onState).toHaveBeenLastCalledWith("error", "Không thiết lập được đường truyền video. Hãy thử lại hoặc đổi mạng.");
    }
  });
  it.each([
    { first: "gia hạn", result: "hết quyền" },
    { first: "mất kết nối", result: "còn phiên" },
    { first: "gia hạn", result: "cổng bận" },
    { first: "mất kết nối", result: "đã dừng" },
  ])("gộp kiểm tra phiên đang chờ khi $first xảy ra trước, kết quả $result", async ({ first, result }) => {
    const callbacks = { ...options(), onErrorCode: vi.fn() };
    const connection = new CameraLiveConnection(callbacks);
    await connection.start();
    const peer = Peer.instances[0]!;
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { finish = resolve; });
    request.mockClear().mockImplementation(async (url) => String(url).endsWith("/renew") ? pending : Response.json({ stopped: true }));
    await vi.advanceTimersByTimeAsync(first === "gia hạn" ? 25_000 : 24_900);
    peer.connectionState = "failed";
    peer.onconnectionstatechange!();
    peer.onconnectionstatechange!();
    await vi.advanceTimersByTimeAsync(150);
    if (result === "đã dừng") await connection.stop();
    finish(result === "còn phiên" ? Response.json({ expiresAt: Date.now() + 75_000 })
      : result === "cổng bận" ? Response.json({ code: "CAMERA_BUSY" }, { status: 429 })
        : Response.json({ code: "CAMERA_ACCESS_DENIED" }, { status: 403 }));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(request.mock.calls.map(([url, init]) => [init?.method, String(url).split("/sessions/")[1]])).toEqual([
      ["POST", sessionId + "/renew"], ["DELETE", sessionId],
    ]);
    expect(peer.close).toHaveBeenCalledOnce();
    expect(callbacks.onState.mock.calls.filter(([state]) => state === "error")).toHaveLength(result === "đã dừng" ? 0 : 1);
    if (result === "hết quyền") {
      expect(callbacks.onErrorCode).toHaveBeenCalledWith("CAMERA_ACCESS_DENIED");
      expect(callbacks.onState).toHaveBeenLastCalledWith("error", "Bạn không còn quyền xem camera này.");
    } else {
      expect(callbacks.onErrorCode).not.toHaveBeenCalled();
      if (result !== "đã dừng") expect(callbacks.onState).toHaveBeenLastCalledWith("error", "Không thiết lập được đường truyền video. Hãy thử lại hoặc đổi mạng.");
    }
  });
  it.each(["không có hình", "khung hình cũ", "lỗi đọc"])("không để thống kê video lấn át kết quả kiểm tra quyền đang chờ khi %s", async (scenario) => {
    const callbacks = { ...options(), onErrorCode: vi.fn(), accessToken: "cs_test" };
    const connection = new CameraLiveConnection(callbacks);
    await connection.start();
    const peer = Peer.instances[0]!;
    let resumeStats: (() => void) | undefined;
    if (scenario !== "không có hình") {
      peer.getStats.mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => { resumeStats = resolve; });
        if (scenario === "lỗi đọc") throw new Error("peer lost");
        return new Map([["video", { type: "inbound-rtp", kind: "video", framesDecoded: 25 }]]);
      });
    }
    // Lượt khách ở giây 24 còn chờ khi vượt ngưỡng mất hình 30 giây.
    await vi.advanceTimersByTimeAsync(20_000);
    let finish!: (response: Response) => void;
    request.mockClear().mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }));
    await vi.advanceTimersByTimeAsync(4_000);
    peer.connectionState = "failed";
    peer.onconnectionstatechange!();
    peer.getStats.mockClear();
    resumeStats?.();
    await vi.advanceTimersByTimeAsync(8_000);
    finish(Response.json({ code: "SHARE_ENDED" }, { status: 403 }));
    await vi.advanceTimersByTimeAsync(1);
    expect(callbacks.onErrorCode).toHaveBeenCalledWith("SHARE_ENDED");
    expect(callbacks.onState).toHaveBeenCalledWith("stalled", "Đang kiểm tra kết nối video…");
    expect(callbacks.onState).not.toHaveBeenCalledWith("playing");
    expect(callbacks.onState).toHaveBeenLastCalledWith("error", "Lượt chia sẻ đã hết hạn hoặc đã bị thu hồi.");
    expect(request.mock.calls.map(([url, init]) => [init?.method, String(url).split("/sessions/")[1]]))
      .toEqual([["POST", sessionId + "/renew"]]);
    expect(peer.getStats).not.toHaveBeenCalled();
    expect(peer.close).toHaveBeenCalledOnce();
  });
  it("bounds retries, cancels retry on stop, and never retries permission or uncertain network failures", async () => {
    const playback = { start: "2026-10-20T01:00:00Z", end: "2026-10-20T02:00:00Z", speed: 8 };
    request.mockImplementation(async () => Response.json({ code: "CAMERA_UNAVAILABLE" }, { status: 502 }));
    const failed = new CameraLiveConnection({ ...options(), playback }); const done = failed.start(); await vi.advanceTimersByTimeAsync(2000); await done;
    expect(request).toHaveBeenCalledTimes(3);
    request.mockClear(); const stopped = new CameraLiveConnection({ ...options(), playback }); void stopped.start(); await vi.advanceTimersByTimeAsync(1); await stopped.stop(); await vi.advanceTimersByTimeAsync(2000); expect(request).toHaveBeenCalledOnce();
    for (const failure of [() => Promise.resolve(Response.json({ code: "CAMERA_ACCESS_DENIED" }, { status: 403 })), () => Promise.reject(new Error("network"))]) {
      request.mockClear().mockImplementation(failure); await new CameraLiveConnection({ ...options(), playback }).start(); expect(request).toHaveBeenCalledOnce();
    }
  });
  it("seeks on the existing authenticated session without replacing WebRTC", async () => {
    const connection = new CameraLiveConnection({ ...options(), playback: { start: "2026-10-20T01:00:00Z", end: "2026-10-20T02:00:00Z", quality: "sd" } }); await connection.start();
    request.mockResolvedValueOnce(Response.json({ time: "2026-10-20T01:10:00.000Z", speed: 8, expiresAt: Date.now()+75000 }));
    await connection.seek(Date.parse("2026-10-20T01:10:00Z"),8);
    expect(request.mock.calls[1]?.[0]).toContain(`/sessions/${sessionId}/playback`); expect(Peer.instances).toHaveLength(1); expect(Peer.instances[0]!.close).not.toHaveBeenCalled(); await connection.stop();
  });
  it("uses the default live substream and only requests the main stream for HD", async () => {
    const sd = new CameraLiveConnection({ ...options(), liveQuality: "sd" }); await sd.start(); await sd.stop();
    expect(request.mock.calls[0]?.[0]).toMatch(/\/sessions$/u);
    request.mockClear();
    const hd = new CameraLiveConnection({ ...options(), liveQuality: "hd" }); await hd.start(); await hd.stop();
    expect(request.mock.calls[0]?.[0]).toMatch(/\/sessions\?quality=hd$/u);
    expect(request.mock.calls[0]?.[1]?.headers).toMatchObject({ "Content-Type": "application/sdp" });
  });
  it("uses recording signaling for playback and keeps the same authenticated lease lifecycle", async () => {
    const playback = { start: "2026-10-20T01:00:00.000Z", end: "2026-10-20T02:00:00.000Z" };
    const connection = new CameraLiveConnection({ ...options(), playback }); await connection.start();
    expect(String(request.mock.calls[0]?.[0])).toMatch(/\/channels\/1\/playback$/u);
    expect(request.mock.calls[0]?.[1]).toMatchObject({ headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...playback, offer: Peer.instances[0]!.localDescription.sdp }) });
    connection.stop(); await vi.advanceTimersByTimeAsync(1);
    expect(request.mock.calls.at(-1)?.[1]?.method).toBe("DELETE");
  });
  it("only marks video live after decoded frames advance, then hides frozen pictures", async () => {
    const callbacks = options(); const connection = new CameraLiveConnection(callbacks); await connection.start();
    expect(callbacks.onState).not.toHaveBeenCalledWith("playing");
    Peer.instances[0]!.frames = 25; await vi.advanceTimersByTimeAsync(2000);
    expect(callbacks.onState).toHaveBeenLastCalledWith("playing");
    Peer.instances[0]!.frames = 50; await vi.advanceTimersByTimeAsync(2000);
    expect(callbacks.onState.mock.calls.filter(([value]) => value === "playing")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(12000);
    expect(callbacks.onState).toHaveBeenLastCalledWith("stalled", "Đang mất hình ảnh mới.");
    Peer.instances[0]!.frames = 75; await vi.advanceTimersByTimeAsync(2000);
    expect(callbacks.onState).toHaveBeenLastCalledWith("playing");
    connection.stop();
  });
  it("closes the peer and lease on unmount/stop and does not renew afterwards", async () => {
    const callbacks = options(); const connection = new CameraLiveConnection(callbacks); await connection.start();
    connection.stop(); await vi.advanceTimersByTimeAsync(80000);
    expect(Peer.instances[0]!.close).toHaveBeenCalledOnce();
    expect(callbacks.onStream).toHaveBeenLastCalledWith(null);
    expect(request.mock.calls.some(([url, init]) => String(url).endsWith(`/sessions/${sessionId}`) && init?.method === "DELETE")).toBe(true);
    expect(request.mock.calls.some(([url]) => String(url).endsWith("/renew"))).toBe(false);
  });
  it("stops video when lease renewal loses permission", async () => {
    const callbacks = options(); const connection = new CameraLiveConnection(callbacks); await connection.start();
    request.mockImplementation(async (url) => String(url).endsWith("/renew") ? Response.json({ code: "CAMERA_ACCESS_DENIED" }, { status: 403 }) : Response.json({ stopped: true }));
    await vi.advanceTimersByTimeAsync(25000);
    expect(Peer.instances[0]!.close).toHaveBeenCalledOnce();
    expect(callbacks.onState).toHaveBeenLastCalledWith("error", "Bạn không còn quyền xem camera này.");
  });
  it("releases a session whose create response arrives after stop", async () => {
    let resolve!: (value: Response) => void;
    request.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const callbacks = options(); const connection = new CameraLiveConnection(callbacks); const started = connection.start();
    await vi.advanceTimersByTimeAsync(1); connection.stop();
    resolve(Response.json({ id: sessionId, answer: "v=0\r\nanswer", expiresAt: Date.now() + 75000 }));
    await started; await vi.advanceTimersByTimeAsync(1);
    expect(request.mock.calls.some(([url, init]) => String(url).endsWith(`/sessions/${sessionId}`) && init?.method === "DELETE")).toBe(true);
    expect(Peer.instances[0]!.setRemoteDescription).not.toHaveBeenCalled();
  });
  it("waits for an in-flight create and its deletion before releasing a preview slot", async () => {
    let created!: (value: Response) => void; let deleted!: (value: Response) => void;
    request.mockImplementationOnce(() => new Promise((resolve) => { created = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { deleted = resolve; }));
    const connection = new CameraLiveConnection(options()); void connection.start();
    await vi.advanceTimersByTimeAsync(1);
    let released = false; const stopped = connection.stop().then(() => { released = true; });
    expect(request.mock.calls[0]?.[1]?.signal?.aborted).toBe(false); expect(released).toBe(false);
    created(Response.json({ id: sessionId, answer: "v=0\\r\\nanswer", expiresAt: Date.now() + 75000 }));
    await vi.advanceTimersByTimeAsync(1); expect(released).toBe(false);
    expect(request.mock.calls[1]?.[1]?.method).toBe("DELETE");
    deleted(Response.json({ stopped: true })); await stopped; expect(released).toBe(true);
    expect(Peer.instances[0]!.setRemoteDescription).not.toHaveBeenCalled();
  });
  it("sends credentials in the authorization header only, with a video receive-only offer", async () => {
    const connection = new CameraLiveConnection(options()); await connection.start();
    expect(Peer.instances[0]!.addTransceiver).toHaveBeenCalledWith("video", { direction: "recvonly" });
    expect(request.mock.calls[0]?.[1]).toMatchObject({ headers: { Authorization: "Bearer user-token" }, credentials: "omit", redirect: "error" });
    expect(String(request.mock.calls[0]?.[0])).not.toContain("token"); connection.stop();
  });
});
