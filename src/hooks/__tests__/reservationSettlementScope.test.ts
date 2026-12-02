import { beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  org: 'org-a',
  fetch: vi.fn<typeof fetch>(),
}));
vi.mock('@/contexts/OrganizationContext', () => ({useOrganization: () => ({selectedOrganizationId: state.org})}));
vi.mock('@tanstack/react-query', () => ({
  useQuery: (options: unknown) => options,
  useInfiniteQuery: (options: unknown) => options,
  useQueryClient: () => ({fetchQuery: (options:{queryFn:()=>Promise<unknown>}) => options.queryFn()}),
}));
vi.mock('@/integrations/supabase/client', async () => {
  const {createClient} = await import('@supabase/supabase-js');
  return {supabase:createClient('https://settlement.test','test-key',{
    auth:{persistSession:false,autoRefreshToken:false},global:{fetch:state.fetch},
  })};
});
import {useInfiniteReservationSettlements,useReservationSettlementSummary} from '../useReservationSettlement';
import {useReservationDepositSummary} from '../useDeposits';

beforeEach(() => { state.fetch.mockReset(); });
it.each([
  {org:'org-a', expected:[['org-a-building'],['org-a-building']]},
  {org:'org-b', expected:[['org-b-building'],[]]},
  {org:'empty', expected:[[],[]]},
])('limits the settlement KPI and pending refund list to $org on every filter',async ({org,expected}) => {
  state.org=org;
  const scopes:unknown[]=[];
  state.fetch.mockImplementation(async (input, init) => {
    const url=new URL(String(input));
    let body:unknown;
    if(url.pathname==='/rest/v1/buildings'){
      expect(url.searchParams.get('organization_id')).toBe('eq.'+state.org);
      body=url.searchParams.get('offset')==='0' && state.org!=='empty' ? [{id:state.org+'-building'}] : [];
    }else{
      scopes.push(JSON.parse(String(init?.body)).p_building_ids);
      body=url.pathname.endsWith('summary_v1') ?
        {retainedAmount:0,retainedCount:0,refundPendingAmount:0,refundPendingCount:0,refundPaidAmount:0,refundPaidCount:0} :
        {rows:[],nextCursor:null};
    }
    return new Response(JSON.stringify(body),{headers:{'Content-Type':'application/json'}});
  });
  const summary=useReservationSettlementSummary() as unknown as {queryKey:unknown[];queryFn:()=>Promise<unknown>};
  const list=useInfiniteReservationSettlements({buildingIds:['org-a-building'],refundState:'PENDING'}) as unknown as {
    queryKey:unknown[];queryFn:(params:{pageParam:null})=>Promise<unknown>};
  expect(summary.queryKey).toContain(org);
  expect(list.queryKey).toContain(org);
  await summary.queryFn();
  await list.queryFn({pageParam:null});
  expect(scopes).toEqual(expected);
});

it('narrows the voucher KPI to buildings on visible receipts, across pages and organization changes',async () => {
  const requests:Array<{org?:string; buildings?:string[]}>=[];
  state.fetch.mockImplementation(async (input,init) => {
    const url=new URL(String(input));
    let body:unknown;
    if(url.pathname.endsWith('/income_expenses')){
      expect(url.searchParams.get('order')).toContain('building_id');
      const org=url.searchParams.get('organization_id')?.slice(3);
      const buildingFilters=url.searchParams.getAll('building_id');
      const selected=buildingFilters.find(filter=>filter.startsWith('in.'));
      requests.push({org,buildings:selected ? [selected.slice(4,-1)] : undefined});
      const after=buildingFilters.find(filter=>filter.startsWith('gt.'));
      body=org!=='org-a' || after==='gt.fund-only' ? [] :
        after==='gt.a' ? [{building_id:'fund-only'}] : Array.from({length:1000},()=>({building_id:'a'}));
    }else{
      expect(url.pathname).toMatch(/get_reservation_deposit_summary$/);
      const args=JSON.parse(String(init?.body));
      requests.push({buildings:args.p_building_ids});
      body={holding_amount:0,approved_count:0,unapproved_count:0,cancelled_count:0};
    }
    return new Response(JSON.stringify(body),{headers:{'Content-Type':'application/json'}});
  });
  state.org='org-a';
  const first=useReservationDepositSummary() as unknown as {queryKey:unknown[];queryFn:()=>Promise<unknown>};
  await first.queryFn();
  state.org='org-b';
  const switched=useReservationDepositSummary(['a']) as unknown as typeof first;
  await switched.queryFn();
  expect(first.queryKey).toContain('org-a');
  expect(switched.queryKey).toContain('org-b');
  expect(requests).toEqual([{org:'org-a'},{org:'org-a'},{org:'org-a'},
    {buildings:['a','fund-only']},{org:'org-b',buildings:['a']},{buildings:[]}]);
});
