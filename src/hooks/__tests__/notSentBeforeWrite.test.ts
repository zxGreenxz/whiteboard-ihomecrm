// @vitest-environment jsdom
// Codex soát bản sửa lỗi iPhone (28/12/2026): trình duyệt nói cùng một câu khi mất mạng ở lệnh ĐỌC hay lệnh GHI, nên mất mạng ở
// bước đọc TRƯỚC lệnh ghi đầu tiên bị coi là «chưa rõ đã lưu hay chưa» và form khoá lại, dù chưa có gì được gửi.
// Mỗi hàng là một luồng có form khoá khi kết quả chưa rõ. Kiểm cả hai chiều:
//   - hỏng ở bước đọc: nói «Chưa gửi lệnh», không lệnh ghi nào đi, form không khoá;
//   - hỏng ở chính lệnh ghi: vẫn là chưa rõ, tuyệt đối không được nói là chưa gửi.
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hasUnconfirmedResponse } from '@/lib/operationOutcome';

type Row = Record<string, unknown>;
const io = vi.hoisted(() => ({
  rows: {} as Record<string, Record<string, unknown>[]>,
  rpc: {} as Record<string, unknown>,
  /** Nơi hỏng: tên bảng hoặc hàm chỉ đọc; thêm đuôi «:ghi» cho lệnh ghi. */
  fail: {} as Record<string, unknown>,
  writes: [] as string[],
  sessionError: null as unknown,
}));

vi.mock('@tanstack/react-query', async original => ({
  ...(await original<typeof import('@tanstack/react-query')>()),
  useMutation: (config: { mutationFn: unknown }) => ({ ...config, mutateAsync: config.mutationFn }),
  useQuery: (config: unknown) => config,
  useQueryClient: () => ({ invalidateQueries: vi.fn(), setQueryData: vi.fn(), getQueryData: vi.fn() }),
}));
vi.mock('@/integrations/supabase/client', () => {
  const settle = (target: string, data: unknown) => target in io.fail ? { data: null, error: io.fail[target] } : { data, error: null };
  const from = (table: string) => {
    let write = false;
    const done = (one: boolean) => {
      if (write) io.writes.push(table);
      const rows = io.rows[table] ?? [];
      return settle(write ? `${table}:ghi` : table, one ? rows[0] ?? null : rows);
    };
    const chain: Record<string, unknown> = {};
    for (const name of ['select', 'eq', 'neq', 'in', 'is', 'not', 'or', 'order', 'limit', 'gte', 'lte', 'abortSignal', 'retry']) chain[name] = () => chain;
    for (const name of ['insert', 'update', 'upsert', 'delete']) chain[name] = () => { write = true; return chain; };
    chain.single = async () => done(true);
    chain.maybeSingle = async () => done(true);
    chain.then = (ok: (value: unknown) => unknown, no: (reason: unknown) => unknown) => Promise.resolve(done(false)).then(ok, no);
    return chain;
  };
  return { supabase: {
    from,
    rpc: async (name: string) => {
      if (name.startsWith('quote_')) return settle(name, io.rpc[name]);
      io.writes.push(name);
      return settle(`${name}:ghi`, io.rpc[name]);
    },
    auth: { getSession: async () => ({ data: { session: io.sessionError ? null : { access_token: 'the' } }, error: io.sessionError }) },
  } };
});
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org-a' }) }));
vi.mock('@/lib/authSession', () => ({ getSessionUser: async () => ({ id: 'nguoi-dung', email: 'a@example.test', user_metadata: {} }), getSessionUserId: async () => 'nguoi-dung' }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }), toast: vi.fn() }));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() }) }));

/** Đúng đối tượng máy khách Supabase trả trên iPhone khi mất mạng: không phải `TypeError`, không có mã. */
const IPHONE_LOST = { message: 'TypeError: Load failed', details: 'TypeError: Load failed', hint: '', code: '' };
const DENIED = { message: 'permission denied', details: null, hint: null, code: '42501' };

const run = (hook: () => unknown, input: unknown) => {
  const { result } = renderHook(() => hook());
  return (result.current as { mutateAsync: (value: unknown) => Promise<unknown> }).mutateAsync(input);
};
const invoiceForm = (extra: Row = {}) => ({
  building_id: 'toa-1', room_id: 'phong-1', contract_id: 'hop-dong-1', billing_month: '2026-12-01', issue_date: '2026-12-01', due_date: '2026-12-05',
  items: [{ type: 'RENT', description: 'Tiền phòng', unit_price: 1000, quantity: 1, coefficient: 1, sort_order: 0 }], ...extra,
});
const supported = invoiceForm({ rent_support_context: { version: 1, expected_plan_revision: 1, manual_discount_amount: '0', request_id: '11111111-1111-4111-8111-111111111111' } });
const batch = { type: 'EXPENSE', shared_name: 'Đợt thử', account_id: '', voucher_date: '2026-12-28', items: [{ building_id: 'toa-1', income_expense_type_id: 'muc-1', unit_price: 1000, quantity: 1 }] };
const maintenance = { payerName: 'Thợ', voucherDate: '2026-12-28', accountId: null, lines: [{ buildingId: 'toa-1', subtype: 'ml', amount: 1000 }] };
const meter = { building_id: 'toa-1', room_id: 'phong-1', meter_type: 'ELECTRICITY', code: 'CT-1', initial_reading: 0 };

type Flow = { name: string; operation: string; reads: string[]; write: string; send: () => Promise<unknown> };
const flows: Flow[] = [
  { name: 'sửa hoá đơn', operation: 'sửa hoá đơn', reads: ['invoices'], write: 'update_invoice_v1',
    send: async () => run((await import('../useInvoices')).useUpdateInvoice, { id: 'hoa-don-1', formData: invoiceForm() }) },
  { name: 'tạo hoá đơn có hỗ trợ tiền thuê', operation: 'tạo hoá đơn', reads: ['quote_contract_rent_support_v1'], write: 'create_invoice_v1',
    send: async () => run((await import('../useInvoices')).useCreateInvoice, supported) },
  { name: 'tạo phiếu theo đợt', operation: 'tạo đợt phiếu', reads: ['income_expense_types'], write: 'income_expense_batches',
    send: async () => run((await import('../income-expenses/batch')).useCreateIncomeExpenseBatch, batch) },
  { name: 'tạo đợt bảo trì', operation: 'tạo đợt bảo trì', reads: ['buildings', 'income_expense_types'], write: 'income_expense_batches',
    send: async () => run(() => maintenanceHook!('2026-12'), maintenance) },
  { name: 'tạo công tơ', operation: 'tạo công tơ', reads: ['services'], write: 'meters',
    send: async () => run((await import('../useMeters')).useCreateMeter, meter) },
  { name: 'sửa công tơ', operation: 'cập nhật công tơ', reads: ['services'], write: 'meters',
    send: async () => run((await import('../useMeters')).useUpdateMeter, { id: 'cong-to-1', updates: meter }) },
  { name: 'lưu quy tắc thưởng', operation: 'lưu quy tắc thưởng', reads: ['salary_bonus_rules'], write: 'salary_bonus_rules',
    send: async () => run((await import('../useSalaryConfig')).useSaveBonusRules, {}) },
  { name: 'xoá khách hàng', operation: 'xoá khách hàng', reads: ['customers', 'contract_customers', 'contracts'], write: 'soft_delete_customer',
    send: async () => run((await import('../useCustomers')).useDeleteCustomer, 'khach-1') },
];
let maintenanceHook: ((period: string) => unknown) | undefined;
const failureOf = (task: Promise<unknown>) => task.then(() => { throw new Error('Lẽ ra phải báo lỗi'); }, (reason: unknown) => reason as { message: string; outcome?: string; notSent?: boolean });

beforeEach(async () => {
  maintenanceHook = (await import('../useMaintenanceBatch')).useCreateMaintenanceBatch;
  localStorage.clear();
  io.writes.length = 0; io.fail = {}; io.sessionError = null;
  io.rows = {
    invoices: [{ status: 'DRAFT', paid_amount: 0, deleted_at: null, adjustment_revision: null, rent_support_plan_revision: null }],
    income_expense_types: [{ id: 'muc-1', name: 'Vệ sinh máy lạnh', is_deposit: false, archived_at: null }],
    buildings: [{ id: 'toa-1', organization_id: 'org-a' }],
    services: [{ id: 'dich-vu-1' }],
    salary_bonus_rules: [{ id: 'quy-tac-1', rules: {} }],
    customers: [{ id: 'khach-1', deleted_at: null }],
    contract_customers: [{ contract_id: 'hop-dong-1' }],
    contracts: [],
  };
  io.rpc = { quote_contract_rent_support_v1: { invoice_support: '0', agreed_amount: '0', plan_revision: 1, billing_month: '2026-12-01', quote_hash: 'dau', state: 'READY' } };
});
afterEach(() => { vi.unstubAllGlobals(); });

describe.each(flows)('$name', flow => {
  it.each(flow.reads)('mất mạng lúc đọc «%s»: chưa gửi gì, nói rõ là chưa gửi và không khoá', async read => {
    io.fail = { [read]: IPHONE_LOST };
    const error = await failureOf(flow.send());
    expect(error).toMatchObject({ notSent: true, outcome: 'failure' });
    expect(error.message).toContain(`Chưa gửi lệnh ${flow.operation}`);
    expect(hasUnconfirmedResponse(error)).toBe(false);
    expect(io.writes).toEqual([]);
  });

  it.each(flow.reads)('bị từ chối rõ lúc đọc «%s»: giữ nguyên lời từ chối, không đổi thành chuyện mạng', async read => {
    io.fail = { [read]: DENIED };
    expect(await failureOf(flow.send())).toMatchObject({ code: '42501' });
    expect(io.writes).toEqual([]);
  });

  it('mất mạng ở chính lệnh ghi: vẫn là chưa rõ kết quả, không nói là chưa gửi', async () => {
    io.fail = { [`${flow.write}:ghi`]: IPHONE_LOST };
    const error = await failureOf(flow.send());
    expect(io.writes).toContain(flow.write);
    expect(error.notSent).toBeUndefined();
    expect(hasUnconfirmedResponse(error)).toBe(true);
  });
});

describe('chạy lại tác vụ lương', () => {
  const send = async () => run((await import('../salary-v5/useSalaryV5Admin')).useV5RunJob, 'nightly');
  it('mất mạng lúc lấy phiên đăng nhập: chưa gọi tác vụ', async () => {
    const call = vi.fn(); vi.stubGlobal('fetch', call);
    io.sessionError = Object.assign(new Error('Load failed'), { name: 'AuthRetryableFetchError', status: 0 });
    const error = await failureOf(send());
    expect(error).toMatchObject({ notSent: true, outcome: 'failure' });
    expect(error.message).toContain('Chưa gửi lệnh chạy tác vụ');
    expect(call).not.toHaveBeenCalled();
  });
  it('mất mạng ở chính lần gọi: vẫn là chưa rõ', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Load failed')));
    const error = await failureOf(send());
    expect(error.notSent).toBeUndefined();
    expect(hasUnconfirmedResponse(error)).toBe(true);
  });
});
