import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { boundedSignal, CameraLiveError, cameraVideoEndpoint } from "./cameraLive";

const resolutionSchema = z.enum(["480p", "720p", "1080p", "original"]);
export type CameraArchiveResolution = z.infer<typeof resolutionSchema>;
export const cameraResolutionLabel = (value: CameraArchiveResolution) => ({ "480p": "SD 480p", "720p": "HD 720p", "1080p": "Full HD 1080p", original: "Độ phân giải gốc" })[value];
const base = z.object({ id: z.string().guid(), requestId: z.string().guid().optional(), recorderId: z.string().guid(), channel: z.number().int().positive(), start: z.string().datetime(), end: z.string().datetime(), purpose: z.enum(["preview", "export"]), resolution: resolutionSchema, progress: z.number().min(0).max(100), expiresAt: z.number(), phase: z.enum(["source", "encoding", "verifying", "ready"]).optional(), sourceBytes: z.number().nonnegative().optional(), sourceTotalBytes: z.number().positive().optional() });
const readySchema = base.extend({ state: z.literal("ready"), bytes: z.number().int().positive().max(256 * 1024 * 1024), durationSeconds: z.number().positive(), sha256: z.string().regex(/^[a-f0-9]{64}$/u), filename: z.string().regex(/^[a-zA-Z0-9_.-]+\.mp4$/u) });
const jobSchema = z.discriminatedUnion("state", [base.extend({ state: z.literal("processing") }), base.extend({ state: z.literal("failed"), code: z.string() }), readySchema]);
export type CameraArchiveJob = z.infer<typeof jobSchema>;
export type CameraArchiveReady = z.infer<typeof readySchema>;
export interface CameraArchiveRequest { recorderId: string; channel: number; start: string; end: string; purpose: "preview" | "export"; resolution?: CameraArchiveResolution; requestId?: string }
export function vietnamCameraInput(ms: number) { return new Date(ms + 7 * 3600_000).toISOString().slice(0, 19); }
export function cameraInputTime(value: string) {
  const seconds = value.replace(/\.0+$/u, "");
  const normalized = seconds.length === 16 ? `${seconds}:00` : seconds;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/u.test(normalized)) return NaN;
  const ms = Date.parse(`${normalized}+07:00`);
  return Number.isFinite(ms) && vietnamCameraInput(ms) === normalized ? ms : NaN;
}
export function validateCameraWindow(start: string, end: string, maxMinutes: number, now = Date.now()) {
  const from = cameraInputTime(start); const to = cameraInputTime(end);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from < Date.UTC(2000, 0, 1)) throw new Error("Vui lòng chọn đầy đủ ngày và giờ hợp lệ.");
  if (to <= from) throw new Error("Giờ kết thúc phải sau giờ bắt đầu.");
  if (to > now) throw new Error("Không thể xem video trong tương lai.");
  if (to - from > maxMinutes * 60_000) throw new Error(`Chọn khoảng tối đa ${maxMinutes >= 60 ? `${maxMinutes / 60} giờ` : `${maxMinutes} phút`}.`);
  return { from, to };
}
// Used on each update of the playback clock and for every row of the share list.
const timeFormatter = new Intl.DateTimeFormat("vi-VN", {
  timeZone: "Asia/Ho_Chi_Minh", hour12: false, year: "numeric", month: "numeric", day: "numeric",
  hour: "numeric", minute: "numeric", second: "numeric",
});
export function cameraTimeLabel(value: string | number) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? timeFormatter.format(date) : "Chưa xác định";
}
function checkAbort(signal: AbortSignal) {
  if (signal.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
}
// The server keeps the export when the browser tab is hidden. Wait without
// another timer or auth request, then check just once when the tab returns.
function waitForVisibleTab(signal: AbortSignal) {
  checkAbort(signal);
  if (typeof document === "undefined" || !document.hidden) return;
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      signal.removeEventListener("abort", abort);
      document.removeEventListener("visibilitychange", visible);
    };
    const abort = () => { cleanup(); reject(signal.reason ?? new DOMException("Aborted", "AbortError")); };
    const visible = () => { if (!document.hidden) { cleanup(); resolve(); } };
    signal.addEventListener("abort", abort, { once: true });
    document.addEventListener("visibilitychange", visible);
  });
}
async function request(path: string, method: string, signal: AbortSignal, body?: unknown) {
  if (method === "GET" && !path.endsWith("/file")) await waitForVisibleTab(signal);
  checkAbort(signal);
  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session) throw new CameraLiveError("LOGIN_REQUIRED");
  checkAbort(signal);
  const response = await fetch(cameraVideoEndpoint + path, {
    method, headers: { Authorization: `Bearer ${data.session.access_token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}), signal: boundedSignal(path.endsWith("/file") ? 120_000 : 25_000, signal),
    credentials: "omit", redirect: "error", cache: "no-store",
  });
  if (!response.ok) {
    const parsed = z.object({ code: z.string() }).safeParse(await response.json());
    throw new CameraLiveError(parsed.success ? parsed.data.code : "CAMERA_UNAVAILABLE");
  }
  return response;
}
async function pause(signal: AbortSignal) {
  await new Promise<void>((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(new DOMException("Aborted", "AbortError")); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, 5000);
    signal.addEventListener("abort", abort, { once: true }); if (signal.aborted) abort();
  });
}
export async function downloadCameraArchive(ready: CameraArchiveReady, signal: AbortSignal, onBytes?: (bytes: number, total: number) => void) {
  const job = readySchema.parse(ready);
  const response = await request(`/archive/${job.id}/file`, "GET", signal);
  if (!response.headers.get("content-type")?.startsWith("video/mp4") || !response.body) { await response.body?.cancel(); throw new CameraLiveError("ARCHIVE_DOWNLOAD_INVALID"); }
  // The validated manifest limits this buffer to 256 MiB. Verify it directly, before allocating
  // a Blob, instead of retaining copies of every network chunk and then rereading the entire Blob.
  checkAbort(signal);
  const file = new Uint8Array(job.bytes);
  const reader = response.body.getReader();
  let bytes = 0;
  let percent = 0;
  onBytes?.(0, job.bytes);
  try {
    for (;;) {
      const part = await reader.read(); if (part.done) break;
      checkAbort(signal);
      if (bytes + part.value.byteLength > job.bytes) throw new CameraLiveError("ARCHIVE_DOWNLOAD_INVALID");
      file.set(part.value, bytes);
      bytes += part.value.byteLength;
      const progress = Math.floor(bytes / job.bytes * 100);
      if (progress !== percent) { percent = progress; onBytes?.(bytes, job.bytes); }
    }
  } finally { await reader.cancel(); }
  checkAbort(signal);
  if (bytes !== job.bytes) throw new CameraLiveError("ARCHIVE_DOWNLOAD_INVALID");
  const digest = await crypto.subtle.digest("SHA-256", file);
  checkAbort(signal);
  if ([...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("") !== job.sha256) throw new CameraLiveError("ARCHIVE_DOWNLOAD_INVALID");
  return new Blob([file], { type: "video/mp4" });
}
export async function findCameraArchive(recorderId: string, signal: AbortSignal, requestId?: string) {
  z.string().guid().parse(recorderId);
  const suffix = requestId ? `/requests/${z.string().guid().parse(requestId)}` : "";
  const result = z.object({ job: jobSchema.nullable() }).parse(await (await request(`/recorders/${recorderId}/archive${suffix}`, "GET", signal)).json());
  if (result.job && result.job.recorderId !== recorderId) throw new CameraLiveError("ARCHIVE_DOWNLOAD_INVALID");
  return result.job;
}
export async function cancelCameraArchive(input: CameraArchiveRequest, signal: AbortSignal, jobId?: string) {
  z.string().guid().parse(input.recorderId);
  const path = input.requestId ? `/recorders/${input.recorderId}/archive/requests/${z.string().guid().parse(input.requestId)}` : `/archive/${z.string().guid().parse(jobId)}`;
  await request(path, "DELETE", signal);
}
/** Recover an existing export by GET only. An authorized lookup already includes the first status. */
export async function resumeCameraArchive(input: CameraArchiveRequest, signal: AbortSignal, onProgress: (job: CameraArchiveJob) => void,
  jobId: string, initial?: CameraArchiveJob): Promise<CameraArchiveReady> {
  const id = z.string().guid().parse(jobId);
  const resolution = input.purpose === "preview" ? "720p" : input.resolution ?? "480p";
  const read = async () => jobSchema.parse(await (await request(`/archive/${id}`, "GET", signal)).json());
  let job = initial ? jobSchema.parse(initial) : await read();
  for (;;) {
    checkAbort(signal);
    if (job.id !== id || job.recorderId !== input.recorderId || job.channel !== input.channel
      || Date.parse(job.start) !== Date.parse(input.start) || Date.parse(job.end) !== Date.parse(input.end)
      || job.purpose !== input.purpose || job.resolution !== resolution) throw new CameraLiveError("ARCHIVE_DOWNLOAD_INVALID");
    onProgress(job);
    if (job.state === "failed") throw new CameraLiveError(job.code);
    if (job.state === "ready") return job;
    await pause(signal);
    job = await read();
  }
}

export async function prepareCameraArchive(input: CameraArchiveRequest, signal: AbortSignal, onProgress: (job: CameraArchiveJob) => void, options: { resumeId?: string; onDownloadProgress?(bytes: number, total: number): void } = {}) {
  z.string().guid().parse(input.recorderId); z.number().int().min(1).max(64).parse(input.channel);
  const resolution = resolutionSchema.parse(input.purpose === "preview" ? "720p" : input.resolution ?? "480p");
  if (input.requestId) z.string().guid().parse(input.requestId);
  let jobId = options.resumeId;
  let created: CameraArchiveJob | undefined;
  if (jobId === undefined) {
    const response = await request(`/recorders/${input.recorderId}/channels/${input.channel}/archive`, "POST", signal, {
      start: input.start, end: input.end, purpose: input.purpose, resolution, ...(input.requestId ? { requestId: input.requestId } : {}),
    });
    created = jobSchema.parse(await response.json());
    jobId = created.id;
  }
  const job = await resumeCameraArchive(input, signal, onProgress, jobId, created);
  return { job, blob: await downloadCameraArchive(job, signal, options.onDownloadProgress) };
}
