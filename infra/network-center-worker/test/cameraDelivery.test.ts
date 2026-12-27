import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClientError, NetworkCenterApiClient } from "../src/apiClient.js";
import type { CameraConnection, CameraDeviceEvent, CameraIngest, CameraIngestResult } from "../src/cameraApiTypes.js";
import { CameraDelivery, DELIVERY_TICK_MS } from "../src/cameraDelivery.js";
import { CameraOutbox } from "../src/cameraOutbox.js";

const START = Date.parse("2026-12-23T00:00:00.000Z");
const MINUTE = 60_000;
const id = (index: number) => `dddd7000-0000-4000-8000-0000000001${String(index).padStart(2, "0")}`;
const connection = (index: number): CameraConnection => ({
  recorderId: id(index), connectionId: id(index), organizationId: id(90), buildingId: id(91), displayName: `DEMO ${index}`,
  endpoint: "http://10.25.0.1:18080", credentialRef: "demo/nvr", channelCount: 2, pollIntervalSeconds: 60, connectTimeoutMs: 5000,
});
const event = (code: string, at: number): CameraDeviceEvent => ({ eventKey: `${code}-${at}`, code, action: "Start", channel: 1, observedAt: new Date(at).toISOString() });
const payload = (index: number, at: number, extra: Partial<CameraIngest> = {}): CameraIngest => ({
  recorderId: id(index), connectionId: id(index), observedAt: new Date(at).toISOString(), status: "ONLINE",
  channels: [{ channel: 1, name: "Cổng", state: "CONNECTED" }, { channel: 2, state: "CONNECTED" }],
  storage: [{ slot: 1, state: "NORMAL", totalBytes: 1000, usedBytes: 1 }], eventCoverage: "EVENT_STREAM", issues: [], events: [], ...extra,
});
const label = (item: CameraIngest) => `${Number(item.recorderId.slice(-2))}@${(Date.parse(item.observedAt) - START) / 1000}`;

describe("camera delivery", { timeout: 60_000 }, () => {
  const folders: string[] = [];
  afterEach(async () => { for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true }); });

  async function setup(count: number, answer: (items: CameraIngest[]) => CameraIngestResult[] | Error = (items) => items.map(() => ({ accepted: true })), pollIntervalSeconds = 60) {
    const root = await mkdtemp(join(tmpdir(), "camera-delivery-test-"));
    folders.push(root);
    const clock = { now: START };
    const sent: Array<{ at: number; items: CameraIngest[] }> = [];
    const failed: string[] = [];
    const requestFailed: string[] = [];
    const refused: number[] = [];
    const delivery = new CameraDelivery({
      now: () => clock.now,
      api: { ingestCameraBatch: async (items) => {
        sent.push({ at: clock.now, items });
        const outcome = answer(items);
        if (outcome instanceof Error) throw outcome;
        return outcome;
      } },
      requestFailed: (code, recorders) => { requestFailed.push(`${code}:${recorders}`); },
      assignmentRefused: () => { refused.push(clock.now); },
    });
    const queues = Array.from({ length: count }, (_, index) => new CameraOutbox(join(root, id(index))));
    const add = (index: number) => delivery.add({
      connection: { ...connection(index), pollIntervalSeconds }, queue: queues[index]!, quarantineReason: () => null, quarantined: () => undefined,
      failed: (code) => { failed.push(`${index}:${code}`); },
    });
    const removals = queues.map((_, index) => add(index));
    return {
      clock, sent, failed, requestFailed, refused, delivery, queues, removals,
      labels: () => sent.map((request) => request.items.map(label)),
      saved: async (index: number) => (await readdir(join(root, id(index))).catch(() => [])).filter((name) => name.endsWith(".json")).length,
      directory: (index: number) => join(root, id(index)),
      async advance(ms: number) {
        for (const end = clock.now + ms; clock.now < end;) { clock.now += DELIVERY_TICK_MS; await delivery.tick(); }
      },
      /** Every recorder has been seen once and has nothing waiting. */
      async settle() {
        for (const [index, queue] of queues.entries()) await queue.enqueue(payload(index, START));
        await delivery.tick();
        sent.length = 0;
      },
    };
  }

  it("carries seven recorders in one request a minute: every snapshot, in order", async () => {
    const run = await setup(7);
    for (let minute = 0; minute < 8; minute += 1) {
      // Recorders answer a few seconds apart, as they do in the field.
      for (let index = 0; index < 7; index += 1) {
        if (index === 4) await run.advance(DELIVERY_TICK_MS);
        await run.queues[index]!.enqueue(payload(index, START + minute * MINUTE));
      }
      await run.advance(START + (minute + 1) * MINUTE - run.clock.now);
    }
    const delivered = run.sent.flatMap((request) => request.items);
    expect(delivered).toHaveLength(7 * 8);
    for (let index = 0; index < 7; index += 1) {
      expect(delivered.filter((item) => item.recorderId === id(index)).map((item) => Date.parse(item.observedAt))).toEqual(Array.from({ length: 8 }, (_, minute) => START + minute * MINUTE));
    }
    // One call per recorder per minute before: 56. The start costs one extra request, for the recorders that answered late.
    expect(run.sent.length).toBeLessThanOrEqual(9);
    // Nothing waits for long: the age a snapshot has when it is sent stays far below the 180 s the screen calls stale.
    for (const request of run.sent) for (const item of request.items) expect(request.at - Date.parse(item.observedAt)).toBeLessThanOrEqual(6000);
  });

  it.each<[string, Partial<CameraIngest>]>([
    ["a lost recorder", { status: "OFFLINE", channels: [], storage: [], issues: ["NETWORK_UNREACHABLE"] }],
    ["a lost channel", { channels: [{ channel: 1, name: "Cổng", state: "DISCONNECTED" }, { channel: 2, state: "CONNECTED" }] }],
    ["a renamed channel", { channels: [{ channel: 1, name: "Sân", state: "CONNECTED" }, { channel: 2, state: "CONNECTED" }] }],
    ["a failed disk", { storage: [{ slot: 1, state: "ERROR", totalBytes: 1000, usedBytes: 1 }] }],
    ["a lost event stream", { eventCoverage: "STATE_POLLING_ONLY" }],
    ["a device event", { events: [event("VideoLoss", START + MINUTE)] }],
  ])("sends %s at the next look, with whatever else is waiting", async (_name, change) => {
    const run = await setup(3);
    await run.settle();
    await run.advance(10_000);
    await run.queues[0]!.enqueue(payload(0, START + 10_000));
    await run.advance(DELIVERY_TICK_MS);
    expect(run.sent).toEqual([]);
    await run.queues[1]!.enqueue(payload(1, START + 12_000, change));
    await run.advance(DELIVERY_TICK_MS);
    expect(run.labels()).toEqual([["0@10", "1@12"]]);
  });

  it("does not treat used disk space or a coverage note as news", async () => {
    const run = await setup(2);
    await run.settle();
    await run.advance(10_000);
    await run.queues[0]!.enqueue(payload(0, START + 10_000, { storage: [{ slot: 1, state: "NORMAL", totalBytes: 1000, usedBytes: 999 }], events: [event("COVERAGE_GAP", START)] }));
    await run.advance(10_000);
    expect(run.sent).toEqual([]);
    await run.advance(DELIVERY_TICK_MS);
    expect(run.labels()).toEqual([["0@10"]]);
  });

  it("waits at most ten seconds for a missing peer after noticing a half-hour sample", async () => {
    const run = await setup(3, undefined, 1800);
    await run.settle();
    run.clock.now = START + 30 * MINUTE;
    await run.queues[0]!.enqueue(payload(0, run.clock.now));
    await run.queues[1]!.enqueue(payload(1, run.clock.now));
    await run.advance(10_000);
    expect(run.sent).toEqual([]);
    await run.advance(DELIVERY_TICK_MS);
    expect(run.labels()).toEqual([["0@1800", "1@1800"]]);
  });

  it("delivers regular snapshots together even when an event just left", async () => {
    const run = await setup(2, undefined, 1800);
    await run.settle();
    const due = START + 30 * MINUTE;
    run.clock.now = due - DELIVERY_TICK_MS;
    await run.queues[0]!.enqueue(payload(0, START, { events: [event("VideoLoss", run.clock.now)] }));
    await run.delivery.tick();
    for (const [index, queue] of run.queues.entries()) await queue.enqueue(payload(index, due));
    await run.advance(DELIVERY_TICK_MS);
    expect(run.labels()).toEqual([["0@0"], ["0@1800", "1@1800"]]);
  });

  it("scans an idle recorder once a minute but picks up a new write on the next tick", async () => {
    const run = await setup(1, undefined, 1800);
    const queue = run.queues[0]!;
    const scans = vi.spyOn(queue, "pending");
    await run.advance(30 * MINUTE - DELIVERY_TICK_MS);
    expect(scans).toHaveBeenCalledTimes(30);
    expect(run.sent).toEqual([]);
    await queue.enqueue(payload(0, run.clock.now));
    await run.advance(DELIVERY_TICK_MS);
    expect(run.labels()).toEqual([["0@1798"]]);
  });

  it("rechecks disk after a minute even if the running outbox saw no local write", async () => {
    const run = await setup(1);
    await run.delivery.tick();
    await new CameraOutbox(run.directory(0)).enqueue(payload(0, START));
    await run.advance(MINUTE - DELIVERY_TICK_MS);
    expect(run.sent).toEqual([]);
    await run.advance(DELIVERY_TICK_MS);
    expect(run.labels()).toEqual([["0@0"]]);
  });

  it("does not forget a write committed while an empty scan was in flight", async () => {
    const run = await setup(1);
    const queue = run.queues[0]!;
    const scan = queue.pending.bind(queue);
    vi.spyOn(queue, "pending").mockImplementationOnce(async (...args) => {
      const empty = await scan(...args);
      await queue.enqueue(payload(0, START));
      return empty;
    });
    await run.delivery.tick();
    await run.advance(DELIVERY_TICK_MS);
    expect(run.labels()).toEqual([["0@0"]]);
  });

  it("keeps looking past a page of quarantined items on the next tick", async () => {
    const run = await setup(1);
    const queue = run.queues[0]!;
    await queue.enqueue(payload(0, START));
    vi.spyOn(queue, "pending").mockImplementationOnce(async (_maximum, quarantine) => {
      quarantine.recorded("EXPIRED");
      return [];
    });
    await run.delivery.tick();
    await run.advance(DELIVERY_TICK_MS);
    expect(run.labels()).toEqual([["0@0"]]);
  });

  it("keeps one refused recorder waiting in order while the others are stored", async () => {
    let refuse = true;
    const run = await setup(3, (items) => items.map((item, position) => {
      if (!refuse || item.recorderId !== id(1)) return { accepted: true };
      return { accepted: false, code: items.findIndex((other) => other.recorderId === id(1)) === position ? "42501" : "SKIPPED_AFTER_FAILURE" };
    }));
    for (const index of [0, 1, 2]) await run.queues[index]!.enqueue(payload(index, START));
    await run.queues[1]!.enqueue(payload(1, START + 1000, { status: "OFFLINE" }));
    await run.delivery.tick();
    expect(run.labels()).toEqual([["0@0", "1@0", "2@0", "1@1"]]);
    expect([await run.saved(0), await run.saved(1), await run.saved(2)]).toEqual([0, 2, 0]);
    // Logged once per attempt, attempts spaced out, and the assignment list is questioned once.
    expect(run.failed).toEqual(["1:42501"]);
    await run.advance(2 * MINUTE);
    expect(run.failed.length).toBeLessThanOrEqual(7);
    expect(run.refused).toHaveLength(1);
    expect(await run.saved(1)).toBe(2);
    refuse = false;
    run.sent.length = 0;
    await run.advance(MINUTE);
    expect(run.labels()).toEqual([["1@0", "1@1"]]);
    expect(await run.saved(1)).toBe(0);
  });

  it("sends the identical batch again when the answer was lost, and acknowledges nothing before that", async () => {
    let lost = true;
    const run = await setup(2, (items) => lost ? new ApiClientError({ code: "NETWORK_ERROR", retryable: true }) : items.map(() => ({ accepted: true })));
    for (const index of [0, 1]) await run.queues[index]!.enqueue(payload(index, START, { events: [event("VideoLoss", START)] }));
    await run.delivery.tick();
    expect([await run.saved(0), await run.saved(1)]).toEqual([1, 1]);
    await run.advance(MINUTE);
    // 2, 4, 8, 15, 15 s: the server is not hammered, and is never left alone for longer than 15 s either.
    expect(run.sent.map((request) => (request.at - START) / 1000)).toEqual([0, 2, 6, 14, 30, 46]);
    expect(run.requestFailed).toEqual(Array.from({ length: 6 }, () => "NETWORK_ERROR:2"));
    lost = false;
    await run.advance(20_000);
    const original = run.sent[0]!.items;
    expect(run.sent.slice(1, 3).map((request) => request.items)).toEqual([original, original]);
    // A long outage ends with small requests, one look apart: everything has left 2 s after the first answer.
    expect(run.sent.slice(3).map((request) => request.items)).toEqual([1, 0, 1, 0, 1].map((index) => [original[index]]));
    expect(run.sent[7]!.at - run.sent[6]!.at).toBe(DELIVERY_TICK_MS);
    expect([await run.saved(0), await run.saved(1)]).toEqual([0, 0]);
  });

  it("empties a backlog in bounded requests, oldest first, without starving a recorder", async () => {
    const run = await setup(3);
    await Promise.all([45, 25, 1].map(async (minutes, index) => {
      for (let minute = 0; minute < minutes; minute += 1) await run.queues[index]!.enqueue(payload(index, START + minute * MINUTE));
    }));
    await run.advance(3 * DELIVERY_TICK_MS);
    expect(run.sent.map((request) => request.items.length)).toEqual([41, 25, 5]);
    expect(run.sent[0]!.items.slice(0, 5).map(label)).toEqual(["0@0", "1@0", "2@0", "0@60", "1@60"]);
    for (const [index, minutes] of [[0, 45], [1, 25]] as const) {
      expect(run.sent.flatMap((request) => request.items).filter((item) => item.recorderId === id(index)).map(label)).toEqual(Array.from({ length: minutes }, (_, minute) => `${index}@${minute * 60}`));
    }
  });

  it("keeps a request within the size the Edge accepts and an impossible item to its own recorder", async () => {
    const wide = (index: number, at: number, bytes: number) => payload(index, at, { channels: [{ channel: 1, name: "x".repeat(bytes), state: "CONNECTED" }] });
    const run = await setup(4);
    for (const index of [0, 1, 2]) await run.queues[index]!.enqueue(wide(index, START, 200_000));
    await run.queues[3]!.enqueue(wide(3, START, 300_000));
    await run.advance(2 * DELIVERY_TICK_MS);
    expect(run.labels()).toEqual([["0@0", "1@0"], ["2@0"]]);
    expect(run.failed[0]).toBe("3:CAMERA_BATCH_TOO_LARGE");
    expect(await run.saved(3)).toBe(1);
  });

  it("does not let one item that breaks every request keep the other recorders waiting", async () => {
    const run = await setup(3, (items) => items.some((item) => item.recorderId === id(0)) ? new Error("broken") : items.map(() => ({ accepted: true })));
    for (const index of [0, 1, 2]) await run.queues[index]!.enqueue(payload(index, START, { status: "OFFLINE" }));
    await run.advance(MINUTE);
    expect([await run.saved(0), await run.saved(1), await run.saved(2)]).toEqual([1, 0, 0]);
  });

  it.each<[string, unknown]>([
    ["a missing list", (({ channels: _channels, ...rest }) => rest)(payload(1, START))],
    ["a list with a hole", { ...payload(1, START), storage: [null] }],
  ])("keeps %s in a saved entry to its own recorder", async (_name, damaged) => {
    const run = await setup(3);
    await run.settle();
    await run.queues[1]!.enqueue(payload(1, START + 1000));
    await writeFile(join(run.directory(1), `0000000000000001-${id(1)}.json`), JSON.stringify(damaged));
    await run.queues[2]!.enqueue(payload(2, START + 1000, { status: "OFFLINE" }));
    await run.advance(DELIVERY_TICK_MS);
    expect(run.labels()).toEqual([["2@1"]]);
    expect(run.failed).toEqual(["1:CAMERA_OUTBOX_CORRUPT"]);
    expect(await run.saved(1)).toBe(2);
  });

  it("asks for less when a full request keeps failing, and grows again once it works", async () => {
    const run = await setup(3, (items) => items.length > 20 ? new Error("statement timeout") : items.map(() => ({ accepted: true })));
    await Promise.all(run.queues.map(async (queue, index) => { for (let minute = 0; minute < 14; minute += 1) await queue.enqueue(payload(index, START + minute * MINUTE)); }));
    await run.advance(8 * DELIVERY_TICK_MS);
    expect(run.sent.map((request) => request.items.length)).toEqual([42, 10, 20, 12]);
    expect(run.requestFailed).toEqual(["CAMERA_DELIVERY_FAILED:3"]);
    for (const index of [0, 1, 2]) expect(await run.saved(index)).toBe(0);
  });

  it("isolates a damaged outbox and sends what a previous process left behind at the first look", async () => {
    const run = await setup(2);
    await run.queues[0]!.enqueue(payload(0, START - 3600_000));
    await run.queues[1]!.enqueue(payload(1, START));
    await writeFile(join(run.directory(1), `0000000000000001-${id(1)}.json`), "not json");
    await run.delivery.tick();
    expect(run.labels()).toEqual([["0@-3600"]]);
    expect(run.failed).toEqual(["1:CAMERA_OUTBOX_CORRUPT"]);
  });

  it("stops sending for a recorder that was removed and keeps its evidence", async () => {
    const run = await setup(2);
    run.removals[0]!();
    for (const index of [0, 1]) await run.queues[index]!.enqueue(payload(index, START));
    await run.delivery.tick();
    expect(run.labels()).toEqual([["1@0"]]);
    expect(await run.saved(0)).toBe(1);
  });
});

describe("camera batch over HTTP", () => {
  const client = (reply: unknown, requests: Array<{ url: string; body: unknown }> = []) => new NetworkCenterApiClient({
    baseUrl: new URL("https://edge.example.invalid/functions/v1/network-center-worker"), secret: "s".repeat(48), timeoutMs: 1000,
    fetch: async (url, init) => { requests.push({ url: String(url), body: JSON.parse(String(init?.body)) }); return Response.json(reply); },
  });
  it("posts the items and returns one answer per item", async () => {
    const requests: Array<{ url: string; body: unknown }> = [];
    const items = [payload(0, START), payload(1, START)];
    const results = [{ accepted: true, snapshotApplied: true }, { accepted: false, code: "42501" }];
    expect(await client({ ok: true, data: { results } }, requests).ingestCameraBatch(items)).toEqual([{ accepted: true }, { accepted: false, code: "42501" }]);
    expect(requests).toEqual([{ url: "https://edge.example.invalid/functions/v1/network-center-worker/camera-ingest-batch", body: { items } }]);
  });
  it.each([[[]], [[{ accepted: true }, { accepted: true }]], [[{ accepted: false }]], [[{ accepted: "true" }]], [null]])("trusts no acknowledgement in a malformed answer %j", async (results) => {
    await expect(client({ ok: true, data: { results } }).ingestCameraBatch([payload(0, START)])).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });
});
