import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';
import { commissionNeedsReconciliation } from '../test-env/financial-browser-room.mjs';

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
