import { BlockList, isIP, Socket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

import type { NetworkConnection } from "./domain.js";

export const ROUTER_REACHABILITY_INTERVAL_MS = 60_000;
const CONFIRM_MS = 3_000;
const managementRanges = new BlockList();
managementRanges.addSubnet("10.0.0.0", 8);
managementRanges.addSubnet("172.16.0.0", 12);
managementRanges.addSubnet("192.168.0.0", 16);
managementRanges.addSubnet("100.64.0.0", 10);
managementRanges.addSubnet("fc00::", 7, "ipv6");

/** Only the private, pinned management endpoint of a currently assigned router. No DNS. */
function eligible(c: NetworkConnection): boolean {
  if (!c.monitoringEnabled || c.deviceKind !== "MIKROTIK" || c.transport !== "ROUTEROS_SSH"
    || !c.credentialRef || !c.hostKeyFingerprint?.startsWith("SHA256:") || !Number.isInteger(c.managementPort)
    || c.managementPort < 1 || c.managementPort > 65535 || c.managementIp.includes("%")) return false;
  const family = isIP(c.managementIp);
  return family !== 0 && managementRanges.check(c.managementIp, family === 6 ? "ipv6" : "ipv4");
}

/** Null means the worker could not measure (e.g. no local route or file descriptors). */
type Reachable = boolean | null;
const REMOTE_ERRORS = new Set(["ECONNREFUSED", "ETIMEDOUT", "EHOSTDOWN", "EHOSTUNREACH", "ECONNRESET"]);

/** No payload, SSH negotiation, password or key. A successful connect alone cannot resolve an incident. */
function dial(connection: NetworkConnection): Promise<Reachable> {
  return new Promise((resolve) => {
    const socket = new Socket();
    const done = (result: Reachable) => {
      socket.destroy();
      resolve(result);
    };
    socket.once("error", (e: NodeJS.ErrnoException) => done(REMOTE_ERRORS.has(e.code ?? "") ? false : null));
    socket.once("connect", () => done(true));
    socket.setTimeout(Math.min(3_000, connection.connectTimeoutMs), () => done(false));
    try {
      socket.connect({ host: connection.managementIp, port: connection.managementPort });
    } catch {
      done(null);
    }
  });
}

/** Confirm a change, not each healthy connection. The second observation must agree. */
export class RouterReachability {
  constructor(private readonly options: {
    verifyRecovery(connection: NetworkConnection): Promise<boolean>;
    connect?: typeof dial;
    sleep?: (milliseconds: number) => Promise<void>;
  }) {}

  /** Spread the normal checks over at most two seconds, even for larger fleets. */
  async stagger(index: number, count: number, elapsedMs: number): Promise<void> {
    const wait = Math.floor(index * Math.min(150, 2_000 / count)) - Math.max(0, elapsedMs);
    if (wait > 0) await (this.options.sleep ?? delay)(wait);
  }

  async observe(c: NetworkConnection, lastReported: Reachable, fullPollFailed = false): Promise<Reachable> {
    if (!eligible(c)) return null;
    const connect = this.options.connect ?? dial;
    const first = await connect(c);
    if (first === null || first === lastReported) return first;
    // A failed full read followed by an open port is not proof of either loss or recovery.
    if (first && fullPollFailed) return null;
    await (this.options.sleep ?? delay)(CONFIRM_MS);
    if (first) return await this.options.verifyRecovery(c) ? true : null;
    return (await connect(c)) === false ? false : null;
  }
}
