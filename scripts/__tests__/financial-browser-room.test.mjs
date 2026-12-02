import { PGlite } from '@electric-sql/pglite';
import { expect, it, vi } from 'vitest';
import { commissionNeedsReconciliation } from '../test-env/financial-browser-room.mjs';
import { getAccountingPreflight } from '../../.e2e-fleet/specs/accounting-admin';

it('rejects financial browser runs outside a private TEST organization before reading or writing fixtures', async () => {
  vi.stubEnv('TEST_ENV_ONLY', '1');
  vi.stubEnv('TEST_SUPABASE_REF', 'hzulujxgonszuleqticb');
  try {
    for (const org of ['', 'dddd0000-0000-4000-8000-000000000001']) {
      vi.stubEnv('FLEET_CI_ACCOUNTING_ORG', org);
      vi.stubEnv('FLEET_CI_FINANCE_ORG_ID', org);
      await expect(getAccountingPreflight(1, 1)).rejects.toThrow('tổ chức riêng trên TEST');
    }
  } finally {
    vi.unstubAllEnvs();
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
