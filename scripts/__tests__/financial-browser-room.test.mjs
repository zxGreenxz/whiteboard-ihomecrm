import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';
import { commissionNeedsReconciliation } from '../test-env/financial-browser-room.mjs';
import { deleteAccountingFixtureRows } from '../../.e2e-fleet/specs/accounting-admin';

it('restores each accounting ownership trigger mode and respects other guards when deleting a fixture', async () => {
  const db = new PGlite();
  const table = 'app_private.income_expense_flow_ownership';
  const trigger = 'a00_flow_ownership_immutable';
  const modes = { O: 'ENABLE', A: 'ENABLE ALWAYS', R: 'ENABLE REPLICA', D: 'DISABLE' };
  const cleanup = deleteAccountingFixtureRows(table);
  const actualMode = async () => (await db.query(
    'SELECT tgenabled FROM pg_trigger WHERE tgrelid=$1::regclass AND tgname=$2', [table, trigger]
  )).rows[0]?.tgenabled;
  try {
    await db.exec(`
      CREATE SCHEMA app_private;
      CREATE TABLE app_private.income_expense_flow_ownership(income_expense_id integer PRIMARY KEY);
      CREATE TEMP TABLE _e2e_vouchers(id integer PRIMARY KEY);
      INSERT INTO _e2e_vouchers VALUES (1);
      CREATE FUNCTION reject_change() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'blocked by guard'; END$$;
      CREATE TRIGGER a00_flow_ownership_immutable BEFORE DELETE ON app_private.income_expense_flow_ownership
        FOR EACH ROW EXECUTE FUNCTION reject_change();
      CREATE TRIGGER a01_other_guard BEFORE DELETE ON app_private.income_expense_flow_ownership
        FOR EACH ROW WHEN (OLD.income_expense_id=1 AND current_setting('fixture.fail',true)='yes') EXECUTE FUNCTION reject_change();
      INSERT INTO app_private.income_expense_flow_ownership VALUES (2);
    `);
    for (const [mode, option] of Object.entries(modes)) {
      await db.exec(`ALTER TABLE ${table} ${option} TRIGGER ${trigger}; INSERT INTO ${table} VALUES (1);`);
      await db.exec("BEGIN; SET LOCAL fixture.fail='yes';");
      await expect(db.exec(cleanup)).rejects.toThrow('blocked by guard');
      await db.exec('ROLLBACK');
      expect(await actualMode()).toBe(mode);
      expect((await db.query(`SELECT count(*)::int AS count FROM ${table}`)).rows[0].count).toBe(2);
      await db.exec(cleanup);
      expect(await actualMode()).toBe(mode);
      expect((await db.query(`SELECT income_expense_id FROM ${table}`)).rows).toEqual([{income_expense_id: 2}]);
    }
  } finally {
    await db.close();
  }
});

it('keeps the TEST lease for an approved commission or a nonzero balance on either cashbook', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE TABLE contracts (id text, room_id text);
      CREATE TABLE income_expenses (id text, room_id text, contract_id text, organization_id text,
        commission_kind text, system_source text, deleted_at timestamptz, approval_status text);
      CREATE TABLE income_expense_postings (id text, voucher_id text);
      CREATE TABLE income_expense_posting_lines (posting_id text, account_id text, signed_amount numeric);
      INSERT INTO contracts VALUES ('contract','own-room');
      INSERT INTO income_expenses VALUES ('voucher',null,'contract','demo','broker',null,null,'UNAPPROVED'),
        ('other','other-room',null,'demo','sale',null,null,'APPROVED'),
        ('settlement',null,'contract','demo',null,'termination.refund',null,'APPROVED');
    `);
    const check = async () => (await db.query('SELECT (' + commissionNeedsReconciliation('own-room', 'demo') + ') AS keep')).rows[0].keep;
    expect(await check()).toBe(false);
    await db.exec("UPDATE income_expenses SET approval_status='APPROVED' WHERE id='voucher'");
    expect(await check()).toBe(true);
    await db.exec("UPDATE income_expenses SET commission_kind=null, system_source='contract.commission' WHERE id='voucher'");
    expect(await check()).toBe(true);
    await db.exec(`
      UPDATE income_expenses SET approval_status='CANCELLED' WHERE id='voucher';
      INSERT INTO income_expense_postings VALUES ('payment','voucher'),('reversal','voucher');
      INSERT INTO income_expense_posting_lines VALUES ('payment','a',-1000),('reversal','b',1000);
    `);
    expect(await check()).toBe(true);
    await db.exec("UPDATE income_expense_posting_lines SET account_id='a' WHERE posting_id='reversal'");
    expect(await check()).toBe(false);
  } finally {
    await db.close();
  }
});
