import { describe, expect, it } from "vitest";

import { InterfaceRegistry, RouterOperationError, type NetworkConnection } from "../src/domain.js";
import { MAINTENANCE_INTERVAL_MS, workerCycles } from "../src/main.js";
import { PollingCoordinator } from "../src/polling.js";

// How many calls the router worker costs the control plane, and what must not get slower for it. Measured on production
// over 12 hours (22/12/2026, 7 routers polled every 30 minutes): 1,403 heartbeats, 696 lists, 695 maintenance runs.

const START = Date.parse("2026-12-23T00:00:00.000Z");
const MINUTE = 60_000;

function router(index: number, overrides: Partial<NetworkConnection> = {}): NetworkConnection {
  const suffix = String(index + 1).padStart(12, "0");
  return {
    connectionId: `10000000-0000-4000-8000-${suffix}`, organizationId: "20000000-0000-4000-8000-000000000001",
    buildingId: "30000000-0000-4000-8000-000000000001", deviceId: `40000000-0000-4000-8000-${suffix}`,
    deviceKind: "MIKROTIK", externalKey: `slot:${index}`, displayName: `Router ${index}`, transport: "ROUTEROS_SSH",
    managementIp: "10.88.0.2", managementPort: 22, credentialRef: "router/demo", hostKeyFingerprint: "SHA256:ZmFrZWhvc3RrZXk=",
    pollIntervalSeconds: 1800, connectTimeoutMs: 5000, monitoringEnabled: true, changesPaused: false, ...overrides,
  };
}

function setup(routers = Array.from({ length: 7 }, (_, index) => router(index))) {
  const clock = { now: START };
  const world = { routers, reachable: true, listFails: false, maintenanceFails: false, lowerStatus: false };
  const calls = { list: [] as number[], maintenance: [] as number[], ingest: 0, health: 0 };
  const heartbeats: Array<{ at: number; status: string; periodic: boolean }> = [];
  const dialled: Array<{ at: number; host: string }> = [];
  const heartbeat = async (input: { status: string; safeMetadata: Record<string, unknown> }) => {
    heartbeats.push({ at: clock.now, status: input.status, periodic: input.safeMetadata.source === "periodic" });
    return { status: world.lowerStatus && input.status === "ONLINE" ? "DEGRADED" : input.status };
  };
  const polling = new PollingCoordinator({
    api: {
      listConnections: async () => { calls.list.push(clock.now); if (world.listFails) throw new Error("edge unavailable"); return world.routers; },
      heartbeat, ingest: async () => { calls.ingest += 1; }, upsertIncident: async () => undefined,
      inventory: async (payload) => ({ routerDeviceId: String(payload.routerDeviceId), interfaces: [], aruba: [] }),
    },
    connectorFactory: async (target) => {
      dialled.push({ at: clock.now, host: target.managementIp });
      if (!world.reachable) throw new RouterOperationError("ROUTER_UNREACHABLE", { retryable: true, mayHaveExecuted: false });
      return { close: async () => undefined, poll: async () => ({ observedAt: new Date(clock.now).toISOString(), device: { reachable: true }, interfaces: [], clients: [], h196a: [], aruba: [] }) };
    },
    interfaceRegistry: new InterfaceRegistry(), maxConcurrency: 3, now: () => new Date(clock.now), startedAt: new Date(START),
    workerVersion: "a".repeat(40), logger: { info() {}, warn() {}, error() {} }, enforceScheduling: true, connectionRefreshIntervalMs: 300_000,
  });
  const cycles = workerCycles({
    api: { heartbeat, maintenance: async () => { calls.maintenance.push(clock.now); if (world.maintenanceFails) throw new Error("edge unavailable"); return null; } },
    polling, heartbeatIntervalMs: MINUTE, workerVersion: "a".repeat(40), startedAt: new Date(START), now: () => new Date(clock.now),
    recordHealth: async () => { calls.health += 1; },
  });
  /** The two loops as WorkerRuntime runs them: the poll loop drifts by what a cycle takes, the heartbeat loop does not. */
  async function run(duration: number, options: { cycleMs?: number; pollStuck?: boolean } = {}) {
    const end = clock.now + duration;
    let pollAt = clock.now;
    let beatAt = clock.now + 500;
    while (Math.min(pollAt, beatAt) < end) {
      if (pollAt <= beatAt) {
        clock.now = pollAt;
        if (!options.pollStuck) await cycles.poll().catch(() => undefined);
        pollAt += MINUTE + (options.cycleMs ?? 1500);
      } else { clock.now = beatAt; await cycles.heartbeat(); beatAt += MINUTE; }
    }
    clock.now = end;
  }
  return { clock, world, calls, heartbeats, dialled, cycles, run, polling };
}

const longestGap = (times: number[]) => Math.max(...times.slice(1).map((at, index) => at - times[index]!));

describe("control-plane cadence of the router worker", () => {
  it("halves heartbeats and reads the list and tidies up every five minutes over 12 hours", async () => {
    const test = setup();
    await test.run(12 * 60 * MINUTE);
    expect(test.heartbeats.length).toBeLessThan(760);
    expect(test.calls.list.length).toBeLessThan(200);
    expect(test.calls.maintenance.length).toBeLessThanOrEqual(145);
    // The local health file (Docker healthcheck) still follows every cycle.
    expect(test.calls.health).toBeGreaterThan(690);
    // Routers are dialled exactly as often as their own interval asks.
    expect(test.dialled.length).toBeGreaterThanOrEqual(7 * 23);
    expect(longestGap(test.heartbeats.map((beat) => beat.at))).toBeLessThanOrEqual(2 * MINUTE);
    expect(new Set(test.heartbeats.map((beat) => beat.status))).toEqual(new Set(["ONLINE"]));
  });

  it("keeps reporting, as before, when the poll loop is stuck", async () => {
    const test = setup();
    await test.run(5 * MINUTE);
    const before = test.clock.now;
    await test.run(20 * MINUTE, { pollStuck: true });
    const later = test.heartbeats.filter((beat) => beat.at >= before);
    expect(later.length).toBeGreaterThanOrEqual(19);
    expect(later.every((beat) => beat.periodic)).toBe(true);
    expect(longestGap(test.heartbeats.map((beat) => beat.at))).toBeLessThanOrEqual(2 * MINUTE);
  });

  it("reports DEGRADED within a minute of a failed cycle and reads the list again on the next one", async () => {
    const test = setup();
    await test.run(3 * MINUTE);
    test.world.listFails = true;
    test.clock.now = START + 10 * MINUTE;
    await expect(test.cycles.poll()).rejects.toThrow("edge unavailable");
    await test.cycles.heartbeat();
    expect(test.heartbeats.at(-1)).toMatchObject({ at: test.clock.now, status: "DEGRADED", periodic: true });
    test.world.listFails = false;
    const lists = test.calls.list.length;
    await test.cycles.poll();
    expect(test.calls.list.length).toBe(lists + 1);
    expect(test.heartbeats.at(-1)).toMatchObject({ status: "ONLINE", periodic: false });
  });

  it("never dials a router with a stored address or after it left the list", async () => {
    const test = setup([router(0, { pollIntervalSeconds: 120 }), router(1, { pollIntervalSeconds: 120 })]);
    await test.cycles.poll();
    test.dialled.length = 0;
    // Changed one minute after the list was stored, due one minute later: well inside the five minutes.
    test.world.routers = [router(0, { pollIntervalSeconds: 120, managementIp: "10.88.0.99" })];
    test.clock.now = START + MINUTE;
    await test.cycles.poll();
    expect(test.dialled).toEqual([]);
    expect(test.calls.list).toHaveLength(1);
    test.clock.now = START + 2 * MINUTE;
    await test.cycles.poll();
    expect(test.dialled).toEqual([{ at: test.clock.now, host: "10.88.0.99" }]);
  });

  it("notices a new router within five minutes, or at the next cycle once the server expects it", async () => {
    const test = setup([router(0)]);
    await test.cycles.poll();
    test.world.routers = [router(0), router(1)];
    for (let minute = 1; minute < 5; minute += 1) { test.clock.now = START + minute * MINUTE; await test.cycles.poll(); }
    expect(test.dialled).toHaveLength(1);
    test.clock.now = START + 5 * MINUTE;
    await test.cycles.poll();
    expect(test.dialled).toHaveLength(2);

    const early = setup([router(0)]);
    await early.cycles.poll();
    early.world.routers = [router(0), router(1)];
    early.world.lowerStatus = true;
    early.clock.now = START + MINUTE;
    await early.cycles.poll();
    early.clock.now = START + 2 * MINUTE;
    await early.cycles.poll();
    expect(early.dialled).toHaveLength(2);
  });

  it("tries maintenance again on the next cycle when it failed", async () => {
    const test = setup();
    test.world.maintenanceFails = true;
    await expect(test.cycles.poll()).rejects.toThrow();
    test.world.maintenanceFails = false;
    test.clock.now += MINUTE;
    await test.cycles.poll();
    test.clock.now += MINUTE;
    await test.cycles.poll();
    expect(test.calls.maintenance).toEqual([START, START + MINUTE]);
    test.clock.now = START + MINUTE + MAINTENANCE_INTERVAL_MS;
    await test.cycles.poll();
    expect(test.calls.maintenance).toHaveLength(3);
  });
});
