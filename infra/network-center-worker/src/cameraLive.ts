import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { z } from "zod";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import type { ArchiveJobs } from "./cameraArchive.js";
import { validateCameraOrigin } from "./cameraConfig.js";
import { playbackRange, playbackSources, playbackSpeedSchema, playbackQualitySchema, type PlaybackRange, type PlaybackQuality } from "./cameraPlayback.js";
import { ports } from "./cameraLivePorts.js";
import { liveDecodeCheck } from "./cameraLiveProbe.js";
import { liveVendor, liveVendors } from "./cameraLiveVendor.js";
import { playbackThumbnail } from "./cameraPreview.js";

const uuid = z.string().uuid();
export const liveConfigSchema = z.object({
  supabaseUrl: z.literal("https://tryymsxyyckgbrmmvozx.supabase.co"),
  publishableKey: z.string().min(20).max(2048),
  origins: z.array(z.string().url()).min(1).max(4),
  recorders: z.array(z.object({
    id: uuid, organizationId: uuid, buildingId: uuid,
    // Absent means Dahua/KBVision: every recorder provisioned before this field existed.
    vendor: z.enum(liveVendors).optional(),
    channels: z.array(z.number().int().min(1).max(64)).min(1).max(64),
    rtspOrigin: z.string().regex(/^rtsp:\/\/(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}):\d{1,5}$/u),
    username: z.string().min(1).max(128), password: z.string().min(1).max(512),
    archiveEnabled: z.boolean().optional(),
    archiveOrigin: z.string().optional(),
    // Recorded playback without clip export, only for a vendor whose export this gateway cannot do.
    playbackEnabled: z.boolean().optional(),
  }).strict()).min(1).max(32),
}).strict().superRefine((config, ctx) => {
  if (new Set(config.recorders.map((r) => r.id)).size !== config.recorders.length) ctx.addIssue({ code: "custom", message: "Duplicate recorder" });
  for (const recorder of config.recorders) {
    const profile = liveVendor(recorder.vendor);
    if (!profile.capabilities.archiveExport) {
      // `archiveEnabled` promises clip export; accepting it here would advertise a download that cannot work.
      if (recorder.archiveEnabled || recorder.archiveOrigin !== undefined) ctx.addIssue({ code: "custom", message: `Archive export is not supported for ${profile.vendor} recorders` });
      continue;
    }
    if (recorder.playbackEnabled !== undefined) ctx.addIssue({ code: "custom", message: `playbackEnabled is not used for ${profile.vendor} recorders; set archiveEnabled` });
    try {
      if (recorder.archiveEnabled || recorder.archiveOrigin !== undefined) validateCameraOrigin(recorder.archiveOrigin ?? "");
    } catch { ctx.addIssue({ code: "custom", message: "Private archive origin required" }); }
  }
  for (const origin of config.origins) {
    const u = new URL(origin);
    if (u.origin !== origin || u.protocol !== "https:") ctx.addIssue({ code: "custom", message: "HTTPS origins required" });
  }
});
export type LiveConfig = z.infer<typeof liveConfigSchema>;
export type LiveRecorder = LiveConfig["recorders"][number];
export const streamName = (recorder: LiveRecorder, channel: number, quality: PlaybackQuality = "sd") => `camera-${recorder.id}-${channel}${quality === "sd" ? "" : `-${quality}`}`;
/** Recorded playback and its thumbnails are on. Clip export additionally needs `archiveEnabled`, which only an export-capable vendor may set. */
export const recordedPlayback = (recorder: LiveRecorder) => Boolean(recorder.archiveEnabled || recorder.playbackEnabled);
const mediaOrigin = `http://127.0.0.1:${ports.webrtc}`;
const LEASE_MS = 75_000;
const MAX_SESSIONS = 24;
const MAX_USER_SESSIONS = 16;
// Guests re-encode recordings on the camera host; staff playback must keep room.
const MAX_SHARE_SESSIONS = 2;
/** Devices that may watch one share at once (the guest plus the person who sent the link). */
const MAX_SHARE_VIEWERS = 2;
const BODY_MAX = 65_536;
const shareToken = /^cs_[A-Za-z0-9_-]{43}$/u;
const shareViewer = (token: string) => createHash("sha256").update(token).digest("hex").slice(0, 32);
const shareQualities: PlaybackQuality[] = ["sd", "hd"];
const shareSchema = z.object({
  share_id: uuid, recorder_id: uuid, organization_id: uuid, building_id: uuid, channel: z.number().int().min(1).max(64),
  window_start: z.string().datetime({ offset: true }), window_end: z.string().datetime({ offset: true }), expires_at: z.string().datetime({ offset: true }),
}).nullable();

export class LiveError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}
/**
 * A guest share is one recorded channel inside one window; `start`/`end` are epoch milliseconds.
 * `viewer` names the login (one share session string, i.e. one browser tab) without keeping the string itself.
 */
export interface LiveShareScope { channel: number; start: number; end: number; viewer: string }
export interface LiveActor { id: string; expiresAt: number; share?: LiveShareScope }
function assertShareScope(actor: LiveActor, channel: number, range: PlaybackRange) {
  if (!actor.share) return;
  if (channel !== actor.share.channel || Date.parse(range.start) < actor.share.start || Date.parse(range.end) > actor.share.end) throw new LiveError(403, "SHARE_SCOPE_DENIED");
}
/**
 * What a guest session asks the recorder for. A recorder may begin a recording up to `lead` seconds BEFORE the
 * requested time (it rewinds to an earlier key frame), which would show a guest footage from before the shared
 * window. So every time sent to the recorder is moved later by that lead: the longest rewind then lands on the
 * time the guest asked for, never before it. Nothing is left to play once the moved start reaches the end.
 */
function guestRecorderRange(range: PlaybackRange, lead: number): PlaybackRange {
  if (!lead) return range;
  const later = (time: string) => new Date(Date.parse(time) + lead * 1000).toISOString();
  const moved = { ...range, start: later(range.start), ...(range.position ? { position: later(range.position) } : {}) };
  if (Date.parse(moved.position ?? moved.start) >= Date.parse(range.end)) throw new LiveError(403, "SHARE_SCOPE_DENIED");
  return moved;
}
export interface LiveMediaSession { location: string; answer: string }
export interface LiveDependencies {
  liveQualities?: PlaybackQuality[];
  playbackQualities?: PlaybackQuality[];
  control?(location: string, offset: number, speed: number, signal: AbortSignal): Promise<void>;
  preview?(recorder: LiveRecorder, channel: number, start: string, end: string, signal: AbortSignal): Promise<string>;
  authorize(token: string, recorder: LiveRecorder): Promise<LiveActor>;
  start(recorder: LiveRecorder, channel: number, offer: string, playback?: PlaybackRange, liveQuality?: PlaybackQuality): Promise<LiveMediaSession>;
  stop(location: string): Promise<void>;
  /** Must terminate the media process as well as the gateway on uncertain cleanup. */
  fatal(): void;
  now?: () => number;
}

async function boundedText(response: Response, max = BODY_MAX): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader(); let size = 0; const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const next = await reader.read(); if (next.done) break;
      size += next.value.length;
      if (size > max) throw new LiveError(502, "UPSTREAM_INVALID");
      chunks.push(next.value);
    }
  } finally { await reader.cancel(); }
  return Buffer.concat(chunks).toString("utf8");
}

export function createLiveDependencies(config: LiveConfig, fatal: () => void, request: typeof fetch = fetch, encoder?: string): LiveDependencies {
  const sources = playbackSources(request, fatal, encoder);
  const decodable = encoder ? liveDecodeCheck(encoder, request) : undefined;
  const playbackPaths = new Map<string, string>();
  const startMedia = async (name: string, offer: string) => {
    const path = `/${name}/whep`;
    let response: Response;
    try { response = await request(mediaOrigin + path, { method: "POST", headers: { "Content-Type": "application/sdp" }, body: offer, redirect: "error", signal: AbortSignal.timeout(15_000) }); }
    catch { fatal(); throw new LiveError(502, "MEDIA_START_UNCERTAIN"); }
    if (response.status !== 201) {
      const detail = await boundedText(response, 4096);
      throw new LiveError(502, /no supported codecs|no supported tracks/iu.test(detail) ? "CODEC_UNSUPPORTED" : "CAMERA_UNAVAILABLE");
    }
    try {
      const location = response.headers.get("location"); const parsed = location ? new URL(location, mediaOrigin) : undefined;
      if (!parsed || parsed.origin !== mediaOrigin || parsed.search || parsed.hash || !new RegExp(`^${path}/[a-f0-9-]{36}$`, "u").test(parsed.pathname)) throw new Error("Invalid media location");
      return { location: parsed.href, answer: await boundedText(response) };
    } catch { fatal(); throw new LiveError(502, "UPSTREAM_INVALID"); }
  };
  return {
    fatal,
    liveQualities: encoder ? ["sd", "hd", "fullhd", "original"] : ["sd", "hd"],
    playbackQualities: encoder ? ["sd", "hd", "fullhd", "original"] : [],
    async control(location, offset, speed, signal) {
      const name = playbackPaths.get(location);
      if (!name) throw new LiveError(404, "SESSION_NOT_FOUND");
      await sources.control(name, offset, speed, signal);
    },
    async preview(recorder, channel, start, end, signal) {
      if (!encoder) throw new LiveError(503, "PLAYBACK_QUALITY_UNAVAILABLE");
      return playbackThumbnail(sources, encoder, recorder, channel, start, end, signal);
    },
    async authorize(token, recorder) {
      if (token.startsWith("cs_")) {
        // Guest share session: an opaque string, not a JWT. The database maps it to exactly one
        // recorder/channel/window and answers null once the share expired or was revoked.
        if (!shareToken.test(token)) throw new LiveError(401, "SHARE_ENDED");
        let lookup: Response;
        try {
          lookup = await request(`${config.supabaseUrl}/rest/v1/rpc/camera_share_authorize_v1`, {
            method: "POST", headers: { apikey: config.publishableKey, Authorization: `Bearer ${config.publishableKey}`, "Content-Type": "application/json", "Content-Profile": "public", "Accept-Profile": "public" },
            body: JSON.stringify({ p_token: token }), redirect: "error", signal: AbortSignal.timeout(5000),
          });
        } catch { throw new LiveError(503, "AUTH_UNAVAILABLE"); }
        if (!lookup.ok) { await lookup.body?.cancel(); throw new LiveError(503, "AUTH_UNAVAILABLE"); }
        const share = shareSchema.parse(JSON.parse(await boundedText(lookup)));
        if (!share) throw new LiveError(401, "SHARE_ENDED");
        if (share.recorder_id !== recorder.id || share.organization_id !== recorder.organizationId || share.building_id !== recorder.buildingId || !recorder.channels.includes(share.channel)) throw new LiveError(403, "CAMERA_ACCESS_DENIED");
        const expiresAt = Date.parse(share.expires_at); const start = Date.parse(share.window_start); const end = Date.parse(share.window_end);
        if (!(expiresAt > Date.now()) || !(end > start)) throw new LiveError(401, "SHARE_ENDED");
        return { id: `share:${share.share_id}`, expiresAt, share: { channel: share.channel, start, end, viewer: shareViewer(token) } };
      }
      const headers = { apikey: config.publishableKey, Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
      const user = await request(`${config.supabaseUrl}/auth/v1/user`, { headers, redirect: "error", signal: AbortSignal.timeout(5000) });
      if (!user.ok) { await user.body?.cancel(); throw new LiveError(user.status === 401 || user.status === 403 ? 401 : 503, "AUTH_UNAVAILABLE"); }
      const actor = z.object({ id: uuid }).parse(JSON.parse(await boundedText(user)));
      // The signature and expiry were checked by Auth; never authorize from an unverified JWT payload.
      const claims = z.object({ exp: z.number().int().positive(), sub: uuid }).parse(JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")));
      if (claims.sub !== actor.id || claims.exp * 1000 <= Date.now()) throw new LiveError(401, "SESSION_EXPIRED");
      const snapshot = await request(`${config.supabaseUrl}/rest/v1/rpc/camera_building_snapshot_v1`, {
        method: "POST", headers: { ...headers, "Content-Profile": "public", "Accept-Profile": "public" }, body: JSON.stringify({ p_building_id: recorder.buildingId }), redirect: "error", signal: AbortSignal.timeout(5000),
      });
      if (!snapshot.ok) { await snapshot.body?.cancel(); throw new LiveError(snapshot.status === 401 || snapshot.status === 403 ? 403 : 503, "CAMERA_ACCESS_DENIED"); }
      const data = z.object({ recorders: z.array(z.object({ id: uuid, organization_id: uuid, building_id: uuid, enabled: z.boolean(), channel_count: z.number().int() })) }).parse(JSON.parse(await boundedText(snapshot, 262144)));
      const found = data.recorders.find((r) => r.id === recorder.id && r.building_id === recorder.buildingId && r.organization_id === recorder.organizationId && r.enabled);
      if (!found || recorder.channels.some((c) => c > found.channel_count)) throw new LiveError(403, "CAMERA_ACCESS_DENIED");
      return { id: actor.id, expiresAt: claims.exp * 1000 };
    },
    async start(recorder, channel, offer, playback, liveQuality) {
      if (!playback) {
        // Without the decoder binary the check cannot run; the viewer then only sees its own "no picture" timeout.
        if (decodable && liveVendor(recorder.vendor).capabilities.liveDecodeCheck) await decodable(recorder.id, streamName(recorder, channel));
        return startMedia(streamName(recorder, channel, liveQuality), offer);
      }
      const name = await sources.add(recorder, channel, playback);
      try {
        const media = await startMedia(name, offer); playbackPaths.set(media.location, name); return media;
      } catch (error) { await sources.remove(name); throw error; }
    },
    async stop(location) {
      const response = await request(location, { method: "DELETE", redirect: "error", signal: AbortSignal.timeout(3000) });
      await response.body?.cancel();
      if (response.status !== 200 && response.status !== 204 && response.status !== 404) throw new LiveError(502, "MEDIA_CLEANUP_FAILED");
      const name = playbackPaths.get(location);
      if (name) { await sources.remove(name); playbackPaths.delete(location); }
    },
  };
}

export function validateOffer(offer: string) {
  const lines = offer.split(/\r?\n/u);
  const sections = offer.split(/\r?\n(?=m=)/u);
  const tracks = sections.slice(1);
  const direction = /^a=(?:sendrecv|sendonly|recvonly|inactive)$/u;
  const kinds = tracks.map((section) => section.match(/^m=(video|audio) \d+ UDP\/TLS\/RTP\/SAVPF [\d ]+\r?\n/u)?.[1]);
  if (Buffer.byteLength(offer) > BODY_MAX || !offer.startsWith("v=0\r\n") || ![1, 2].includes(tracks.length) || kinds.filter((kind) => kind === "video").length !== 1 || kinds.some((kind) => !kind) || new Set(kinds).size !== kinds.length || sections[0]!.split(/\r?\n/u).some((line) => direction.test(line)) || tracks.some((section) => { const directions = section.split(/\r?\n/u).filter((line) => direction.test(line)); return directions.length !== 1 || directions[0] !== "a=recvonly"; }) || lines.some((line) => line.startsWith("a=ice-server"))) {
    throw new LiveError(400, "INVALID_VIDEO_OFFER");
  }
}

interface Session {
  id: string; actorId: string; recorder: LiveRecorder; expiresAt: number; location?: string; closed: boolean; playbackUntil?: number | undefined;
  encodedLiveKey?: string; share?: boolean; viewer?: string;
  viewId?: string; pending?: Promise<void>; closing?: Promise<void>;
  playback?: PlaybackRange; controlling?: boolean; abort: AbortController;
}
export class LiveSessions {
  private readonly sessions = new Map<string, Session>();
  private readonly cancelledViews = new Map<string, { actorId: string; expiresAt: number }>();
  private readonly now: () => number;
  /** `guestStreams` is the gateway-wide cap on guest transcodes; production always runs with the default. */
  constructor(private readonly dependencies: LiveDependencies, private readonly guestStreams = MAX_SHARE_SESSIONS) { this.now = dependencies.now ?? Date.now; }
  get size() { return this.sessions.size; }
  async start(actor: LiveActor, recorder: LiveRecorder, channel: number, offer: string, range?: PlaybackRange, liveQuality?: PlaybackQuality, viewId?: string) {
    validateOffer(offer);
    if (liveQuality !== undefined && !playbackQualitySchema.safeParse(liveQuality).success) throw new LiveError(400, "INVALID_VIDEO_QUALITY");
    if (liveQuality && this.dependencies.liveQualities && !this.dependencies.liveQualities.includes(liveQuality)) throw new LiveError(400, "INVALID_VIDEO_QUALITY");
    let playback = range ? playbackRange(range, this.now()) : undefined;
    if (playback && !recordedPlayback(recorder)) throw new LiveError(503, "ARCHIVE_NOT_CONFIGURED");
    if (!recorder.channels.includes(channel)) throw new LiveError(404, "CAMERA_NOT_CONFIGURED");
    if (actor.expiresAt <= this.now()) throw new LiveError(401, "SESSION_EXPIRED");
    if (viewId !== undefined && (!uuid.safeParse(viewId).success || playback)) throw new LiveError(400, "INVALID_LIVE_VIEW");
    if (viewId && this.cancelledViews.has(`${actor.id}/${recorder.id}/${viewId}`)) throw new LiveError(409, "LIVE_VIEW_CLOSED");
    if (actor.share) {
      // Never live, never another channel or time, and always a re-encoded profile every phone can decode.
      if (!playback || liveQuality !== undefined || viewId !== undefined || !playback.quality || !shareQualities.includes(playback.quality)) throw new LiveError(403, "SHARE_SCOPE_DENIED");
      assertShareScope(actor, channel, playback);
      // From here on the session, its lease and the recorder all use the moved range (the same object when the lead is 0).
      playback = guestRecorderRange(playback, liveVendor(recorder.vendor).playbackStartLead);
      // Two devices per share. A reload, retry or quality change replaces that same device's stream; one device more
      // takes the place of the stream that has been open longest (the map keeps sessions in start order).
      const viewer = actor.share.viewer;
      const guests = () => [...this.sessions.values()].filter((s) => s.share);
      const own = guests().filter((s) => s.actorId === actor.id);
      const others = own.filter((s) => s.viewer !== viewer);
      const displaced = [...own.filter((s) => s.viewer === viewer), ...others.slice(0, Math.max(0, others.length - (MAX_SHARE_VIEWERS - 1)))];
      // Every guest stream is its own transcode, so the gateway-wide cap stays. When it is still full, this share's own
      // older stream gives way first (a guest who reopens the link always gets in, as before); a share with nothing left
      // to give takes the second stream of another share, so every share keeps at least its first viewer.
      if (guests().length - displaced.length >= this.guestStreams) {
        const spare = own.find((s) => !displaced.includes(s))
          ?? guests().find((s) => s.actorId !== actor.id && guests().filter((o) => o.actorId === s.actorId).length > 1);
        if (spare) displaced.push(spare);
      }
      await Promise.all(displaced.map(async (s) => { await this.close(s); await s.pending; }));
      // Checked after the await and before the synchronous reservation below, so racing starts cannot pass the limits.
      const remaining = guests().filter((s) => s.actorId === actor.id);
      if (remaining.some((s) => s.viewer === viewer) || remaining.length >= MAX_SHARE_VIEWERS) throw new LiveError(429, "CAMERA_LIMIT");
      if (guests().length >= this.guestStreams) throw new LiveError(429, "PLAYBACK_BUSY");
    }
    if (this.sessions.size >= MAX_SESSIONS || [...this.sessions.values()].filter((s) => s.actorId === actor.id).length >= MAX_USER_SESSIONS) throw new LiveError(429, "CAMERA_LIMIT");
    const encodedLiveKey = !playback && (liveQuality === "hd" || liveQuality === "fullhd") ? `${recorder.id}/${channel}/${liveQuality}` : undefined;
    const encoders = new Set([...this.sessions.values()].flatMap((s) => s.encodedLiveKey ? [s.encodedLiveKey] : []));
    // Resizing one main stream already consumes a CPU core on the camera host.
    // Share that profile across viewers, but keep multi-camera walls on native streams.
    if (encodedLiveKey && !encoders.has(encodedLiveKey) && encoders.size >= 1) throw new LiveError(429, "CAMERA_QUALITY_LIMIT");
    if (playback && [...this.sessions.values()].filter((s) => s.playbackUntil).length >= 4) throw new LiveError(429, "PLAYBACK_BUSY");
    // Reserve before awaiting upstream: simultaneous requests cannot bypass the session limit.
    const playbackUntil = playback ? this.now() + (Date.parse(playback.end) - Date.parse(playback.position ?? playback.start)) / (playback.speed ?? 1) + 30_000 : undefined;
    const session: Session = { id: randomUUID(), actorId: actor.id, recorder, expiresAt: Math.min(this.now() + LEASE_MS, actor.expiresAt, playbackUntil ?? Infinity), closed: false, playbackUntil, ...(actor.share ? { share: true, viewer: actor.share.viewer } : {}), ...(viewId ? { viewId } : {}), ...(encodedLiveKey ? { encodedLiveKey } : {}), ...(playback ? { playback } : {}), abort: new AbortController() };
    this.sessions.set(session.id, session);
    let settled!: () => void;
    session.pending = new Promise<void>((resolve) => { settled = resolve; });
    try {
      const media = liveQuality ? await this.dependencies.start(recorder, channel, offer, playback, liveQuality) : await this.dependencies.start(recorder, channel, offer, playback);
      session.location = media.location;
      if (session.closed || session.expiresAt <= this.now()) { await this.close(session); throw new LiveError(401, "SESSION_EXPIRED"); }
      return { id: session.id, answer: media.answer, expiresAt: session.expiresAt };
    } catch (error) { this.sessions.delete(session.id); throw error; }
    finally { settled(); delete session.pending; }
  }
  async closeView(actor: LiveActor, recorder: LiveRecorder, viewId: string) {
    if (!uuid.safeParse(viewId).success) throw new LiveError(400, "INVALID_LIVE_VIEW");
    if (actor.expiresAt <= this.now()) throw new LiveError(401, "SESSION_EXPIRED");
    for (const [key, value] of this.cancelledViews) if (value.expiresAt <= this.now()) this.cancelledViews.delete(key);
    const key = `${actor.id}/${recorder.id}/${viewId}`;
    if (!this.cancelledViews.has(key) && (this.cancelledViews.size >= 256 || [...this.cancelledViews.values()].filter((value) => value.actorId === actor.id).length >= 32)) throw new LiveError(429, "CAMERA_BUSY");
    // Fence delayed POSTs from the old document, including ones still authorizing.
    this.cancelledViews.set(key, { actorId: actor.id, expiresAt: this.now() + 120_000 });
    const owned = [...this.sessions.values()].filter((session) => session.actorId === actor.id && session.recorder.id === recorder.id && session.viewId === viewId);
    await Promise.all(owned.map(async (session) => { await this.close(session); await session.pending; }));
  }
  find(id: string) { const session = this.sessions.get(id); if (!session) throw new LiveError(404, "SESSION_NOT_FOUND"); return session; }
  private async authorizeSession(session: Session, token: string) {
    try {
      const actor = await this.dependencies.authorize(token, session.recorder);
      if (session.actorId !== actor.id) throw new LiveError(403, "SESSION_OWNER_MISMATCH");
      return actor;
    } catch (error) {
      // SHARE_ENDED can also mean a different login is invalid. Only a definitive
      // rejection of the opening token can release this viewer's encoder early.
      if (error instanceof LiveError && error.status === 401 && error.code === "SHARE_ENDED"
        && session.share && shareToken.test(token) && session.viewer === shareViewer(token)) {
        await this.close(session);
      }
      throw error;
    }
  }
  async control(id: string, token: string, value: unknown) {
    const parsed = z.object({ time: z.string().datetime({ offset: true }), speed: playbackSpeedSchema }).strict().safeParse(value);
    if (!parsed.success) throw new LiveError(400, "INVALID_PLAYBACK_RANGE");
    const session = this.find(id);
    if (session.expiresAt <= this.now()) { await this.close(session); throw new LiveError(401, "SESSION_EXPIRED"); }
    const actor = await this.authorizeSession(session, token);
    if (session.closed || session.expiresAt <= this.now() || actor.expiresAt <= this.now()) throw new LiveError(401, "SESSION_EXPIRED");
    const range = session.playback; const time = Date.parse(parsed.data.time);
    if (!range || !range.quality || !this.dependencies.control || !session.location) throw new LiveError(409, "PLAYBACK_CONTROL_UNAVAILABLE");
    if (time % 1000 || time < Date.parse(range.start) || time >= Date.parse(range.end)) throw new LiveError(400, "INVALID_PLAYBACK_RANGE");
    if (session.controlling) throw new LiveError(429, "PLAYBACK_BUSY");
    session.controlling = true;
    try {
      await this.dependencies.control(session.location, (time - Date.parse(range.start)) / 1000, parsed.data.speed, session.abort.signal);
      if (session.closed || session.expiresAt <= this.now()) throw new LiveError(401, "SESSION_EXPIRED");
      session.playbackUntil = this.now() + (Date.parse(range.end) - time) / parsed.data.speed + 30_000;
      session.expiresAt = Math.min(this.now() + LEASE_MS, actor.expiresAt, session.playbackUntil);
      return { time: new Date(time).toISOString(), speed: parsed.data.speed, expiresAt: session.expiresAt };
    } finally { session.controlling = false; }
  }
  async renew(id: string, token: string) {
    const session = this.find(id);
    if (session.expiresAt <= this.now()) { await this.close(session); throw new LiveError(401, "SESSION_EXPIRED"); }
    const actor = await this.authorizeSession(session, token);
    if (session.closed || session.expiresAt <= this.now() || actor.expiresAt <= this.now()) { await this.close(session); throw new LiveError(401, "SESSION_EXPIRED"); }
    session.expiresAt = Math.min(this.now() + LEASE_MS, actor.expiresAt, session.playbackUntil ?? Infinity);
    return session.expiresAt;
  }
  async stop(id: string, token: string) {
    const session = this.find(id);
    await this.authorizeSession(session, token);
    await this.close(session);
  }
  async expire() { await Promise.all([...this.sessions.values()].filter((s) => s.expiresAt <= this.now()).map((s) => this.close(s))); }
  async closeAll() { await Promise.all([...this.sessions.values()].map((s) => this.close(s))); }
  private async close(session: Session) {
    session.closed = true; session.abort.abort();
    if (session.closing) return session.closing;
    const location = session.location; delete session.location;
    if (location) {
      session.closing = (async () => {
        try { await this.dependencies.stop(location); } catch { this.dependencies.fatal(); }
        finally { this.sessions.delete(session.id); }
      })();
      await session.closing;
    } else if (!session.pending) this.sessions.delete(session.id);
  }
}

function tokenOf(request: IncomingMessage) {
  const value = request.headers.authorization;
  if (!value || !/^Bearer [A-Za-z0-9_.-]{20,8192}$/u.test(value)) throw new LiveError(401, "LOGIN_REQUIRED");
  return value.slice(7);
}
async function requestBody(request: IncomingMessage) {
  let length = 0; const chunks: Buffer[] = [];
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    length += bytes.length; if (length > BODY_MAX) throw new LiveError(413, "OFFER_TOO_LARGE"); chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString("utf8");
}
/**
 * Mã trạng thái thật sự gửi ra ngoài. Cổng nằm sau Cloudflare, và phản hồi 502/504 của origin không tới được trình
 * duyệt nguyên vẹn: mất thân JSON `{code}` lẫn header CORS, `fetch` chỉ ném "Failed to fetch". Đo trên production
 * 10/11/2026: cổng trả 502 CAMERA_UNAVAILABLE, giao diện báo "Mất kết nối tới máy chủ video" và mọi nhánh xử lý theo
 * mã lỗi (tự thử lại, báo H.265, tự nối lại khi lệnh tua hỏng) không chạy. Lỗi thượng nguồn vì vậy ra ngoài bằng 503;
 * `LiveError.status` bên trong vẫn giữ nghĩa 502/504.
 */
export function publicStatus(status: number): number { return status === 502 || status === 504 ? 503 : status; }
function reply(response: ServerResponse, status: number, data: unknown) {
  response.writeHead(publicStatus(status), { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  response.end(JSON.stringify(data));
}

export function createLiveServer(config: LiveConfig, dependencies: LiveDependencies, archive?: { jobs: ArchiveJobs; open(id: string): Readable }) {
  const sessions = new LiveSessions(dependencies);
  const downloads = new Set<string>();
  const previews = new Set<string>();
  let pending = 0; let windowStart = Date.now(); let requests = 0;
  const server = createServer({ maxHeaderSize: 12288, requestTimeout: 20_000, headersTimeout: 10_000 }, async (request, response) => {
    if (Date.now() - windowStart >= 10_000) { windowStart = Date.now(); requests = 0; }
    if (++requests > 200 || pending >= 32) { reply(response, 429, { code: "CAMERA_BUSY" }); return; }
    pending++;
    try {
      const origin = request.headers.origin;
      if (!origin || !config.origins.includes(origin)) throw new LiveError(403, "ORIGIN_DENIED");
      response.setHeader("Access-Control-Allow-Origin", origin); response.setHeader("Vary", "Origin");
      response.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
      response.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Camera-View-Id");
      if (request.method === "OPTIONS") { response.writeHead(204).end(); return; }
      const token = tokenOf(request);
      const path = request.url ?? "";
      const recorderRoute = /^\/camera-live\/v1\/recorders\/([a-f0-9-]{36})(?:\/channels\/(\d+)\/sessions(?:\?quality=(sd|hd|fullhd|original))?)?$/u.exec(path);
      const sessionRoute = /^\/camera-live\/v1\/sessions\/([a-f0-9-]{36})(\/renew)?$/u.exec(path);
      const liveView = /^\/camera-live\/v1\/recorders\/([a-f0-9-]{36})\/live-views\/([a-f0-9-]{36})$/u.exec(path);
      const archiveCreate = /^\/camera-live\/v1\/recorders\/([a-f0-9-]{36})\/channels\/(\d+)\/archive$/u.exec(path);
      const archiveJob = /^\/camera-live\/v1\/archive\/([a-f0-9-]{36})(\/file)?$/u.exec(path);
      const archiveRestore = /^\/camera-live\/v1\/recorders\/([a-f0-9-]{36})\/archive(?:\/requests\/([a-f0-9-]{36}))?$/u.exec(path);
      const playbackCreate = /^\/camera-live\/v1\/recorders\/([a-f0-9-]{36})\/channels\/(\d+)\/playback$/u.exec(path);
      const playbackControl = /^\/camera-live\/v1\/sessions\/([a-f0-9-]{36})\/playback$/u.exec(path);
      const previewRoute = /^\/camera-live\/v1\/recorders\/([a-f0-9-]{36})\/channels\/(\d+)\/preview$/u.exec(path);
      // A guest share reaches recorded playback of its own channel only: no live video, live-view
      // cleanup, archive export or thumbnail preview (previews share two gateway-wide slots with
      // staff, so a guest must not be able to occupy them). Scope is checked again where the actor is known.
      if (token.startsWith("cs_") && !(playbackCreate || playbackControl || sessionRoute || (recorderRoute && !recorderRoute[2]))) throw new LiveError(403, "SHARE_SCOPE_DENIED");
      if (liveView && request.method === "DELETE") {
        const recorder = config.recorders.find((candidate) => candidate.id === liveView[1]);
        if (!recorder) throw new LiveError(404, "CAMERA_NOT_CONFIGURED");
        const actor = await dependencies.authorize(token, recorder);
        await sessions.closeView(actor, recorder, liveView[2]!);
        reply(response, 200, { stopped: true }); return;
      }
      if (playbackControl && request.method === "POST") {
        if (request.headers["content-type"] !== "application/json") throw new LiveError(415, "JSON_REQUIRED");
        let value: unknown; try { value = JSON.parse(await requestBody(request)); } catch { throw new LiveError(400, "INVALID_PLAYBACK_RANGE"); }
        reply(response, 200, await sessions.control(playbackControl[1]!, token, value)); return;
      }
      if (previewRoute && request.method === "POST") {
        if (request.headers["content-type"] !== "application/json") throw new LiveError(415, "JSON_REQUIRED");
        const recorder = config.recorders.find((r) => r.id === previewRoute[1]); const channel = Number(previewRoute[2]);
        if (!recorder || !recorder.channels.includes(channel)) throw new LiveError(404, "CAMERA_NOT_CONFIGURED");
        if (!recordedPlayback(recorder) || !dependencies.preview) throw new LiveError(503, "ARCHIVE_NOT_CONFIGURED");
        let range: PlaybackRange; try { range = playbackRange(JSON.parse(await requestBody(request))); } catch { throw new LiveError(400, "INVALID_PLAYBACK_RANGE"); }
        if (range.quality || range.speed || range.position || Date.parse(range.end) - Date.parse(range.start) > 20_000) throw new LiveError(400, "INVALID_PLAYBACK_RANGE");
        const actor = await dependencies.authorize(token, recorder);
        if (actor.expiresAt <= Date.now()) throw new LiveError(401, "SESSION_EXPIRED");
        // Guests cannot reach this route today (allow-list above); kept so a later change to that
        // list can never expose thumbnails of another channel or time.
        assertShareScope(actor, channel, range);
        if (previews.size >= 2 || previews.has(actor.id)) throw new LiveError(429, "PLAYBACK_BUSY");
        previews.add(actor.id); const abort = new AbortController(); const disconnected = () => abort.abort();
        response.once("close", disconnected);
        try {
          if (response.destroyed) return;
          const image = await dependencies.preview(recorder, channel, range.start, range.end, AbortSignal.any([abort.signal, AbortSignal.timeout(6000)]));
          if (actor.expiresAt <= Date.now()) throw new LiveError(401, "SESSION_EXPIRED");
          if (!response.destroyed) reply(response, 200, { time: range.start, image });
        } finally { response.removeListener("close", disconnected); previews.delete(actor.id); }
        return;
      }
      if (playbackCreate && request.method === "POST") {
        if (request.headers["content-type"] !== "application/json") throw new LiveError(415, "JSON_REQUIRED");
        const recorder = config.recorders.find((r) => r.id === playbackCreate[1]);
        if (!recorder) throw new LiveError(404, "CAMERA_NOT_CONFIGURED");
        let input;
        try { input = z.object({ offer: z.string(), start: z.string(), end: z.string(), position: z.string().optional(), speed: playbackSpeedSchema.optional(), quality: playbackQualitySchema.optional() }).strict().parse(JSON.parse(await requestBody(request))); }
        catch { throw new LiveError(400, "INVALID_PLAYBACK_RANGE"); }
        const { offer, ...requestedRange } = input;
        const range = playbackRange(requestedRange); validateOffer(offer);
        const actor = await dependencies.authorize(token, recorder);
        assertShareScope(actor, Number(playbackCreate[2]), range);
        const result = await sessions.start(actor, recorder, Number(playbackCreate[2]), input.offer, range);
        if (response.destroyed) { await sessions.stop(result.id, token); return; }
        reply(response, 201, result); return;
      }
      if (archiveCreate || archiveJob || archiveRestore) {
        if (!archive) throw new LiveError(503, "ARCHIVE_NOT_CONFIGURED");
        if (archiveRestore) {
          const recorder = config.recorders.find((r) => r.id === archiveRestore[1]);
          if (!recorder || !recorder.archiveEnabled) throw new LiveError(404, "CAMERA_NOT_CONFIGURED");
          const actor = await dependencies.authorize(token, recorder);
          if (request.method === "GET") { reply(response, 200, { job: await archive.jobs.find(actor, recorder, archiveRestore[2]) }); return; }
          if (request.method === "DELETE" && archiveRestore[2]) { await archive.jobs.cancelRequest(actor, recorder, archiveRestore[2]); reply(response, 200, { stopped: true }); return; }
          throw new LiveError(404, "NOT_FOUND");
        }
        if (archiveCreate && request.method === "POST") {
          if (request.headers["content-type"] !== "application/json") throw new LiveError(415, "JSON_REQUIRED");
          const recorder = config.recorders.find((r) => r.id === archiveCreate[1]);
          if (!recorder) throw new LiveError(404, "CAMERA_NOT_CONFIGURED");
          let value: unknown;
          try { value = JSON.parse(await requestBody(request)); } catch { throw new LiveError(400, "INVALID_ARCHIVE_RANGE"); }
          const actor = await dependencies.authorize(token, recorder);
          const job = await archive.jobs.create(actor, recorder, Number(archiveCreate[2]), value);
          // A lost POST response is recoverable by requestId; disconnect is not cancellation.
          if (response.destroyed) return;
          reply(response, 202, job); return;
        }
        if (archiveJob) {
          const id = archiveJob[1]!;
          if (request.method === "GET" && !archiveJob[2]) { reply(response, 200, await archive.jobs.get(id, token)); return; }
          if (request.method === "DELETE" && !archiveJob[2]) { await archive.jobs.stop(id, token); reply(response, 200, { stopped: true }); return; }
          if (request.method === "GET" && archiveJob[2]) {
            if (downloads.size >= 2 || downloads.has(id)) throw new LiveError(429, "ARCHIVE_BUSY");
            downloads.add(id);
            const abort = new AbortController();
            const disconnected = () => abort.abort(); response.once("close", disconnected);
            let checking = false;
            const check = setInterval(() => {
              if (checking) return; checking = true;
              void archive.jobs.get(id, token).catch(() => abort.abort()).finally(() => { checking = false; });
            }, 25000);
            try {
              const job = await archive.jobs.file(id, token);
              response.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": job.bytes!, "Content-Disposition": `attachment; filename="${job.filename}"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
              await pipeline(archive.open(id), response, { signal: AbortSignal.any([abort.signal, AbortSignal.timeout(120_000)]) });
            } finally { clearInterval(check); response.removeListener("close", disconnected); downloads.delete(id); archive.jobs.finishDownload(id); }
            return;
          }
        }
        throw new LiveError(404, "NOT_FOUND");
      }
      if (recorderRoute) {
        const recorder = config.recorders.find((r) => r.id === recorderRoute[1]);
        if (!recorder) throw new LiveError(404, "CAMERA_NOT_CONFIGURED");
        const channel = recorderRoute[2];
        if (!channel && request.method === "GET") {
          const actor = await dependencies.authorize(token, recorder);
          // `archive` (clip export) follows archiveEnabled alone, so it is false for a vendor without export while playback stays on.
          const profile = liveVendor(recorder.vendor); const playback = recordedPlayback(recorder);
          const control = Boolean(playback && dependencies.control && profile.capabilities.playbackControl);
          if (actor.share) {
            // The lead is told to the guest player only so its time bar matches what the recorder is asked for; the
            // gateway applies it regardless (guestRecorderRange). Absent when 0, so other vendors' answers are unchanged.
            const lead = playback && profile.playbackStartLead ? { playbackStartLeadSeconds: profile.playbackStartLead } : {};
            reply(response, 200, { channels: [actor.share.channel], maxView: 1, leaseSeconds: LEASE_MS / 1000, liveQualities: [], archive: false, playback, playbackControl: control, playbackPreview: false, playbackSpeeds: playback ? profile.playbackSpeeds : [], playbackQualities: playback ? (dependencies.playbackQualities ?? []).filter((quality) => shareQualities.includes(quality)) : [], ...lead }); return;
          }
          reply(response, 200, { channels: recorder.channels, maxView: MAX_USER_SESSIONS, leaseSeconds: LEASE_MS / 1000, liveQualities: dependencies.liveQualities ?? ["sd", "hd"], archive: Boolean(archive && recorder.archiveEnabled), playback, playbackControl: control, playbackPreview: Boolean(playback && dependencies.preview), playbackSpeeds: playback ? profile.playbackSpeeds : [], playbackQualities: playback ? dependencies.playbackQualities ?? [] : [] }); return;
        }
        if (channel && request.method === "POST") {
          if (request.headers["content-type"] !== "application/sdp") throw new LiveError(415, "SDP_REQUIRED");
          const offer = await requestBody(request); validateOffer(offer);
          const actor = await dependencies.authorize(token, recorder);
          const quality = recorderRoute[3] ? playbackQualitySchema.parse(recorderRoute[3]) : undefined;
          const viewHeader = request.headers["x-camera-view-id"];
          if (viewHeader !== undefined && (typeof viewHeader !== "string" || !uuid.safeParse(viewHeader).success)) throw new LiveError(400, "INVALID_LIVE_VIEW");
          const result = await sessions.start(actor, recorder, Number(channel), offer, undefined, quality, viewHeader);
          if (response.destroyed) { await sessions.stop(result.id, token); return; }
          reply(response, 201, result); return;
        }
      } else if (sessionRoute) {
        const id = sessionRoute[1]!;
        if (request.method === "POST" && sessionRoute[2]) { reply(response, 200, { expiresAt: await sessions.renew(id, token) }); return; }
        if (request.method === "DELETE" && !sessionRoute[2]) { await sessions.stop(id, token); reply(response, 200, { stopped: true }); return; }
      }
      throw new LiveError(404, "NOT_FOUND");
    } catch (error) {
      if (!response.headersSent && !response.destroyed) reply(response, error instanceof LiveError ? error.status : 503, { code: error instanceof LiveError ? error.code : "CAMERA_UNAVAILABLE" });
      else if (!response.destroyed) response.destroy();
    } finally { pending--; }
  });
  server.maxConnections = 96; server.keepAliveTimeout = 5000;
  const timer = setInterval(() => { void sessions.expire(); void archive?.jobs.expire(); }, 1000); timer.unref();
  server.on("close", () => { clearInterval(timer); void sessions.closeAll(); void archive?.jobs.closeAll(); });
  return { server, sessions };
}
