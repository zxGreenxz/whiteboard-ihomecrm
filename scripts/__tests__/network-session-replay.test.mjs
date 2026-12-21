import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import { PGlite } from "@electric-sql/pglite";

const migration = name => readFileSync(new URL("../../supabase/migrations/" + name, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const original = migration("20260729147000_network_center_telemetry_counter_honesty.sql");
const patch = migration("20261220165916_network_session_skip_unchanged.sql");
const ingest = "app_private.network_center_worker_ingest_legacy_impl_v1";
const sessions = original.slice(original.indexOf("sessions AS (\n    INSERT INTO public.network_client_sessions"), original.indexOf("FROM upserted;", original.indexOf("INSERT INTO public.network_client_sessions")) + 14);

test("session replay preserves merged rows, skips identical updates, keeps the client count", { timeout: 60_000 }, async ({ onTestFinished }) => {
  const db = new PGlite();
  onTestFinished(() => db.close());
  // Use the real sessions CTE, replacing only the input and the independent current-client CTE.
  await db.exec(`
    CREATE SCHEMA app_private;
    CREATE TABLE network_client_sessions (
      id serial PRIMARY KEY, organization_id int, building_id int, device_id int, interface_id int,
      session_key text, client_fingerprint text, observed_mac text, address_history jsonb NOT NULL,
      hostname text, connection_type text, first_seen_at timestamptz, last_seen_at timestamptz NOT NULL,
      rx_bytes bigint, tx_bytes bigint, UNIQUE (organization_id, building_id, session_key));
    CREATE TABLE observations (
      organization_id int, building_id int, "deviceId" int, "interfaceId" int, "sessionKey" text,
      "clientFingerprint" text, "observedMac" text, "observedIp" inet, hostname text, "connectionType" text,
      "firstSeenAt" timestamptz, "lastSeenAt" timestamptz, "rxBytes" bigint, "txBytes" bigint);
    CREATE FUNCTION ${ingest}(text, jsonb) RETURNS int LANGUAGE plpgsql AS $fn$
    DECLARE v_clients int; v_observed_at timestamptz := '2026-05-01';
    BEGIN
      WITH valid AS (SELECT * FROM observations), upserted AS (SELECT 1 FROM valid), ${sessions}
      RETURN v_clients;
    END;
    $fn$;
  `);
  async function run() {
    await db.exec(`TRUNCATE observations, network_client_sessions RESTART IDENTITY;
      INSERT INTO observations VALUES (1,1,1,2,'s','fp',null,'192.0.2.1',null,null,null,null,null,null);`);
    const steps = [
      "", "", "", '"observedIp"=NULL', '"rxBytes"=0', '"rxBytes"=12, "txBytes"=5',
      '"rxBytes"=1, "txBytes"=null', '"lastSeenAt"=date \'2026-05-03\'',
      '"lastSeenAt"=date \'2026-05-02\'', '"observedIp"=\'192.0.2.2\'',
      '"observedIp"=\'192.0.2.1\'', '"observedMac"=\'mac\'', '"interfaceId"=null',
      'hostname=\'new\'', 'hostname=null', '"connectionType"=\'LAN\'', 'organization_id=2',
    ];
    const rows = [];
    let writes = 0;
    let prior;
    for (const step of steps) {
      if (step) await db.exec("UPDATE observations SET " + step);
      assert.equal((await db.query(`SELECT ${ingest}(null,null) AS n`)).rows[0].n, 1);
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
