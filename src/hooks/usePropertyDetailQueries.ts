import {useQuery} from '@tanstack/react-query';
import {supabase} from '@/integrations/supabase/client';

function rows<T>(data:unknown):T[]{
 if(!Array.isArray(data)||data.some(row=>!row||typeof row!=='object'))throw new TypeError('Invalid property detail response');
 return data as T[];
}
export type RoomDetailContract = {
  id: string;
  contract_number: string | null;
  start_date: string;
  end_date: string;
  status: string;
  rent_price: number;
  tenant: { id: string; full_name: string; phone: string } | null;
};

export type RoomDetailInvoice = {
  id: string;
  invoice_number: string | null;
  due_date: string;
  total_amount: number;
  status: string;
  contract: {
    id: string;
    tenant: { full_name: string } | null;
  } | null;
};

export type RoomDetailTenant = {
  id: string;
  full_name: string;
  phone: string;
  email: string | null;
};

export type RoomDetailAsset = {
  id: string;
  name: string;
  asset_code: string | null;
  category: string | null;
  quantity: number;
  condition: string | null;
  value: number | null;
};

export type BuildingDetailContract = {
  id: string;
  contract_number: string | null;
  start_date: string;
  end_date: string;
  status: string;
  rent_price: number;
  tenant: { id: string; full_name: string; phone: string } | null;
  room: { id: string; name: string } | null;
};

export type BuildingDetailInvoice = {
  id: string;
  invoice_number: string | null;
  due_date: string;
  total_amount: number;
  status: string;
  contract: {
    tenant: { full_name: string } | null;
    room: { name: string } | null;
  } | null;
};


// hermes-parity:begin w2d-room-detail — Hermes chép vùng này, xem infra/hermes-broker/web-parity.json
type RoomPeople<T> = {
  tenant: T | null;
  contract_customers: { is_representative: boolean; customer: T | null }[];
};

// Ưu tiên khách đại diện như Danh mục căn hộ. Chỉ dùng tenants cho hợp đồng cũ chưa gắn khách.
function roomPeople<T>({ tenant, contract_customers: links }: RoomPeople<T>): T[] {
  if (!links.length) return tenant ? [tenant] : [];
  return [...links]
    .sort((a, b) => Number(b.is_representative) - Number(a.is_representative))
    .flatMap(link => link.customer ? [link.customer] : []);
}

export function useRoomDetailContracts(id: string) {
  return useQuery({
    queryKey: ['room-detail-contracts', id], enabled: !!id, meta: { feedback: 'inline' },
    queryFn: async () => {
      const { data, error } = await supabase.from('contracts').select(`
        id,contract_number,start_date,end_date,status,rent_price,tenant:tenants(id,full_name,phone),
        contract_customers!contract_customers_contract_id_fkey(
          is_representative,customer:customers!contract_customers_customer_id_fkey(id,full_name,phone)
        )`).eq('room_id', id).is('deleted_at', null).is('contract_customers.customer.deleted_at', null)
        .order('created_at', { ascending: false });
      if (error) throw error;
      type ContractRow = RoomDetailContract & RoomPeople<NonNullable<RoomDetailContract['tenant']>>;
      return rows<ContractRow>(data).map(({ tenant, contract_customers, ...contract }): RoomDetailContract => ({
        ...contract, tenant: roomPeople({ tenant, contract_customers })[0] ?? null,
      }));
    },
  });
}

export function useRoomDetailTenants(id: string) {
  return useQuery({
    queryKey: ['room-detail-tenants', id], enabled: !!id, meta: { feedback: 'inline' },
    queryFn: async () => {
      const { data, error } = await supabase.from('contracts').select(`
        tenant:tenants(id,full_name,phone,email),
        contract_customers!contract_customers_contract_id_fkey(
          is_representative,customer:customers!contract_customers_customer_id_fkey(id,full_name,phone,email)
        )`).eq('room_id', id).in('status', ['ACTIVE']).is('deleted_at', null)
        .is('contract_customers.customer.deleted_at', null);
      if (error) throw error;
      const tenants = rows<RoomPeople<RoomDetailTenant>>(data).flatMap(row => roomPeople(row));
      return Array.from(new Map(tenants.map(tenant => [tenant.id, tenant])).values());
    },
  });
}
// hermes-parity:end w2d-room-detail
export function useRoomDetailInvoices(id:string){return useQuery({
 queryKey:['room-detail-invoices',id],enabled:!!id,meta:{feedback:'inline'},queryFn:async()=>{
 const {data,error}=await supabase.from('invoices').select('id,invoice_number,due_date,total_amount,status,contract:contracts!inner(id,room_id,tenant:tenants(full_name))').eq('contract.room_id',id).is('deleted_at',null).order('created_at',{ascending:false}).limit(50);
 if(error)throw error;return rows<RoomDetailInvoice>(data);
 }});}
export function useRoomDetailAssets(id:string){return useQuery({
 queryKey:['room-detail-assets',id],enabled:!!id,meta:{feedback:'inline'},queryFn:async()=>{
 const {data,error}=await supabase.from('assets').select('id,name,code,condition,quantity,purchase_price,category_id').eq('room_id',id).is('deleted_at',null).order('name',{ascending:true});
 if(error)throw error;return rows<{id:string;name:string;code:string|null;condition:string|null;quantity:number|null;purchase_price:number|null}>(data).map((a):RoomDetailAsset=>({id:a.id,name:a.name,asset_code:a.code,category:null,quantity:a.quantity??1,condition:a.condition,value:a.purchase_price}));
 }});}
export function useBuildingDetailContracts(id:string){return useQuery({
 queryKey:['building-detail-contracts',id],enabled:!!id,meta:{feedback:'inline'},queryFn:async()=>{
 const {data,error}=await supabase.from('contracts').select('id,contract_number,start_date,end_date,status,rent_price,tenant:tenants(id,full_name,phone),room:rooms!contracts_room_id_fkey(id,name,building_id)').eq('room.building_id',id).is('deleted_at',null).order('created_at',{ascending:false}).limit(50);
 if(error)throw error;return rows<BuildingDetailContract & {room:{building_id?:string}|null}>(data).filter(row=>row.room?.building_id===id);
 }});}
export function useBuildingDetailInvoices(id:string,roomIds:readonly string[]|undefined){return useQuery({
 queryKey:['building-detail-invoices',id,roomIds],enabled:!!id&&roomIds!==undefined,meta:{feedback:'inline'},queryFn:async()=>{
 if(!roomIds)throw new TypeError('Room source not loaded');if(!roomIds.length)return [] as BuildingDetailInvoice[];
 const {data,error}=await supabase.from('invoices').select('id,invoice_number,due_date,total_amount,status,contract:contracts(tenant:tenants(full_name),room:rooms!contracts_room_id_fkey(name))').in('contract.room_id',[...roomIds]).is('deleted_at',null).order('created_at',{ascending:false}).limit(50);
 if(error)throw error;return rows<BuildingDetailInvoice>(data);
 }});}
