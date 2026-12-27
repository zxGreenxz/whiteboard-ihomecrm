import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  fetch: vi.fn<typeof fetch>(),
  organizationId: '00000000-0000-4000-8000-000000000001',
}));

vi.mock('@tanstack/react-query', () => ({ useQuery: (options: unknown) => options }));
vi.mock('@/hooks/use-toast', () => ({ useToast: vi.fn() }));
vi.mock('@/contexts/OrganizationContext', () => ({ useOrganization: () => ({ selectedOrganizationId: mocks.organizationId }) }));
vi.mock('@/integrations/supabase/client', async () => {
  const { createClient } = await import('@supabase/supabase-js');
  return {
    supabase: createClient('https://deposits.test', 'test-anon-key', {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: mocks.fetch },
    }),
  };
});

import {
  useContractRoomDeposits as orphanQueryOptions,
  useReservationDeposits as reservationQueryOptions,
  type ReservationDepositRow,
} from './useDeposits';

const voucher = (id: string) => ({
  id, code: `PT-${id}`, name: 'Cọc giữ chỗ', payer_name: 'Khách thử',
  total_amount: 1500, voucher_date: '2026-09-28',
  approval_status: 'APPROVED', approval_version: 1,
  building_id: 'building-1', room_id: 'room-1',
  building: { id: 'building-1', name: 'Tòa thử' },
  room: { id: 'room-1', name: '101' },
  income_expense_items: [{ id: `${id}-item`, amount: 1000, income_expense_types: { is_deposit: true } }],
  settled: null, management_exclusion: null,
});

const respond = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json' },
});

const runReservationQuery = (buildingIds?: string[], signal?: AbortSignal) => (
  reservationQueryOptions(buildingIds) as unknown as { queryFn: (context: { signal?: AbortSignal }) => Promise<ReservationDepositRow[]> }
).queryFn({ signal });

const requestUrls = () => mocks.fetch.mock.calls.map(([input]) => new URL(String(input)));

beforeEach(() => {
  mocks.fetch.mockReset();
  mocks.organizationId = '00000000-0000-4000-8000-000000000001';
});

describe('reservation deposit management visibility', () => {
  const timeout = { code: '57014', message: 'canceling statement due to statement timeout' };
  it('recovers a timed-out first page without a second exact count and reads through the last row', async () => {
    mocks.fetch.mockResolvedValueOnce(respond(timeout, 500))
      .mockResolvedValueOnce(respond([voucher('a')]))
      .mockResolvedValueOnce(respond([voucher('b')]))
      .mockResolvedValueOnce(respond([]))
      .mockResolvedValueOnce(respond([]));
    const rows = await runReservationQuery(['building-1']);
    expect(rows.map(row => [row.id, row.total_amount])).toEqual([['a', 1000], ['b', 1000]]);
    const requests = requestUrls().filter(url => url.pathname.endsWith('/income_expenses'));
    expect(requests.map(url => url.searchParams.get('offset'))).toEqual(['0', '0', '1', '2']);
    expect(requests[1].href).toBe(requests[0].href);
    const preferences = mocks.fetch.mock.calls.map(([, init]) => new Headers(init?.headers).get('Prefer'));
    expect(preferences[0]).toContain('count=exact');
    expect(preferences.slice(1).some(value => value?.includes('count=exact'))).toBe(false);
  });
  it.each([[timeout, 2], [{ code: '42501', message: 'permission denied' }, 1],
    [{ code: '57014', message: 'canceling statement due to user request' }, 1]] as const)(
    'surfaces %o without returning a partial ledger', async (error, attempts) => {
      mocks.fetch.mockImplementation(async () => respond(error, 400));
      await expect(runReservationQuery()).rejects.toMatchObject(error);
      expect(mocks.fetch).toHaveBeenCalledTimes(attempts);
    },
  );
  it('rejects all rows if the next page fails after recovery', async () => {
    const denied = { code: '42501', message: 'permission denied' };
    mocks.fetch.mockResolvedValueOnce(respond(timeout, 500))
      .mockResolvedValueOnce(respond([voucher('a')]))
      .mockResolvedValueOnce(respond(denied, 403));
    await expect(runReservationQuery()).rejects.toMatchObject(denied);
    expect(requestUrls().map(url => url.searchParams.get('offset'))).toEqual(['0', '0', '1']);
  });
  it('stops the superseded read before fetching another page or payment facts', async () => {
    const controller = new AbortController();
    mocks.fetch.mockImplementationOnce(async () => {
      controller.abort();
      return respond([voucher('old')]);
    }).mockImplementation(async () => respond([]));
    await expect(runReservationQuery(undefined, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(mocks.fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });
  it('excludes management-hidden vouchers on every page without changing deposit amounts or building scope', async () => {
    mocks.fetch
      .mockResolvedValueOnce(respond([voucher('visible-1')]))
      .mockResolvedValueOnce(respond([voucher('visible-2')]))
      .mockResolvedValueOnce(respond([]))
      .mockResolvedValueOnce(respond([])); // withheld facts must stay UNKNOWN, never face value

    const rows = await runReservationQuery(['building-1']);

    expect(rows.map(({ id, total_amount }) => ({ id, total_amount }))).toEqual([
      { id: 'visible-1', total_amount: 1000 },
      { id: 'visible-2', total_amount: 1000 },
    ]);
    expect(rows.every(row => row.received_amount === 0 && row.received_fact_status === 'UNKNOWN')).toBe(true);
    const requests = requestUrls().filter(url => url.pathname === '/rest/v1/income_expenses');
    expect(requests).toHaveLength(3);
    expect(requests.map(url => url.searchParams.get('offset'))).toEqual(['0', '1', '2']);
    for (const url of requests) {
      expect(url.pathname).toBe('/rest/v1/income_expenses');
      expect(url.searchParams.get('select')).toContain(
        'management_exclusion:deposit_management_exclusions!deposit_management_exclusions_voucher_id_fkey(voucher_id)',
      );
      expect(url.searchParams.get('management_exclusion')).toBe('is.null');
      expect(url.searchParams.get('building_id')).toBe('in.(building-1)');
      expect(url.searchParams.get('contract_id')).toBe('is.null');
      expect(url.searchParams.get('organization_id')).toBe(`eq.${mocks.organizationId}`);
      expect(url.searchParams.get('deleted_at')).toBe('is.null');
      expect(url.searchParams.get('income_expense_items.income_expense_types.is_deposit')).toBe('eq.true');
      expect(url.searchParams.get('order')).toBe('voucher_date.desc,id.asc');
      expect(url.searchParams.has('settled')).toBe(false);
    }
  });

  it('filters the voucher pages and received-facts request to the same selected organization after switching', async () => {
    const orgA = mocks.organizationId;
    const orgB = '00000000-0000-4000-8000-000000000002';
    const a = { ...voucher('00000000-0000-4000-8000-000000000011'), organization_id: orgA };
    const b = { ...voucher('00000000-0000-4000-8000-000000000012'), organization_id: orgB };
    const factRequests: Array<{ p_organization_id: string; p_voucher_ids: string[] }> = [];
    mocks.fetch.mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/rest/v1/income_expenses') {
        const selected = url.searchParams.get('organization_id')?.replace(/^eq\./, '');
        const matching = [a, b].filter(row => row.organization_id === selected);
        return respond(Number(url.searchParams.get('offset') ?? 0) > 0 ? [] : matching);
      }
      const body = JSON.parse(String(init?.body)) as { p_organization_id: string; p_voucher_ids: string[] };
      factRequests.push(body);
      return respond(body.p_voucher_ids.map(id => ({ voucher_id: id, reservation_id: null, received_amount: 1000 })));
    });
    const optionsA = reservationQueryOptions() as unknown as { queryKey: unknown[] };
    expect((await runReservationQuery()).map(row => row.id)).toEqual([a.id]);
    mocks.organizationId = orgB;
    const optionsB = reservationQueryOptions() as unknown as { queryKey: unknown[] };
    expect((await runReservationQuery()).map(row => row.id)).toEqual([b.id]);
    expect(optionsA.queryKey).not.toEqual(optionsB.queryKey);
    expect(factRequests).toEqual([
      { p_organization_id: orgA, p_voucher_ids: [a.id] },
      { p_organization_id: orgB, p_voucher_ids: [b.id] },
    ]);
  });

  it('loads the authorized room snapshot and marks vouchers outside the seven-day window', async () => {
    const id = '00000000-0000-4000-8000-000000000003';
    mocks.fetch.mockResolvedValueOnce(respond({hold:null, vouchers:[{...voucher(id),voucher_date:'2026-09-29',received:true}]}));
    const query = orphanQueryOptions('room-1','2026-09-21') as unknown as {queryFn:()=>Promise<unknown>};
    expect(await query.queryFn()).toMatchObject({hold:null,vouchers:[{id,received:true,outsideWindow:true}]});
    expect(requestUrls()[0].pathname).toMatch(/get_contract_room_deposits_v1$/);
  });
  it('rejects a duplicated source before calculating the paid room deposit', async () => {
    const source = {...voucher('00000000-0000-4000-8000-000000000001'), received: true};
    mocks.fetch.mockResolvedValueOnce(respond({hold: null, vouchers: [source, source]}));
    const query = orphanQueryOptions('room-1') as unknown as {queryFn: () => Promise<unknown>};
    await expect(query.queryFn()).rejects.toThrow('phiếu bị lặp');
  });
  it('reports a failed exclusion read instead of presenting an empty deposit list', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.fetch.mockResolvedValueOnce(respond({
      code: 'PGRST200', message: 'Relationship is unavailable', details: null, hint: null,
    }, 400));
    try {
      await expect(runReservationQuery()).rejects.toMatchObject({code:'PGRST200',message:'Relationship is unavailable'});
    } finally {
      errorLog.mockRestore();
    }
  });
});
