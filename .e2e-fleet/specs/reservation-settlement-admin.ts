import type { APIRequestContext, Request } from '@playwright/test';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { queryTestFixture, testPublicApi } from '../support/test-project-sql';
import { USERS } from './auth';

export const RESERVATION_DEMO_ORG = 'dddd0000-0000-4000-8000-000000000001';
const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;
function checked(marker: string, roomId: string) {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const markerId = /^\[E2E-RESERVATION:([^\]]+)\]$/.exec(marker)?.[1];
  if (!markerId || !uuid.test(markerId) || !uuid.test(roomId)) {
    throw new Error('Invalid reservation DEMO fixture identity');
  }
  const directory = process.env.FLEET_RESERVATION_JOURNAL;
  return { marker: literal(marker), room: `${literal(roomId)}::uuid`,
    journal: directory ? join(directory,roomId+'.'+markerId) : null };
}
async function sql<T>(query: string, readOnly = false): Promise<T[]> {
  if (process.env.FLEET_RESERVATION_LIVE !== '1') throw new Error('FLEET_RESERVATION_LIVE=1 is required');
  return queryTestFixture<T>(query, readOnly);
}
export interface ReservationLiveFixture {
  owner_id: string; voucher_id: string; room_id: string; room_name: string; account_id: string;
  building_id: string; voucher_code: string; today: string; hold_id?: string; hold_revision?: number;
}

async function reservationFixtureOwner() {
  if (process.env.CI === 'true' && process.env.FLEET_ATTESTED_TEST_SHA &&
      (!process.env.FLEET_USER_ID_CHUNHA || !process.env.FLEET_EMAIL_CHUNHA)) {
    throw new Error('Attested CI requires a provisioned TEST browser owner');
  }
  const owners = await sql<{ id: string }>(`SELECT m.user_id AS id FROM public.organization_memberships m
    JOIN auth.users u ON u.id=m.user_id AND u.deleted_at IS NULL
    JOIN public.organizations o ON o.id=m.organization_id AND o.is_demo
    WHERE o.id='${RESERVATION_DEMO_ORG}' AND m.member_type='OWNER' AND m.status='ACTIVE'
      AND m.revoked_at IS NULL AND u.email=${literal(USERS.chunha)}`, true);
  const owner = owners[0]?.id;
  if (owners.length !== 1 || !owner || (process.env.FLEET_USER_ID_CHUNHA && owner !== process.env.FLEET_USER_ID_CHUNHA)) {
    throw new Error('Reservation fixture owner must match the authenticated TEST DEMO account');
  }
  if (process.env.FLEET_RESERVATION_JOURNAL && process.env.FLEET_RESERVATION_OWNER_ID!==owner) {
    throw new Error('Reservation actor differs from the TEST lease owner');
  }
  return owner;
}

const proofPattern = (owner: string, roomId: string) => `^${owner}/[0-9]+-[a-z0-9]{6}-e2e-reservation-proof-${roomId}(-supp)?[.]png$`;

export function reservationProofLocation(upload: Pick<Request,'method'|'url'>, owner: string, roomId: string) {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  if (!uuid.test(owner) || !uuid.test(roomId)) throw new Error('Invalid reservation proof actor or room');
  const origin = testPublicApi().url;
  const bucketPath = '/storage/v1/object/income-expense-attachments';
  const url = new URL(upload.url());
  if (upload.method() !== 'POST' || url.origin !== origin || !url.pathname.startsWith(bucketPath+'/')) {
    throw new Error('Unexpected reservation proof destination');
  }
  const path = decodeURIComponent(url.pathname.slice(bucketPath.length + 1));
  if (!new RegExp(proofPattern(owner,roomId)).test(path)) throw new Error('Reservation proof does not belong to its DEMO actor and room');
  return { path, bucketUrl: origin+bucketPath, objectUrl: origin+bucketPath+'/'+path,
    signUrl: origin+'/storage/v1/object/sign/income-expense-attachments/'+path };
}

export function reservationProofSignedUrl(signUrl: string, returned: unknown) {
  if (typeof returned !== 'string' || !returned.startsWith('/object/sign/')) throw new Error('Unexpected signed proof URL');
  const expected = new URL(signUrl), signed = new URL('/storage/v1'+returned,expected.origin);
  if (expected.origin !== testPublicApi().url || signed.pathname !== expected.pathname ||
      !signed.searchParams.get('token') || signed.hash) throw new Error('Signed proof does not match the requested object');
  return signed.href;
}

export async function removeReservationProofUploads(request: APIRequestContext, marker: string, roomId: string,
  uploads: readonly Request[]) {
  checked(marker, roomId);
  if (!uploads.length) return;
  const owner = await reservationFixtureOwner();
  const files = uploads.map(upload => ({ ...reservationProofLocation(upload,owner,roomId), upload }));
  // An assertion can interrupt a test while its upload is still in flight.
  // Keep the fixture intact until every captured write has a terminal response.
  const receipts = await Promise.all(files.map(async ({ path, bucketUrl, upload }) => {
    const response = await upload.response();
    if (!response || await response.finished()) throw new Error('Reservation proof upload outcome is unconfirmed');
    const { authorization, apikey } = await upload.allHeaders();
    return { path, bucketUrl, authorization, apikey };
  }));
  for (const { path, bucketUrl, authorization, apikey } of receipts) {
    const result = await request.delete(bucketUrl, {
      headers: { authorization, apikey }, data: { prefixes: [path] }, maxRedirects: 0,
    });
    if (!result.ok()) throw new Error(`Reservation proof cleanup HTTP ${result.status()}`);
  }
}

/** Complete owned-fixture snapshot: supplementation must leave this byte-equivalent. */
export async function snapshotReservationFinancialRows(marker: string, roomId: string) {
  const q = checked(marker, roomId);
  const owner = await reservationFixtureOwner();
  const [snapshot] = await sql<{ snapshot: { headers: unknown[] | null } }>(`WITH owned AS (
    SELECT v.id FROM public.income_expenses v JOIN public.rooms r ON r.id=v.room_id
    WHERE r.id=${q.room} AND r.organization_id='${RESERVATION_DEMO_ORG}' AND r.description=${q.marker}
      AND v.organization_id='${RESERVATION_DEMO_ORG}'
      AND (v.notes=${q.marker} AND v.user_id=${literal(owner)} OR EXISTS(
        SELECT 1 FROM public.reservation_settlement_vouchers sv
        JOIN public.reservation_deposit_settlements st ON st.id=sv.settlement_id
        JOIN public.income_expenses source ON source.id=st.source_voucher_id
        WHERE sv.voucher_id=v.id AND source.organization_id=v.organization_id
          AND source.room_id=r.id AND source.notes=${q.marker} AND source.user_id=${literal(owner)}))
  ), postings AS (SELECT p.id FROM public.income_expense_postings p JOIN owned v ON v.id=p.voucher_id)
  SELECT jsonb_build_object(
    'headers',(SELECT jsonb_agg(to_jsonb(v) ORDER BY v.id) FROM public.income_expenses v JOIN owned o ON o.id=v.id),
    'items',(SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM public.income_expense_items i JOIN owned o ON o.id=i.income_expense_id),
    'postings',(SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM public.income_expense_postings p JOIN postings o ON o.id=p.id),
    'lines',(SELECT jsonb_agg(to_jsonb(l) ORDER BY l.id) FROM public.income_expense_posting_lines l JOIN postings p ON p.id=l.posting_id)
  ) AS snapshot`, true);
  if (!snapshot?.snapshot?.headers?.length) throw new Error('Missing owned voucher snapshot');
  return snapshot.snapshot;
}

/** Test-only cleanup for immutable additions on this exact owned DEMO room. */
export async function cleanupReservationSupplementFixture(marker: string, roomId: string) {
  const q = checked(marker, roomId);
  const owner = await reservationFixtureOwner();
  await sql(`BEGIN; SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='30s';
    CREATE TEMP TABLE _owned_supplements ON COMMIT DROP AS
    SELECT s.id, v.id AS voucher_id FROM public.income_expense_supplements s JOIN public.income_expenses v ON v.id=s.income_expense_id
      JOIN public.rooms r ON r.id=v.room_id
    WHERE r.id=${q.room} AND r.description=${q.marker} AND r.organization_id='${RESERVATION_DEMO_ORG}'
      AND v.organization_id='${RESERVATION_DEMO_ORG}' AND s.organization_id='${RESERVATION_DEMO_ORG}';
    DO $guard$ BEGIN
      IF EXISTS(SELECT 1 FROM public.income_expense_supplements s JOIN _owned_supplements o ON o.id=s.id
        WHERE s.actor_id IS DISTINCT FROM ${literal(owner)}::uuid) THEN RAISE EXCEPTION 'Unrelated supplement actor; refuse cleanup'; END IF;
      IF EXISTS(SELECT 1 FROM _owned_supplements s JOIN public.income_expenses v ON v.id=s.voucher_id
        WHERE NOT (v.notes IS NOT DISTINCT FROM ${q.marker} AND v.user_id IS NOT DISTINCT FROM ${literal(owner)}::uuid)
          AND NOT EXISTS(SELECT 1 FROM public.reservation_settlement_vouchers sv
            JOIN public.reservation_deposit_settlements st ON st.id=sv.settlement_id
            JOIN public.income_expenses source ON source.id=st.source_voucher_id
            WHERE sv.voucher_id=v.id AND source.room_id=${q.room} AND source.notes=${q.marker}
              AND source.organization_id='${RESERVATION_DEMO_ORG}' AND source.user_id=${literal(owner)}::uuid))
        THEN RAISE EXCEPTION 'Unrelated supplement voucher; refuse cleanup'; END IF;
      IF (SELECT count(*) FROM pg_trigger WHERE tgenabled='O' AND
        (tgrelid='public.income_expense_supplements'::regclass AND tgname='ie_supplement_immutable'
         OR tgrelid='app_private.ie_supplement_objects'::regclass AND tgname='ie_supplement_objects_immutable'
         OR tgrelid='app_private.ie_supplement_requests'::regclass AND tgname='ie_supplement_requests_immutable'))<>3
        THEN RAISE EXCEPTION 'Unexpected supplement trigger mode'; END IF;
    END $guard$;
    ALTER TABLE app_private.ie_supplement_requests DISABLE TRIGGER ie_supplement_requests_immutable;
    ALTER TABLE app_private.ie_supplement_objects DISABLE TRIGGER ie_supplement_objects_immutable;
    ALTER TABLE public.income_expense_supplements DISABLE TRIGGER ie_supplement_immutable;
    DELETE FROM app_private.ie_supplement_requests WHERE supplement_id IN(SELECT id FROM _owned_supplements);
    DELETE FROM app_private.ie_supplement_objects WHERE supplement_id IN(SELECT id FROM _owned_supplements);
    DELETE FROM public.income_expense_supplements WHERE id IN(SELECT id FROM _owned_supplements);
    ALTER TABLE app_private.ie_supplement_requests ENABLE TRIGGER ie_supplement_requests_immutable;
    ALTER TABLE app_private.ie_supplement_objects ENABLE TRIGGER ie_supplement_objects_immutable;
    ALTER TABLE public.income_expense_supplements ENABLE TRIGGER ie_supplement_immutable;
    COMMIT;`);
}

// A fresh DEMO room and an actual receipt through the application's writer for
// undated items. No posting/provenance is fabricated or permission changed.
export async function createReservationLiveFixture(marker: string, roomId: string, receiptDaysAgo: 0 | 2 | 'PREVIOUS_MONTH' = 0,
  options: { contractHold?: boolean } = {}): Promise<ReservationLiveFixture> {
  const q = checked(marker, roomId);
  if (![0, 2, 'PREVIOUS_MONTH'].includes(receiptDaysAgo)) throw new Error('Invalid fixture receipt day');
  const owner = await reservationFixtureOwner();
  if (process.env.FLEET_ATTESTED_TEST_SHA && !q.journal) throw new Error('Attested reservation fixture lacks its recovery journal');
  if (q.journal) await writeFile(q.journal,owner,{flag:'wx',mode:0o600});
  const receiptDate = receiptDaysAgo === 'PREVIOUS_MONTH'
    ? `(date_trunc('month',public.org_today_v1('${RESERVATION_DEMO_ORG}'))::date-1)`
    : `public.org_today_v1('${RESERVATION_DEMO_ORG}')-${receiptDaysAgo}`;
  const requestKey = literal('reservation-contract-'+roomId);
  const row = `jsonb_build_object('type','INCOME','name',${q.marker},'building_id',b,'room_id',${q.room},'payer_name',${q.marker},
    'account_id',a,'amount',3000000,'business_result_accounting',false,'notes',${q.marker},'voucher_date',${receiptDate})`;
  const items = `jsonb_build_array(jsonb_build_object('income_expense_type_id',t,'description',${q.marker},'quantity',1,'unit_price',3000000,'accounting_class','DEPOSIT'))`;
  const writer = options.contractHold
    ? `public.create_deposit_income_v1('${RESERVATION_DEMO_ORG}',${requestKey},${row},'[]'::jsonb,'{"channel":"finance","expected_hold":null}'::jsonb)`
    : `public.ie_compat_insert_v2(${row}-'amount',${items})`;
  const customer = options.contractHold ? `INSERT INTO public.customers(id,organization_id,user_id,full_name,phone)
    VALUES(${q.room},'${RESERVATION_DEMO_ORG}',${literal(owner)},${q.marker},${literal('000'+roomId.replace(/[^0-9]/g,'').slice(0,7).padEnd(7,'0'))});` : '';
  await sql(`BEGIN;
SET LOCAL statement_timeout='30s';
SELECT set_config('request.jwt.claim.sub',${literal(owner)},true);
DO $seed$
DECLARE b uuid; a uuid; t uuid; v uuid;
BEGIN
  IF EXISTS(SELECT 1 FROM public.rooms WHERE id=${q.room}) THEN RAISE EXCEPTION 'Fixture room already exists'; END IF;
  SELECT building.id, account.id INTO STRICT b,a
  FROM public.buildings building
  JOIN public.organization_memberships m ON m.organization_id=building.organization_id AND m.user_id=${literal(owner)} AND m.status='ACTIVE' AND m.revoked_at IS NULL
  JOIN public.cashbook_possession_bindings p ON p.membership_id=m.id AND p.organization_id=m.organization_id
    AND p.possession_kind='CUSTODIAN' AND p.valid_from<=now() AND (p.valid_to IS NULL OR p.valid_to>now())
  JOIN public.accounts account ON account.id=p.cashbook_id AND account.organization_id=building.organization_id
  WHERE building.organization_id='${RESERVATION_DEMO_ORG}' AND building.deleted_at IS NULL AND NOT building.is_virtual
    AND account.deleted_at IS NULL AND account.stopped_at IS NULL AND NOT account.is_virtual
    AND EXISTS(SELECT 1 FROM public.list_cashbooks_for_expense_v2() held WHERE held.id=account.id)
    ORDER BY account.id, building.id LIMIT 1;
  SELECT id INTO STRICT t FROM public.income_expense_types
  WHERE organization_id='${RESERVATION_DEMO_ORG}' AND type='income' AND is_deposit
    AND NOT COALESCE(system_only,false) LIMIT 1;
  INSERT INTO public.rooms(id,organization_id,building_id,name,description,rent_price,deposit_amount,status)
  VALUES(${q.room},'${RESERVATION_DEMO_ORG}',b,${literal('E2E-R-'+roomId.slice(0,8))},${q.marker},3000000,3000000,'AVAILABLE');
  ${customer}
  SELECT (${writer}->>'id')::uuid INTO v;
  IF v IS NULL THEN RAISE EXCEPTION 'Receipt was not created'; END IF;
END $seed$;
COMMIT;`);
  const hold = options.contractHold ? `JOIN app_private.deposit_income_requests req ON req.organization_id=v.organization_id
    AND req.actor_id=v.user_id AND req.voucher_id=v.id AND req.request_key=${requestKey}
    JOIN public.room_reservations h ON h.id=req.reservation_id AND h.room_id=r.id AND h.created_by=v.user_id
    AND h.status='HOLD' AND EXISTS(SELECT FROM public.reservation_receipts rr WHERE rr.reservation_id=h.id AND rr.source_voucher_id=v.id)` : '';
  const [fixture] = await sql<ReservationLiveFixture>(`SELECT ${options.contractHold ? 'h.id AS hold_id,h.revision::int AS hold_revision,' : ''}
v.user_id AS owner_id,v.id AS voucher_id,r.id AS room_id,r.name AS room_name,
v.account_id,v.building_id,v.code AS voucher_code,(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text AS today
FROM public.income_expenses v JOIN public.rooms r ON r.id=v.room_id ${hold}
WHERE v.organization_id='${RESERVATION_DEMO_ORG}' AND r.organization_id=v.organization_id AND v.user_id=${literal(owner)}
  AND r.id=${q.room} AND r.description=${q.marker} AND v.notes=${q.marker};`, true);
  if (!fixture) throw new Error('Missing committed DEMO receipt');
  return fixture;
}

export async function inspectReservationReports(fixture: ReservationLiveFixture, date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^[0-9a-f-]{36}$/.test(fixture.building_id) || !/^[0-9a-f-]{36}$/.test(fixture.account_id)) throw new Error('Invalid report fixture scope');
  const day = `${literal(date)}::date`, building = `${literal(fixture.building_id)}::uuid`, account = `${literal(fixture.account_id)}::uuid`;
  // Report authorization locks its organization witness; allow that lock and
  // always roll back this inspection transaction.
  const [result] = await sql<{report: {voucher: {revenue: number; expense: number}; accrual: {revenue: number; expense: number}; cash: {income: number; expense: number}}}>(`BEGIN;
SELECT set_config('request.jwt.claim.sub',${literal(fixture.owner_id)},true);
SET LOCAL ROLE authenticated;
SELECT jsonb_build_object(
  'voucher',(SELECT jsonb_build_object('revenue',COALESCE(sum(revenue),0),'expense',COALESCE(sum(expense),0)) FROM public.business_performance_pnl_v1(p_organization_id=>'${RESERVATION_DEMO_ORG}',p_basis=>'VOUCHER_DATE',p_start_date=>${day},p_end_date=>${day},p_building_ids=>ARRAY[${building}])),
  'accrual',(SELECT jsonb_build_object('revenue',COALESCE(sum(revenue),0),'expense',COALESCE(sum(expense),0)) FROM public.business_performance_pnl_v1(p_organization_id=>'${RESERVATION_DEMO_ORG}',p_basis=>'ACCRUAL',p_start_date=>${day},p_end_date=>${day},p_building_ids=>ARRAY[${building}])),
  'cash',(SELECT jsonb_build_object('income',COALESCE(sum(income),0),'expense',COALESCE(sum(expense),0)) FROM public.cashflow_by_day_v2(p_start=>${day},p_end=>${day},p_building_id=>${building},p_account_id=>${account}))) AS report;
ROLLBACK;`);
  if (!result?.report) throw new Error('Missing authenticated financial report result');
  return result.report;
}

export async function inspectReservationLiveFixture(marker: string, roomId: string) {
  const q = checked(marker, roomId);
  const [row] = await sql<{ cash: number; retained: number; refund: number; effective_paid: number; holding: boolean; room_status: string; source_amount: number; source_pnl: boolean; settlements: number }>(`
WITH source AS (SELECT id,total_amount,business_result_accounting FROM public.income_expenses WHERE organization_id='${RESERVATION_DEMO_ORG}' AND room_id=${q.room} AND notes=${q.marker}),
settlement AS (SELECT s.* FROM public.reservation_deposit_settlements s JOIN source v ON v.id=s.source_voucher_id),
vouchers AS (SELECT id FROM source UNION SELECT sv.voucher_id FROM public.reservation_settlement_vouchers sv JOIN settlement s ON s.id=sv.settlement_id)
SELECT (SELECT COALESCE(sum(l.signed_amount),0) FROM public.income_expense_posting_lines l JOIN public.income_expense_postings p ON p.id=l.posting_id WHERE p.voucher_id IN(SELECT id FROM vouchers))::numeric AS cash,
(SELECT COALESCE(sum(retained_amount),0) FROM settlement)::numeric AS retained,
(SELECT COALESCE(sum(refund_amount),0) FROM settlement)::numeric AS refund,
(SELECT COALESCE(-sum(l.signed_amount),0) FROM public.income_expense_posting_lines l JOIN public.income_expense_postings p ON p.id=l.posting_id JOIN public.reservation_settlement_vouchers sv ON sv.voucher_id=p.voucher_id WHERE sv.kind='REFUND' AND sv.settlement_id IN(SELECT id FROM settlement))::numeric AS effective_paid,
EXISTS(SELECT 1 FROM source WHERE id NOT IN(SELECT source_voucher_id FROM settlement)) AS holding,
(SELECT status FROM public.rooms WHERE id=${q.room}) AS room_status,
(SELECT total_amount FROM source) AS source_amount,(SELECT business_result_accounting FROM source) AS source_pnl,
(SELECT count(*)::int FROM settlement) AS settlements;`, true);
  if (!row) throw new Error('Missing fixture state');
  for (const key of ['cash', 'retained', 'refund', 'effective_paid', 'source_amount'] as const) {
    const amount = Number(row[key]);
    if (!Number.isSafeInteger(amount)) throw new Error(`Invalid fixture money: ${key}`);
    row[key] = amount;
  }
  return row;
}

// Explicitly scoped DEMO teardown. The ownership trigger is restored to its
// original production mode inside the same transaction; schema is unchanged at
// commit. Retain append-only canonical/audit events as other fleet helpers do.
export async function cleanupReservationLiveFixture(marker: string, roomId: string, dryRun = false, options: { contractHold?: boolean } = {}) {
  const q = checked(marker, roomId);
  const owner = await reservationFixtureOwner();
  if (q.journal) {
    const registered = await readFile(q.journal,'utf8').catch(error => {
      if ((error as NodeJS.ErrnoException).code==='ENOENT') return null;
      throw error;
    });
    if (registered===null) return;
    if (registered!==owner) throw new Error('Reservation actor differs from its TEST recovery journal');
  }
  const proof = literal(proofPattern(owner,roomId));
  const contractHold = options.contractHold ? `DO $hold$ DECLARE h uuid; v uuid; BEGIN
    IF NOT EXISTS(SELECT FROM _reservation_fixture_rooms) THEN
      IF EXISTS(SELECT FROM public.customers WHERE id=${q.room}) THEN RAISE EXCEPTION 'Room missing for fixture customer'; END IF;
      RETURN;
    END IF;
    SELECT h0.id,v0.id INTO STRICT h,v FROM app_private.deposit_income_requests req
      JOIN public.room_reservations h0 ON h0.id=req.reservation_id AND h0.organization_id=req.organization_id
      JOIN public.income_expenses v0 ON v0.id=req.voucher_id AND v0.room_id=h0.room_id AND v0.organization_id=h0.organization_id
      JOIN public.customers c ON c.id=h0.room_id AND c.organization_id=h0.organization_id AND c.user_id=req.actor_id AND c.full_name=${q.marker}
      WHERE h0.room_id=${q.room} AND h0.created_by=req.actor_id AND h0.converted_contract_id IS NULL AND v0.notes=${q.marker}
        AND req.organization_id='${RESERVATION_DEMO_ORG}' AND req.actor_id=${literal(owner)} AND v0.user_id=req.actor_id
        AND req.request_key=${literal('reservation-contract-'+roomId)};
    IF EXISTS(SELECT FROM public.room_reservations WHERE room_id=${q.room} AND id<>h)
      OR EXISTS(SELECT FROM public.room_next_claims WHERE reservation_id=h AND (room_id<>${q.room} OR organization_id<>'${RESERVATION_DEMO_ORG}' OR consumed_contract_id IS NOT NULL))
      OR EXISTS(SELECT FROM public.reservation_receipts rr WHERE rr.reservation_id=h AND
        (rr.source_voucher_id<>v OR rr.organization_id<>'${RESERVATION_DEMO_ORG}' OR rr.created_by<>${literal(owner)}
         OR NOT EXISTS(SELECT FROM public.income_expense_items i WHERE i.id=rr.source_item_id AND i.income_expense_id=v)))
      OR EXISTS(SELECT FROM app_private.room_reservation_history WHERE reservation_id=h AND actor_id<>${literal(owner)})
      THEN RAISE EXCEPTION 'Unrelated contract reservation data'; END IF;
    IF (SELECT count(*) FROM pg_trigger WHERE tgenabled='O' AND NOT tgisinternal AND
      (tgrelid='public.reservation_receipts'::regclass AND tgname='reservation_receipts_immutable'
       OR tgrelid='app_private.room_reservation_history'::regclass AND tgname='room_reservation_history_immutable'))<>2
      THEN RAISE EXCEPTION 'Unexpected contract reservation trigger mode'; END IF;
    SET LOCAL session_replication_role=replica;
    DELETE FROM app_private.room_reservation_history WHERE reservation_id=h AND actor_id=${literal(owner)};
    DELETE FROM public.reservation_receipts WHERE reservation_id=h AND source_voucher_id=v AND created_by=${literal(owner)};
    SET LOCAL session_replication_role=origin;
    DELETE FROM app_private.deposit_income_requests WHERE request_key=${literal('reservation-contract-'+roomId)}
      AND actor_id=${literal(owner)} AND organization_id='${RESERVATION_DEMO_ORG}' AND voucher_id=v AND reservation_id=h;
    DELETE FROM public.room_next_claims WHERE reservation_id=h AND room_id=${q.room} AND organization_id='${RESERVATION_DEMO_ORG}';
    DELETE FROM public.room_reservations WHERE id=h AND room_id=${q.room} AND created_by=${literal(owner)} AND organization_id='${RESERVATION_DEMO_ORG}';
    DELETE FROM public.customers WHERE id=${q.room} AND organization_id='${RESERVATION_DEMO_ORG}' AND user_id=${literal(owner)} AND full_name=${q.marker};
    IF EXISTS(SELECT FROM public.customers WHERE id=${q.room}) OR EXISTS(SELECT FROM public.room_reservations WHERE id=h)
      THEN RAISE EXCEPTION 'Contract reservation fixture remains'; END IF;
  END $hold$;` : '';
  await sql(`BEGIN;
SET LOCAL statement_timeout='30s';
SET LOCAL lock_timeout='5s';
CREATE TEMP TABLE _reservation_fixture_rooms ON COMMIT DROP AS SELECT id FROM public.rooms
WHERE id=${q.room} AND organization_id='${RESERVATION_DEMO_ORG}' AND description=${q.marker};
CREATE TEMP TABLE _reservation_fixture_settlements ON COMMIT DROP AS SELECT s.id FROM public.reservation_deposit_settlements s
JOIN public.income_expenses v ON v.id=s.source_voucher_id WHERE v.room_id IN(SELECT id FROM _reservation_fixture_rooms) AND v.notes=${q.marker};
CREATE TEMP TABLE _reservation_fixture_vouchers ON COMMIT DROP AS
SELECT id FROM public.income_expenses WHERE room_id IN(SELECT id FROM _reservation_fixture_rooms) AND notes=${q.marker}
UNION SELECT voucher_id FROM public.reservation_settlement_vouchers WHERE settlement_id IN(SELECT id FROM _reservation_fixture_settlements);
CREATE TEMP TABLE _reservation_fixture_postings ON COMMIT DROP AS SELECT id FROM public.income_expense_postings WHERE voucher_id IN(SELECT id FROM _reservation_fixture_vouchers);
DO $guard$ BEGIN
IF EXISTS(SELECT 1 FROM public.income_expenses WHERE id IN(SELECT id FROM _reservation_fixture_vouchers) AND (organization_id IS DISTINCT FROM '${RESERVATION_DEMO_ORG}'::uuid OR contract_id IS NOT NULL OR invoice_id IS NOT NULL))
 OR EXISTS(SELECT 1 FROM public.income_expenses WHERE room_id IN(SELECT id FROM _reservation_fixture_rooms)
   AND notes=${q.marker} AND user_id IS DISTINCT FROM ${literal(owner)}::uuid)
 OR EXISTS(SELECT 1 FROM public.reservation_deposit_settlements WHERE id IN(SELECT id FROM _reservation_fixture_settlements)
   AND (organization_id IS DISTINCT FROM '${RESERVATION_DEMO_ORG}'::uuid OR created_by IS DISTINCT FROM ${literal(owner)}::uuid))
 OR EXISTS(SELECT 1 FROM public.income_expenses WHERE room_id IN(SELECT id FROM _reservation_fixture_rooms) AND id NOT IN(SELECT id FROM _reservation_fixture_vouchers))
 OR EXISTS(SELECT 1 FROM public.contracts WHERE room_id IN(SELECT id FROM _reservation_fixture_rooms)) THEN RAISE EXCEPTION 'Fixture acquired unrelated data; refuse cleanup'; END IF;
END $guard$;
${contractHold}
SET LOCAL session_replication_role=replica;
DO $ownership$ DECLARE original_mode "char"; BEGIN
  SELECT tgenabled INTO STRICT original_mode FROM pg_catalog.pg_trigger
    WHERE tgrelid='app_private.income_expense_flow_ownership'::regclass AND tgname='a00_flow_ownership_immutable' AND NOT tgisinternal;
  IF original_mode NOT IN ('O','A') THEN RAISE EXCEPTION 'Unexpected ownership trigger mode'; END IF;
  IF EXISTS(SELECT 1 FROM app_private.income_expense_flow_ownership
    WHERE income_expense_id IN(SELECT id FROM _reservation_fixture_vouchers) AND organization_id='${RESERVATION_DEMO_ORG}') THEN
    IF original_mode='A' THEN ALTER TABLE app_private.income_expense_flow_ownership DISABLE TRIGGER a00_flow_ownership_immutable; END IF;
    DELETE FROM app_private.income_expense_flow_ownership WHERE income_expense_id IN(SELECT id FROM _reservation_fixture_vouchers)
      AND organization_id='${RESERVATION_DEMO_ORG}';
    IF original_mode='A' THEN ALTER TABLE app_private.income_expense_flow_ownership ENABLE ALWAYS TRIGGER a00_flow_ownership_immutable; END IF;
  END IF;
  IF (SELECT tgenabled FROM pg_catalog.pg_trigger WHERE tgrelid='app_private.income_expense_flow_ownership'::regclass
      AND tgname='a00_flow_ownership_immutable') IS DISTINCT FROM original_mode THEN RAISE EXCEPTION 'Ownership trigger was not restored'; END IF;
END $ownership$;
DELETE FROM app_private.reservation_refund_operations WHERE settlement_id IN(SELECT id FROM _reservation_fixture_settlements);
DELETE FROM app_private.reservation_settlement_write_tokens WHERE settlement_id IN(SELECT id FROM _reservation_fixture_settlements);
DELETE FROM public.reservation_settlement_vouchers WHERE settlement_id IN(SELECT id FROM _reservation_fixture_settlements);
DELETE FROM public.reservation_deposit_settlements WHERE id IN(SELECT id FROM _reservation_fixture_settlements);
DELETE FROM public.income_expense_posting_evidence WHERE posting_id IN(SELECT id FROM _reservation_fixture_postings);
DELETE FROM public.income_expense_posting_lines WHERE posting_id IN(SELECT id FROM _reservation_fixture_postings);
DELETE FROM public.income_expense_postings WHERE id IN(SELECT id FROM _reservation_fixture_postings);
DELETE FROM public.reservation_hold_deadlines WHERE income_expense_id IN(SELECT id FROM _reservation_fixture_vouchers);
DELETE FROM public.income_expense_items WHERE income_expense_id IN(SELECT id FROM _reservation_fixture_vouchers);
DELETE FROM public.approval_requests WHERE subject_type='INCOME_EXPENSE' AND subject_id IN(SELECT id FROM _reservation_fixture_vouchers) AND organization_id='${RESERVATION_DEMO_ORG}';
DELETE FROM public.income_expenses WHERE id IN(SELECT id FROM _reservation_fixture_vouchers);
DELETE FROM public.room_price_history WHERE room_id IN(SELECT id FROM _reservation_fixture_rooms);
DELETE FROM public.rooms WHERE id IN(SELECT id FROM _reservation_fixture_rooms);
SET LOCAL session_replication_role=origin;
-- Storage HTTP deletion removes the file; its private organization link is
-- retained separately. Remove only this fixture's deleted DEMO upload link.
DELETE FROM app_private.storage_object_links l
WHERE l.bucket_id='income-expense-attachments' AND l.owner_user_id=${literal(owner)}
  AND (l.organization_id='${RESERVATION_DEMO_ORG}' OR l.organization_id IS NULL)
  AND l.object_name ~ ${proof}
  AND NOT EXISTS(SELECT 1 FROM storage.objects o WHERE o.bucket_id=l.bucket_id AND o.name=l.object_name);
DO $verify$ DECLARE k record; leftover boolean; BEGIN
  IF EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='income-expense-attachments' AND name ~ ${proof})
    OR EXISTS(SELECT 1 FROM app_private.storage_object_links WHERE bucket_id='income-expense-attachments' AND object_name ~ ${proof})
    THEN RAISE EXCEPTION 'Reservation proof object or ownership link remains'; END IF;
  -- Every incoming FK to a removed identity must be clear, even when a future
  -- writer adds another child table unknown to the explicit deletion list.
  FOR k IN SELECT n.nspname,c.relname,a.attname,parent.relname AS parent_name
    FROM pg_constraint fk JOIN pg_class c ON c.oid=fk.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    JOIN pg_class parent ON parent.oid=fk.confrelid
    JOIN LATERAL unnest(fk.conkey,fk.confkey) keys(child,parent) ON true
    JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=keys.child
    JOIN pg_attribute pa ON pa.attrelid=parent.oid AND pa.attnum=keys.parent AND pa.attname='id'
    WHERE fk.contype='f' AND fk.confrelid IN('public.rooms'::regclass,'public.income_expenses'::regclass,'public.reservation_deposit_settlements'::regclass,'public.income_expense_postings'::regclass)
  LOOP
    EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I.%I WHERE %I IN(SELECT id FROM %I))',k.nspname,k.relname,k.attname,
      CASE k.parent_name WHEN 'rooms' THEN '_reservation_fixture_rooms' WHEN 'income_expenses' THEN '_reservation_fixture_vouchers' WHEN 'income_expense_postings' THEN '_reservation_fixture_postings' ELSE '_reservation_fixture_settlements' END) INTO leftover;
    IF leftover THEN RAISE EXCEPTION 'Cleanup left FK in %.%',k.nspname,k.relname; END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM public.rooms WHERE id=${q.room}) OR EXISTS(SELECT 1 FROM public.income_expenses WHERE notes=${q.marker}) THEN RAISE EXCEPTION 'Fixture remains'; END IF;
END $verify$;
${dryRun ? 'ROLLBACK' : 'COMMIT'};`);
  if (!dryRun && q.journal) await rm(q.journal,{force:true});
}
