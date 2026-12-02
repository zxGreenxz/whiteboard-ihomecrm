import type { APIRequestContext, Request } from '@playwright/test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createReservationLiveFixture, removeReservationProofUploads, reservationProofLocation, reservationProofSignedUrl, snapshotReservationFinancialRows } from '../../.e2e-fleet/specs/reservation-settlement-admin';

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
  const path = `${owner}/123-e2e-reservation-proof-${room}`;
  query.mockResolvedValue([{ id: owner }]);
  for (const url of [
    `https://foreign.example${bucket}/${path}.png`,
    `${origin}${bucket}/${room}/123-e2e-reservation-proof-${room}.png`,
    `${origin}${bucket}/${owner}/123-e2e-reservation-proof-${owner}.png`,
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
  const path = `${origin}${bucket}/${owner}/123-e2e-reservation-proof-${room}`;
  const removal = removeReservationProofUploads({delete:del} as unknown as APIRequestContext, marker, room,
    [upload(path+'.png'), upload(path+'-supp.png',wait)]);
  await vi.waitFor(() => expect(wait).toHaveBeenCalledOnce());
  expect(del).not.toHaveBeenCalled();
  finish(new Error('synthetic network interruption'));
  await expect(removal).rejects.toThrow('outcome is unconfirmed');
  expect(del).not.toHaveBeenCalled();
});

it('derives every Storage request from the same TEST proof and checks the signed download path', () => {
  const path = `${owner}/123-e2e-reservation-proof-${room}-supp.png`;
  const proof = reservationProofLocation(upload(`${origin}${bucket}/${path}`),owner,room);
  const relative = '/object/sign/income-expense-attachments/'+path;
  expect(proof).toEqual({path, bucketUrl:origin+bucket, objectUrl:origin+bucket+'/'+path, signUrl:origin+'/storage/v1'+relative});
  expect(reservationProofSignedUrl(proof.signUrl,relative+'?token=synthetic')).toBe(proof.signUrl+'?token=synthetic');
  for (const returned of ['https://foreign.example'+relative+'?token=synthetic',relative.replace(room,owner)+'?token=synthetic',relative]) {
    expect(() => reservationProofSignedUrl(proof.signUrl,returned)).toThrow();
  }
  expect(() => reservationProofSignedUrl(proof.signUrl.replace(origin,'https://foreign.example'),relative+'?token=synthetic')).toThrow();
});
