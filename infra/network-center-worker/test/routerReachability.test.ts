import { Socket } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

import { InterfaceRegistry, type InventoryMapping, type NetworkConnection } from "../src/domain.js";
import { WorkerRuntime } from "../src/main.js";
import { PollingCoordinator } from "../src/polling.js";
import { RouterReachability } from "../src/routerReachability.js";

const minute = 60_000;
const epoch = Date.parse("2026-12-27T01:00:00Z");
function target(index = 1): NetworkConnection {
  return {
    organizationId: "10000000-0000-4000-8000-000000000001",
    buildingId: "20000000-0000-4000-8000-000000000001",
    connectionId: "30000000-0000-4000-8000-" + String(index).padStart(12, "0"),
    deviceId: "40000000-0000-4000-8000-" + String(index).padStart(12, "0"),
    deviceKind: "MIKROTIK", transport: "ROUTEROS_SSH", displayName: "router", externalKey: "demo",
    managementIp: "10.88.0." + (index + 1), managementPort: 22, credentialRef: "router/demo",
    hostKeyFingerprint: "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    monitoringEnabled: true, changesPaused: false, pollIntervalSeconds: 1800, connectTimeoutMs: 8_000,
  };
}

function fleet(size = 1, initialRegistry = new InterfaceRegistry()) {
  let time = epoch;
  const world = {
    assigned: Array.from({ length: size }, (_, i) => target(i + 1)),
    reachable: true as boolean | null, trusted: true, pollFails: false, lostReply: false,
    listDown: false, open: false,
  };
  const writes: boolean[] = [];
  const transitions: string[] = [];
  const metadata: Record<string, unknown>[] = [];
  const connect = vi.fn(async (_c: NetworkConnection) => world.reachable);
  const verifyRecovery = vi.fn(async () => world.trusted);
  const warn = vi.fn();
  const sleep = vi.fn(async (_ms: number) => {});
  const listConnections = vi.fn(async () => {
    if (world.listDown) throw new Error("edge unavailable");
    return world.assigned;
  });
  const ingest = vi.fn(async () => {});
  const inventory = vi.fn(async (payload: Record<string, unknown>): Promise<InventoryMapping> => ({
    routerDeviceId: String(payload.routerDeviceId), interfaces: [], aruba: [],
  }));
  const poll = vi.fn(async () => {
    if (world.pollFails) throw new Error("read failed");
    return { observedAt: new Date(time).toISOString(), device: { reachable: true }, interfaces: [],
      clients: [], aruba: [], h196a: [] };
  });
  function start(interfaceRegistry = new InterfaceRegistry()) {
    return new PollingCoordinator({
      api: {
        listConnections, ingest,
        heartbeat: async (input) => { metadata.push(input.safeMetadata); },
        inventory,
        upsertIncident: async (payload) => {
          if (payload.incidentType !== "ROUTER_UNREACHABLE") return;
          const resolved = payload.resolved === true;
          writes.push(resolved);
          // Match the RPC's one-active-fingerprint lifecycle for the single-router transition tests.
          if (world.open === resolved) {
            transitions.push(resolved ? "RESOLVED" : "OPENED");
            world.open = !resolved;
          }
          if (world.lostReply) throw new Error("response timed out");
        },
      },
      connectorFactory: async () => ({ poll, close: async () => {} }),
      reachability: new RouterReachability({ connect, sleep, verifyRecovery }),
      logger: { info() {}, warn, error() {} }, workerVersion: "test", interfaceRegistry,
      maxConcurrency: 3, enforceScheduling: true, connectionRefreshIntervalMs: 300_000,
      startedAt: new Date(time), now: () => new Date(time),
    });
  }
  let worker = start(initialRegistry);
  return { world, connect, sleep, verifyRecovery, listConnections, poll, inventory, ingest, transitions, writes, metadata, warn,
    elapse: (ms: number) => { time += ms; },
    next: () => worker.nextReachabilityDelay(),
    restart: () => { worker = start(); },
    at: async (index: number) => { time = epoch + index * minute; await worker.runCycle(); },
  };
}

describe("router fast transitions without full collections", () => {
  it("uses one shared read per minute, staggered TCP only, no extra ingestion, incident writes or SSH in 30 min", async () => {
    const f = fleet(11);
    await f.at(0);
    const initialWrites = f.writes.length;
    for (let i = 1; i < 30; i++) await f.at(i);
    expect(f.poll).toHaveBeenCalledTimes(11);
    expect(f.connect).toHaveBeenCalledTimes(29 * 11);
    expect(f.listConnections).toHaveBeenCalledTimes(30);
    expect(f.ingest).toHaveBeenCalledTimes(1);
    expect(f.writes).toHaveLength(initialWrites);
    expect(f.verifyRecovery).not.toHaveBeenCalled();
    expect(f.sleep.mock.calls.slice(0, 10).map(([ms]) => ms)).toEqual(Array.from({ length: 10 }, (_, i) => (i + 1) * 150));
    await f.at(30);
    expect(f.poll).toHaveBeenCalledTimes(22);
    expect(f.ingest).toHaveBeenCalledTimes(2);
    expect(f.connect).toHaveBeenCalledTimes(29 * 11);
  });

  it("keeps 60-second starts including work, and never busy-loops after a slow cycle", async () => {
    const f = fleet(11);
    const starts: number[] = [];
    let elapsed = 0;
    const runtime = new WorkerRuntime({
      poll: async () => {
        starts.push(elapsed);
        await f.at(elapsed / minute);
        const cost = starts.length === 1 ? 14_000 : 2_000;
        elapsed += cost;
        f.elapse(cost);
        if (starts.length === 31) void runtime.stop();
      },
      commands: async () => {}, heartbeat: async () => {}, heartbeatStopped: async () => {},
      pollIntervalMs: 60_000, nextReachabilityDelay: f.next, commandIntervalMs: 5_000, heartbeatIntervalMs: 30_000,
      sleep: async (ms, signal) => {
        if (ms === 5_000 || ms === 30_000) {
          await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
        } else elapsed += ms;
      },
      logger: { info() {}, warn() {}, error() {} },
    });
    await runtime.start();
    expect(starts).toEqual(Array.from({ length: 31 }, (_, i) => i * minute));
    expect(f.poll).toHaveBeenCalledTimes(22);
    expect(f.connect).toHaveBeenCalledTimes(319);
    f.elapse(80_000);
    expect(f.next()).toBe(5_000);
  });

  it("does not repeatedly log an unavailable recovery verifier and keeps the loss open", async () => {
    const f = fleet();
    await f.at(0);
    f.world.reachable = false;
    await f.at(1);
    f.world.reachable = true;
    f.verifyRecovery.mockRejectedValue(new Error("verification failed"));
    for (let minute = 2; minute < 7; minute++) await f.at(minute);
    expect(f.warn).toHaveBeenCalledOnce();
    expect(f.transitions).toEqual(["OPENED"]);
    f.verifyRecovery.mockResolvedValue(true);
    await f.at(7);
    expect(f.transitions).toEqual(["OPENED", "RESOLVED"]);
  });

  it("confirms both directions, remains degraded until authenticated and reports one incident across a restart", async () => {
    const f = fleet();
    await f.at(0);
    f.world.reachable = false;
    await f.at(1);
    expect(f.connect).toHaveBeenCalledTimes(2);
    expect(f.sleep).toHaveBeenCalledWith(3_000);
    await f.at(2);
    expect(f.metadata.at(-1)).toMatchObject({ connections: 1, successfulPolls: 0, failedPolls: 1, freshPolls: 0 });
    expect(f.writes).toEqual([true, false]);
    expect(f.poll).toHaveBeenCalledTimes(1);
    f.world.reachable = true;
    f.world.trusted = false;
    await f.at(3);
    expect(f.verifyRecovery).toHaveBeenCalledOnce();
    expect(f.writes).toEqual([true, false]);
    expect(f.metadata.at(-1)?.failedPolls).toBe(1);
    f.world.trusted = true;
    await f.at(4);
    await f.at(5);
    expect(f.writes).toEqual([true, false, true]);
    expect(f.metadata.at(-1)?.successfulPolls).toBe(1);
    expect(f.poll).toHaveBeenCalledTimes(1);
    f.restart();
    await f.at(6);
    expect(f.transitions).toEqual(["OPENED", "RESOLVED"]);
  });

  it("keeps enrolled ports usable after a TCP-only outage without an extra poll, and clears them on full failure", async () => {
    const registry = new InterfaceRegistry();
    const f = fleet(1, registry);
    const { deviceId } = target();
    f.inventory.mockResolvedValueOnce({
      routerDeviceId: deviceId, aruba: [],
      interfaces: [{
        id: "port", managedResourceId: "access", interfaceKey: "ether4", currentName: "room-401",
        immutableKey: "ether4", enrolledRole: "ACCESS", protected: false, enrollmentState: "ENROLLED",
      }],
    });
    await f.at(0);
    f.world.reachable = false;
    await f.at(1);
    f.world.reachable = true;
    await f.at(2);
    expect(f.transitions).toEqual(["OPENED", "RESOLVED"]);
    expect(f.verifyRecovery).toHaveBeenCalledOnce();
    expect(registry.resolve(deviceId, "port")).toMatchObject({ managedResourceId: "access", immutableKey: "ether4" });
    expect(f.poll).toHaveBeenCalledOnce();
    expect(f.inventory).toHaveBeenCalledOnce();
    expect(f.ingest).toHaveBeenCalledOnce();
    f.world.pollFails = true;
    await f.at(30);
    expect(registry.resolve(deviceId, "port")).toBeNull();
  });

  it("reconciles a preexisting incident on startup and does not duplicate an outage that survives a full poll", async () => {
    const f = fleet();
    await f.at(0);
    f.world.reachable = false;
    await f.at(29);
    f.world.pollFails = true;
    await f.at(30);
    expect(f.writes).toEqual([true, false]);
    f.restart();
    await f.at(31);
    f.restart();
    f.world.pollFails = false;
    f.world.reachable = true;
    await f.at(32);
    expect(f.transitions).toEqual(["OPENED", "RESOLVED"]);
  });

  it("a lost acknowledgment cannot strand an open incident after the next positive observation", async () => {
    const f = fleet();
    await f.at(0);
    f.world.reachable = false;
    f.world.lostReply = true;
    await f.at(1);
    f.world.reachable = true;
    f.world.lostReply = false;
    await f.at(2);
    expect(f.transitions).toEqual(["OPENED", "RESOLVED"]);
  });

  it("ignores transient failures, local resource exhaustion, credential failures, and a failed control plane", async () => {
    const f = fleet();
    await f.at(0);
    f.connect.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await f.at(1);
    f.world.reachable = null;
    await f.at(2);
    f.world.reachable = true;
    f.world.pollFails = true;
    await f.at(30);
    expect(f.metadata.at(-1)?.failedPolls).toBe(1);
    const count = f.connect.mock.calls.length;
    f.world.listDown = true;
    await expect(f.at(31)).rejects.toThrow("edge unavailable");
    expect(f.connect).toHaveBeenCalledTimes(count);
    expect(f.transitions).toEqual([]);
  });

  it("never contacts a disabled, reassigned or revoked target using a cached address", async () => {
    const f = fleet(2);
    await f.at(0);
    f.world.assigned = [{ ...target(1), monitoringEnabled: false }, { ...target(2), managementIp: "10.88.0.90" }];
    await f.at(1);
    expect(f.connect).not.toHaveBeenCalled();
    expect(f.poll).toHaveBeenCalledTimes(3);
    await f.at(2);
    expect(f.connect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ managementIp: "10.88.0.90" }));
    f.world.assigned = [];
    await f.at(3);
    expect(f.connect).toHaveBeenCalledOnce();
  });
});

describe("management reachability transport", () => {
  afterEach(() => vi.restoreAllMocks());

  it("blocks non-management addresses, missing pins, disabled targets and unrelated transports", async () => {
    const connect = vi.fn(async () => true);
    const test = new RouterReachability({ connect, verifyRecovery: async () => true });
    for (const patch of [
      ...["127.0.0.1", "192.0.2.5", "169.254.169.254", "::1", "example.invalid"].map((managementIp) => ({ managementIp })),
      { hostKeyFingerprint: null }, { monitoringEnabled: false }, { transport: "SNMP" as const },
    ]) expect(await test.observe({ ...target(), ...patch }, true)).toBeNull();
    expect(connect).not.toHaveBeenCalled();
  });

  it("closes a bounded connect with no payload, treats local errors as unknown and retries timeouts once", async () => {
    const outcomes = ["connect", "EMFILE", "timeout", "timeout"];
    const sockets: Socket[] = [];
    const connect = vi.spyOn(Socket.prototype, "connect").mockImplementation(function (this: Socket) {
      sockets.push(this);
      const outcome = outcomes.shift();
      if (outcome === "connect") this.emit("connect");
      else if (outcome === "timeout") this.emit("timeout");
      else this.emit("error", Object.assign(new Error(), { code: outcome }));
      return this;
    });
    const test = new RouterReachability({ sleep: async () => {}, verifyRecovery: async () => false });
    expect(await test.observe(target(), true)).toBe(true);
    expect(await test.observe(target(), true)).toBeNull();
    expect(await test.observe(target(), true)).toBe(false);
    expect(connect).toHaveBeenCalledTimes(4);
    expect(connect).toHaveBeenCalledWith({ host: "10.88.0.2", port: 22 });
    expect(sockets.every((s) => s.destroyed && s.bytesWritten === 0 && s.timeout === 3000)).toBe(true);
  });
});
