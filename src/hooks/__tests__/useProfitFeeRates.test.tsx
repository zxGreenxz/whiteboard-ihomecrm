// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { computeFixedFeeChecks } from '@/lib/profitReportChecks';
import type { AccrualReportRow } from '../useAccrualReport';
import type { PermissionsMap } from '../useMyPermissions';
import { readFeeEvidence, useProfitFeeRates } from '../useProfitFeeRates';

const h = vi.hoisted(() => ({
  permissions: {} as PermissionsMap, actor: 'actor', selected: '',
  select: vi.fn(), load: vi.fn(),
}));
vi.mock('../useAuth', () => ({ useAuth: () => ({ isSuccess: true, data: { id: h.actor } }) }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: h.selected }) }));
vi.mock('../useMyPermissions', () => ({
  myPermissionsQuery: (org: string) => ({ queryKey: ['permissions', org], queryFn: async () => h.permissions }),
}));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: () => {
  const query = {
    select: (fields: string) => { h.select(fields); return query; },
    in: () => query, eq: () => query, is: () => query, abortSignal: () => h.load(),
  };
  return query;
} } }));

const key = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
const [org, building, voucher, meter, book] = [1,2,3,4,5].map(key);
const scope = { org_wide: false, building_ids: [building] };
const permission = { income_expenses: { view: scope }, cashbooks: { view: { ...scope, cashbook_ids: [book] } } };
const original: AccrualReportRow = {
  voucherId: voucher, organizationId: org, buildingId: building, buildingName: 'A', voucherName: 'Điện',
  voucherDate: '2026-12-01', roomId: null, roomName: null, category: 'Điện', typeId: 'electric', typeName: 'Điện',
  itemId: key(8), startDate: null, endDate: null, expense: 900, income: 0, invoiceId: null, approvalStatus: 'APPROVED',
  countsInBusinessResult: true, countedInProfit: true,
};
const raw = {
  id: voucher, organization_id: org, building_id: building, approval_status: 'APPROVED', review_state: null,
  updated_at: '2026-12-01', posting_status: 'POSTED', posting_mode: 'CASHBOOK', account_id: book,
  book: {id:book,organization_id:org,is_virtual:false},
  meter: {id:meter,organization_id:org,building_id:building,utility_type:'ELECTRIC'},
};
function read(over: Record<string,unknown> = {}, perms: PermissionsMap = permission) {
  return readFeeEvidence([{...raw,...over}], org, new Map([[voucher,original]]), perms).get(voucher);
}

describe('trạng thái qua sổ và công tơ theo đúng phạm vi', () => {
  it('đã duyệt vẫn có thể chưa chi hoặc chỉ ghi nhận nội bộ', () => {
    expect(read()).toMatchObject({cashState:'PAID',utilityAccountId:meter,utilityType:'ELECTRIC'});
    expect(read({posting_status:'UNPOSTED'})?.cashState).toBe('UNPAID');
    expect(read({posting_status:'REVERSED'})?.cashState).toBe('UNPAID');
    expect(read({book:{...raw.book,is_virtual:true}})?.cashState).toBe('INTERNAL');
    expect(read({posting_status:'NOT_APPLICABLE'})?.cashState).toBe('INTERNAL');
  });
  it('thiếu quyền, sổ bị ẩn, sai công ty hoặc không rõ mã ghi sổ đều là chưa xác minh', () => {
    expect(read({}, {cashbooks:{view:true}})?.cashState).toBeNull();
    expect(read({}, {cashbooks:{view:{...scope,cashbook_ids:[key(6)]}}})?.cashState).toBeNull();
    expect(read({book:null})?.cashState).toBeNull();
    expect(read({book:{...raw.book,organization_id:key(99)}})?.cashState).toBeNull();
    expect(read({posting_status:'UNKNOWN'})?.cashState).toBeNull();
    expect(read({meter:{...raw.meter,building_id:key(77)}})?.utilityAccountId).toBeNull();
    expect(read({meter:{...raw.meter,organization_id:key(88)}})?.utilityAccountId).toBeNull();
  });
  it('không trộn phiếu vừa đổi trạng thái, ngoài tòa hoặc ngoài công ty', () => {
    expect(() => read({approval_status:'UNAPPROVED'})).toThrow(/thay đổi/);
    expect(() => read({organization_id:key(99)})).toThrow(/thay đổi/);
    expect(() => read({building_id:key(77)})).toThrow(/thay đổi/);
    expect(() => read({id:key(77)})).toThrow(/thay đổi/);
  });
});

function mount() {
  const client = new QueryClient({defaultOptions:{queries:{retry:false}}});
  const wrapper = ({children}:{children:ReactNode}) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook(() => useProfitFeeRates('2026-12-01',true,[{buildingId:building,feeCategory:'dien',defaultAmount:900}],
    org,{rows:[original],expenseTypes:[{id:'electric',fee_category:'dien'}]}),{wrapper});
}

describe('nguồn chứng từ bổ sung độc lập với số kế toán', () => {
  beforeEach(() => {
    h.permissions=permission;
    h.selected=org;
    h.select.mockClear();
    h.load.mockReset().mockResolvedValue({data:[raw],error:null});
  });
  it('đọc đúng mã phiếu và giữ nguyên phần tiền', async () => {
    const {result,unmount} = mount();
    await waitFor(() => expect(result.current.rows?.[0]?.cashState).toBe('PAID'));
    expect(result.current.rows?.[0]).toMatchObject({...original,utilityAccountId:meter,expense:900});
    expect(h.load).toHaveBeenCalledTimes(1);
    unmount();
  });
  it('tải lại cùng phạm vi giữ sổ, công tơ, vẫn báo đang chờ rồi xóa khi bị từ chối', async () => {
    const {result,unmount} = mount();
    await waitFor(() => expect(result.current.rows?.[0]?.cashState).toBe('PAID'));
    let finish!: () => void;
    h.load.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({data:null,error:{code:'42501'}});
    }));
    act(() => result.current.refetch());
    await waitFor(() => expect(result.current.isFetching).toBe(true));
    expect(result.current.rows?.[0]).toMatchObject({cashState:'PAID',utilityAccountId:meter});
    act(() => finish());
    await waitFor(() => expect(result.current.evidenceError).toBe(true));
    expect(result.current.rows).toEqual([original]);
    unmount();
  });
  it('không hiển thị lại công tơ và sổ cũ khi quyền xem phiếu đổi trong lúc tải', async () => {
    const {result,unmount} = mount();
    await waitFor(() => expect(result.current.rows?.[0]?.cashState).toBe('PAID'));
    h.permissions = {income_expenses:{view:{org_wide:false,building_ids:[key(99)]}}};
    act(() => result.current.refetch());
    await waitFor(() => expect(result.current.rows).toEqual([original]));
    expect(result.current.rows?.[0]?.utilityAccountId).toBeUndefined();
    unmount();
  });
  it('không đọc trạng thái ghi sổ khi không có quyền', async () => {
    h.permissions={income_expenses:{view:scope}};
    const {result,unmount} = mount();
    await waitFor(() => expect(result.current.rows?.[0]?.utilityAccountId).toBe(meter));
    expect(h.select.mock.calls[0][0]).not.toMatch(/posting_status|book:accounts/);
    expect(result.current.rows?.[0]?.cashState).toBeNull();
    unmount();
  });
  it('không đọc dữ liệu của công ty khác hoặc nhà ngoài phạm vi', async () => {
    h.selected=key(99);
    const other = mount();
    expect(other.result.current.isError).toBe(true);
    expect(other.result.current.evidenceError).toBe(false);
    other.unmount();
    h.selected=org;
    h.permissions={income_expenses:{view:{org_wide:false,building_ids:[key(34)]}}};
    const limited = mount();
    await waitFor(() => expect(limited.result.current.isLoading).toBe(false));
    expect(h.load).not.toHaveBeenCalled();
    expect(limited.result.current.rows).toEqual([original]);
    limited.unmount();
  });
  it('RLS trả thiếu dòng thì không giảm số đã lập và không suy ra sổ', async () => {
    h.load.mockResolvedValue({data:[],error:null});
    const {result,unmount} = mount();
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.rows).toEqual([original]);
    expect(result.current.rows?.[0].cashState).toBeUndefined();
    expect(result.current.evidenceError).toBe(false);
    unmount();
  });
  it.each(['42501','mất mạng'])('lỗi phụ %s giữ nguyên số và báo khoản chưa kiểm đủ', async (error) => {
    if (error === '42501') h.load.mockResolvedValue({data:null,error:{code:error}});
    else h.load.mockRejectedValue(new Error(error));
    const {result,unmount} = mount();
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.evidenceError).toBe(true);
    expect(result.current.rows).toEqual([original]);
    const checked = computeFixedFeeChecks({
      rows: result.current.rows ?? [], feeRates: result.current.data, buildings: [{id:building}],
      expenseTypes: [{id:'electric', fee_category:'dien'}], organizationId:org,
    });
    expect(checked.cells.find(cell => cell.key === 'dien')).toMatchObject({
      incomplete:true, actual:900, profitAmount:900, paidAmount:null, status:'REVIEW',
    });
    unmount();
  });
});
