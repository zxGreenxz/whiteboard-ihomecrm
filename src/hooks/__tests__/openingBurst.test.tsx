// @vitest-environment jsdom
//
// Mở một màn nặng không được gửi hai lệnh giống hệt nhau, và các lệnh cùng loại phải gộp (đo 22–23/12/2026: 40 trên
// 114 lệnh trùng). Mỗi ca dưới đây dựng đúng nhóm hook mà màn thật mở cùng lúc rồi đếm lệnh gửi tới server giả.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

const db = vi.hoisted(() => ({
  calls: [] as string[],
  tables: {} as Record<string, Record<string, unknown>[]>,
  rpc: {} as Record<string, unknown>,
  userId: async (): Promise<string | null> => 'u1',
}));
vi.mock('@/integrations/supabase/client', () => {
  const settle = (key: string, data: unknown) => {
    db.calls.push(key);
    return Promise.resolve({ data, error: null, count: null });
  };
  return { supabase: {
    rpc: (name: string, args?: unknown) => {
      const answer = settle(`rpc ${name} ${JSON.stringify(args ?? {})}`, typeof db.rpc[name] === 'function'
        ? (db.rpc[name] as (a: unknown) => unknown)(args) : db.rpc[name]);
      return Object.assign(answer, { setHeader: () => answer, abortSignal: () => answer });
    },
    from: (table: string) => {
      const ops: string[] = [];
      let rows = db.tables[table] ?? [];
      let single = false;
      const chain: Record<string, unknown> = {
        then: (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) =>
          settle(`${table} ${ops.join(' ')}`, single ? rows[0] ?? null : rows).then(resolve, reject),
      };
      for (const op of ['select', 'eq', 'in', 'is', 'order', 'single', 'setHeader']) {
        chain[op] = (...args: unknown[]) => {
          ops.push(`${op}(${args.map((a) => String(a).replace(/\s+/g, '')).join(',')})`);
          if (op === 'single') single = true;
          if (op === 'eq') rows = rows.filter((r) => r[args[0] as string] === args[1]);
          if (op === 'in') rows = rows.filter((r) => (args[1] as unknown[]).includes(r[args[0] as string]));
          return chain;
        };
      }
      return chain;
    },
  } };
});
vi.mock('@/lib/authSession', () => ({
  getSessionUser: async () => ({ id: 'u1' }), getSessionUserId: () => db.userId(),
}));
vi.mock('@/contexts/OrganizationContext', () => ({
  useOrganization: () => ({ selectedOrganizationId: 'org-1', isLoading: false }),
}));

import { useFaMonthlyPnl, readMonthlyPnlAccrual } from '@/hooks/useFinancialAnalysis';
import { useFirstInvoiceDetails, useInvoiceRentPeriods } from '@/hooks/useInvoices';
import { useInvoiceTotalsByIds } from '@/hooks/useInvoiceTotalsByIds';
import { useHiddenInReportTypes, useIncomeExpenseTypeCategories, useIncomeExpenseTypes } from '@/hooks/useIncomeExpenseTypes';
import { useMySpendOrganizations } from '@/hooks/useSpendEngine';
import { readScopedPermissions, useMyPermissions } from '@/hooks/useMyPermissions';
import { useIsSuperAdmin } from '@/hooks/useIsAdmin';
import { openingDirectory } from '@/lib/openingReads';

const mount = <T,>(hook: () => T) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 60_000 } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return { client, ...renderHook(hook, { wrapper }) };
};
const duplicates = () => db.calls.filter((call, i) => db.calls.indexOf(call) !== i);
const touching = (what: string) => db.calls.filter((call) => call.includes(what));

beforeEach(() => { db.calls = []; db.tables = {}; db.rpc = {}; db.userId = async () => 'u1'; openingDirectory.forget(); });

describe('hoá đơn của báo cáo', () => {
  const invoice = (id: string, extra: Record<string, unknown> = {}) => ({
    id, total_amount: 5_000_000, paid_amount: 2_000_000, remaining_amount: 3_000_000, kind: 'MONTHLY', billing_month: '2026-11',
    notes: null, issue_date: '2026-11-01',
    contract: { id: 'c1', start_billing_date: '2026-11-10', total_deposit: 4_000_000, deposit_paid: 4_000_000 },
    invoice_items: [{ type: 'RENT', description: 'Tiền phòng', from_date: '2026-11-10', to_date: '2026-11-30', amount: 5_000_000 }], ...extra,
  });
  const useAll = () => ({
    totals: useInvoiceTotalsByIds(['i2', 'i1']), first: useFirstInvoiceDetails(['i1', 'i2']), rent: useInvoiceRentPeriods(['i1', 'i2', 'i1']),
  });

  it('ba hook cùng danh sách ⇒ một lệnh, kết quả giống hệt khi từng hook đọc riêng', async () => {
    db.tables.invoices = [invoice('i1'), invoice('i2', { total_amount: 7, invoice_items: [] })];
    const together = mount(useAll);
    await waitFor(() => expect(Object.values(together.result.current).every((q) => q.isSuccess)).toBe(true));
    expect(touching('invoices ')).toHaveLength(1);

    for (const [name, hook] of [['totals', () => useInvoiceTotalsByIds(['i1', 'i2'])], ['first', () => useFirstInvoiceDetails(['i1', 'i2'])],
      ['rent', () => useInvoiceRentPeriods(['i1', 'i2'])]] as const) {
      db.calls = [];
      const alone = mount<{ isSuccess: boolean; data: unknown }>(hook);
      await waitFor(() => expect(alone.result.current.isSuccess).toBe(true));
      expect(alone.result.current.data).toEqual(together.result.current[name].data);
      // Đứng một mình thì chỉ xin đúng cột của nó.
      expect(touching('invoices ')).toHaveLength(1);
      expect(touching('total_deposit').length).toBe(name === 'first' ? 1 : 0);
    }
  });

  it('danh sách khác nhau thì không gộp', async () => {
    db.tables.invoices = [invoice('i1'), invoice('i2')];
    const { result } = mount(() => ({ a: useInvoiceTotalsByIds(['i1']), b: useFirstInvoiceDetails(['i2']) }));
    await waitFor(() => expect(result.current.a.isSuccess && result.current.b.isSuccess).toBe(true));
    expect(touching('invoices ')).toHaveLength(2);
    expect([...result.current.a.data!.keys()]).toEqual(['i1']);
  });
});

describe('engine dồn tích', () => {
  const months = ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11'];
  const engine = ({ p_start_date, p_end_date }: { p_start_date: string; p_end_date: string }) => months
    .filter((m) => `${m}-01` >= p_start_date.slice(0, 8) + '01' && `${m}-01` <= p_end_date)
    .map((m, i) => ({ month: `${m}-01`, building_id: 'b1', building_name: 'Toà A', is_virtual: false, revenue: 100 + i, expense: i, net: 100 }));

  it('một tháng nằm trong sáu tháng ⇒ một lệnh; mỗi nơi nhận đúng khoảng của mình', async () => {
    db.rpc.fa_monthly_pnl_accrual = engine;
    const { result } = mount(() => useFaMonthlyPnl('2026-06-01', '2026-11-30', ['b1'], true));
    const month = await readMonthlyPnlAccrual('2026-11-01', '2026-11-30', ['b1']);
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(touching('fa_monthly_pnl_accrual')).toEqual([
      'rpc fa_monthly_pnl_accrual {"p_start_date":"2026-06-01","p_end_date":"2026-11-30","p_building_ids":["b1"]}']);
    expect(month.map((r) => r.month)).toEqual(['2026-11-01']);
    expect(result.current.data!.map((r) => r.month.slice(0, 7))).toEqual(months);
  });

  it('khác toà hoặc hai khoảng không lồng nhau thì mỗi nơi một lệnh đúng khoảng', async () => {
    db.rpc.fa_monthly_pnl_accrual = engine;
    const [a, b, c] = await Promise.all([
      readMonthlyPnlAccrual('2026-10-01', '2026-10-31', ['b1']), readMonthlyPnlAccrual('2026-11-01', '2026-11-30', ['b1']),
      readMonthlyPnlAccrual('2026-10-01', '2026-11-30', ['b2']),
    ]);
    expect(touching('fa_monthly_pnl_accrual')).toHaveLength(3);
    expect([a, b, c].map((rows) => rows.map((r) => r.month.slice(5, 7)))).toEqual([['10'], ['11'], ['10', '11']]);
  });
});

describe('danh mục loại thu chi', () => {
  const type = (id: string, side: string, extra: Record<string, unknown> = {}) => ({
    id, name: id, type: side, category: `Nhóm ${side}`, organization_id: 'org-1', user_id: 'u1', created_at: '2026-01-01', hide_in_report: false, ...extra,
  });
  const useScreen = () => ({
    income: useIncomeExpenseTypes('income'), expense: useIncomeExpenseTypes('expense'), all: useIncomeExpenseTypes(),
    categories: useIncomeExpenseTypeCategories('expense'), hidden: useHiddenInReportTypes(), orgs: useMySpendOrganizations(),
  });

  it('mở Thu chi: một lệnh danh mục, một lệnh công ty; mỗi hook vẫn đúng phần của mình', async () => {
    db.rpc.my_org_ids = ['org-1'];
    db.tables.organizations = [{ id: 'org-1', name: 'Công ty A' }];
    db.tables.income_expense_types = [
      type('Tiền phòng', 'income'), type('Điện', 'expense', { hide_in_report: true }), type('Nước', 'expense', { category: null }),
      type('Của công ty khác', 'expense', { organization_id: 'org-2', category: 'Nhóm lạ' }),
    ];
    const { result, client } = mount(useScreen);
    await waitFor(() => expect(Object.values(result.current).every((q) => q.isSuccess)).toBe(true));
    expect(duplicates()).toEqual([]);
    expect(touching('income_expense_types ')).toHaveLength(1);
    expect(touching('rpc my_org_ids')).toHaveLength(1);
    expect(result.current.income.data!.map((r) => r.id)).toEqual(['Tiền phòng']);
    expect(result.current.expense.data!.map((r) => r.id)).toEqual(['Điện', 'Nước']);
    expect(result.current.all.data).toHaveLength(3);
    expect(result.current.categories.data).toEqual(['Nhóm expense']);
    expect(result.current.hidden.data).toEqual([{ id: 'Điện', name: 'Điện' }]);

    // Sửa danh mục (mutation làm mới khoá "income-expense-types") ⇒ mọi hook thấy ngay, vẫn một lệnh.
    db.calls = [];
    db.tables.income_expense_types = [...db.tables.income_expense_types, type('Rác', 'expense', { hide_in_report: true })];
    await client.invalidateQueries({ queryKey: ['income-expense-types'] });
    await waitFor(() => expect(result.current.expense.data!.map((r) => r.id)).toEqual(['Điện', 'Nước', 'Rác']));
    expect(result.current.hidden.data!.map((r) => r.id)).toEqual(['Điện', 'Rác']);
    expect(touching('income_expense_types ')).toHaveLength(1);
  });
});

describe('quyền của công ty đang chọn', () => {
  it('phép đối chiếu dùng lại câu vừa hỏi; quyền bị đánh dấu cũ thì hỏi lại', async () => {
    db.rpc.get_my_permissions_v2 = { contracts: { view: { org_wide: true } } };
    const { result, client } = mount(() => useMyPermissions());
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(await readScopedPermissions(client, 'org-1', 15_000)).toEqual({ contracts: { view: { org_wide: true } } });
    expect(touching('get_my_permissions')).toHaveLength(1);

    db.rpc.get_my_permissions_v2 = { contracts: { view: { org_wide: false } } };
    await client.invalidateQueries({ queryKey: ['my-permissions'], refetchType: 'none' });
    expect(await readScopedPermissions(client, 'org-1', 15_000)).toEqual({ contracts: { view: { org_wide: false } } });
    // Công ty khác không bao giờ nhận câu trả lời của công ty này.
    db.rpc.get_my_permissions_v2 = { contracts: {} };
    expect(await readScopedPermissions(client, 'org-2', 15_000)).toEqual({ contracts: {} });
  });
});

describe('cờ super admin lúc mở app', () => {
  const asked = async () => {
    const { result } = mount(() => useIsSuperAdmin());
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    return { value: result.current.data, calls: touching('rpc is_super_admin').length };
  };
  const directory = (payload: unknown) => openingDirectory.remember('u1', Promise.resolve(payload));

  it('gói danh bạ của đúng người đã có cờ thì không hỏi thêm', async () => {
    db.rpc.is_super_admin = false;
    directory({ user_id: 'u1', is_super: true });
    expect(await asked()).toEqual({ value: true, calls: 0 });
  });

  it.each<[string, () => void]>([
    ['chưa đọc danh bạ', () => undefined],
    ['danh bạ của người khác', () => directory({ user_id: 'u2', is_super: true })],
    ['gói thiếu cờ', () => directory({ user_id: 'u1' })],
    ['đọc danh bạ lỗi', () => openingDirectory.remember('u1', new Promise((_resolve, reject) => { setTimeout(() => reject(new Error('mất mạng')), 5); }))],
    ['không đọc được phiên đăng nhập', () => { directory({ user_id: 'u1', is_super: true }); db.userId = () => Promise.reject(new Error('phiên hỏng')); }],
  ])('%s: hỏi thẳng máy chủ', async (_name, arrange) => {
    db.rpc.is_super_admin = false;
    arrange();
    expect(await asked()).toEqual({ value: false, calls: 1 });
  });
});
