import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";

export const cameraVideoEndpoint = "https://crm-hermes.chillhome.io.vn/camera-live/v1";
const endpoint = cameraVideoEndpoint;
const sessionSchema = z.object({ id: z.string().guid(), answer: z.string().min(1).max(65_536), expiresAt: z.number() });
export type CameraPlaybackQuality = "sd" | "hd" | "fullhd" | "original";
export type CameraLiveQuality = CameraPlaybackQuality;
const capabilitiesSchema = z.object({ channels: z.array(z.number().int().positive()), maxView: z.number().int().positive(), leaseSeconds: z.number().positive(), archive: z.boolean().optional().default(false), playback: z.boolean().optional().default(false), playbackControl: z.boolean().optional().default(false), playbackPreview: z.boolean().optional().default(false), playbackSpeeds: z.array(z.union([z.literal(1), z.literal(2), z.literal(4), z.literal(6), z.literal(8)])).optional().default([1]), playbackQualities: z.array(z.enum(["sd", "hd", "fullhd", "original"])).optional().default([]), liveQualities: z.array(z.enum(["sd", "hd", "fullhd", "original"])).optional().default(["sd"]),
  // Chỉ có trong phiên khách của đầu ghi có thể phát sớm hơn mốc được xin: cổng xin đầu ghi trễ hơn chừng này giây.
  playbackStartLeadSeconds: z.number().int().min(0).max(300).optional() });
const messages: Record<string, string> = {
  LOGIN_REQUIRED: "Phiên đăng nhập đã hết. Vui lòng đăng nhập lại.",
  SESSION_EXPIRED: "Phiên xem đã hết hạn. Bấm xem lại để kết nối.",
  AUTH_UNAVAILABLE: "Chưa xác minh được phiên đăng nhập. Vui lòng thử lại.",
  CAMERA_ACCESS_DENIED: "Bạn không còn quyền xem camera này.",
  CAMERA_NOT_CONFIGURED: "Đầu ghi chưa được cấu hình xem trực tiếp.",
  CAMERA_LIMIT: "Đã đạt giới hạn số camera đang xem. Hãy dừng bớt cửa sổ khác.",
  CAMERA_BUSY: "Hệ thống đang bận. Vui lòng thử lại.",
  LIVE_VIEW_CLOSED: "Phiên xem cũ đã đóng. Bấm Làm mới camera để kết nối lại.",
  CAMERA_QUALITY_LIMIT: "Đang có luồng chất lượng cao khác. Hãy chọn SD, độ phân giải gốc hoặc dừng bớt luồng HD/Full HD.",
  CODEC_UNSUPPORTED: "Trình duyệt chưa hỗ trợ định dạng của camera. Hãy thử Chrome hoặc Edge mới trên máy có hỗ trợ H.265.",
  CAMERA_UNAVAILABLE: "Chưa nhận được video từ đầu ghi. Vui lòng thử lại.",
  LIVE_STREAM_UNDECODABLE: "Đầu ghi có gửi hình nhưng không giải mã được, thường do đầu ghi đang bật mã hoá luồng (Hik-Connect). Cần tắt mã hoá luồng trên đầu ghi để xem trực tiếp.",
  ARCHIVE_NOT_CONFIGURED: "Đầu ghi chưa được bật dịch vụ xem lại và xuất video. Cần cấu hình dịch vụ camera trên máy chủ.",
  INVALID_ARCHIVE_RANGE: "Khoảng thời gian chưa hợp lệ. Xem mỗi đoạn tối đa 10 phút; xuất mỗi file tối đa 30 phút và không chọn giờ tương lai.",
  ARCHIVE_BUSY: "Đang có tác vụ xử lý video. Hãy chờ hoàn tất hoặc hủy tác vụ đang chạy rồi thử lại.",
  RECORDING_UNAVAILABLE: "Không lấy được bản ghi trong khoảng này. Có thể video đã bị ghi đè, đầu ghi mất kết nối hoặc không hỗ trợ xem lại. Hãy thử khoảng ngắn hơn.",
  ARCHIVE_INCOMPLETE: "Đầu ghi trả về thiếu thời lượng đã chọn. Hãy thu hẹp khoảng thời gian; chưa tạo file để tránh cung cấp đoạn bị thiếu.",
  ARCHIVE_TOO_LARGE: "Đoạn video vượt giới hạn dung lượng. Hãy chia thành các đoạn ngắn hơn.",
  ARCHIVE_EXPIRED: "Đoạn video tạm đã hết hạn. Hãy chọn xem hoặc xuất lại.",
  ARCHIVE_CANCELLED: "Yêu cầu trích xuất đã được hủy. Có thể tạo đoạn video mới.",
  ARCHIVE_REQUEST_CONFLICT: "Yêu cầu đã tồn tại với khoảng thời gian khác. Hãy tạo yêu cầu mới.",
  ARCHIVE_STORAGE_FULL: "Máy chủ chưa đủ dung lượng tạm để trích xuất. Hãy thử lại sau khi các đoạn cũ được dọn.",
  ARCHIVE_ENCODER_FAILED: "Dịch vụ xử lý video chưa hoạt động. Vui lòng báo người quản trị.",
  ARCHIVE_DOWNLOAD_INVALID: "File tải về không khớp bản trích xuất. Vui lòng thử lại.",
  INVALID_PLAYBACK_RANGE: "Chọn khoảng xem lại tối đa 24 giờ, không chọn giờ tương lai.",
  PLAYBACK_BUSY: "Đang có nhiều phiên xem lại. Hãy dừng bớt cửa sổ hoặc thử lại sau.",
  PLAYBACK_QUALITY_UNAVAILABLE: "Dịch vụ chưa hỗ trợ chất lượng đã chọn. Hãy tải lại trang để cập nhật.",
  SHARE_ENDED: "Lượt chia sẻ đã hết hạn hoặc đã bị thu hồi.",
  SHARE_SCOPE_DENIED: "Lượt chia sẻ không cho phép thao tác này.",
  VIDEO_NETWORK_ERROR: "Mất kết nối tới máy chủ video. Kiểm tra mạng rồi bấm thử lại.",
  PLAYBACK_CONTROL_FAILED: "Đầu ghi chưa chuyển được tới mốc đã chọn. Bấm thử lại hoặc chọn mốc khác.",
  PLAYBACK_CONTROL_UNAVAILABLE: "Đầu ghi chưa chuyển được tới mốc đã chọn. Bấm thử lại hoặc chọn mốc khác.",
  SESSION_NOT_FOUND: "Phiên xem đã đóng. Bấm xem lại để kết nối.",
};
/**
 * Tín hiệu huỷ có giới hạn thời gian. `AbortSignal.any` chỉ có từ Safari 17.4 và `AbortSignal.timeout` từ Safari 16:
 * điện thoại cũ của khách thuê không có, gọi thẳng sẽ ném TypeError và mọi lệnh tới cổng video báo lỗi mạng giả.
 */
export function boundedSignal(ms: number, signal?: AbortSignal): AbortSignal {
  if (typeof AbortSignal.timeout === "function") {
    if (!signal) return AbortSignal.timeout(ms);
    if (typeof AbortSignal.any === "function") return AbortSignal.any([signal, AbortSignal.timeout(ms)]);
  }
  const controller = new AbortController();
  const timer = setTimeout(stop, ms);
  // A single parent signal lives for many lease renewals or export polls on older phones.
  function stop() { clearTimeout(timer); signal?.removeEventListener("abort", stop); controller.abort(); }
  if (signal?.aborted) stop(); else signal?.addEventListener("abort", stop, { once: true });
  return controller.signal;
}
/** Mã cổng trả khi phiên xem thật sự không còn (bị thay chỗ, hết lease, hết quyền): khác với cổng bận hay lỗi mạng. */
const SESSION_ENDED = ["SESSION_NOT_FOUND", "SESSION_EXPIRED", "SESSION_OWNER_MISMATCH", "SHARE_ENDED", "LOGIN_REQUIRED", "CAMERA_ACCESS_DENIED"];
export class CameraLiveError extends Error {
  constructor(readonly code: string) { super(messages[code] ?? "Không thể kết nối video. Vui lòng thử lại."); }
}
/** A share session (`cs_…`) replaces the CRM login for every call of that viewer; staff calls keep the Supabase session. */
async function bearerToken(accessToken?: string) {
  if (accessToken !== undefined) {
    if (!accessToken) throw new CameraLiveError("SHARE_ENDED");
    return accessToken;
  }
  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session) throw new CameraLiveError("LOGIN_REQUIRED");
  return data.session.access_token;
}
async function liveRequest(path: string, method: string, body?: string, signal?: AbortSignal, contentType = "application/sdp", viewId?: string, accessToken?: string) {
  const token = await bearerToken(accessToken);
  let response: Response;
  try {
    response = await fetch(endpoint + path, {
      method, headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": contentType } : {}), ...(viewId ? { "X-Camera-View-Id": viewId } : {}) },
      ...(body ? { body } : {}), signal: boundedSignal(25_000, signal),
      credentials: "omit", redirect: "error", cache: "no-store",
    });
  } catch { throw new CameraLiveError("VIDEO_NETWORK_ERROR"); }
  const result: unknown = await response.json();
  if (!response.ok) {
    const parsed = z.object({ code: z.string() }).safeParse(result);
    throw new CameraLiveError(parsed.success ? parsed.data.code : "CAMERA_UNAVAILABLE");
  }
  return result;
}
const liveViews = new Map<string, { id: string; previous?: string; preparing?: Promise<void>; ready?: boolean }>();
const viewLocks = new Map<string, Promise<boolean>>();
function claimLiveView(id: string): Promise<boolean> {
  let claimed = viewLocks.get(id);
  if (!claimed) {
    claimed = new Promise<boolean>((resolve) => {
      if (!navigator.locks) { resolve(false); return; }
      // The browser releases this lock when the document dies, including a reload/crash.
      // An inherited sessionStorage UUID alone is not proof that its tab has closed.
      void navigator.locks.request(`camera-live-view:${id}`, { ifAvailable: true }, (lock) => {
        resolve(Boolean(lock));
        if (lock) return new Promise<void>(() => {});
      }).catch(() => resolve(false));
    });
    viewLocks.set(id, claimed);
  }
  return claimed;
}
export async function prepareCameraLiveView(recorderId: string) {
  z.string().guid().parse(recorderId);
  let view = liveViews.get(recorderId);
  if (!view) {
    let previous: string | undefined;
    const key = `camera-live-view:${recorderId}`;
    try {
      // A duplicated/new tab can inherit sessionStorage; it must not close its opener's video.
      const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
      if (navigation?.type === "reload" || navigation?.type === "back_forward") {
        const stored = z.string().guid().safeParse(sessionStorage.getItem(key));
        if (stored.success) previous = stored.data;
      }
    } catch { /* Storage can be unavailable; the server still enforces short leases. */ }
    view = { id: crypto.randomUUID(), ...(previous ? { previous } : {}) };
    liveViews.set(recorderId, view);
  }
  const current = view;
  if (!current.ready) {
    current.preparing ??= (async () => {
      // An active tab owns its lock, even if a duplicate tab reloads before opening video.
      if (current.previous && await claimLiveView(current.previous)) await liveRequest(`/recorders/${recorderId}/live-views/${current.previous}`, "DELETE");
      await claimLiveView(current.id);
      delete current.previous;
      try { sessionStorage.setItem(`camera-live-view:${recorderId}`, current.id); } catch { /* Optional recovery storage. */ }
      current.ready = true;
    })().finally(() => { delete current.preparing; });
    await current.preparing;
  }
  return current.id;
}
export async function cameraLiveCapabilities(recorderId: string, signal: AbortSignal, accessToken?: string) {
  z.string().guid().parse(recorderId);
  return capabilitiesSchema.parse(await liveRequest(`/recorders/${recorderId}`, "GET", undefined, signal, undefined, undefined, accessToken));
}
export type CameraLiveCapabilities = z.infer<typeof capabilitiesSchema>;
export type CameraLiveState = "connecting" | "playing" | "stalled" | "stopped" | "error";
export interface CameraLiveOptions {
  recorderId: string; channel: number; liveQuality?: CameraLiveQuality; audio?: boolean; viewId?: string;
  playback?: { start: string; end: string; position?: string; speed?: number; quality?: CameraPlaybackQuality };
  /** Share session string sent as the Bearer token instead of the CRM login (tenant replay links). */
  accessToken?: string;
  onStream(stream: MediaStream | null): void;
  onAudio?(available: boolean): void;
  onState(state: CameraLiveState, message?: string): void;
  /** Gateway error code behind an "error" state, e.g. SHARE_ENDED; called just before onState("error"). */
  onErrorCode?(code: string): void;
}
export class CameraLiveConnection {
  private peer: RTCPeerConnection | undefined;
  private sessionId: string | undefined;
  private readonly abort = new AbortController();
  private renewTimer: ReturnType<typeof setInterval> | undefined;
  private statsTimer: ReturnType<typeof setInterval> | undefined;
  private stopped = false;
  private renewing = false;
  private transportLost = false;
  private checking = false;
  private starting: Promise<void> | undefined;
  private releasing: Promise<void> | undefined;
  constructor(private readonly options: CameraLiveOptions) {}

  start() { return this.starting ??= this.connect(); }
  private async connect() {
    if (this.stopped) return;
    try {
      z.string().guid().parse(this.options.recorderId);
      z.number().int().min(1).max(64).parse(this.options.channel);
      this.options.onState("connecting");
      const peer = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
      this.peer = peer; peer.addTransceiver("video", { direction: "recvonly" });
      if (this.options.audio !== false) peer.addTransceiver("audio", { direction: "recvonly" });
      const tracks = new Map<string, MediaStreamTrack>();
      const stream = new MediaStream(); let delivered = false;
      const audioState = () => { if (!this.stopped) this.options.onAudio?.([...tracks.values()].some((track) => track.kind === "audio" && track.readyState === "live" && !track.muted)); };
      peer.ontrack = (event) => {
        if (this.stopped) return;
        if (tracks.has(event.track.id)) return;
        tracks.set(event.track.id, event.track); stream.addTrack(event.track);
        if (event.track.kind === "audio") for (const name of ["unmute", "mute", "ended"]) event.track.addEventListener(name, audioState);
        if (!delivered) { delivered = true; this.options.onStream(stream); }
        audioState();
      };
      peer.onconnectionstatechange = () => {
        if (peer.connectionState !== "failed" || this.stopped || this.transportLost) return;
        this.transportLost = true;
        clearInterval(this.renewTimer);
        clearInterval(this.statsTimer);
        this.options.onState("stalled", "Đang kiểm tra kết nối video…");
        void this.renew();
      };
      const localOffer = await peer.createOffer();
      if (this.stopped) return;
      await peer.setLocalDescription(localOffer);
      // Stop may have fired before the ICE abort listener exists. Do not hold the next page
      // or quality behind a six-second timeout for a peer that is already closed.
      if (this.stopped) return;
      await new Promise<void>((resolve) => {
        const done = () => { clearTimeout(timer); peer.removeEventListener("icegatheringstatechange", changed); this.abort.signal.removeEventListener("abort", done); resolve(); };
        const changed = () => { if (peer.iceGatheringState === "complete") done(); };
        const timer = setTimeout(done, 6000);
        peer.addEventListener("icegatheringstatechange", changed); this.abort.signal.addEventListener("abort", done, { once: true }); changed();
      });
      if (this.stopped) return;
      const offer = peer.localDescription?.sdp;
      if (!offer) throw new CameraLiveError("CAMERA_UNAVAILABLE");
      const playback = this.options.playback;
      // Keep creation's bounded request alive after stop so its id can be deleted before the next preview.
      // Aborting fetch alone leaves an unknown server-side reservation until WHEP finishes.
      let session: z.infer<typeof sessionSchema> | undefined;
      for (let attempt = 0; attempt < 3; attempt++) {
        if (this.stopped) return;
        try {
          session = sessionSchema.parse(await liveRequest(`/recorders/${this.options.recorderId}/channels/${this.options.channel}/${playback ? "playback" : `sessions${this.options.liveQuality && this.options.liveQuality !== "sd" ? `?quality=${this.options.liveQuality}` : ""}`}`, "POST", playback ? JSON.stringify({ ...playback, offer }) : offer, undefined, playback ? "application/json" : "application/sdp", playback ? undefined : this.options.viewId, this.options.accessToken));
          break;
        } catch (error) {
          if (!playback || attempt === 2 || !(error instanceof CameraLiveError) || !["CAMERA_UNAVAILABLE", "RECORDING_UNAVAILABLE"].includes(error.code)) throw error;
          if (this.stopped) return;
          this.options.onState("connecting", "Đang kết nối lại bản ghi…");
          await new Promise<void>((resolve) => { const timer = setTimeout(done, 400 * (attempt + 1)); const signal = this.abort.signal; function done() { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); } signal.addEventListener("abort", done, { once: true }); });
        }
      }
      if (!session) return;
      this.sessionId = session.id;
      if (this.stopped) { void this.releaseSession(); return; }
      await peer.setRemoteDescription({ type: "answer", sdp: session.answer });
      if (this.stopped || this.transportLost) return;
      // Allow about a second for the guest's revocation check to reach the gateway and return.
      const renewEveryMs = this.options.accessToken === undefined ? 25_000 : 4_000;
      this.renewTimer = setInterval(() => { void this.renew(); }, renewEveryMs);
      let frames = 0; let changedAt = Date.now(); let stalled = false;
      this.statsTimer = setInterval(() => {
        if (this.checking || this.stopped || this.transportLost) return;
        this.checking = true;
        void peer.getStats().then((report) => {
          // Kết quả đo cũ không được bật lại hình hoặc che mất lý do cổng từ chối phiên.
          if (this.stopped || this.transportLost) return;
          let decoded = 0;
          report.forEach((row) => { if (row.type === "inbound-rtp" && row.kind === "video" && typeof row.framesDecoded === "number") decoded += row.framesDecoded; });
          if (decoded > frames) {
            if (!frames || stalled) this.options.onState("playing");
            frames = decoded; changedAt = Date.now(); stalled = false;
          } else if (!stalled && Date.now() - changedAt > 10_000) {
            stalled = true;
            this.options.onState("stalled", frames ? "Đang mất hình ảnh mới." : "Chưa nhận được hình ảnh. Kiểm tra hỗ trợ H.265 của trình duyệt hoặc thử mạng khác.");
          }
          if (Date.now() - changedAt > 30_000) this.fail("Không nhận được hình ảnh mới. Bấm xem lại để kết nối.");
        }).catch(() => { if (!this.stopped && !this.transportLost) this.fail("Không đọc được trạng thái video."); }).finally(() => { this.checking = false; });
      }, 2000);
    } catch (error) {
      if (!this.stopped) this.fail(error instanceof CameraLiveError ? error.message : "Không thể phát video trên trình duyệt này.", error instanceof CameraLiveError ? error.code : undefined);
    }
  }
  private async updateSession(id: string, seek?: { time: string; speed: number }) {
    const action = seek ? "playback" : "renew";
    try {
      return await liveRequest(`/sessions/${id}/${action}`, "POST", seek && JSON.stringify(seek), this.abort.signal, "application/json", undefined, this.options.accessToken);
    } catch (error) {
      // The gateway has already closed this guest stream. Still release normally on a
      // network or authorization service failure, when the encoder might still be held.
      if (this.sessionId === id && this.options.accessToken !== undefined && error instanceof CameraLiveError
        && (error.code === "SHARE_ENDED" || error.code === "SESSION_NOT_FOUND")) {
        this.sessionId = undefined;
      }
      throw error;
    }
  }
  async seek(time: number, speed: number) {
    await this.starting;
    if (this.stopped || !this.sessionId) throw new CameraLiveError("SESSION_EXPIRED");
    const iso = new Date(time).toISOString();
    const result = z.object({ time: z.literal(iso), speed: z.literal(speed), expiresAt: z.number() }).parse(await this.updateSession(this.sessionId, { time: iso, speed }));
    if (this.stopped) throw new CameraLiveError("SESSION_EXPIRED");
    return result;
  }
  /**
   * WebRTC cũng báo "failed" khi cổng đóng phiên. Nếu đang gia hạn, dùng luôn kết quả
   * đó để phân biệt mất quyền với lỗi đường truyền. Mỗi phiên chỉ hỏi cổng một lần
   * trong lúc chờ, kể cả khi trình duyệt báo lỗi nhiều lần.
   */
  private async renew() {
    if (this.renewing || this.stopped) return;
    this.renewing = true;
    try {
      if (this.sessionId) await this.updateSession(this.sessionId);
    } catch (error) {
      if (this.stopped) return;
      if (!this.transportLost || (error instanceof CameraLiveError && SESSION_ENDED.includes(error.code))) {
        this.fail(error instanceof CameraLiveError ? error.message : "Phiên xem bị ngắt.", error instanceof CameraLiveError ? error.code : undefined);
        return;
      }
    } finally { this.renewing = false; }
    if (this.transportLost && !this.stopped) this.fail("Không thiết lập được đường truyền video. Hãy thử lại hoặc đổi mạng.");
  }
  private fail(message: string, code?: string) { this.stop(); if (code) this.options.onErrorCode?.(code); this.options.onState("error", message); }
  private releaseSession(): Promise<void> {
    const id = this.sessionId; this.sessionId = undefined;
    if (id) this.releasing = liveRequest(`/sessions/${id}`, "DELETE", undefined, undefined, undefined, undefined, this.options.accessToken).then(() => {}).catch(() => { /* The server independently expires the lease within 75 seconds. */ });
    return this.releasing ?? Promise.resolve();
  }
  stop() {
    if (this.stopped) return this.starting?.then(() => this.releaseSession()) ?? this.releaseSession();
    this.stopped = true; this.abort.abort();
    clearInterval(this.renewTimer); clearInterval(this.statsTimer);
    this.peer?.close(); this.peer = undefined; this.options.onStream(null); this.options.onAudio?.(false);
    void this.releaseSession();
    return this.starting?.then(() => this.releaseSession()) ?? this.releaseSession();
  }
}
