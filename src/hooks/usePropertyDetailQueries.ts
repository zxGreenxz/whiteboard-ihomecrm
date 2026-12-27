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
  contract: { id: string } | null;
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
  building_id: string;
  room_id: string;
  room: { name: string; building_id: string } | null;
  invoice_number: string | null;
  due_date: string;
  total_amount: number;
  status: string;
  contract: {
    room_id: string;
    tenant: { full_name: string } | null;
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
 const {data,error}=await supabase.from('invoices').select('id,invoice_number,due_date,total_amount,status,contract:contracts!inner(id,room_id)').eq('contract.room_id',id).is('deleted_at',null).order('created_at',{ascending:false}).limit(50);
 if(error)throw error;return rows<RoomDetailInvoice>(data);
 }});}
export function useRoomDetailAssets(id:string){return useQuery({
 queryKey:['room-detail-assets',id],enabled:!!id,meta:{feedback:'inline'},queryFn:async()=>{
 const {data,error}=await supabase.from('assets').select('id,name,code,condition,quantity,purchase_price,category_id').eq('room_id',id).is('deleted_at',null).order('name',{ascending:true});
 if(error)throw error;return rows<{id:string;name:string;code:string|null;condition:string|null;quantity:number|null;purchase_price:number|null}>(data).map((a):RoomDetailAsset=>({id:a.id,name:a.name,asset_code:a.code,category:null,quantity:a.quantity??1,condition:a.condition,value:a.purchase_price}));
 }});}
// Cùng định nghĩa ACTIVE với bộ đếm tổng quan hợp đồng. Đếm cả lịch sử, chỉ tải một trang.
export function useBuildingDetailContracts(id: string, org: string | undefined, page: number, activeOnly: boolean) {
  return useQuery({
    queryKey: ['building-detail-contracts', id, org, page, activeOnly],
    enabled: !!id && !!org,
    meta: { feedback: 'inline' },
    queryFn: async () => {
      if (!org || !id) throw new TypeError('Thiếu phạm vi tòa nhà.');
      const from = (page - 1) * BUILDING_PAGE_SIZE;
      const list = supabase.from('contracts')
        .select(`id,contract_number,start_date,end_date,status,rent_price,tenant:tenants(id,full_name,phone),
          room:rooms!contracts_room_id_fkey!inner(id,name,building_id)`, { count: 'exact' })
        .eq('organization_id', org).eq('room.building_id', id).is('deleted_at', null);
      const pageQuery = (activeOnly ? list.eq('status', 'ACTIVE') : list)
        .order('created_at', { ascending: false }).order('id', { ascending: false })
        .range(from, from + BUILDING_PAGE_SIZE - 1);
      const other = supabase.from('contracts')
        .select('id,room:rooms!contracts_room_id_fkey!inner(building_id)', { count: 'exact', head: true })
        .eq('organization_id', org).eq('room.building_id', id).is('deleted_at', null);
      const [result, counts] = await Promise.all([pageQuery, activeOnly ? other : other.eq('status', 'ACTIVE')]);
      if (result.error) throw result.error;
      if (counts.error) throw counts.error;
      const items = rows<BuildingDetailContract & {room:{building_id:string}}>(result.data);
      if (items.some(item => item.room?.building_id !== id || (activeOnly && item.status !== 'ACTIVE'))) {
        throw new TypeError('Hợp đồng ngoài phạm vi danh sách.');
      }
      const total = confirmedCount(activeOnly ? counts.count : result.count);
      const active = confirmedCount(activeOnly ? result.count : counts.count);
      if (active > total) throw new TypeError('Số hợp đồng đã thay đổi. Vui lòng tải lại.');
      return { rows: items, total, active };
    },
  });
}

export const BUILDING_PAGE_SIZE = 50;

function confirmedCount(count: number | null) {
  if (count == null || !Number.isSafeInteger(count) || count < 0) {
    throw new TypeError('Chưa xác nhận được tổng số dòng.');
  }
  return count;
}

// Tòa ghi trên hóa đơn không đổi khi hợp đồng chuyển phòng. Không lọc theo phòng hiện tại.
export function useBuildingDetailInvoices(id: string, org: string | undefined, page: number) {
  return useQuery({
    queryKey: ['building-detail-invoices', id, org, page],
    enabled: !!id && !!org,
    meta: { feedback: 'inline' },
    queryFn: async () => {
      if (!org || !id) throw new TypeError('Thiếu phạm vi tòa nhà.');
      const from = (page - 1) * BUILDING_PAGE_SIZE;
      const { data, error, count } = await supabase.from('invoices')
        .select(`id,building_id,room_id,invoice_number,due_date,total_amount,status,
          room:rooms!invoices_room_id_fkey(name,building_id),
          contract:contracts!invoices_contract_id_fkey(room_id,tenant:tenants(full_name))`, { count: 'exact' })
        .eq('organization_id', org).eq('building_id', id).is('deleted_at', null)
        .order('created_at', { ascending: false }).order('id', { ascending: false })
        .range(from, from + BUILDING_PAGE_SIZE - 1);
      if (error) throw error;
      const items = rows<BuildingDetailInvoice>(data);
      if (items.some(item => item.building_id !== id)) throw new TypeError('Hóa đơn ngoài tòa nhà.');
      return { rows: items, total: confirmedCount(count) };
    },
  });
}
