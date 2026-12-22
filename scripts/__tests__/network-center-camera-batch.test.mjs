import test from 'node:test';
import assert from 'node:assert/strict';
import { runCameraProof } from '../test-network-center-camera-disposable.mjs';

// The unmutated run (migration twice + both SQL proofs) belongs to network-center-camera.test.mjs. Each case here
// breaks one guarantee of the batch function and expects the batch proof to name it.
const replaceOnce = (sql, from, to) => {
  if (sql.split(from).length !== 2) throw new Error(`Mutation anchor not found exactly once: ${from}`);
  return sql.replace(from, to);
};

test('batch proof detects one bad recorder taking the whole batch down', async () => {
  await assert.rejects(runCameraProof({ batchMutation: (sql) => replaceOnce(
    sql, "outcome := jsonb_build_object('accepted', false, 'code', SQLSTATE);", 'RAISE;',
  ) }), /canceling statement due to lock timeout/);
});

test('batch proof detects later items overtaking a failed one of the same recorder', async () => {
  await assert.rejects(runCameraProof({ batchMutation: (sql) => replaceOnce(
    sql, 'IF recorder IS NOT NULL THEN failed := failed || recorder; END IF;', '',
  ) }), /batch did not hold a recorder behind its failure/);
});

test('batch proof detects a revoked credential reported as one recorder failure', async () => {
  await assert.rejects(runCameraProof({ batchMutation: (sql) => replaceOnce(
    sql, 'WHEN invalid_authorization_specification THEN RAISE;', '',
  ) }), /batch survived a revoked credential/);
});

test('batch proof detects recorders taken in the order sent instead of one fixed order', async () => {
  await assert.rejects(runCameraProof({ batchMutation: (sql) => replaceOnce(
    sql, 'ORDER BY lower(i.value ->> \'recorderId\') COLLATE "C", i.position', 'ORDER BY i.position',
  ) }), /batch did not take recorders in one fixed order/);
});

test('batch migration refuses to finish with a wider EXECUTE grant', async () => {
  await assert.rejects(runCameraProof({ batchMutation: (sql) => replaceOnce(
    sql, 'jsonb) TO service_role;', 'jsonb) TO service_role, authenticated;',
  ) }), /lệch SECURITY/);
});
