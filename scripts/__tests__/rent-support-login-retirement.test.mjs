import assert from 'node:assert/strict';
import { test } from 'vitest';
import { retireRentSupportLogin } from '../test-env/rent-support-browser-fixture.mjs';

const retired = { login: false, sessions: false, membership: false };
const unexpected = () => { throw new Error('Unexpected fixture operation'); };

test('a lost signup response retains the marker until its actor is identified', async () => {
  await assert.rejects(retireRentSupportLogin({ userId: null, matches: [], creationPending: true, retire: unexpected, readAccess: unexpected }), /Unconfirmed TEST signup/);
  await assert.rejects(retireRentSupportLogin({ userId: 'original', matches: [{ id: 'another' }], retire: unexpected, readAccess: unexpected }), assert.AssertionError);
});

test('a lost retirement response is settled only by reading back the exact identity', async () => {
  const calls = [];
  const args = { userId: null, matches: [{ id: 'owned' }], creationPending: true,
    retire: async id => { calls.push('retire '+id); throw Error('HTTP 504'); },
    readAccess: id => { calls.push('verify '+id); return retired; } };
  await retireRentSupportLogin(args);
  assert.deepEqual(calls, ['retire owned', 'verify owned']);
  for (const field of Object.keys(retired)) {
    await assert.rejects(retireRentSupportLogin({ ...args, readAccess: () => ({ ...retired, [field]: true }) }), /retirement is unconfirmed/);
  }
});

test('an anonymized email still requires verification of the recorded user ID', async () => {
  await retireRentSupportLogin({ userId: 'owned', matches: [], retire: unexpected,
    readAccess: id => { assert.equal(id,'owned'); return retired; } });
  await retireRentSupportLogin({ userId: null, matches: [], creationPending: false, retire: unexpected, readAccess: unexpected });
});
