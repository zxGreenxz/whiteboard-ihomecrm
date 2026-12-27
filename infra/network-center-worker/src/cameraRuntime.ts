import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { DahuaClient, CameraClientError } from "./camera/dahuaClient.js";
import type { CameraClientErrorCode } from "./camera/errors.js";
import type { CameraStreamMessage } from "./camera/eventParser.js";
import { HikvisionClient } from "./camera/hikvisionClient.js";
import { CameraTransitions } from "./camera/transitions.js";
import type { CameraPollingClient, CameraSnapshot } from "./camera/types.js";
import type { CameraConnection, CameraDeviceEvent, CameraIngest, CameraWorkerApi } from "./cameraApiTypes.js";
import { validateCameraOrigin, type CameraCredential } from "./cameraConfig.js";
import { CameraDelivery, DELIVERY_TICK_MS } from "./cameraDelivery.js";
import { CameraOutbox } from "./cameraOutbox.js";
import type { WorkerLogger } from "./domain.js";

/** The running collectors are looked after this often; the assignment list is asked for less often. */
const SUPERVISION_MS = 30_000;
const ASSIGNMENT_REFRESH_MS = 300_000;

/** The database looks for camera alerts at the start of a minute. Polling this long before it, that look sees this turn. */
const POLL_LEAD_MS = 20_000;
const SIGNAL_PROBE_MS = 60_000;

/**
 * Wait until the next shared poll time: the same moment on the clock for every recorder. Their snapshots then arrive
 * together and fit in one request. A remainder this short is a timer that fired early, not a turn.
 */
function untilNextPoll(intervalMs: number, now: number): number {
  const remaining = intervalMs - (now + POLL_LEAD_MS) % intervalMs;
  return remaining < 5000 ? remaining + intervalMs : remaining;
}

const delay = async (ms: number, signal: AbortSignal) => {
  try { await sleep(ms, undefined, { signal }); } catch (error) { if (!signal.aborted) throw error; }
};

export function cameraPayload(connection: CameraConnection, snapshot: CameraSnapshot,
  streamHealthy: boolean, events: CameraDeviceEvent[] = [], eventStream = true): CameraIngest {
  return {
    ...snapshot, recorderId: connection.recorderId, connectionId: connection.connectionId, events,
    eventCoverage: streamHealthy ? "EVENT_STREAM" : "STATE_POLLING_ONLY",
    // A recorder observed by polling only has no stream to lose. Flagging it on
    // every snapshot would mark complete data as partial.
    issues: [...new Set([...snapshot.issues, ...(streamHealthy || !eventStream ? [] : ["EVENT_STREAM_UNAVAILABLE" as const])])],
  };
}

export function boundCameraCredential(connection: CameraConnection, credentials: ReadonlyMap<string, CameraCredential>): CameraCredential {
  const credential = credentials.get(connection.credentialRef);
  if (!credential || credential.origin !== validateCameraOrigin(connection.endpoint)) throw new Error("CAMERA_CREDENTIAL_BINDING_INVALID");
  return credential;
}

/** How one recorder is observed. Building it makes no network call. */
export interface CameraCollector {
  client: CameraPollingClient;
  /** Absent for a vendor observed by polling only: no stream loop runs, and neither a stream gap nor a stream issue is reported. */
  openEventStream?: (signal: AbortSignal) => AsyncGenerator<CameraStreamMessage>;
  /** At least one poll interval and the vendor's minimum after a refused login. */
  authDeniedDelayMs: number;
  /** Fixed code of the first failure in the client's latest poll, when the client exposes one. */
  lastFailure?: () => CameraClientErrorCode | null;
}

/** Choose the protocol client from the enrolled vendor. An unknown vendor is refused: no client, no request. */
export function cameraCollector(connection: CameraConnection, credential: CameraCredential): CameraCollector {
  const intervalMs = connection.pollIntervalSeconds * 1000;
  if (connection.vendor === "HIKVISION") {
    const client = new HikvisionClient({
      baseUrl: connection.endpoint, username: credential.username, password: credential.password,
      tlsFingerprint256: credential.tlsFingerprint256, timeoutMs: connection.connectTimeoutMs, channelCount: connection.channelCount,
    });
    // These recorders lock the account and the client address after a few refused logins, for about half an hour.
    return { client, authDeniedDelayMs: Math.max(1_800_000, intervalMs), lastFailure: () => client.lastFailure };
  }
  // A database older than the vendor field sends none; every recorder enrolled before it speaks the Dahua protocol.
  if (connection.vendor !== undefined && connection.vendor !== "KBVISION" && connection.vendor !== "DAHUA") throw new Error("CAMERA_VENDOR_UNSUPPORTED");
  // This client validates TLS against public roots and cannot honour a pin. A pin it would ignore is refused.
  if (credential.tlsFingerprint256 !== undefined) throw new Error("CAMERA_TLS_PIN_UNSUPPORTED");
  const client = new DahuaClient({
    baseUrl: connection.endpoint, username: credential.username, password: credential.password,
    timeoutMs: connection.connectTimeoutMs, expectedChannelCount: connection.channelCount,
  });
  return { client, openEventStream: (signal) => client.openEventStream(signal), authDeniedDelayMs: Math.max(300_000, intervalMs) };
}

function collectorRefusal(error: unknown): string {
  const code = error instanceof Error ? error.message : "";
  if (code === "CAMERA_VENDOR_UNSUPPORTED") return "Camera vendor unsupported; recorder not collected";
  if (code.startsWith("CAMERA_TLS_PIN_")) return "Camera TLS pin configuration invalid; recorder not collected";
  return "Camera collector stopped";
}

export function cameraBatchQuarantineReason(connectionId: string, payload: CameraIngest, now = Date.now()) {
  if (payload.connectionId !== connectionId) return "BINDING_CHANGED" as const;
  // The server accepts a 30-day backlog. Leave a one-minute margin for delivery latency.
  const oldest = now - 30 * 86_400_000 + 60_000;
  return Date.parse(payload.observedAt) < oldest || payload.events.some((event) => Date.parse(event.observedAt) < oldest) ? "EXPIRED" as const : null;
}

/** This process has no command path: it only observes cameras and delivers telemetry. */
export class CameraRuntime {
  private readonly running = new Map<string, { signature: string; controller: AbortController; done: Promise<void> }>();
  /** Earliest next login per recorder binding, kept for the life of the process. */
  private readonly authHolds = new Map<string, { refusedAt: number; until: number }>();
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  private readonly now: () => number;
  private readonly collector: typeof cameraCollector;
  private readonly delivery: CameraDelivery;
  private assignmentsDoubted = false;
  constructor(private readonly options: {
    api: CameraWorkerApi; credentials: ReadonlyMap<string, CameraCredential>;
    stateDirectory: string; logger: WorkerLogger;
    /** Test seams; production uses the real clock and the vendor clients. */
    sleep?: (ms: number, signal: AbortSignal) => Promise<void>; now?: () => number; collector?: typeof cameraCollector;
  }) {
    this.sleep = options.sleep ?? delay;
    this.now = options.now ?? Date.now;
    this.collector = options.collector ?? cameraCollector;
    this.delivery = new CameraDelivery({
      api: options.api, now: options.now ?? (() => performance.now()),
      requestFailed: (code, recorders) => { options.logger.error("Camera telemetry delivery failed; saved batches retained", { code, recorders }); },
      assignmentRefused: () => { this.assignmentsDoubted = true; },
    });
  }

  private async recorder(connection: CameraConnection, collector: CameraCollector, signal: AbortSignal): Promise<void> {
    const { client, openEventStream } = collector;
    const streamed = openEventStream !== undefined;
    const queue = new CameraOutbox(join(this.options.stateDirectory, connection.recorderId));
    const holdKey = `${connection.recorderId}\n${connection.endpoint}\n${connection.credentialRef}`;
    let latest: CameraSnapshot | null = null;
    let streamLastMessage = 0;
    let gapPending = true; // Restart cannot prove coverage while the collector was stopped.
    // A rebuilt collector inherits the original refusal. A change in cadence may lengthen the wait, never shorten it.
    const inherited = this.authHolds.get(holdKey);
    if (inherited) inherited.until = Math.max(inherited.until, inherited.refusedAt + collector.authDeniedDelayMs);
    const denyAuthentication = () => {
      const refusedAt = this.now();
      this.authHolds.set(holdKey, { refusedAt, until: refusedAt + collector.authDeniedDelayMs });
    };
    let reportedFailure: CameraClientErrorCode | null = null;
    const reportFailure = (operation: string, error: unknown) => this.options.logger.error(operation, {
      recorderId: connection.recorderId,
      code: error instanceof CameraClientError ? error.code : "CAMERA_COLLECTION_OR_DELIVERY_FAILED",
    });
    const gap = (): CameraDeviceEvent => ({
      eventKey: randomUUID(), code: "COVERAGE_GAP", action: "Pulse", channel: null, observedAt: new Date(this.now()).toISOString(),
    });
    const streamHealthy = () => streamLastMessage > 0 && this.now() - streamLastMessage < 20_000;
    const transitions = new CameraTransitions();
    let reconcileStream = false;
    const save = async (snapshot: CameraSnapshot) => {
      const includeGap = streamed && gapPending;
      // A stream interruption during the disk write must stay pending for the next observation.
      gapPending = false;
      await queue.enqueue(cameraPayload(connection, snapshot, streamHealthy(), includeGap ? [gap()] : [], streamed));
      latest = snapshot;
      transitions.remember(snapshot);
      if (snapshot.status === "OFFLINE") reconcileStream = true;
    };
    let polling = false;
    let probing: Promise<void> | null = null;
    let nextProbe = 0;
    let nextReconcile = 0;
    const canProbe = client.probeChannels && connection.pollIntervalSeconds * 1000 > SIGNAL_PROBE_MS;
    const checkSignals = async () => {
      if (!canProbe || !client.probeChannels || signal.aborted || polling || !latest || this.authHolds.has(holdKey)) return;
      if (probing) return probing;
      // A Stop can be lost while the stream is broken. Reconcile on reconnect even if
      // we just checked a gap, but keep flapping streams from causing a login storm.
      const resumed = streamHealthy() && reconcileStream;
      const now = this.now();
      if (now < (resumed ? nextReconcile : nextProbe)) return;
      // Leave room for timer jitter around a minute boundary.
      const next = now + SIGNAL_PROBE_MS - 1000;
      if (resumed) { nextReconcile = next; reconcileStream = false; }
      else nextProbe = next;
      const probe = client.probeChannels();
      probing = (async () => {
        try {
          const hint = await probe;
          if (hint.status === "AUTH_DENIED") throw new CameraClientError("AUTH_DENIED");
          if (signal.aborted || this.authHolds.has(holdKey) || !transitions.changed(hint)) return;
          if (hint.status === "OFFLINE") {
            await this.sleep(2000, signal);
            if (signal.aborted || this.authHolds.has(holdKey)) return;
          }
          // Confirm the change, including genuine recorder failure, with fresh evidence.
          // Never refresh disk health or the 30-minute sample timestamp with a partial read.
          const snapshot = await client.poll();
          if (snapshot.status === "AUTH_DENIED") denyAuthentication();
          if (signal.aborted) return;
          if (snapshot.status === "AUTH_DENIED" || (hint.status === snapshot.status && transitions.changed(snapshot))) await save(snapshot);
        } catch (error) {
          if (error instanceof CameraClientError && error.code === "AUTH_DENIED") denyAuthentication();
          gapPending = true;
          reportFailure("Camera signal check failed", error);
        }
      })();
      try { await probing; } finally { probing = null; }
    };
    const watchSignals = async () => {
      // Stagger recorders; a working event stream costs no extra device reads.
      const offset = 10_000 + Number.parseInt(connection.recorderId.slice(-6), 16) % 20_000;
      while (!signal.aborted) {
        const wait = (SIGNAL_PROBE_MS + offset - this.now() % SIGNAL_PROBE_MS) % SIGNAL_PROBE_MS;
        await this.sleep(wait < 1000 ? wait + SIGNAL_PROBE_MS : wait, signal);
        if (!signal.aborted && (!streamHealthy() || reconcileStream || latest?.status === "OFFLINE")) await checkSignals();
      }
    };
    const poll = async () => {
      while (!signal.aborted) {
        if (probing) await probing;
        if (signal.aborted) return;
        // A stream login may have been refused while the poll was waiting for the next shared time.
        const hold = this.authHolds.get(holdKey);
        const remaining = hold ? hold.until - this.now() : 0;
        if (remaining > 0) { await this.sleep(remaining, signal); continue; }
        polling = true;
        try {
          let snapshot = await client.poll();
          // Do not report a lone transient connection failure as a new outage.
          if (snapshot.status === "OFFLINE" && transitions.changed(snapshot) && this.authHolds.get(holdKey) === hold) {
            await this.sleep(2000, signal);
            if (signal.aborted || this.authHolds.get(holdKey) !== hold) continue;
            snapshot = await client.poll();
          }
          if (snapshot.status === "AUTH_DENIED") denyAuthentication();
          // A newer stream refusal during this poll still applies.
          else if (hold && this.authHolds.get(holdKey) === hold) this.authHolds.delete(holdKey);
          // Name the cause once per change; the snapshot itself only carries the fixed issue codes.
          const failure = collector.lastFailure?.() ?? null;
          if (failure !== reportedFailure) {
            reportedFailure = failure;
            if (failure) reportFailure("Camera poll failed", new CameraClientError(failure));
          }
          await save(snapshot);
        } catch (error) {
          if (error instanceof CameraClientError && error.code === "AUTH_DENIED") denyAuthentication();
          gapPending = true;
          reportFailure("Camera observation could not be saved", error);
        } finally { polling = false; }
        const nextHold = this.authHolds.get(holdKey);
        if (!nextHold || nextHold === hold) {
          await this.sleep(untilNextPoll(connection.pollIntervalSeconds * 1000, this.now()), signal);
        }
      }
    };
    const events = async (open: NonNullable<CameraCollector["openEventStream"]>) => {
      let failures = 0;
      while (!signal.aborted) {
        const hold = this.authHolds.get(holdKey);
        if (!latest || hold) { await this.sleep(hold ? Math.max(5000, hold.until - this.now()) : 5000, signal); continue; }
        try {
          for await (const message of open(signal)) {
            streamLastMessage = this.now(); failures = 0;
            if (reconcileStream && streamLastMessage >= nextReconcile) await checkSignals();
            if (message.type !== "event" || !latest) continue;
            const event: CameraDeviceEvent = {
              eventKey: randomUUID(), code: message.event.code,
              action: message.event.action, channel: message.event.channelNumber ?? null,
              observedAt: new Date(streamLastMessage).toISOString(),
            };
            if (transitions.repeated(event)) continue;
            // Keep the last poll timestamp. A heartbeat/event never makes old channel evidence fresh.
            await queue.enqueue(cameraPayload(connection, latest, true, [event]));
            transitions.rememberEvent(event);
          }
          if (!signal.aborted) throw new CameraClientError("STREAM_ENDED");
        } catch (error) {
          if (!signal.aborted) {
            reportFailure("Camera event stream interrupted", error);
            failures += 1;
            if (error instanceof CameraClientError && error.code === "AUTH_DENIED") denyAuthentication();
          }
        } finally {
          streamLastMessage = 0;
          gapPending = true;
          reconcileStream = true;
        }
        if (!signal.aborted) await checkSignals();
        if (!this.authHolds.has(holdKey)) await this.sleep(Math.min(60_000, 5000 * 2 ** Math.min(failures, 4)), signal);
      }
    };
    const stopDelivery = this.delivery.add({
      connection, queue,
      quarantineReason: (payload) => cameraBatchQuarantineReason(connection.connectionId, payload, this.now()),
      quarantined: (reason) => {
        gapPending = true;
        this.options.logger.error("Camera batch quarantined for operator review; original evidence retained", { recorderId: connection.recorderId, reason });
      },
      failed: (code) => { this.options.logger.error("Camera telemetry delivery failed; saved batches retained", { recorderId: connection.recorderId, code }); },
    });
    // Without an event stream there is no stream loop at all, so nothing retries a connection that cannot exist.
    try { await Promise.all([poll(), ...(canProbe ? [watchSignals()] : []), ...(openEventStream ? [events(openEventStream)] : [])]); }
    finally { stopDelivery(); }
  }

  private async deliver(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try { await this.delivery.tick(); }
      catch { this.options.logger.error("Camera telemetry delivery failed; saved batches retained", { code: "CAMERA_DELIVERY_FAILED" }); }
      await this.sleep(DELIVERY_TICK_MS, signal);
    }
  }

  private async stopAll(): Promise<void> {
    for (const value of this.running.values()) value.controller.abort();
    await Promise.all([...this.running.values()].map((value) => value.done));
    this.running.clear();
  }

  async run(signal: AbortSignal): Promise<void> {
    const abort = () => { for (const value of this.running.values()) value.controller.abort(); };
    signal.addEventListener("abort", abort, { once: true });
    const delivering = this.deliver(signal);
    let connections: CameraConnection[] = [];
    let listedAt: number | null = null;
    try {
      while (!signal.aborted) {
        try {
          const age = listedAt === null ? null : this.now() - listedAt;
          if (age === null || age < 0 || age >= ASSIGNMENT_REFRESH_MS || this.assignmentsDoubted) {
            this.assignmentsDoubted = false;
            connections = await this.options.api.listCameraConnections();
            listedAt = this.now();
          }
          const desired = new Map(connections.map((connection) => [connection.recorderId, connection]));
          for (const [id, value] of this.running) {
            const connection = desired.get(id);
            if (!connection || value.controller.signal.aborted || JSON.stringify(connection) !== value.signature) {
              value.controller.abort(); await value.done; this.running.delete(id);
            }
          }
          for (const connection of connections) {
            if (signal.aborted || this.running.has(connection.recorderId)) continue;
            let credential: CameraCredential;
            try { credential = boundCameraCredential(connection, this.options.credentials); }
            catch { this.options.logger.error("Camera credential binding unavailable", { recorderId: connection.recorderId }); continue; }
            let collector: CameraCollector;
            // Fail closed per recorder before any request: unknown vendor or unusable TLS pin.
            try { collector = this.collector(connection, credential); }
            catch (error) { this.options.logger.error(collectorRefusal(error), { recorderId: connection.recorderId }); continue; }
            const controller = new AbortController();
            const done = this.recorder(connection, collector, controller.signal).catch(() => {
              this.options.logger.error("Camera collector stopped", { recorderId: connection.recorderId });
              controller.abort();
            });
            this.running.set(connection.recorderId, { signature: JSON.stringify(connection), controller, done });
          }
        } catch {
          // Losing the assignment service is a coverage gap, not proof that every recorder is offline.
          this.options.logger.error("Camera assignments unavailable; collection suspended");
          listedAt = null;
          await this.stopAll();
        }
        await this.sleep(SUPERVISION_MS, signal);
      }
    } finally { signal.removeEventListener("abort", abort); await this.stopAll(); await delivering; }
  }
}
