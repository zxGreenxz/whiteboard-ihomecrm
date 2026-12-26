// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { cancelCameraArchive, downloadCameraArchive, findCameraArchive, prepareCameraArchive, resumeCameraArchive } from "../network-center/cameraArchive";
const auth = vi.hoisted(() => ({ getSession: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { auth } }));
const request = vi.fn<typeof fetch>();
const id = "10000000-0000-4000-8000-000000000001";
const input = { recorderId: "20000000-0000-4000-8000-000000000001", channel: 1, start: "2026-10-20T01:00:00.000Z", end: "2026-10-20T01:01:00.000Z", purpose: "export" as const };
const processing = { id, ...input, resolution: "480p", state: "processing", progress: 12, expiresAt: Date.now() + 75000 };
const bytes = new Uint8Array([1, 2, 3, 4]);
const ready = { ...processing, state: "ready", progress: 100, bytes: bytes.length, durationSeconds: 60, sha256: "9f64a747e1b97f131fabb6b447296c9b6f0201e79fb3c5356e6c77e89b6a806a", filename: "camera-fixture.mp4" };
beforeEach(() => { vi.clearAllMocks(); request.mockReset(); vi.stubGlobal("fetch", request); vi.stubGlobal("crypto", webcrypto); auth.getSession.mockResolvedValue({ data: { session: { access_token: "fixture-token" } }, error: null }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
describe("archive browser export and download", () => {
  it("restores a ready job with one metadata GET and rechecks access to the file only on demand", async () => {
    request.mockResolvedValueOnce(Response.json(ready))
      .mockResolvedValueOnce(Response.json({ code: "CAMERA_ACCESS_DENIED" }, { status: 403 }));
    const signal = new AbortController().signal;
    const job = await resumeCameraArchive(input, signal, vi.fn(), id);
    expect(request).toHaveBeenCalledTimes(1);
    expect(String(request.mock.calls[0]![0])).toMatch(new RegExp(`/archive/${id}$`));
    expect(request.mock.calls[0]![1]?.method).toBe("GET");
    await expect(downloadCameraArchive(job, signal)).rejects.toMatchObject({ code: "CAMERA_ACCESS_DENIED" });
    expect(request).toHaveBeenCalledTimes(2);
    expect(String(request.mock.calls[1]![0])).toContain(`/archive/${id}/file`);
    expect(auth.getSession).toHaveBeenCalledTimes(2);
  });

  it("reuses a successful recorder lookup, rejecting a mismatched id or camera before any download", async () => {
    request.mockResolvedValueOnce(Response.json({ job: ready }));
    const signal = new AbortController().signal;
    const job = await findCameraArchive(input.recorderId, signal);
    expect(job).toBeTruthy();
    await expect(resumeCameraArchive(input, signal, vi.fn(), id, job!)).resolves.toMatchObject({ state: "ready" });
    await expect(resumeCameraArchive(input, signal, vi.fn(), input.recorderId, job!)).rejects.toMatchObject({ code: "ARCHIVE_DOWNLOAD_INVALID" });
    await expect(resumeCameraArchive({ ...input, channel: 2 }, signal, vi.fn(), id, job!)).rejects.toMatchObject({ code: "ARCHIVE_DOWNLOAD_INVALID" });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("pauses status polls while hidden, then resumes exactly once without downloading a restored file", async () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    request.mockResolvedValueOnce(Response.json(processing)).mockResolvedValueOnce(Response.json(ready));
    const progress = vi.fn();
    const pending = resumeCameraArchive(input, new AbortController().signal, progress, id);
    await vi.advanceTimersByTimeAsync(1);
    expect(request).toHaveBeenCalledTimes(1);
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(request).toHaveBeenCalledTimes(1);
    expect(auth.getSession).toHaveBeenCalledTimes(1);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    document.dispatchEvent(new Event("visibilitychange"));
    await expect(pending).resolves.toMatchObject({ id, state: "ready" });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls.every(([url, options]) => options?.method === "GET" && !String(url).endsWith("/file"))).toBe(true);
  });

  it("does not subscribe or issue a request for recovery that was already aborted while hidden", async () => {
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    const listen = vi.spyOn(document, "addEventListener");
    const controller = new AbortController();
    controller.abort();
    await expect(findCameraArchive(input.recorderId, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(listen.mock.calls.some(([name]) => name === "visibilitychange")).toBe(false);
    expect(request).not.toHaveBeenCalled();
    expect(auth.getSession).not.toHaveBeenCalled();
  });

  it("aborts hidden recovery without waking after a tab or account change", async () => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    const listen = vi.spyOn(document, "addEventListener");
    const remove = vi.spyOn(document, "removeEventListener");
    const controller = new AbortController();
    const pending = findCameraArchive(input.recorderId, controller.signal);
    const listener = listen.mock.calls.find(([name]) => name === "visibilitychange")?.[1];
    expect(listener).toBeTypeOf("function");
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await rejected;
    expect(remove).toHaveBeenCalledWith("visibilitychange", listener);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(request).not.toHaveBeenCalled();
    expect(auth.getSession).not.toHaveBeenCalled();
  });

  it("still downloads a user-initiated export once its status becomes ready after a hidden interval", async () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    request.mockResolvedValueOnce(Response.json(processing))
      .mockResolvedValueOnce(Response.json(ready))
      .mockResolvedValueOnce(new Response(bytes, { headers: { "Content-Type": "video/mp4" } }));
    const pending = prepareCameraArchive(input, new AbortController().signal, vi.fn());
    await vi.advanceTimersByTimeAsync(1);
    hidden.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(request).toHaveBeenCalledTimes(1);
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    expect((await pending).blob.size).toBe(4);
    expect(request.mock.calls.map(([, options]) => options?.method)).toEqual(["POST", "GET", "GET"]);
    expect(String(request.mock.calls[2]![0])).toContain(`/archive/${id}/file`);
  });

  it("only downloads a verified complete file and retains the server copy for reload recovery", async () => {
    // Node's Blob provides arrayBuffer in jsdom just like a browser.
    const { Blob } = await import("node:buffer"); vi.stubGlobal("Blob", Blob);
    request.mockResolvedValueOnce(Response.json(ready)).mockResolvedValueOnce(new Response(bytes, { headers: { "Content-Type": "video/mp4" } }));
    const result = await prepareCameraArchive(input, new AbortController().signal, vi.fn());
    expect(result.blob.size).toBe(4);
    expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toMatchObject({ resolution: "480p" });
    expect(request.mock.calls[0]?.[1]).toMatchObject({ headers: { Authorization: "Bearer fixture-token", "Content-Type": "application/json" }, credentials: "omit", redirect: "error" });
    expect(request).toHaveBeenCalledTimes(2); expect(request.mock.calls.at(-1)?.[1]?.method).toBe("GET");
    expect(request.mock.calls.every(([url]) => !String(url).includes("token"))).toBe(true);
  });
  it("rejects a substituted camera or corrupt download without deleting someone else's job", async () => {
    request.mockResolvedValueOnce(Response.json({ ...ready, channel: 2 }));
    await expect(prepareCameraArchive(input, new AbortController().signal, vi.fn())).rejects.toMatchObject({ code: "ARCHIVE_DOWNLOAD_INVALID" });
    expect(request).toHaveBeenCalledOnce();
    request.mockResolvedValueOnce(Response.json(ready)).mockResolvedValueOnce(new Response(new Uint8Array(8), { headers: { "Content-Type": "video/mp4" } }));
    await expect(prepareCameraArchive(input, new AbortController().signal, vi.fn())).rejects.toMatchObject({ code: "ARCHIVE_DOWNLOAD_INVALID" });
  });
  it("assembles a single verified file from small chunks, reporting at most one update per percent", async () => {
    const { Blob } = await import("node:buffer"); vi.stubGlobal("Blob", Blob);
    const data = new Uint8Array(1024).map((_, index) => index % 256);
    const hash = await webcrypto.subtle.digest("SHA-256", data);
    const sha256 = Array.from(new Uint8Array(hash), (value) => value.toString(16).padStart(2, "0")).join("");
    const body = new ReadableStream({ start(controller) {
      for (const byte of data) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    } });
    request.mockResolvedValueOnce(Response.json({ ...ready, bytes: data.length, sha256 }))
      .mockResolvedValueOnce(new Response(body, { headers: { "Content-Type": "video/mp4" } }));
    const progress = vi.fn();
    const result = await prepareCameraArchive(input, new AbortController().signal, vi.fn(), { onDownloadProgress: progress });
    expect(new Uint8Array(await result.blob.arrayBuffer())).toEqual(data);
    expect(progress).toHaveBeenCalledTimes(101);
    expect(progress).toHaveBeenLastCalledWith(data.length, data.length);
  });
  it.each([Uint8Array.of(1, 2), Uint8Array.of(1, 2, 3, 5)])("rejects truncated bytes or a digest mismatch before allocating the downloadable Blob", async (data) => {
    request.mockResolvedValueOnce(Response.json(ready)).mockResolvedValueOnce(new Response(data, { headers: { "Content-Type": "video/mp4" } }));
    const createBlob = vi.fn(); vi.stubGlobal("Blob", createBlob);
    await expect(prepareCameraArchive(input, new AbortController().signal, vi.fn())).rejects.toMatchObject({ code: "ARCHIVE_DOWNLOAD_INVALID" });
    expect(createBlob).not.toHaveBeenCalled();
  });
  it("does not verify or expose an abandoned download", async () => {
    request.mockResolvedValueOnce(Response.json(ready)).mockResolvedValueOnce(new Response(bytes, { headers: { "Content-Type": "video/mp4" } }));
    const abort = new AbortController();
    const digest = vi.fn(); vi.stubGlobal("crypto", { subtle: { digest } });
    await expect(prepareCameraArchive(input, abort.signal, vi.fn(), {
      onDownloadProgress: (size, total) => { if (size === total) abort.abort(); },
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(digest).not.toHaveBeenCalled();
  });
  it("sends the selected export resolution and rejects a substituted quality", async () => {
    request.mockResolvedValueOnce(Response.json(ready));
    await expect(prepareCameraArchive({ ...input, resolution: "1080p" }, new AbortController().signal, vi.fn())).rejects.toMatchObject({ code: "ARCHIVE_DOWNLOAD_INVALID" });
    expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toMatchObject({ resolution: "1080p" });
    expect(request).toHaveBeenCalledOnce();
  });
  it("detaches a reloading page without cancelling the server job or further polling", async () => {
    vi.useFakeTimers(); request.mockResolvedValueOnce(Response.json(processing)).mockResolvedValue(Response.json({ stopped: true }));
    const abort = new AbortController(); const progress = vi.fn();
    const pending = prepareCameraArchive(input, abort.signal, progress); const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(1); abort.abort(); await rejected;
    expect(request).toHaveBeenCalledOnce();
  });
  it("resumes by job id using only GET and exposes download progress", async () => {
    const { Blob } = await import("node:buffer"); vi.stubGlobal("Blob", Blob);
    request.mockResolvedValueOnce(Response.json(ready)).mockResolvedValueOnce(new Response(bytes, { headers: { "Content-Type": "video/mp4" } }));
    const progress = vi.fn(); await prepareCameraArchive(input, new AbortController().signal, vi.fn(), { resumeId: id, onDownloadProgress: progress });
    expect(request.mock.calls.every(([, options]) => options?.method === "GET")).toBe(true); expect(progress).toHaveBeenLastCalledWith(4, 4);
  });
  it("finds only matching recorder jobs and cancels by request id before POST completes", async () => {
    request.mockResolvedValueOnce(Response.json({ job: ready }));
    await expect(findCameraArchive(input.recorderId, new AbortController().signal)).resolves.toMatchObject({ id });
    request.mockResolvedValueOnce(Response.json({ stopped: true }));
    await cancelCameraArchive({ ...input, requestId: id }, new AbortController().signal);
    expect(String(request.mock.calls[1]?.[0])).toContain(`/recorders/${input.recorderId}/archive/requests/${id}`); expect(request.mock.calls[1]?.[1]?.method).toBe("DELETE");
    request.mockResolvedValueOnce(Response.json({ job: { ...ready, recorderId: id } }));
    await expect(findCameraArchive(input.recorderId, new AbortController().signal)).rejects.toMatchObject({ code: "ARCHIVE_DOWNLOAD_INVALID" });
  });
  it("surfaces revoked access instead of downloading and never calls API when signed out", async () => {
    request.mockResolvedValueOnce(Response.json({ code: "CAMERA_ACCESS_DENIED" }, { status: 403 }));
    await expect(prepareCameraArchive(input, new AbortController().signal, vi.fn())).rejects.toMatchObject({ code: "CAMERA_ACCESS_DENIED" });
    auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    await expect(prepareCameraArchive(input, new AbortController().signal, vi.fn())).rejects.toMatchObject({ code: "LOGIN_REQUIRED" }); expect(request).toHaveBeenCalledTimes(1);
  });
});
