// @vitest-environment jsdom
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { useMonthMeters } from '../useBangChinhFund';

vi.mock('@/hooks/useOrganizationAuthorization', () => ({ fetchOrganizationMembers: vi.fn() }));
vi.mock('@/hooks/useDebtChart', () => ({ OPEN_INVOICE_STATUSES: [] }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from(table: string) {
      const rows = [null, 'CS001', 'CPH001', 'TLY001'].map((code, index) => ({
        id: String(index), meter_id: String(index), reading_code: code, created_at: '2026-12-26T01:00:00Z',
      }));
      let visible = table === 'meter_readings' ? rows : [];
      return {
        select() { return this; }, eq() { return this; }, in() { return this; },
        is() { return this; }, order() { return this; },
        or(filter: string) {
          expect(table).toBe('meter_readings');
          expect(filter).toBe('reading_code.is.null,and(reading_code.not.like.CPH*,reading_code.not.like.TLY*)');
          visible = visible.filter(row => !row.reading_code || !/^(CPH|TLY)/.test(row.reading_code));
          return this;
        },
        range(first: number, last: number) { return Promise.resolve({ data: visible.slice(first, last + 1), error: null }); },
      };
    },
  },
}));

afterEach(cleanup);

it('Bảng chính bỏ số chốt chuyển phòng và thanh lý nhưng giữ chỉ số tháng có hoặc không có mã', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const { result } = renderHook(() => useMonthMeters('org', ['toà'], '2026-12'), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data?.readings.map(row => row.meterId)).toEqual(['0', '1']);
});
