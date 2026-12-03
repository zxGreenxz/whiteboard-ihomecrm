// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useDepositIncomeHold } from '../useDepositIncomeHold';

const data = vi.hoisted(() => ({ capture: vi.fn(), rpc: vi.fn(), hold: undefined as {id: string} | null | undefined }));
vi.mock('@tanstack/react-query', () => ({ useQuery: (options: unknown) => { data.capture(options); return { isSuccess: data.hold !== undefined, data: data.hold }; } }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: 'org' }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: data.rpc } }));
afterEach(cleanup);

it.each([null, 'book'])('kiểm tra đúng sổ %s khi đọc hồ sơ, tách cache giữa các sổ', async accountId => {
  data.rpc.mockResolvedValueOnce({ data: {hold:null}, error: null });
  renderHook(() => useDepositIncomeHold('401', true, { canRead:true, accountId }));
  const { queryKey, queryFn } = data.capture.mock.lastCall![0];
  expect(queryKey).toEqual(['deposit-income-hold', 'org', '401', accountId]);
  await queryFn();
  expect(data.rpc).toHaveBeenLastCalledWith('get_deposit_income_hold_v2', {
    p_organization_id: 'org', p_room_id: '401', p_account_id: accountId,
  });
});

it('giữ đường đọc v1 hai tham số và cache riêng cho giữ chỗ', async () => {
  data.rpc.mockResolvedValueOnce({ data: {hold:null}, error: null });
  renderHook(() => useDepositIncomeHold('401'));
  const { queryKey, queryFn } = data.capture.mock.lastCall![0];
  expect(queryKey).toEqual(['deposit-income-hold', 'org', '401']);
  await queryFn();
  expect(data.rpc).toHaveBeenLastCalledWith('get_deposit_income_hold_v1', {
    p_organization_id: 'org', p_room_id: '401',
  });
});

it('tạm chờ quyền khi đổi sổ giữ nguyên lượt đã chọn và ẩn chi tiết lúc chưa được phép đọc', () => {
  data.hold = {id:'A'};
  const { result, rerender } = renderHook(({ canRead }) => useDepositIncomeHold('401', true, { canRead, accountId: 'book' }), {initialProps:{canRead:true}});
  rerender({canRead:false});
  expect(data.capture.mock.lastCall![0].enabled).toBe(false);
  data.hold = {id:'B'};
  rerender({canRead:false});
  expect(result.current.data).toBeUndefined();
  rerender({canRead:true});
  expect(data.capture.mock.lastCall![0].enabled).toBe(true);
  expect(result.current.destinationChanged).toBe(true);
  expect(result.current.data).toEqual({id:'A'});
});

it.each([null, {id: 'A'}])('giữ đúng đích đã thấy khi phòng có lượt mới giữa lần nhập', first => {
  data.hold = undefined;
  const { result, rerender } = renderHook(({open}) => useDepositIncomeHold('401',open), {initialProps:{open:true}});
  data.hold = first;
  rerender({open:true});
  expect(result.current.destinationChanged).toBe(false);
  data.hold = {id:'B'};
  rerender({open:true});
  expect(result.current.destinationChanged).toBe(true);
  expect(result.current.data).toEqual(first);
  rerender({open:false});
  rerender({open:true});
  expect(result.current.destinationChanged).toBe(false);
  expect(result.current.data).toEqual({id:'B'});
});
