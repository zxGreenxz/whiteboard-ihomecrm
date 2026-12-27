import { createHash, randomUUID } from "node:crypto";

import {
  InterfaceRegistry,
  chunkAll,
  redactForLog,
  type DeviceHealthStatus,
  type InventoryMapping,
  type ManagedInterfaceMapping,
  type NetworkCenterWorkerApi,
  type NetworkConnection,
  type RouterObservation,
  type WorkerLogger,
} from "./domain.js";
import { AsyncSemaphore, mapWithConcurrency } from "./concurrency.js";
import { ROUTER_REACHABILITY_INTERVAL_MS, type RouterReachability } from "./routerReachability.js";
import type { RouterConnector } from "./routeros/connector.js";

type PollingApi = Pick<
  NetworkCenterWorkerApi,
  "listConnections" | "heartbeat" | "ingest" | "inventory" | "upsertIncident"
>;

interface PollingCoordinatorOptions {
  api: PollingApi;
  connectorFactory: (connection: NetworkConnection) => Promise<Pick<RouterConnector, "poll" | "close">>;
  interfaceRegistry: InterfaceRegistry;
  maxConcurrency: number;
  now: () => Date;
  startedAt: Date;
  workerVersion: string;
  logger: WorkerLogger;
  paused?: () => boolean;
  enforceScheduling?: boolean;
  reachability?: RouterReachability;
  retryBackoffBaseMs?: number;
  retryBackoffMaximumMs?: number;
  inventoryRefreshIntervalMs?: number;
  /** How long the configured connection list may be reused. Omitted: it is read every cycle. */
  connectionRefreshIntervalMs?: number;
  routerOperationSemaphore?: AsyncSemaphore;
}

interface PollState {
  endpoint: string;
  lastSuccessAt: number | null;
  consecutiveFailures: number;
  retryAt: number;
  lastReportedReachable: boolean | null;
  confirmedDown: boolean;
  linkWarningAt: number | null;
  lastInventoryDegraded: boolean | null;
}

function endpoint(c: NetworkConnection): string {
  return JSON.stringify([c.organizationId, c.buildingId, c.connectionId, c.managementIp, c.managementPort,
    c.credentialRef, c.hostKeyFingerprint]);
}

/** The four heartbeat states `20260729136000` accepts for a worker release. */
export type WorkerHeartbeatStatus = "ONLINE" | "DEGRADED" | "PAUSED" | "STOPPING";

/**
 * What a configured connection did during one cycle. Exactly one applies, and
 * the buckets partition the configured set - that is what keeps
 * `successfulPolls + failedPolls = connections`, the CHECK constraint the
 * control plane enforces on every poll heartbeat.
 */
type PollDisposition =
  /** Attempted this cycle. */
  | "DUE"
  /**
   * Not attempted: retry backoff has deferred it. It is NOT healthy - it is
   * deferred precisely BECAUSE its last attempt failed. Before this was
   * modelled the connection simply vanished from the cycle, and once the
   * backoff delay grew past the poll interval a permanently unreachable fleet
   * reported `connections=0`, which is the signature of a fleet with nothing
   * provisioned at all.
   */
  | "DEFERRED"
  /**
   * Not attempted: its last poll SUCCEEDED and its own poll interval has not
   * elapsed yet. A five-minute per-connection interval against a one-minute
   * cycle puts a perfectly healthy connection here four cycles out of five, so
   * this bucket must count as healthy or a correct fleet would report failures
   * forever and never satisfy the deploy gate.
   */
  | "FRESH";

/** Poll evidence for one completed cycle, over the CONFIGURED connection set. */
export interface FleetPollEvidence {
  /** Configured pollable connections. Never shrinks because of backoff. */
  connections: number;
  /** Proven reachable this cycle: polled successfully, or still fresh. */
  successfulPolls: number;
  /** A full poll failed, was deferred by backoff, or reachability has since been lost. */
  failedPolls: number;
  /** Actually dialled this cycle. Distinguishes deferral from having nothing to do. */
  attemptedPolls: number;
  /** Skipped by backoff. Counted inside `failedPolls`. */
  deferredPolls: number;
  /** Skipped with a fresh success. Counted inside `successfulPolls`. */
  freshPolls: number;
  /** A confirmed loss superseded a fresh poll. Counted inside `failedPolls`. */
  lostBeforeNextPoll?: number;
  degradedInventories: number;
}

interface InventoryIds {
  interfaceIds: Map<string, string>;
  arubaIds: Map<string, string>;
  h196aIds: Map<string, string>;
  offlineAruba: Array<{ externalKey: string; deviceId: string }>;
  inventoryDegraded: boolean;
  quarantinedCount: number;
}

interface InventoryCacheEntry {
  signature: string;
  refreshedAt: number;
  interfaceIds: Map<string, string>;
  arubaIds: Map<string, string>;
  h196aIds: Map<string, string>;
  inventoryDegraded: boolean;
  quarantinedCount: number;
}

interface TelemetryBatch {
  observedAt: string;
  devices: Array<Record<string, unknown>>;
  interfaces: Array<Record<string, unknown>>;
  clients: Array<Record<string, unknown>>;
  inventoryDegraded: boolean;
}

const BATCH_LIMIT = 256;

function incidentEventKey(
  deviceId: string,
  kind: "unreachable" | "inventory-degraded",
  resolved: boolean,
  observedAt: string,
): string {
  const transition = resolved ? "resolved" : "open";
  const digest = createHash("sha256")
    .update(`${deviceId}:${kind}:${transition}:${observedAt}`)
    .digest("hex")
    .slice(0, 32);
  return `router:${deviceId}:${kind}:${transition}:${digest}`;
}

async function concurrentMap<T>(
  items: readonly T[],
  concurrency: number,
  operation: (item: T) => Promise<void>,
): Promise<void> {
  const queue = [...items];
  const workers = Array.from(
    { length: Math.min(Math.max(1, concurrency), Math.max(1, queue.length)) },
    async () => {
      while (queue.length > 0) {
        const item = queue.shift();
        if (item !== undefined) await operation(item);
      }
    },
  );
  await Promise.all(workers);
}

function inventoryInterface(
  item: RouterObservation["interfaces"][number],
  sortOrder: number,
): Record<string, unknown> {
  const sample = item.sample ?? {};
  return {
    interfaceKey: item.externalKey,
    displayName: item.displayName,
    interfaceKind: typeof sample.interfaceKind === "string" ? sample.interfaceKind : "OTHER",
    interfaceRole: item.role,
    macAddress: typeof sample.macAddress === "string" ? sample.macAddress : null,
    ifIndex: typeof sample.ifIndex === "number" ? sample.ifIndex : null,
    nominalSpeedBps: typeof sample.nominalSpeedBps === "number" ? sample.nominalSpeedBps : null,
    isProtected: item.protected,
    sortOrder,
    isEnabled: item.enabled,
    metadata: {
      discoveredBy: "routeros-worker",
      immutableKey: item.immutableKey,
      currentName: item.displayName,
    },
  };
}

/**
 * Mot quan sat H196A duoi dang `network_center_h196a_inventory_v1` doc.
 *
 * Khong co `model`, `serialNumber` hay `firmwareVersion`: khong nguon nao tren
 * MikroTik cho cac gia tri do, va gui `null` cho chung chi de UI tuong la co
 * cho ma dien vao.
 */
function inventoryH196a(
  item: RouterObservation["h196a"][number],
): Record<string, unknown> {
  return {
    stableKey: item.stableKey,
    displayName: item.displayName,
    observedIp: item.observedIp,
    hostname: item.hostname,
    bridgePort: item.bridgePort,
    arpStatus: item.arpStatus,
    bridgeAgeingSeconds: item.bridgeAgeingSeconds === null
      ? null
      : String(item.bridgeAgeingSeconds),
    healthStatus: item.healthStatus,
    healthReason: item.healthReason,
    evidenceSources: item.evidenceSources,
  };
}

function inventoryAruba(
  item: RouterObservation["aruba"][number],
  sortOrder: number,
): Record<string, unknown> {
  return {
    stableIdentity: item.stableIdentity,
    identitySource: item.identitySource,
    externalKey: item.externalKey,
    aliases: item.aliases,
    displayName: item.displayName,
    displayOnly: true,
    model: item.model ?? null,
    serialNumber: null,
    uplinkInterfaceKey: null,
    managementAddress: item.managementIp ?? null,
    sortOrder,
    lifecycleStatus: item.reachable ? "ONLINE" : "OFFLINE",
    metadata: item.metadata ?? {},
  };
}

function telemetryInterface(
  item: RouterObservation["interfaces"][number],
  interfaceId: string,
): Record<string, unknown> {
  const sample = item.sample ?? {};
  return {
    interfaceId,
    linkState: sample.linkState ?? (item.enabled ? "UNKNOWN" : "DOWN"),
    rxBps: sample.rxBps ?? null,
    txBps: sample.txBps ?? null,
    utilizationPct: sample.utilizationPct ?? null,
    rxBytes: sample.rxBytes ?? null,
    txBytes: sample.txBytes ?? null,
    errorCount: sample.errorCount ?? null,
    discardCount: sample.discardCount ?? null,
    queueDropCount: sample.queueDropCount ?? null,
    errorDelta: sample.errorDelta ?? null,
    discardDelta: sample.discardDelta ?? null,
    queueDropDelta: sample.queueDropDelta ?? null,
  };
}

export class PollingCoordinator {
  readonly #api: PollingApi;
  readonly #connectorFactory: (
    connection: NetworkConnection,
  ) => Promise<Pick<RouterConnector, "poll" | "close">>;
  readonly #interfaceRegistry: InterfaceRegistry;
  readonly #maxConcurrency: number;
  readonly #now: () => Date;
  readonly #startedAt: Date;
  readonly #workerVersion: string;
  readonly #logger: WorkerLogger;
  readonly #paused: () => boolean;
  readonly #enforceScheduling: boolean;
  readonly #reachability: RouterReachability | undefined;
  #lastReachabilityAt: number | null = null;
  readonly #retryBackoffBaseMs: number;
  readonly #retryBackoffMaximumMs: number;
  readonly #inventoryRefreshIntervalMs: number;
  readonly #connectionRefreshIntervalMs: number;
  readonly #routerOperationSemaphore: AsyncSemaphore;
  readonly #states = new Map<string, PollState>();
  readonly #inventoryCache = new Map<string, InventoryCacheEntry>();
  #lastEvidence: FleetPollEvidence | null = null;
  #connectionList: { readAt: number; items: NetworkConnection[] } | null = null;
  #reportedAt: number | null = null;

  constructor(options: PollingCoordinatorOptions) {
    this.#api = options.api;
    this.#connectorFactory = options.connectorFactory;
    this.#interfaceRegistry = options.interfaceRegistry;
    this.#maxConcurrency = options.maxConcurrency;
    this.#now = options.now;
    this.#startedAt = options.startedAt;
    this.#workerVersion = options.workerVersion;
    this.#logger = options.logger;
    this.#paused = options.paused ?? (() => false);
    this.#enforceScheduling = options.enforceScheduling ?? false;
    this.#reachability = options.reachability;
    this.#retryBackoffBaseMs = options.retryBackoffBaseMs ?? 5_000;
    this.#retryBackoffMaximumMs = options.retryBackoffMaximumMs ?? 300_000;
    this.#inventoryRefreshIntervalMs = options.inventoryRefreshIntervalMs ?? 600_000;
    this.#connectionRefreshIntervalMs = options.connectionRefreshIntervalMs ?? 0;
    this.#routerOperationSemaphore = options.routerOperationSemaphore ?? new AsyncSemaphore(3);
  }

  #disposition(connection: NetworkConnection, now: number): PollDisposition {
    if (!this.#enforceScheduling) return "DUE";
    const state = this.#states.get(connection.deviceId);
    if (!state) return "DUE";
    // Outstanding failures are classified FIRST. Reading the poll interval
    // first would let a connection that succeeded a moment before it started
    // failing be reported as FRESH - i.e. as healthy - while it is in fact
    // down, which is the same lie in a narrower window.
    if (state.consecutiveFailures > 0) return state.retryAt > now ? "DEFERRED" : "DUE";
    if (state.lastSuccessAt === null) return "DUE";
    return now - state.lastSuccessAt >= connection.pollIntervalSeconds * 1_000
      ? "DUE"
      : "FRESH";
  }

  /**
   * Health the LAST COMPLETED cycle proved, for heartbeats that carry no poll
   * evidence of their own. `DEGRADED` is the floor, not `ONLINE`: before the
   * first cycle, and after any cycle that failed outright, the worker has no
   * evidence it is healthy, and the schema has no state for "unknown".
   */
  fleetStatus(): Exclude<WorkerHeartbeatStatus, "STOPPING"> {
    if (this.#paused()) return "PAUSED";
    const evidence = this.#lastEvidence;
    if (!evidence) return "DEGRADED";
    return evidence.failedPolls > 0 || evidence.degradedInventories > 0
      ? "DEGRADED"
      : "ONLINE";
  }

  /**
   * Whether a completed cycle told the control plane about this worker less than `milliseconds` ago. A failed cycle
   * answers false at once, so the periodic heartbeat takes over (as DEGRADED) without waiting.
   */
  reportedWithin(milliseconds: number): boolean {
    if (this.#reportedAt === null) return false;
    const age = this.#now().getTime() - this.#reportedAt;
    return age >= 0 && age < milliseconds;
  }

  /** Account for time spent on this cycle. A slow cycle cannot trigger a tight catch-up loop. */
  nextReachabilityDelay(): number {
    const elapsed = this.#lastReachabilityAt === null ? 0 : this.#now().getTime() - this.#lastReachabilityAt;
    return Math.max(5_000, ROUTER_REACHABILITY_INTERVAL_MS - Math.max(0, elapsed));
  }

  /** The CONFIGURED set: every connection this worker is responsible for polling. */
  async #configuredConnections(now: number, reuse: boolean): Promise<NetworkConnection[]> {
    const age = this.#connectionList ? now - this.#connectionList.readAt : Number.POSITIVE_INFINITY;
    if (this.#connectionList && reuse && age >= 0 && age < this.#connectionRefreshIntervalMs) {
      return this.#connectionList.items;
    }
    const items = (await this.#api.listConnections(500)).filter((connection) =>
      connection.deviceKind === "MIKROTIK" &&
      connection.transport === "ROUTEROS_SSH" &&
      connection.monitoringEnabled
    );
    // Reassignment, credential rotation or removal invalidates both the full sample and reachability.
    const current = new Map(items.map((item) => [item.deviceId, endpoint(item)]));
    for (const [deviceId, state] of this.#states) {
      if (current.get(deviceId) === state.endpoint) continue;
      this.#states.delete(deviceId);
      this.#inventoryCache.delete(deviceId);
      this.#interfaceRegistry.clear(deviceId);
    }
    this.#connectionList = { readAt: now, items };
    return items;
  }

  #schedule(configured: readonly NetworkConnection[], now: number) {
    const due: NetworkConnection[] = [];
    let deferredPolls = 0;
    let freshPolls = 0;
    for (const connection of configured) {
      switch (this.#disposition(connection, now)) {
        case "DUE":
          due.push(connection);
          break;
        case "DEFERRED":
          deferredPolls += 1;
          break;
        case "FRESH":
          freshPolls += 1;
          break;
      }
    }
    return { due, deferredPolls, freshPolls };
  }

  async #syncInventory(
    connection: NetworkConnection,
    observation: RouterObservation,
  ): Promise<InventoryIds> {
    const interfaces = observation.interfaces.map(inventoryInterface);
    const aruba = observation.aruba.map(inventoryAruba);
    const quarantine = observation.arubaQuarantine ?? [];
    const h196a = observation.h196a.map(inventoryH196a);
    const h196aQuarantine = observation.h196aQuarantine ?? [];
    const signature = createHash("sha256")
      .update(JSON.stringify({ interfaces, aruba, quarantine, h196a, h196aQuarantine }))
      .digest("hex");
    const refreshedAt = this.#now().getTime();
    const cached = this.#inventoryCache.get(connection.deviceId);
    if (
      cached?.signature === signature &&
      refreshedAt - cached.refreshedAt < this.#inventoryRefreshIntervalMs
    ) {
      return {
        interfaceIds: cached.interfaceIds,
        arubaIds: cached.arubaIds,
        h196aIds: cached.h196aIds,
        offlineAruba: [],
        inventoryDegraded: cached.inventoryDegraded,
        quarantinedCount: cached.quarantinedCount,
      };
    }
    const interfaceChunks = chunkAll(interfaces, BATCH_LIMIT);
    const arubaChunks = chunkAll(aruba, BATCH_LIMIT);
    const quarantineChunks = chunkAll(quarantine, BATCH_LIMIT);
    const h196aChunks = chunkAll(h196a, BATCH_LIMIT);
    const h196aQuarantineChunks = chunkAll(h196aQuarantine, BATCH_LIMIT);
    const batchCount = Math.max(
      interfaceChunks.length,
      arubaChunks.length,
      quarantineChunks.length,
      h196aChunks.length,
      h196aQuarantineChunks.length,
      1,
    );
    const discoveryRunId = randomUUID();
    const interfaceIds = new Map<string, string>();
    const arubaIds = new Map<string, string>();
    const h196aIds = new Map<string, string>();
    let inventoryDegraded = quarantine.length > 0 || h196aQuarantine.length > 0;
    let quarantinedCount = 0;
    let receivedQuarantineCount = false;
    const managedInterfaces: ManagedInterfaceMapping[] = [];

    for (let index = 0; index < batchCount; index += 1) {
      const mapping: InventoryMapping = await this.#api.inventory({
        routerDeviceId: connection.deviceId,
        discoveryRunId,
        observedAt: observation.observedAt,
        batchIndex: index,
        batchCount,
        interfaces: interfaceChunks[index] ?? [],
        aruba: arubaChunks[index] ?? [],
        quarantine: quarantineChunks[index] ?? [],
        h196a: h196aChunks[index] ?? [],
        h196aQuarantine: h196aQuarantineChunks[index] ?? [],
      });
      if (mapping.routerDeviceId !== connection.deviceId) {
        throw new Error("Inventory response router does not match request");
      }
      managedInterfaces.push(...mapping.interfaces);
      for (const item of mapping.interfaces) interfaceIds.set(item.interfaceKey, item.id);
      for (const item of mapping.aruba) arubaIds.set(item.externalKey, item.id);
      // `?? []` chu khong phai bat buoc: co so du lieu chua chay migration se
      // khong tra khoa nay, va worker phai chay tiep chu khong duoc nga.
      for (const item of mapping.h196a ?? []) h196aIds.set(item.stableKey, item.id);
      inventoryDegraded ||= mapping.inventoryStatus === "DEGRADED";
      if (typeof mapping.quarantinedCount === "number") {
        quarantinedCount += mapping.quarantinedCount;
        receivedQuarantineCount = true;
      }
    }
    this.#interfaceRegistry.update(connection.deviceId, managedInterfaces);
    if (!receivedQuarantineCount) quarantinedCount = quarantine.length;
    this.#inventoryCache.set(connection.deviceId, {
      signature,
      refreshedAt,
      interfaceIds,
      arubaIds,
      h196aIds,
      inventoryDegraded,
      quarantinedCount,
    });
    const offlineAruba = cached
      ? [...cached.arubaIds.entries()]
        .filter(([externalKey]) => !arubaIds.has(externalKey))
        .map(([externalKey, deviceId]) => ({ externalKey, deviceId }))
      : [];
    return {
      interfaceIds,
      arubaIds,
      h196aIds,
      offlineAruba,
      inventoryDegraded,
      quarantinedCount,
    };
  }

  #buildTelemetry(
    connection: NetworkConnection,
    observation: RouterObservation,
    inventoryIds: InventoryIds,
  ): TelemetryBatch {
    const devices: Array<Record<string, unknown>> = [{
      ...observation.device,
      deviceId: connection.deviceId,
      lastSeenAt: observation.observedAt,
      reachable: true,
    }, ...observation.aruba.flatMap((item) => {
      const deviceId = inventoryIds.arubaIds.get(item.externalKey);
      return deviceId ? [{
        deviceId,
        lastSeenAt: observation.observedAt,
        reachable: item.reachable,
        healthStatus: (item.reachable ? "HEALTHY" : "OFFLINE") satisfies DeviceHealthStatus,
        identity: item.displayName,
        routerosVersion: null,
        connectionCount: null,
      }] : [];
    }), ...observation.h196a.flatMap((item) => {
      const deviceId = inventoryIds.h196aIds.get(item.stableKey);
      if (!deviceId) return [];
      // STALE khong phai OFFLINE, va do la chu y chu khong phai su de dai. Vang
      // mat mot luot la mot luot im lang; phan quyet chet do co so du lieu dua
      // ra sau ba luot lien tiep (`consecutive_absent_polls`), vi worker chi
      // quan sat chu khong co tham quyen tuyen bo su co.
      //
      // UNKNOWN giu nguyen la UNKNOWN. Doc hong mot bang khong duoc phep bien
      // thanh mot su co khong he xay ra.
      const health = item.healthStatus === "ONLINE"
        ? "HEALTHY"
        : item.healthStatus === "STALE" ? "DEGRADED" : "UNKNOWN";
      return [{
        deviceId,
        lastSeenAt: observation.observedAt,
        reachable: item.healthStatus === "ONLINE",
        healthStatus: health satisfies DeviceHealthStatus,
        identity: item.displayName,
        routerosVersion: null,
        connectionCount: null,
      }];
    }), ...inventoryIds.offlineAruba.map((item) => ({
      deviceId: item.deviceId,
      lastSeenAt: observation.observedAt,
      reachable: false,
      healthStatus: "OFFLINE" satisfies DeviceHealthStatus,
      identity: item.externalKey,
      routerosVersion: null,
      connectionCount: null,
    }))];
    const interfaces = observation.interfaces.flatMap((item) => {
      const interfaceId = inventoryIds.interfaceIds.get(item.externalKey);
      return interfaceId ? [telemetryInterface(item, interfaceId)] : [];
    });
    const clients = observation.clients.map((item) => ({
      ...item,
      deviceId: connection.deviceId,
    }));
    return {
      observedAt: observation.observedAt,
      devices,
      interfaces,
      clients,
      inventoryDegraded: inventoryIds.inventoryDegraded,
    };
  }

  async #ingestTelemetry(batches: TelemetryBatch[]): Promise<void> {
    if (batches.length === 0) return;
    const devices = batches.flatMap((batch) => batch.devices);
    const interfaces = batches.flatMap((batch) => batch.interfaces);
    const clients = batches.flatMap((batch) => batch.clients);
    const observedAt = batches
      .map((batch) => batch.observedAt)
      .sort()
      .at(-1) ?? this.#now().toISOString();
    const deviceChunks = chunkAll(devices, BATCH_LIMIT);
    const interfaceChunks = chunkAll(interfaces, BATCH_LIMIT);
    const clientChunks = chunkAll(clients, BATCH_LIMIT);
    const batchCount = Math.max(deviceChunks.length, interfaceChunks.length, clientChunks.length, 1);
    for (let index = 0; index < batchCount; index += 1) {
      await this.#api.ingest({
        observedAt,
        devices: deviceChunks[index] ?? [],
        interfaces: interfaceChunks[index] ?? [],
        clients: clientChunks[index] ?? [],
      });
    }
  }

  async #incident(
    connection: NetworkConnection,
    resolved: boolean,
    observedAt: string,
  ): Promise<void> {
    const fingerprint = createHash("sha256")
      .update(`router-unreachable:${connection.deviceId}`)
      .digest("hex");
    await this.#api.upsertIncident({
      deviceId: connection.deviceId,
      eventKey: incidentEventKey(
        connection.deviceId,
        "unreachable",
        resolved,
        observedAt,
      ),
      fingerprint,
      incidentType: "ROUTER_UNREACHABLE",
      severity: "CRITICAL",
      title: "MikroTik mất kết nối quản trị",
      summary: resolved
        ? "Worker đã kết nối lại được tới MikroTik"
        : "Worker không thể đọc trạng thái MikroTik qua đường quản trị",
      observedAt,
      observedValues: { transport: "ROUTEROS_SSH" },
      resolved,
    });
  }

  /** This updates only the incident. Never advance lastSuccessAt, ingest samples or change inventory here. */
  async #observeLink(connection: NetworkConnection, state: PollState, fullPollFailed = false): Promise<void> {
    if (!this.#reachability) return;
    try {
      const reachable = await this.#reachability.observe(connection, state.lastReportedReachable, fullPollFailed);
      if (reachable === null || reachable === state.lastReportedReachable) return;
      // A TCP outage says nothing about port identity. Preserve the last full mapping:
      // port commands revalidate it over SSH, and endpoint changes or failed full polls clear it.
      state.confirmedDown = !reachable;
      // A timed-out response might have committed. Reconcile even if the next observation reverses the change.
      state.lastReportedReachable = null;
      await this.#incident(connection, reachable, this.#now().toISOString());
      state.lastReportedReachable = reachable;
      state.linkWarningAt = null;
    } catch (error) {
      const now = this.#now().getTime();
      if (state.linkWarningAt !== null && now >= state.linkWarningAt && now - state.linkWarningAt < 300_000) return;
      state.linkWarningAt = now;
      this.#logger.warn("Unable to verify or report router reachability", redactForLog({
        deviceId: connection.deviceId, error: error instanceof Error ? error.name : "unknown",
      }));
    }
  }

  async #inventoryIncident(
    connection: NetworkConnection,
    resolved: boolean,
    observedAt: string,
    quarantinedCount: number,
  ): Promise<void> {
    const fingerprint = createHash("sha256")
      .update(`inventory-degraded:${connection.deviceId}`)
      .digest("hex");
    await this.#api.upsertIncident({
      deviceId: connection.deviceId,
      eventKey: incidentEventKey(
        connection.deviceId,
        "inventory-degraded",
        resolved,
        observedAt,
      ),
      fingerprint,
      incidentType: "INVENTORY_DEGRADED",
      severity: "WARNING",
      title: "Kho thiết bị Aruba có bản ghi cần cách ly",
      summary: resolved
        ? "Inventory Aruba đã trở lại trạng thái hợp lệ"
        : "Telemetry MikroTik vẫn hoạt động; chỉ các bản ghi Aruba lỗi bị cách ly",
      observedAt,
      observedValues: { quarantinedCount },
      resolved,
    });
  }

  async #pollConnection(connection: NetworkConnection): Promise<TelemetryBatch | null> {
    let connector: Pick<RouterConnector, "poll" | "close"> | undefined;
    const now = this.#now();
    try {
      connector = await this.#connectorFactory(connection);
      const observation = await connector.poll();
      let inventoryIds: InventoryIds;
      try {
        inventoryIds = await this.#syncInventory(connection, observation);
      } catch (inventoryError) {
        this.#interfaceRegistry.clear(connection.deviceId);
        const cached = this.#inventoryCache.get(connection.deviceId);
        inventoryIds = {
          interfaceIds: new Map(cached?.interfaceIds ?? []),
          arubaIds: new Map(cached?.arubaIds ?? []),
          h196aIds: new Map(cached?.h196aIds ?? []),
          offlineAruba: [],
          inventoryDegraded: true,
          quarantinedCount: 0,
        };
        this.#logger.warn("Inventory synchronization failed", redactForLog({
          buildingId: connection.buildingId,
          deviceId: connection.deviceId,
          error: inventoryError instanceof Error ? inventoryError.name : "unknown",
        }));
      }
      const telemetry = this.#buildTelemetry(connection, observation, inventoryIds);
      const previous = this.#states.get(connection.deviceId);
      let lastReportedReachable = previous?.lastReportedReachable ?? null;
      let lastInventoryDegraded = previous?.lastInventoryDegraded ?? null;
      if (lastReportedReachable !== true) {
        try {
          lastReportedReachable = null;
          await this.#incident(connection, true, observation.observedAt);
          lastReportedReachable = true;
        } catch (incidentError) {
          this.#logger.error("Unable to resolve router incident", redactForLog({
            deviceId: connection.deviceId,
            error: incidentError instanceof Error ? incidentError.name : "unknown",
          }));
        }
      }
      const shouldReportInventory = lastInventoryDegraded === null
        || inventoryIds.inventoryDegraded !== lastInventoryDegraded;
      if (shouldReportInventory) {
        try {
          await this.#inventoryIncident(
            connection,
            !inventoryIds.inventoryDegraded,
            observation.observedAt,
            inventoryIds.quarantinedCount,
          );
          lastInventoryDegraded = inventoryIds.inventoryDegraded;
        } catch (incidentError) {
          this.#logger.error("Unable to record inventory incident", redactForLog({
            deviceId: connection.deviceId,
            error: incidentError instanceof Error ? incidentError.name : "unknown",
          }));
        }
      }
      this.#states.set(connection.deviceId, {
        endpoint: endpoint(connection),
        confirmedDown: false,
        linkWarningAt: null,
        lastSuccessAt: now.getTime(),
        consecutiveFailures: 0,
        retryAt: 0,
        lastReportedReachable,
        lastInventoryDegraded,
      });
      return telemetry;
    } catch (error) {
      this.#interfaceRegistry.clear(connection.deviceId);
      const previous = this.#states.get(connection.deviceId);
      const failures = (previous?.consecutiveFailures ?? 0) + 1;
      const delay = Math.min(
        this.#retryBackoffMaximumMs,
        this.#retryBackoffBaseMs * 2 ** Math.min(failures - 1, 10),
      );
      const failedState: PollState = {
        endpoint: endpoint(connection),
        confirmedDown: previous?.confirmedDown ?? false,
        linkWarningAt: previous?.linkWarningAt ?? null,
        lastSuccessAt: previous?.lastSuccessAt ?? null,
        consecutiveFailures: failures,
        retryAt: now.getTime() + delay,
        lastReportedReachable: previous?.lastReportedReachable ?? null,
        lastInventoryDegraded: previous?.lastInventoryDegraded ?? null,
      };
      this.#logger.warn("Router polling failed", redactForLog({
        buildingId: connection.buildingId,
        deviceId: connection.deviceId,
        failures,
      }));
      try {
        if (this.#reachability) {
          // A failed collection could be an authentication or data error, not a lost network.
          if (failedState.lastReportedReachable !== false) await this.#observeLink(connection, failedState, true);
        } else if (failedState.lastReportedReachable !== false) {
          await this.#incident(connection, false, now.toISOString());
          failedState.lastReportedReachable = false;
        }
      } catch (incidentError) {
        this.#logger.error("Unable to record router incident", redactForLog({
          deviceId: connection.deviceId,
          error: incidentError instanceof Error ? incidentError.name : "unknown",
        }));
      }
      this.#states.set(connection.deviceId, failedState);
      return null;
    } finally {
      try {
        await connector?.close();
      } catch {
        this.#logger.warn("Router connector close failed", { deviceId: connection.deviceId });
      }
    }
  }

  async runCycle(): Promise<void> {
    try {
      const now = this.#now().getTime();
      // The configured set is deliberately computed BEFORE scheduling is applied and
      // mirrors the predicate behind `expectedConnectionCount`
      // (20260729143000), so the number reported here is the number the deploy
      // gate measures it against. Backoff may change WHICH of these are dialled
      // in a given cycle; it must never change HOW MANY exist.
      const checkLinks = this.#reachability !== undefined && (this.#lastReachabilityAt === null
        || now < this.#lastReachabilityAt || now - this.#lastReachabilityAt >= ROUTER_REACHABILITY_INTERVAL_MS);
      // One shared, fresh assignment read for the whole fleet before dialing any address.
      let configured = await this.#configuredConnections(now, !checkLinks || this.#connectionList?.items.length === 0);
      let schedule = this.#schedule(configured, now);
      if (schedule.due.length > 0 && this.#connectionList?.readAt !== now) {
        // A stored list is good enough to count routers, never to dial one: the address, the credential or the
        // assignment may have changed, and one target that is no longer assigned makes ingest refuse the whole batch.
        configured = await this.#configuredConnections(now, false);
        schedule = this.#schedule(configured, now);
      }
      const { due, deferredPolls, freshPolls } = schedule;
      const dueIds = new Set(due.map((connection) => connection.deviceId));
      const idle = configured.filter((connection) => !dueIds.has(connection.deviceId));
      if (checkLinks && this.#reachability) {
        const reachability = this.#reachability;
        this.#lastReachabilityAt = now;
        await mapWithConcurrency(idle, Math.min(3, this.#maxConcurrency), async (connection, index) => {
          const state = this.#states.get(connection.deviceId);
          if (!state) return;
          await reachability.stagger(index, idle.length, this.#now().getTime() - now);
          await this.#observeLink(connection, state);
        });
      }
      // A known loss invalidates "fresh success" for health but does not accelerate full telemetry.
      const lost = idle.filter(({ deviceId }) => {
        const state = this.#states.get(deviceId);
        return state?.confirmedDown && state.consecutiveFailures === 0;
      }).length;
      let successes = 0;
      let failures = 0;
      let degradedInventories = 0;
      const telemetry: TelemetryBatch[] = [];
      await concurrentMap(due, this.#maxConcurrency, async (connection) => {
        const batch = await this.#routerOperationSemaphore.use(
          () => this.#pollConnection(connection),
        );
        if (batch) {
          successes += 1;
          if (batch.inventoryDegraded) degradedInventories += 1;
          telemetry.push(batch);
        } else failures += 1;
      });
      await this.#ingestTelemetry(telemetry);
      const evidence: FleetPollEvidence = {
        connections: configured.length,
        // Never count a later confirmed loss as a healthy cached result.
        successfulPolls: successes + freshPolls - lost,
        failedPolls: failures + deferredPolls + lost,
        attemptedPolls: due.length,
        deferredPolls,
        freshPolls: freshPolls - lost,
        ...(lost ? { lostBeforeNextPoll: lost } : {}),
        degradedInventories,
      };
      this.#lastEvidence = evidence;
      const status = this.fleetStatus();
      const receipt = await this.#api.heartbeat({
        status,
        workerVersion: this.#workerVersion,
        capabilities: ["routeros-ssh", "polling", "commands", "snapshots"],
        queueAgeSeconds: 0,
        safeMetadata: { ...evidence },
        startedAt: this.#startedAt.toISOString(),
      });
      this.#reportedAt = this.#now().getTime();
      // The control plane lowers ONLINE to DEGRADED when it expects more connections than were reported, i.e. a router
      // was added after the list was read. Read it again next cycle instead of staying DEGRADED until it expires.
      if (receipt !== null && typeof receipt === "object" && "status" in receipt && receipt.status !== status) {
        this.#connectionList = null;
      }
    } catch (error) {
      // A cycle that did not finish proves nothing. Leaving the previous
      // evidence in place would let the periodic heartbeat keep reporting
      // ONLINE from a cycle that has since stopped happening at all.
      this.#lastEvidence = null;
      this.#connectionList = null;
      this.#reportedAt = null;
      throw error;
    }
  }
}
