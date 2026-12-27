import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { CameraIngest } from "./cameraApiTypes.js";

export type QuarantineReason = "EXPIRED" | "BINDING_CHANGED";
export interface PendingCameraBatch { name: string; bytes: number; payload: CameraIngest }

const ENTRY = /^\d{16}-[a-f0-9-]{36}\.json$/u;

const LISTS = ["channels", "storage", "issues", "events"] as const;

function isPayload(value: unknown): value is CameraIngest {
  if (!value || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.recorderId === "string" && LISTS.every((name) => Array.isArray(entry[name]));
}

/** Atomic, durable batches; the exact event keys survive ambiguous HTTP acknowledgements. */
export class CameraOutbox {
  private operation: Promise<unknown> = Promise.resolve();
  private sequence = 0;
  private committed = 0;
  constructor(private readonly directory: string, private readonly maxBytes = 64 * 1024 * 1024) {}

  /** Changes as soon as an entry becomes visible, even if the directory sync later fails. */
  get enqueueVersion(): number { return this.committed; }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.operation.then(fn);
    this.operation = next.catch(() => undefined);
    return next;
  }

  async enqueue(payload: CameraIngest): Promise<void> {
    return this.serial(async () => {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      const files = (await readdir(this.directory)).filter((name) => ENTRY.test(name));
      let bytes = 0;
      for (const name of files) {
        this.sequence = Math.max(this.sequence, Number(name.slice(0, 16)));
        try { bytes += (await stat(join(this.directory, name))).size; }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      }
      const body = JSON.stringify(payload);
      if (bytes + Buffer.byteLength(body) > this.maxBytes) throw new Error("CAMERA_OUTBOX_FULL");
      this.sequence = Math.max(Date.now(), this.sequence + 1);
      const name = `${String(this.sequence).padStart(16, "0")}-${randomUUID()}.json`;
      const temporary = join(this.directory, `${name}.tmp`);
      const file = await open(temporary, "wx", 0o600);
      try { await file.writeFile(body, "utf8"); await file.sync(); } finally { await file.close(); }
      await rename(temporary, join(this.directory, name));
      this.committed += 1;
      await this.syncDirectory();
    });
  }

  private async syncDirectory(path = this.directory): Promise<void> {
    if (process.platform === "win32") return;
    const directory = await open(path, "r");
    try { await directory.sync(); } finally { await directory.close(); }
  }

  /** The oldest undelivered entries, in order. Entries that can no longer be delivered are set aside first. */
  async pending(maximum: number, quarantine: {
    reason(payload: CameraIngest): QuarantineReason | null;
    recorded(reason: QuarantineReason): void;
  }): Promise<PendingCameraBatch[]> {
    // One delivery loop reads; enqueues can continue meanwhile.
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const names = (await readdir(this.directory)).filter((name) => ENTRY.test(name)).sort().slice(0, maximum);
    const pending: PendingCameraBatch[] = [];
    for (const name of names) {
      const path = join(this.directory, name);
      const body = await readFile(path, "utf8");
      let payload: unknown;
      try { payload = JSON.parse(body); } catch { payload = null; }
      // Files are private worker-owned artifacts. The server revalidates every field and binding.
      if (!isPayload(payload)) {
        // Deliver what precedes it; it then blocks its own recorder only.
        if (pending.length > 0) return pending;
        throw new Error("CAMERA_OUTBOX_CORRUPT");
      }
      const reason = quarantine.reason(payload);
      if (reason) {
        const archive = join(this.directory, "quarantine", reason);
        await mkdir(archive, { recursive: true, mode: 0o700 });
        await rename(path, join(archive, name));
        await this.syncDirectory(archive);
        await this.syncDirectory(join(this.directory, "quarantine"));
        await this.syncDirectory();
        quarantine.recorded(reason);
        continue;
      }
      pending.push({ name, bytes: Buffer.byteLength(body), payload });
    }
    return pending;
  }

  /** Removes an entry the server has confirmed. */
  async acknowledge(name: string): Promise<void> {
    await unlink(join(this.directory, name));
    await this.syncDirectory();
  }
}
