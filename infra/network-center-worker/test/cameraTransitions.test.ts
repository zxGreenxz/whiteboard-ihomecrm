import { afterEach, describe, expect, it, vi } from "vitest";
import { CameraClientError } from "../src/camera/errors.js";
import type { CameraStreamMessage } from "../src/camera/eventParser.js";
import type { CameraProbe, CameraSnapshot } from "../src/camera/types.js";
import type { CameraConnection, CameraIngest } from "../src/cameraApiTypes.js";
import { CameraOutbox } from "../src/cameraOutbox.js";
import { CameraRuntime } from "../src/cameraRuntime.js";

const startAt = Date.UTC(2026, 11, 27, 0, 29, 40);
const online: CameraProbe = { status: "ONLINE", channels: [{ channel: 1, state: "CONNECTED" }] };
const lost: CameraProbe = { status: "ONLINE", channels: [{ channel: 1, state: "DISCONNECTED" }] };
const offline: CameraProbe = { status: "OFFLINE", channels: [] };

function recorder(id: number, stream = false) {
  const connection: CameraConnection = {
    recorderId: "dddd7000-0000-4000-8000-" + String(id).padStart(12, "0"), connectionId: "dddd7000-0000-4000-8000-000000000002",
    organizationId: "dddd0000-0000-4000-8000-000000000001", buildingId: "dddd1000-0000-4000-8000-000000000001",
    displayName: "DEMO", credentialRef: "demo/fixture", endpoint: "http://10.25.0.1:18080", vendor: stream ? "DAHUA" : "HIKVISION",
    connectTimeoutMs: 5000, channelCount: 1, pollIntervalSeconds: 1800,
  };
  return {
    connection, stream, signal: online, hint: null as CameraProbe | null, broken: false,
    reads: [] as number[], probes: [] as number[], messages: [] as CameraStreamMessage[],
  };
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const wake = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", wake);
      resolve();
    };
    const timer = setTimeout(wake, ms);
    signal.addEventListener("abort", wake, { once: true });
  });
}

let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stop?.();
  stop = undefined;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function run(...fleet: ReturnType<typeof recorder>[]) {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: startAt });
  const saved: CameraIngest[] = [];
  vi.spyOn(CameraOutbox.prototype, "enqueue").mockImplementation(async (payload) => { saved.push(payload); });
  vi.spyOn(CameraOutbox.prototype, "pending").mockResolvedValue([]);
  const controller = new AbortController();
  const errors = vi.fn();
  const runtime = new CameraRuntime({
    credentials: new Map([["demo/fixture", { origin: "http://10.25.0.1:18080", username: "test", password: "test-only" }]]),
    stateDirectory: "unused", logger: { info: vi.fn(), warn: vi.fn(), error: errors }, sleep,
    api: { listCameraConnections: async () => fleet.map((entry) => entry.connection), ingestCameraBatch: async () => [] },
    collector: (connection) => {
      const item = fleet.find((entry) => entry.connection === connection)!;
      const openEventStream = async function* (signal: AbortSignal): AsyncGenerator<CameraStreamMessage> {
        while (!signal.aborted) {
          if (item.broken) throw new CameraClientError("STREAM_ENDED");
          yield item.messages.shift() ?? { type: "heartbeat" };
          await sleep(5000, signal);
        }
      };
      return {
        authDeniedDelayMs: 1_800_000,
        client: {
          poll: async (): Promise<CameraSnapshot> => {
            item.reads.push(Date.now() - startAt);
            return { ...item.signal, observedAt: new Date().toISOString(), eventCoverage: "STATE_POLLING_ONLY",
              storage: item.signal.status === "ONLINE" ? [{ slot: 1, state: "NORMAL" }] : [], issues: [] };
          },
          probeChannels: async () => {
            item.probes.push(Date.now() - startAt);
            return item.hint ?? item.signal;
          },
        },
        ...(item.stream ? { openEventStream } : {}),
      };
    },
  });
  const end = runtime.run(controller.signal);
  stop = async () => { controller.abort(); await end; };
  const advance = (duration: number) => vi.advanceTimersByTimeAsync(duration);
  await advance(1);
  return { advance, saved, errors };
}

describe("early camera transitions without frequent full snapshots", () => {
  it("keeps 30-minute full reads, zero extra stream requests, no outbox traffic from healthy probes", async () => {
    const fleet = Array.from({ length: 7 }, (_, i) => recorder(i + 1, i < 5));
    const { advance, saved, errors } = await run(...fleet);
    await advance(1_799_998);
    expect(fleet.map((r) => r.probes.length)).toEqual([0, 0, 0, 0, 0, 30, 30]);
    expect(saved).toHaveLength(7);
    await advance(2);
    for (const r of fleet) expect(r.reads).toEqual([0, 1_800_000]);
    expect(saved).toHaveLength(14);
    expect(errors).not.toHaveBeenCalled();
  });

  it("confirms individual channel changes on a polling-only recorder and suppresses duplicate, unknown and empty states", async () => {
    const item = recorder(1);
    const { advance, saved } = await run(item);
    item.signal = lost;
    await advance(91_000);
    item.signal = { status: "ONLINE", channels: [{ channel: 1, state: "UNKNOWN" }] };
    await advance(60_000);
    item.signal = { status: "ONLINE", channels: [{ channel: 1, state: "EMPTY" }] };
    await advance(60_000);
    item.signal = online;
    await advance(120_000);
    expect(saved.map((s) => s.channels[0]?.state)).toEqual(["CONNECTED", "DISCONNECTED", "CONNECTED"]);
    expect(saved[1]?.storage).toEqual([{ slot: 1, state: "NORMAL" }]);
    expect(item.reads).toEqual([0, 30_001, 270_001]);
    await advance(1_469_000);
    expect(item.reads.at(-1)).toBe(1_800_000);
  });

  it("keeps a transient hint local if the recorder answers the confirmation normally", async () => {
    const item = recorder(1);
    const { advance, saved } = await run(item);
    item.hint = offline;
    await advance(33_000);
    item.hint = { status: "UNKNOWN", channels: [] };
    await advance(60_000);
    expect(item.probes[0]).toBe(30_001);
    expect(item.reads).toEqual([0, 32_001]);
    expect(saved).toHaveLength(1);
  });

  it("does not mistake a broken stream for an outage or one recorder outage for the loss of every channel", async () => {
    const item = recorder(1, true);
    const { advance, saved } = await run(item);
    item.broken = true;
    await advance(14_000);
    expect(item.probes).toEqual([5_000]);
    expect(saved).toHaveLength(1);
    item.signal = offline;
    await advance(90_000);
    expect(saved.map((s) => s.status)).toEqual(["ONLINE", "OFFLINE"]);
    expect(saved[1]?.channels).toEqual([]);
    item.broken = false;
    item.signal = online;
    await advance(130_000);
    expect(saved.map((s) => s.status)).toEqual(["ONLINE", "OFFLINE", "ONLINE"]);
    expect(item.reads).toHaveLength(3);
  });

  it("reports the first VideoLoss and the recovery once, preserving the real sample timestamp", async () => {
    const item = recorder(1, true);
    const { advance, saved } = await run(item);
    for (const action of ["Start", "Start", "Stop", "Stop"] as const) {
      item.messages.push({ type: "event", event: { code: "VideoLoss", action, index: 0, channelNumber: 1 } });
    }
    await advance(65_000);
    const events = saved.flatMap((s) => s.events).filter((e) => e.code === "VideoLoss");
    expect(events.map((e) => [e.action, Date.parse(e.observedAt) - startAt])).toEqual([["Start", 5000], ["Stop", 15_000]]);
    expect(saved.map((s) => Date.parse(s.observedAt))).toEqual([startAt, startAt, startAt]);
    expect(item.reads).toHaveLength(1);
    expect(item.probes).toHaveLength(0);
  });

  it("catches a recovery missed during a stream gap as soon as the stream returns", async () => {
    const item = recorder(1, true);
    const { advance, saved } = await run(item);
    item.messages.push({ type: "event", event: { code: "VideoLoss", action: "Start", index: 0, channelNumber: 1 } });
    item.signal = lost;
    await advance(6_000);
    item.broken = true;
    await advance(5_000);
    item.signal = online;
    item.broken = false;
    await advance(15_000);
    expect(item.probes).toEqual([10_000, 20_000]);
    expect(item.reads).toEqual([0, 20_000]);
    expect(saved.map((s) => s.events[0]?.code)).toEqual(["COVERAGE_GAP", "VideoLoss", "COVERAGE_GAP"]);
    expect(saved.at(-1)?.channels).toEqual(online.channels);
  });

  it("confirms an offline result from the scheduled read once without moving the next half-hour boundary", async () => {
    const item = recorder(1);
    item.signal = offline;
    const { advance, saved } = await run(item);
    expect(saved).toHaveLength(0);
    item.signal = online;
    await advance(1_800_000);
    expect(item.reads).toEqual([0, 2_000, 1_800_000]);
    expect(saved.map((s) => s.status)).toEqual(["ONLINE", "ONLINE"]);
  });

  it("never retries a refused probe inside the authentication hold, even on the shared poll boundary", async () => {
    const item = recorder(1);
    const { advance, saved, errors } = await run(item);
    item.hint = { status: "AUTH_DENIED", channels: [] };
    await advance(1_830_000 - 1);
    expect(item.probes).toEqual([30_001]);
    expect(item.reads).toEqual([0]);
    expect(saved).toHaveLength(1);
    expect(errors).toHaveBeenCalledExactlyOnceWith("Camera signal check failed", { recorderId: item.connection.recorderId, code: "AUTH_DENIED" });
    await advance(2);
    expect(item.reads).toEqual([0, 1_830_001]);
  });
});
