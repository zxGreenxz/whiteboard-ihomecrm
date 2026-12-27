import { ApiClientError } from "./apiClient.js";
import type { CameraConnection, CameraIngest, CameraIngestResult, CameraWorkerApi } from "./cameraApiTypes.js";
import type { CameraOutbox, PendingCameraBatch, QuarantineReason } from "./cameraOutbox.js";

/** New local writes are eligible at the next tick. */
export const DELIVERY_TICK_MS = 2000;
const IDLE_RECHECK_MS = 60_000;
const COALESCE_MS = 10_000;
/** The Edge accepts 50 items and 600,000 bytes per request; the database refuses a single item above 300,000. */
const MAX_ITEMS = 50;
const MAX_BYTES = 500_000;
const MAX_ITEM_BYTES = 290_000;
const PER_RECORDER = 20;
const MAX_BACKOFF_MS = 60_000;
const MAX_REQUEST_BACKOFF_MS = 15_000;

export interface CameraDeliverySource {
  connection: CameraConnection;
  queue: Pick<CameraOutbox, "pending" | "acknowledge" | "enqueueVersion">;
  quarantineReason(payload: CameraIngest): QuarantineReason | null;
  /** Evidence set aside on this host instead of delivered. */
  quarantined(reason: QuarantineReason): void;
  /** This recorder's evidence was refused or unreadable; it stays saved and is tried again. */
  failed(code: string): void;
}

interface SourceState {
  source: CameraDeliverySource;
  /** What the server last accepted from this recorder in this process. Null: nothing yet, so the next one is urgent. */
  delivered: string | null;
  failures: number;
  retryAt: number;
  empty: { version: number; recheckAt: number } | null;
}

interface Entry extends PendingCameraBatch { evidence: string }
interface Candidate { state: SourceState; batch: Entry }

/** Everything the server turns into a recorder, channel or disk event. Used bytes grow all day and are not one. */
function evidence(payload: CameraIngest): string {
  return JSON.stringify([
    payload.status, payload.eventCoverage, [...payload.issues].sort(),
    payload.channels.map((item) => [item.channel, item.name ?? null, item.state]),
    payload.storage.map((item) => [item.slot, item.state]),
  ]);
}

/**
 * One delivery loop for every recorder.
 *
 * Unchanged snapshots wait for each other and leave together, about once per poll interval. Anything that says
 * something new - a device event, a status, a channel, a disk, or the first snapshot after a start - leaves at the
 * next look, and takes along whatever else is waiting. Per recorder, order is never changed: a later snapshot
 * delivered first would turn the earlier one into a stale duplicate and lose its transition.
 */
export class CameraDelivery {
  private readonly sources = new Map<string, SourceState>();
  private waitingSince: number | null = null;
  private more = false;
  /** Shrinks while requests fail as a whole, so a database that is too slow for a full batch still gets a small one. */
  private maxItems = MAX_ITEMS;
  private requestFailures = 0;
  private requestRetryAt = 0;

  constructor(private readonly options: {
    api: Pick<CameraWorkerApi, "ingestCameraBatch">;
    /** Used for waiting times only; a clock that never goes backwards. */
    now: () => number;
    /** A whole request failed: nothing was accepted and everything stays saved. */
    requestFailed(code: string, recorders: number): void;
    /** The server refused a recorder's target for the first time in a row: the assignment list may be out of date. */
    assignmentRefused(): void;
  }) {}

  /** Returns the removal. A delivery already in flight still finishes and is acknowledged on disk. */
  add(source: CameraDeliverySource): () => void {
    const id = source.connection.recorderId;
    const state: SourceState = { source, delivered: null, failures: 0, retryAt: 0, empty: null };
    this.sources.set(id, state);
    return () => { if (this.sources.get(id) === state) this.sources.delete(id); };
  }

  private failSource(state: SourceState, code: string): void {
    state.failures += 1;
    // The first retry comes at the next look, as before; a refusal that lasts is not repeated every two seconds.
    state.retryAt = this.options.now() + Math.min(MAX_BACKOFF_MS, DELIVERY_TICK_MS * 2 ** Math.min(state.failures - 1, 10));
    state.source.failed(code);
    if (code === "42501" && state.failures === 1) this.options.assignmentRefused();
  }

  private async read(state: SourceState, now: number): Promise<Entry[]> {
    state.empty = null;
    try {
      // Capture before the scan so a concurrent rename cannot be mistaken for an empty queue.
      const version = state.source.queue.enqueueVersion;
      let quarantined = false;
      const pending = await state.source.queue.pending(PER_RECORDER, {
        reason: (payload) => state.source.quarantineReason(payload),
        recorded: (reason) => { quarantined = true; state.source.quarantined(reason); },
      });
      // A page of quarantined items may have valid entries behind it.
      if (!pending.length && !quarantined) state.empty = { version, recheckAt: now + IDLE_RECHECK_MS };
      const entries: Entry[] = [];
      for (const batch of pending) {
        let problem = batch.bytes > MAX_ITEM_BYTES ? "CAMERA_BATCH_TOO_LARGE" : null;
        // A damaged entry blocks its own recorder, never the loop that carries all of them.
        if (!problem) try { entries.push({ ...batch, evidence: evidence(batch.payload) }); } catch { problem = "CAMERA_OUTBOX_CORRUPT"; }
        // What precedes it still leaves; it is then the first one and reported.
        if (problem && entries.length === 0) this.failSource(state, problem);
        if (problem) break;
      }
      return entries;
    } catch (error) {
      this.failSource(state, error instanceof Error && error.message === "CAMERA_OUTBOX_CORRUPT" ? error.message : "CAMERA_OUTBOX_UNREADABLE");
      return [];
    }
  }

  private urgent(state: SourceState, pending: readonly Entry[]): boolean {
    let previous = state.delivered;
    for (const { payload, evidence: current } of pending) {
      // A coverage gap says the event stream was down. Its status change is in the snapshot; the note itself can wait.
      if (current !== previous || payload.events.some((event) => event.code !== "COVERAGE_GAP")) return true;
      previous = current;
    }
    return false;
  }

  /** Oldest first per recorder, one recorder after the other, so a long backlog cannot starve the rest. */
  private select(queues: ReadonlyArray<{ state: SourceState; pending: Entry[] }>): Candidate[] {
    const selected: Candidate[] = [];
    let bytes = 0;
    const full = new Set<SourceState>();
    // Down to one item and still failing: try another recorder each time, in case it is this one's item that fails.
    const start = this.maxItems === 1 ? this.requestFailures % queues.length : 0;
    const order = [...queues.slice(start), ...queues.slice(0, start)];
    for (let position = 0; position < PER_RECORDER; position += 1) {
      for (const { state, pending } of order) {
        const batch = pending[position];
        if (!batch || full.has(state)) continue;
        if (selected.length >= this.maxItems || (selected.length > 0 && bytes + batch.bytes > MAX_BYTES)) { full.add(state); continue; }
        selected.push({ state, batch });
        bytes += batch.bytes;
      }
    }
    return selected;
  }

  /** Watch local writes, periodically check idle directories for restored files, and send at most one request. */
  async tick(): Promise<void> {
    const now = this.options.now();
    if (now < this.requestRetryAt) return;
    const active = [...this.sources.values()].filter((state) => now >= state.retryAt);
    const toRead = active.filter(({ source, empty }) => !empty || source.queue.enqueueVersion !== empty.version || now >= empty.recheckAt);
    if (!toRead.length) { this.waitingSince = null; this.more = false; return; }
    const queues = (await Promise.all(toRead.map(async (state) => ({ state, pending: await this.read(state, now) }))))
      .filter(({ pending }) => pending.length > 0);
    if (queues.length === 0) { this.waitingSince = null; this.more = false; return; }
    this.waitingSince ??= now;
    // Even an event sent just before the poll must not delay the next snapshot.
    if (!this.more && queues.length < active.length && now - this.waitingSince < COALESCE_MS
      && !queues.some(({ state, pending }) => this.urgent(state, pending))) return;
    const selected = this.select(queues);
    let results: CameraIngestResult[];
    try { results = await this.options.api.ingestCameraBatch(selected.map(({ batch }) => batch.payload)); }
    catch (error) {
      this.requestFailures += 1;
      this.maxItems = Math.max(1, Math.floor(this.maxItems / 5));
      this.requestRetryAt = this.options.now() + Math.min(MAX_REQUEST_BACKOFF_MS, DELIVERY_TICK_MS * 2 ** Math.min(this.requestFailures - 1, 10));
      this.options.requestFailed(error instanceof ApiClientError ? error.serverReason ?? error.code : "CAMERA_DELIVERY_FAILED", queues.length);
      return;
    }
    this.requestFailures = 0;
    this.maxItems = Math.min(MAX_ITEMS, this.maxItems * 2);
    this.waitingSince = null;
    this.more = queues.some(({ pending }) => pending.length >= PER_RECORDER) || selected.length < queues.reduce((sum, { pending }) => sum + pending.length, 0);
    const blocked = new Set<SourceState>();
    for (const [index, { state, batch }] of selected.entries()) {
      if (blocked.has(state)) continue;
      const result = results[index];
      if (!result?.accepted) { blocked.add(state); this.failSource(state, result?.code ?? "CAMERA_RESULT_MISSING"); continue; }
      try { await state.source.queue.acknowledge(batch.name); }
      catch { blocked.add(state); this.failSource(state, "CAMERA_OUTBOX_UNREADABLE"); continue; }
      state.failures = 0;
      state.delivered = batch.evidence;
    }
  }
}
