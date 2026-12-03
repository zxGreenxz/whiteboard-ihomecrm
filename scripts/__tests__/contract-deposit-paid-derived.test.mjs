import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { localCluster } from '../../infra/hermes-broker/crm-shared-read-sql-fixture.mjs';
import { extractFunctionDefinitions, splitSqlStatements } from '../network-center-function-bodies.mjs';

const functionName = 'public.contract_deposit_paid_derived';
const signature = /\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.contract_deposit_paid_derived\s*\(\s*(?:IN\s+)?(?:\w+\s+)?uuid\s*\)/i;

function depositFunction(sql) {
  if (!signature.test(sql)) return undefined;
  return splitSqlStatements(sql).findLast(statement => signature.test(statement) &&
    extractFunctionDefinitions(statement).some(definition => definition.qualifiedName === functionName));
}

function latestDepositFunction() {
  const directory = 'supabase/migrations';
  for (const file of readdirSync(directory).filter(name => name.endsWith('.sql')).sort().reverse()) {
    const definition = depositFunction(readFileSync(join(directory, file), 'utf8'));
    if (definition) return definition;
  }
  throw new Error(`Missing migration defining ${functionName}(uuid)`);
}

const beforeSql = readFileSync('src/lib/__tests__/fixtures/exit-support-before.sql', 'utf8');
let cluster;

beforeAll(async () => {
  cluster = await localCluster({ diagnostic: message => console.info(message) });
  await cluster.pool.query(`
    CREATE TABLE public.income_expenses (
      id uuid PRIMARY KEY, contract_id uuid, type text, approval_status text, deleted_at timestamptz
    );
    CREATE TABLE public.contract_deposit_links (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), contract_id uuid NOT NULL,
      income_expense_id uuid NOT NULL UNIQUE REFERENCES public.income_expenses
    );
    CREATE TABLE public.income_expense_items (
      income_expense_id uuid REFERENCES public.income_expenses, accounting_class text,
      amount numeric, unit_price numeric, quantity numeric
    );
    INSERT INTO public.income_expenses
      SELECT md5(voucher)::uuid, md5(contract)::uuid, direction, approval, deleted_at::timestamptz
      FROM (VALUES
        ('direct-income', 'direct', 'INCOME', 'APPROVED', NULL),
        ('direct-expense', 'direct', 'EXPENSE', 'APPROVED', NULL),
        ('link-only', NULL, 'INCOME', 'APPROVED', NULL),
        ('both-links', 'overlap', 'INCOME', 'APPROVED', NULL),
        ('cross-link', 'origin', 'INCOME', 'APPROVED', NULL),
        ('negative', 'floor', 'EXPENSE', 'APPROVED', NULL),
        ('pending', 'filtered', 'INCOME', 'UNAPPROVED', NULL),
        ('cancelled', NULL, 'INCOME', 'CANCELLED', NULL),
        ('removed', 'filtered', 'INCOME', 'APPROVED', '2026-01-01'),
        ('ordinary', 'filtered', 'INCOME', 'APPROVED', NULL),
        ('missing-amounts', 'null-amounts', 'INCOME', 'APPROVED', NULL),
        ('unassigned', NULL, 'INCOME', 'APPROVED', NULL)
      ) AS data(voucher, contract, direction, approval, deleted_at);
    INSERT INTO public.contract_deposit_links(contract_id, income_expense_id)
      SELECT md5(contract)::uuid, md5(voucher)::uuid
      FROM (VALUES ('linked', 'link-only'), ('overlap', 'both-links'),
        ('destination', 'cross-link'), ('filtered', 'cancelled')) AS data(contract, voucher);
    INSERT INTO public.income_expense_items
      SELECT md5(voucher)::uuid, kind, amount, unit_price, quantity
      FROM (VALUES
        ('direct-income', 'DEPOSIT', 100.00, 99, 3),
        ('direct-expense', 'DEPOSIT', NULL, 12.50, 2),
        ('link-only', 'DEPOSIT', 47.25, NULL, NULL),
        ('both-links', 'DEPOSIT', 25, NULL, NULL),
        ('both-links', 'DEPOSIT', 25, NULL, NULL),
        ('both-links', 'PNL', 999, NULL, NULL),
        ('cross-link', 'DEPOSIT', 13, NULL, NULL),
        ('negative', 'DEPOSIT', 999, NULL, NULL),
        ('pending', 'DEPOSIT', 999, NULL, NULL),
        ('cancelled', 'DEPOSIT', 999, NULL, NULL),
        ('removed', 'DEPOSIT', 999, NULL, NULL),
        ('ordinary', 'PNL', 999, NULL, NULL),
        ('missing-amounts', 'DEPOSIT', NULL, 90, NULL),
        ('missing-amounts', 'DEPOSIT', NULL, NULL, 2),
        ('unassigned', 'DEPOSIT', 777, NULL, NULL)
      ) AS data(voucher, kind, amount, unit_price, quantity);
  `);
  const originalFunction = depositFunction(beforeSql);
  expect(originalFunction).toBeDefined();
  await cluster.pool.query(originalFunction);
}, 30_000);

afterAll(async () => {
  if (cluster) {
    try { await cluster.pool.end(); } finally { cluster.cleanup(); }
  }
}, 30_000);

it('preserves the deployed deposit total for each direct, linked and filtered voucher', async () => {
  const cases = [
    ['direct', '75.00'], ['linked', '47.25'], ['overlap', '50.00'],
    ['origin', '13.00'], ['destination', '13.00'], ['floor', '0.00'],
    ['filtered', '0.00'], ['null-amounts', '0.00'], ['no-vouchers', '0.00'], [null, '0.00'],
  ];
  const totals = async () => (await cluster.pool.query(`
    SELECT name, public.contract_deposit_paid_derived(md5(name)::uuid)::text AS paid
    FROM unnest($1::text[]) WITH ORDINALITY AS subjects(name, position) ORDER BY position
  `, [cases.map(([name]) => name)])).rows.map(({ name, paid }) => [name, paid]);

  expect(await totals()).toEqual(cases);
  await cluster.pool.query(latestDepositFunction());
  expect(await totals()).toEqual(cases);
});
