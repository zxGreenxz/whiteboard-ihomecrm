import {beforeEach,expect,it,vi} from 'vitest';
const h=vi.hoisted(()=>({calls:[] as unknown[][],result:{data:[] as unknown,error:null as unknown,count:0 as number|null},options:[] as {queryFn:()=>Promise<unknown>;enabled?:boolean}[]}));
vi.mock('@tanstack/react-query',()=>({useQuery:(options:typeof h.options[number])=>{h.options.push(options);return options;}}));
vi.mock('@/integrations/supabase/client',()=>({supabase:{from:()=>{
 const builder:Record<string,unknown>={};for(const method of ['select','eq','in','is','order','limit','range'])builder[method]=(...args:unknown[])=>{h.calls.push([method,...args]);return builder;};
 builder.then=(resolve:(result:unknown)=>unknown)=>Promise.resolve(h.result).then(resolve);return builder;
}}}));
import {useRoomDetailContracts,useRoomDetailTenants,useRoomDetailInvoices,useRoomDetailAssets,useBuildingDetailContracts,useBuildingDetailInvoices} from '../usePropertyDetailQueries';
const sources=[()=>useRoomDetailContracts('r'),()=>useRoomDetailTenants('r'),()=>useRoomDetailInvoices('r'),()=>useRoomDetailAssets('r'),()=>useBuildingDetailContracts('b'),()=>useBuildingDetailInvoices('b','org',1)];
beforeEach(()=>{h.calls=[];h.result={data:[],error:null,count:0};h.options=[];});
it.each(sources.map((source,i)=>[i,source] as const))('retains source error for property tab %s',async(_i,source)=>{
 const denied={code:'42501',message:'denied'};h.result={data:null,error:denied};source();await expect(h.options[0].queryFn()).rejects.toBe(denied);
});
it.each(sources.map((source,i)=>[i,source] as const))('does not manufacture an empty property tab %s from missing response',async(_i,source)=>{
 h.result.data=null;source();await expect(h.options[0].queryFn()).rejects.toThrow();
});
it.each(sources.map((source,i)=>[i,source] as const))('allows confirmed empty property tab %s',async(_i,source)=>{
 source();await expect(h.options[0].queryFn()).resolves.toEqual(_i===5?{rows:[],total:0}:[]);
});
it('waits for the authorized building organization before loading invoices',()=>{
 useBuildingDetailInvoices('b',undefined,1);
 expect(h.options[0].enabled).toBe(false);
});
it('keeps historical invoices of a building even with no current rooms',async()=>{
 const invoice={id:'i',building_id:'b',contract:null};
 h.result.data=[invoice];h.result.count=51;
 useBuildingDetailInvoices('b','org',2);
 await expect(h.options[0].queryFn()).resolves.toEqual({rows:[invoice],total:51});
 expect(h.calls).toEqual([
  ['select',expect.stringContaining('contract:contracts'),{count:'exact'}],
  ['eq','organization_id','org'],['eq','building_id','b'],['is','deleted_at',null],
  ['order','created_at',{ascending:false}],['order','id',{ascending:false}],['range',50,99]
 ]);
});
it('does not present an unknown total or a different building as a valid invoice page',async()=>{
 useBuildingDetailInvoices('b','org',1);
 h.result.count=null;
 await expect(h.options[0].queryFn()).rejects.toThrow();
 h.result.count=1;h.result.data=[{building_id:'other'}];
 await expect(h.options[0].queryFn()).rejects.toThrow();
});

it('uses the representative, includes other occupants once and retains tenants on older contracts', async () => {
  const representative = { id: 'a', full_name: 'Khách A' };
  const other = { id: 'b', full_name: 'Khách B' };
  const legacy = { id: 'c', full_name: 'Khách C' };
  h.result.data = [
    { id: 'modern', tenant: legacy, contract_customers: [
      { customer: other, is_representative: false },
      { customer: representative, is_representative: true },
    ] },
    { id: 'old', tenant: legacy, contract_customers: [] },
    { id: 'again', tenant: null, contract_customers: [{ customer: other, is_representative: true }] },
    { id: 'hidden', tenant: legacy, contract_customers: [{ customer: null, is_representative: true }] },
  ];
  useRoomDetailContracts('r');
  useRoomDetailTenants('r');
  await expect(h.options[0].queryFn()).resolves.toEqual([
    { id: 'modern', tenant: representative }, { id: 'old', tenant: legacy },
    { id: 'again', tenant: other }, { id: 'hidden', tenant: null },
  ]);
  await expect(h.options[1].queryFn()).resolves.toEqual([representative, other, legacy]);
});
