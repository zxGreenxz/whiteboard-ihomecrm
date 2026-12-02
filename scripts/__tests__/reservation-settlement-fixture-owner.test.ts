import type { APIRequestContext, Request } from '@playwright/test';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { uploadToken } from '../../src/lib/evidenceUpload';
import { cleanupReservationLiveFixture, createReservationLiveFixture, removeReservationProofUploads, reservationProofLocation, reservationProofSignedUrl, snapshotReservationFinancialRows } from '../../.e2e-fleet/specs/reservation-settlement-admin';

const owner = '11111111-2222-4333-8444-555555555555';
const room = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const marker = `[E2E-RESERVATION:${room}]`;
const origin = 'https://hzulujxgonszuleqticb.supabase.co';
const bucket = '/storage/v1/object/income-expense-attachments';
function upload(url: string, finished = async (): Promise<Error | null> => null): Request {
  return { url: () => url, method: () => 'POST', response: async () => ({ finished }),
    allHeaders: async () => ({ authorization: 'synthetic', apikey: 'synthetic' }) } as unknown as Request;
}
const query = vi.hoisted(() => vi.fn());
vi.mock('../../.e2e-fleet/support/test-project-sql', () => ({
  queryTestFixture: query, testPublicApi: () => ({ url: origin }),
}));
vi.mock('../../.e2e-fleet/specs/auth', () => ({ USERS: { chunha: 'fixture-owner@example.invalid' } }));

beforeEach(() => {
  query.mockReset();
  vi.stubEnv('FLEET_RESERVATION_LIVE', '1');
  vi.stubEnv('FLEET_USER_ID_CHUNHA', owner);
  vi.stubEnv('FLEET_EMAIL_CHUNHA', 'fixture-owner@example.invalid');
});
afterEach(() => vi.unstubAllEnvs());

it('uses the verified DEMO owner for the receipt and refuses a mismatched CI identity before writing', async () => {
  query.mockResolvedValueOnce([{ id: room }]);
  await expect(createReservationLiveFixture(marker,room)).rejects.toThrow('owner must match');
  expect(query).toHaveBeenCalledTimes(1);
  expect(query).toHaveBeenCalledWith(expect.stringContaining("u.email='fixture-owner@example.invalid'"),true);
  query.mockResolvedValueOnce([{ id: owner }]).mockResolvedValueOnce([]).mockResolvedValueOnce([{ owner_id: owner }]);
  expect((await createReservationLiveFixture(marker,room)).owner_id).toBe(owner);
  expect(query).toHaveBeenCalledWith(expect.stringContaining(`set_config('request.jwt.claim.sub','${owner}',true)`),false);
});

it('rejects a missing voucher snapshot', async () => {
  query.mockResolvedValueOnce([{ id: owner }]).mockResolvedValueOnce([{ snapshot: { headers: null } }]);
  await expect(snapshotReservationFinancialRows(marker,room)).rejects.toThrow('Missing owned voucher');
});

it('records the exact TEST room and marker before writing, and clears the record only after a verified commit', async () => {
  const directory = await mkdtemp(join(tmpdir(),'reservation-journal-'));
  vi.stubEnv('FLEET_RESERVATION_JOURNAL',directory);
  try {
    vi.stubEnv('FLEET_RESERVATION_OWNER_ID',room);
    query.mockResolvedValueOnce([{id:owner}]);
    await expect(createReservationLiveFixture(marker,room)).rejects.toThrow('TEST lease owner');
    expect(await readdir(directory)).toEqual([]);
    vi.stubEnv('FLEET_RESERVATION_OWNER_ID',owner);
    query.mockResolvedValueOnce([{id:owner}]).mockRejectedValueOnce(new Error('unconfirmed write'));
    await expect(createReservationLiveFixture(marker,room)).rejects.toThrow('unconfirmed write');
    expect(await readdir(directory)).toEqual([room+'.'+room]);
    expect(await readFile(join(directory,room+'.'+room),'utf8')).toBe(owner);
    vi.stubEnv('FLEET_RESERVATION_OWNER_ID',room);
    vi.stubEnv('FLEET_USER_ID_CHUNHA',room);
    query.mockResolvedValueOnce([{id:room}]);
    await expect(cleanupReservationLiveFixture(marker,room)).rejects.toThrow('TEST recovery journal');
    expect(await readdir(directory)).toEqual([room+'.'+room]);
    vi.stubEnv('FLEET_USER_ID_CHUNHA',owner);
    vi.stubEnv('FLEET_RESERVATION_OWNER_ID',owner);
    query.mockResolvedValueOnce([{id:owner}]).mockResolvedValueOnce([]);
    await cleanupReservationLiveFixture(marker,room,true);
    expect(await readdir(directory)).toEqual([room+'.'+room]);
    query.mockResolvedValueOnce([{id:owner}]).mockRejectedValueOnce(new Error('proof object remains'));
    await expect(cleanupReservationLiveFixture(marker,room)).rejects.toThrow('proof object remains');
    expect(await readdir(directory)).toEqual([room+'.'+room]);
    query.mockResolvedValueOnce([{id:owner}]).mockResolvedValueOnce([]);
    await cleanupReservationLiveFixture(marker,room);
    expect(await readdir(directory)).toEqual([]);
  } finally { await rm(directory,{recursive:true,force:true}); }
});

it('preserves the exact ownership trigger mode and foreign reservation rows on commit, rollback and failure', async () => {
  const db = new PGlite();
  const org = 'dddd0000-0000-4000-8000-000000000001';
  const voucher = 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee', other = 'cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  try {
    await db.exec(`CREATE SCHEMA app_private; CREATE SCHEMA storage;
      CREATE TABLE rooms(id uuid PRIMARY KEY,organization_id uuid,description text);
      CREATE TABLE income_expenses(id uuid PRIMARY KEY,organization_id uuid,user_id uuid,room_id uuid,notes text,contract_id uuid,invoice_id uuid);
      CREATE TABLE contracts(room_id uuid);
      CREATE TABLE reservation_deposit_settlements(id uuid PRIMARY KEY,organization_id uuid,created_by uuid,source_voucher_id uuid);
      CREATE TABLE reservation_settlement_vouchers(voucher_id uuid,settlement_id uuid);
      CREATE TABLE income_expense_postings(id uuid PRIMARY KEY,voucher_id uuid);
      CREATE TABLE app_private.income_expense_flow_ownership(income_expense_id uuid REFERENCES income_expenses(id),organization_id uuid);
      CREATE FUNCTION app_private.immutable() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'immutable'; END$$;
      CREATE TRIGGER a00_flow_ownership_immutable BEFORE DELETE ON app_private.income_expense_flow_ownership
        FOR EACH ROW EXECUTE FUNCTION app_private.immutable();
      CREATE TABLE app_private.reservation_refund_operations(settlement_id uuid);
      CREATE TABLE app_private.reservation_settlement_write_tokens(settlement_id uuid);
      CREATE TABLE income_expense_posting_evidence(posting_id uuid); CREATE TABLE income_expense_posting_lines(posting_id uuid);
      CREATE TABLE reservation_hold_deadlines(income_expense_id uuid); CREATE TABLE income_expense_items(income_expense_id uuid);
      CREATE TABLE approval_requests(subject_type text,subject_id uuid,organization_id uuid); CREATE TABLE room_price_history(room_id uuid);
      CREATE TABLE storage.objects(bucket_id text,name text);
      CREATE TABLE app_private.storage_object_links(bucket_id text,object_name text,organization_id uuid,owner_user_id uuid);`);
    await db.query('INSERT INTO income_expenses(id) VALUES($1)',[other]);
    await db.query('INSERT INTO app_private.income_expense_flow_ownership VALUES($1,$2)',[other,org]);
    query.mockImplementation(async (statement:string,readOnly:boolean) => {
      if (readOnly) return [{id:owner}];
      try { await db.exec(statement); } catch(error) { await db.exec('ROLLBACK'); throw error; }
      return [];
    });
    const mode = async () => (await db.query<{tgenabled:string}>(`SELECT tgenabled FROM pg_trigger WHERE tgname='a00_flow_ownership_immutable'`)).rows[0].tgenabled;
    const remaining = async () => (await db.query<{id:string}>('SELECT income_expense_id AS id FROM app_private.income_expense_flow_ownership ORDER BY id')).rows.map(row=>row.id);
    for (const [original,enable] of [['O','ENABLE'],['A','ENABLE ALWAYS']]) {
      await db.exec(`ALTER TABLE app_private.income_expense_flow_ownership ${enable} TRIGGER a00_flow_ownership_immutable`);
      await db.query('INSERT INTO rooms VALUES($1,$2,$3)',[room,org,marker]);
      await db.query('INSERT INTO income_expenses(id,organization_id,user_id,room_id,notes) VALUES($1,$2,$3,$4,$5)',[voucher,org,owner,room,marker]);
      await db.query('INSERT INTO app_private.income_expense_flow_ownership VALUES($1,$2)',[voucher,org]);
      await cleanupReservationLiveFixture(marker,room,true);
      expect(await mode()).toBe(original); expect(await remaining()).toEqual([voucher,other]);
      await db.query('INSERT INTO storage.objects VALUES($1,$2)',['income-expense-attachments',owner+'/123-abc456-e2e-reservation-proof-'+room+'.png']);
      await expect(cleanupReservationLiveFixture(marker,room)).rejects.toThrow('proof object');
      expect(await mode()).toBe(original); expect(await remaining()).toEqual([voucher,other]);
      await db.exec('DELETE FROM storage.objects');
      await cleanupReservationLiveFixture(marker,room);
      expect(await mode()).toBe(original); expect(await remaining()).toEqual([other]);
    }
    await db.exec('ALTER TABLE app_private.income_expense_flow_ownership DISABLE TRIGGER a00_flow_ownership_immutable');
    await expect(cleanupReservationLiveFixture(marker,room)).rejects.toThrow('Unexpected ownership trigger mode');
    expect(await mode()).toBe('D'); expect(await remaining()).toEqual([other]);
  } finally {await db.close();}
});

it('refuses the default DEMO owner when an attested CI run lacks its disposable actor', async () => {
  vi.stubEnv('CI', 'true');
  vi.stubEnv('FLEET_ATTESTED_TEST_SHA', 'a'.repeat(40));
  vi.stubEnv('FLEET_USER_ID_CHUNHA', '');
  await expect(createReservationLiveFixture(marker,room)).rejects.toThrow('provisioned TEST browser owner');
  expect(query).not.toHaveBeenCalled();
});

it('removes only the actor’s exact TEST evidence and supplement names', async () => {
  const del = vi.fn().mockResolvedValue({ ok: () => true });
  const request = { delete: del } as unknown as APIRequestContext;
  const prefix = `123-${uploadToken()}-e2e-reservation-proof-`;
  const path = `${owner}/${prefix}${room}`;
  query.mockResolvedValue([{ id: owner }]);
  for (const url of [
    `https://foreign.example${bucket}/${path}.png`,
    `${origin}${bucket}/${room}/${prefix}${room}.png`,
    `${origin}${bucket}/${owner}/${prefix}${owner}.png`,
    `${origin}${bucket}/${owner}/123-e2e-reservation-proof-${room}.png`,
    `${origin}${bucket}/${owner}/123-12345-e2e-reservation-proof-${room}.png`,
    `${origin}${bucket}/${path}-supp.png.backup`,
  ]) await expect(removeReservationProofUploads(request,marker,room,[upload(`${origin}${bucket}/${path}.png`),upload(url)])).rejects.toThrow();
  expect(del).not.toHaveBeenCalled();
  await removeReservationProofUploads(request,marker,room,[upload(`${origin}${bucket}/${path}.png`),upload(`${origin}${bucket}/${path}-supp.png`)]);
  expect(del.mock.calls.map(([,options]) => options.data.prefixes)).toEqual([[`${path}.png`],[`${path}-supp.png`]]);
});

it('keeps all proof files when an in-flight upload finishes with an uncertain outcome', async () => {
  query.mockResolvedValue([{ id: owner }]);
  let finish!: (outcome: Error | null) => void;
  const pending = new Promise<Error | null>(resolve => { finish = resolve; });
  const wait = vi.fn(() => pending), del = vi.fn();
  const path = `${origin}${bucket}/${owner}/123-${uploadToken()}-e2e-reservation-proof-${room}`;
  const removal = removeReservationProofUploads({delete:del} as unknown as APIRequestContext, marker, room,
    [upload(path+'.png'), upload(path+'-supp.png',wait)]);
  await vi.waitFor(() => expect(wait).toHaveBeenCalledOnce());
  expect(del).not.toHaveBeenCalled();
  finish(new Error('synthetic network interruption'));
  await expect(removal).rejects.toThrow('outcome is unconfirmed');
  expect(del).not.toHaveBeenCalled();
});

it('derives every Storage request from the same TEST proof and checks the signed download path', () => {
  const path = `${owner}/123-${uploadToken()}-e2e-reservation-proof-${room}-supp.png`;
  const proof = reservationProofLocation(upload(`${origin}${bucket}/${path}`),owner,room);
  const relative = '/object/sign/income-expense-attachments/'+path;
  expect(proof).toEqual({path, bucketUrl:origin+bucket, objectUrl:origin+bucket+'/'+path, signUrl:origin+'/storage/v1'+relative});
  expect(reservationProofSignedUrl(proof.signUrl,relative+'?token=synthetic')).toBe(proof.signUrl+'?token=synthetic');
  for (const returned of ['https://foreign.example'+relative+'?token=synthetic',relative.replace(room,owner)+'?token=synthetic',relative]) {
    expect(() => reservationProofSignedUrl(proof.signUrl,returned)).toThrow();
  }
  expect(() => reservationProofSignedUrl(proof.signUrl.replace(origin,'https://foreign.example'),relative+'?token=synthetic')).toThrow();
});
