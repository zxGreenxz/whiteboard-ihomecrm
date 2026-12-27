// @vitest-environment jsdom
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { useTransferCharges, useTransferMeters } from '../useRoomTransferElectric';
import { pendingElectricLines } from '@/lib/roomTransferElectric';

const call = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: call } }));
afterEach(cleanup);

it.each(['PGRST202', '42501', 'PT409'])('chỉ coi truy vấn điện chưa có trên máy chủ cũ khi đúng mã PGRST202, nhận %s', async code => {
  call.mockResolvedValue({ data: null, error: {code} });
  const client = new QueryClient({ defaultOptions:{ queries:{ retry:false } } });
  const { result } = renderHook(() => ({
    meters: useTransferMeters('contract'), charges: useTransferCharges('building', true),
  }), {wrapper: ({ children }: {children: ReactNode}) =>
    <QueryClientProvider client={client}>{children}</QueryClientProvider>});
  await waitFor(() => expect(result.current.meters.isPending || result.current.charges.isPending).toBe(false));
  if (code === 'PGRST202') {
    expect(result.current.meters.data).toBeNull();
    expect(result.current.charges.data).toEqual([]);
  } else {
    expect(result.current.meters.error).toMatchObject({code});
    expect(result.current.charges.error).toMatchObject({code});
  }
});

it('khi bỏ cọc thu lại đúng khoản nằm trên tờ sắp huỷ, không lấy tờ đã thanh toán', () => {
  const billed = { id:'partial',contract_id:'contract',transfer_date:'2026-02-10',room_name:'P01',
    previous_reading:1263,current_reading:1399,unit_price:3500,amount:476000,invoiced:true,cancelled_on_forfeit:true };
  const charges = [billed,{...billed,id:'paid',cancelled_on_forfeit:false}];
  expect(pendingElectricLines(charges, 'contract')).toEqual([]);
  expect(pendingElectricLines(charges, 'contract', true)).toEqual([expect.objectContaining({
    room_transfer_electric_charge_id:'partial',unit_price:476000,type:'OTHER',
  })]);
});
