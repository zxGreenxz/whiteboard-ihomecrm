import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const migration = name => readFileSync(new URL("../../supabase/migrations/" + name, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const original = migration("20260729147000_network_center_telemetry_counter_honesty.sql");
const patch = migration("20261220165916_network_session_skip_unchanged.sql");
const ingest = "app_private.network_center_worker_ingest_legacy_impl_v1";
const start = original.indexOf("upserted AS (\n    INSERT INTO public.network_client_current (");
const count = "SELECT count(*) INTO v_clients FROM upserted;";
const end = original.indexOf(count, start);
assert.ok(start >= 0 && end > start, "Expected the two client CTEs from the telemetry writer");
const clientWrites = original.slice(start, end + count.length);

async function createDatabase(onTestFinished) {
  const db = new PGlite();
  onTestFinished(() => db.close());
  // Supply only the valid input rows. Both writes and the count are the original SQL.
  await db.exec(`
    CREATE SCHEMA app_private;
    CREATE TABLE network_client_current (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      organization_id uuid NOT NULL, building_id uuid NOT NULL, device_id uuid NOT NULL, interface_id uuid,
      session_key text NOT NULL, client_fingerprint text NOT NULL, observed_mac macaddr, observed_ip inet,
      hostname text, connection_type text NOT NULL, session_type text NOT NULL, room_hint text, signal_dbm int,
      rx_bytes bigint, tx_bytes bigint, rx_bps numeric, tx_bps numeric,
      first_seen_at timestamptz NOT NULL, last_seen_at timestamptz NOT NULL,
      observed_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
      randomized_mac boolean NOT NULL, update_seq bigint NOT NULL,
      CHECK (first_seen_at <= last_seen_at AND last_seen_at <= observed_at AND expires_at > last_seen_at),
      UNIQUE (organization_id, building_id, session_key));
    CREATE TABLE network_client_sessions (
      id serial PRIMARY KEY, organization_id uuid, building_id uuid, device_id uuid, interface_id uuid,
      session_key text, client_fingerprint text, observed_mac macaddr, address_history jsonb NOT NULL,
      hostname text, connection_type text, first_seen_at timestamptz, last_seen_at timestamptz NOT NULL,
      rx_bytes bigint, tx_bytes bigint, UNIQUE (organization_id, building_id, session_key));
    CREATE TABLE observations (
      ordinal serial PRIMARY KEY,
      organization_id uuid DEFAULT '00000000-0000-4000-8000-000000000001',
      building_id uuid DEFAULT '00000000-0000-4000-8000-000000000002',
      "deviceId" uuid DEFAULT '00000000-0000-4000-8000-000000000003',
      "interfaceId" uuid DEFAULT '00000000-0000-4000-8000-000000000004',
      "sessionKey" text DEFAULT 'session-1', "clientFingerprint" text DEFAULT 'fingerprint-1',
      "observedMac" macaddr, "observedIp" inet, hostname text, "connectionType" text,
      "firstSeenAt" timestamptz, "lastSeenAt" timestamptz, "rxBytes" bigint, "txBytes" bigint,
      "sessionType" text, "roomHint" text, "signalDbm" int, "rxBps" numeric, "txBps" numeric,
      "expiresAt" timestamptz, "randomizedMac" boolean);
    CREATE FUNCTION ${ingest}(text, jsonb) RETURNS int LANGUAGE plpgsql AS $fn$
    DECLARE v_clients int; v_observed_at timestamptz := ($2->>'observedAt')::timestamptz;
    BEGIN
      WITH valid AS (SELECT * FROM observations ORDER BY ordinal), ${clientWrites}
      RETURN v_clients;
    END;
    $fn$;
  `);
  return db;
}

async function send(db, observedAt) {
  const result = await db.query(`SELECT ${ingest}('worker', $1::jsonb) AS n`, [JSON.stringify({ observedAt })]);
  return result.rows[0].n;
}

test("session replay preserves merged rows, skips identical updates, keeps the client count", { timeout: 60_000 }, async ({ onTestFinished }) => {
  const db = await createDatabase(onTestFinished);
  async function run() {
    await db.exec(`TRUNCATE observations, network_client_current, network_client_sessions RESTART IDENTITY;
      INSERT INTO observations ("observedIp", "firstSeenAt", "lastSeenAt")
      VALUES ('192.0.2.1','2026-05-01','2026-05-01');`);
    const steps = [
      "", "", "", '"observedIp"=NULL', '"rxBytes"=0', '"rxBytes"=12, "txBytes"=5',
      '"rxBytes"=1, "txBytes"=null', '"lastSeenAt"=date \'2026-05-03\'',
      '"lastSeenAt"=date \'2026-05-02\'', '"observedIp"=\'192.0.2.2\'',
      '"observedIp"=\'192.0.2.1\'', '"observedMac"=\'02:00:00:00:00:01\'', '"interfaceId"=null',
      'hostname=\'new\'', 'hostname=null', '"connectionType"=\'ETHERNET\'',
      "organization_id='00000000-0000-4000-8000-000000000005'",
    ];
    const rows = [];
    let writes = 0;
    let prior;
    for (const step of steps) {
      if (step) await db.exec("UPDATE observations SET " + step);
      assert.equal(await send(db, "2026-05-04T08:02:00Z"), 1);
      const result = await db.query("SELECT ctid::text AS version, to_jsonb(s) AS data FROM network_client_sessions s ORDER BY id");
      const version = result.rows.map(r => r.version).join(",");
      if (prior !== version) writes++;
      prior = version;
      rows.push(result.rows.map(r => r.data));
    }
    return { rows, writes };
  }
  const before = await run();
  await db.exec(patch);
  await db.exec(patch);
  const after = await run();
  assert.deepEqual(after.rows, before.rows);
  assert.equal(before.writes, 17);
  assert.equal(after.writes, 11);
  assert.equal(after.rows.at(-1).length, 2);
});

test("duplicate session keys still reject an entire current or stale payload with 21000", { timeout: 60_000 }, async ({ onTestFinished }) => {
  const db = await createDatabase(onTestFinished);
  const current = "2026-05-04T08:02:00Z";
  const stale = "2026-05-04T08:01:00Z";
  const snapshot = async () => (await db.query(`
    SELECT to_jsonb(c) AS client, to_jsonb(s) AS session
    FROM network_client_current c CROSS JOIN network_client_sessions s
  `)).rows;

  async function run() {
    await db.exec(`TRUNCATE observations, network_client_current, network_client_sessions RESTART IDENTITY;
      INSERT INTO observations (hostname) VALUES ('first');`);
    assert.equal(await send(db, current), 1);
    const baseline = await snapshot();
    assert.equal(baseline.length, 1);
    // A single stale sample is valid. The current CTE skips it and returns zero.
    assert.equal(await send(db, stale), 0);
    assert.deepEqual(await snapshot(), baseline);

    const outcomes = [];
    for (const observedAt of [current, stale]) {
      for (const hostname of ["first", "different"]) {
        await db.exec("TRUNCATE observations");
        await db.query("INSERT INTO observations (hostname) VALUES ('first'), ($1)", [hostname]);
        // For a stale payload the current CTE filters both rows. The sessions
        // CTE must still reject the duplicate, even if the first row is a no-op.
        const code = await send(db, observedAt).then(() => "accepted", error => error.code);
        outcomes.push({ observedAt, hostname, code });
        if (code === "21000") assert.deepEqual(await snapshot(), baseline);
      }
    }
    // A *single* older observation can still add information to sessions.
    // Its hostname changes, but the current row and the latest timestamp stay put.
    await db.exec("TRUNCATE observations; INSERT INTO observations (hostname) VALUES ('older')");
    assert.equal(await send(db, stale), 0);
    assert.deepEqual(await snapshot(), [{
      client: baseline[0].client,
      session: { ...baseline[0].session, hostname: "older" },
    }]);
    return outcomes;
  }
  const before = await run();
  assert.deepEqual(before.map(result => result.code), ["21000", "21000", "21000", "21000"]);
  await db.exec(patch);
  assert.deepEqual(await run(), before);
});
