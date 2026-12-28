import { ZaloActionUnknownError, zaloActionErrorMessage } from '@/lib/zaloActionFeedback';
// Hồ sơ CRM LIVE của hội thoại (khách hàng / HĐ / phòng) — thay cho
// snapshot jsonb `profile`. Khách lấy qua RPC zalo_get_crm_summary, phòng và HĐ
// đọc song song theo HĐ còn hiệu lực của khách đó; gắn/tháo thủ công qua
// zalo_link_conversation / zalo_unlink_conversation (DB chặn gắn chéo công ty).
import { useQuery, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { mapConv, QK } from '@/hooks/useZaloChat';
import { hasCustomerFile } from '@/components/chat-zalo/conversationState';
import { BUILDING_CODE, roomNumber, shortBuilding } from '@/components/chat-zalo/roomTag';
import type { LiveStay, ZaloConversation } from '@/components/chat-zalo/types';
import { vnTodayISO } from '@/lib/vnDate';

export interface ZaloCrmSummary {
  customer?: { id: string; full_name: string; phone: string; avatar_url?: string | null; customer_type?: string | null; status?: string | null };
  contract?: { id: string; contract_number?: string | null; status?: string | null; start_date?: string | null; end_date?: string | null; rent_price?: number | null; payment_cycle?: string | null };
  room?: { id: string; code?: string | null; name?: string | null; floor?: number | null; building_name?: string | null };
  /** Phòng đang thuê, để hiện thẻ sau tên khách. */
  stay?: LiveStay;
}

export const LIVE_CONTRACT = ['ACTIVE', 'EXTENDED'] as const;
/** Trang mở cả ngày thì phòng và hợp đồng vẫn đổi theo khi khách dời hay trả phòng. */
export const REREAD_MS = 10 * 60_000;
export interface StayContract {
  id: string; start_date: string;
  rooms: { id: string; name: string | null; buildings: { name: string | null; code: string | null } | null } | null;
}
export const stayOf = ({ id, rooms }: StayContract): LiveStay =>
  ({ contractId: id, roomId: rooms?.id ?? null, room: rooms?.name ?? null, building: shortBuilding(rooms?.buildings) });
/** Đang ở phòng này, sắp dời sang phòng khác: phòng đang ở mới giúp nhận ra người. */
export function currentContract<T extends { start_date: string }>(contracts: readonly T[]): T | undefined {
  const newest = [...contracts].sort((a, b) => b.start_date.localeCompare(a.start_date));
  return newest.find(({ start_date }) => stayFrom(start_date) === 'here') ?? newest.at(-1);
}

async function readRental(customerId: string) {
  const { data, error } = await supabase.from('contract_customers')
    .select(`contracts!contract_customers_contract_id_fkey!inner(id, contract_number, status, start_date, end_date, rent_price,
      rooms!contracts_room_id_fkey(id, code, name, floor, buildings!rooms_building_id_fkey(name, code)))`)
    .eq('customer_id', customerId).in('contracts.status', LIVE_CONTRACT).is('contracts.deleted_at', null);
  if (error) throw error;
  if (!data) throw new Error('Chưa đọc được hợp đồng của khách.');
  return currentContract(data.map(({ contracts }) => contracts));
}

/** Hồ sơ khách của một cuộc chat. Khách đang gắn nằm trong khoá, nên đổi hay tháo hồ sơ thì không còn thấy tên và số của người trước. */
export function useZaloCrmSummary(conv: ZaloConversation) {
  const { id, customerId } = conv;
  return useQuery({
    queryKey: ['zalo', 'crm', id, customerId ?? null],
    meta: {label:'hồ sơ khách hàng của hội thoại',errorDisplay:'inline'},
    enabled: hasCustomerFile(conv),
    staleTime: 60_000,
    // Thẻ phòng tự đọc lại (useLiveStays) thì hồ sơ đang mở cũng phải đọc lại, kẻo thẻ ghi phòng mới mà hợp đồng bên dưới vẫn phòng cũ.
    refetchInterval: REREAD_MS,
    refetchOnWindowFocus: true,
    retry: 1,
    queryFn: async (): Promise<ZaloCrmSummary> => {
      const [{ data, error }, rental] = await Promise.all([
        supabase.rpc('zalo_get_crm_summary', { p_conversation_id: id }), customerId ? readRental(customerId) : undefined,
      ]);
      if (error) throw error;
      const stored = (data ?? {}) as unknown as ZaloCrmSummary;
      // Người khác vừa đổi hồ sơ mà danh sách chưa kịp tải lại thì hợp đồng vừa đọc là của khách trước, không để dưới tên khách mới.
      // Không có tên khách là người đang xem chưa được mở hồ sơ cư dân, hợp đồng thì vẫn xem được như trước.
      if (!rental || (stored.customer && stored.customer.id !== customerId)) return stored;
      // Mã hợp đồng và mã phòng lưu ở cuộc chat có thể bỏ trống hoặc là của lần thuê trước.
      const { rooms: room, ...contract } = rental;
      return { ...stored, contract, room: room ? { ...room, building_name: room.buildings?.name } : undefined, stay: stayOf(rental) };
    },
  });
}

/** Đưa ngay cuộc chat máy chủ vừa trả về vào danh sách. Chờ danh sách tải lại mất vài giây, lúc đó thẻ và hồ sơ vẫn của khách trước. */
function showLink(qc: QueryClient, row: { id: string }) {
  const changed = mapConv(row);
  // Cùng tiền tố khoá còn có thành viên nhóm, không phải danh sách.
  qc.setQueriesData<ZaloConversation[]>({ queryKey: QK.conversations },
    list => Array.isArray(list) ? list.map(conv => conv.id === changed.id ? changed : conv) : list);
  void qc.invalidateQueries({ queryKey: QK.conversations });
  // Bỏ hẳn bản đã đọc chứ không đọc lại: đọc lại lúc này thì khách mới nằm vào chỗ của khách trước, gắn trở lại là hiện nhầm người.
  qc.removeQueries({ queryKey: ['zalo', 'crm', changed.id] });
}

export function useLinkConversation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { conversationId: string; customerId: string }) => {
      const { data, error } = await supabase.rpc('zalo_link_conversation', {
        p_conversation_id: v.conversationId,
        p_customer_id: v.customerId,
      });
      if (error) throw error;
      if (!data || data.id !== v.conversationId || data.customer_id !== v.customerId)
        throw new ZaloActionUnknownError('gắn hồ sơ CRM', {label:'Mã hội thoại',id:v.conversationId});
      return data;
    },
    onSuccess: row => {
      showLink(qc, row);
      toast.success('Đã gắn hồ sơ khách');
    },
    onError: (e: Error) => { toast.error(zaloActionErrorMessage(e, 'gắn hồ sơ khách hàng')); },
  });
}

export function useUnlinkConversation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { conversationId: string }) => {
      const { data, error } = await supabase.rpc('zalo_unlink_conversation', {
        p_conversation_id: v.conversationId,
      });
      if (error) throw error;
      if (!data || data.id !== v.conversationId || data.customer_id !== null || data.lead_id !== null)
        throw new ZaloActionUnknownError('tháo liên kết CRM', {label:'Mã hội thoại',id:v.conversationId});
      return data;
    },
    onSuccess: row => {
      showLink(qc, row);
      toast.success('Đã tháo hồ sơ khách');
    },
    onError: (e: Error) => { toast.error(zaloActionErrorMessage(e, 'tháo liên kết hồ sơ khách hàng')); },
  });
}

/** Đang ở, sắp vào ở, đã trả phòng, chưa từng thuê. */
export type CustomerStay = 'here' | 'soon' | 'left' | 'none';

export interface CustomerHit {
  id: string; full_name: string; phone: string | null;
  /** Phòng và toà đang ở hoặc sắp vào. Đã trả phòng, hoặc toà ngoài quyền xem, thì bỏ trống. */
  room?: string | null; building?: string | null;
  stay?: CustomerStay | null;
}

/** Số khách hiện ra. Kết quả luôn đọc dư một người để biết còn người khác nữa. */
export const CUSTOMER_HITS = 20;
/** Gõ một mã toà là ra mọi hợp đồng của toà, nên đọc hết rồi mới chọn, kẻo người ở lâu nhất bị rớt. */
const ROOM_READS = 400;
const STAY = { RENTING: 'here', MOVED_OUT: 'left', WALK_IN: 'none' } as const satisfies Record<string, CustomerStay>;
const stayFrom = (start: string): CustomerStay => (start > vnTodayISO() ? 'soon' : 'here');

/** Số máy trong cơ sở dữ liệu có thể viết 09… hoặc 849…, nên số gõ đủ thì chỉ so chín số cuối. Có chữ thì không phải số máy. */
function phoneDigits(term: string): string {
  if (!/^\+?[\d\s.-]+$/.test(term)) return '';
  const digits = term.replace(/\D/g, '');
  return digits.length > 9 ? digits.slice(-9) : digits;
}

/**
 * «302», «32PVC», «302 - 32PVC», «MADRID 5 - 950NK», «P204 - 45/3 Trần Thái Tông»: tên phòng và tên toà đặt tự do, nên có số
 * mà không phải số máy thì coi là đang tìm phòng.
 */
function roomCodes(term: string): { room?: string; building?: string } | null {
  if (phoneDigits(term).length > 4 || !/\d|^mb$/i.test(term)) return null;
  const words = term.split(/[\s–—-]+/).filter(Boolean);
  const at = words.map(word => word.includes('/') || BUILDING_CODE.test(word)).lastIndexOf(true);
  const building = words[at];
  if (!building?.includes('/')) return { room: words.filter((_, i) => i !== at).join(' '), building };
  // Toà ghi bằng địa chỉ thì chỉ so số nhà, vì tên đường hay gõ thiếu dấu. Phòng đứng trước số nhà, hoặc là chữ cuối có số.
  const last = words.slice(at + 1).at(-1) ?? '';
  return { room: words.slice(0, at).join(' ') || (/\d/.test(last) ? last : ''), building };
}

async function searchByNameOrPhone(term: string, orgId: string): Promise<CustomerHit[]> {
  const { data, error } = await supabase.from('customers')
    .select(`id, full_name, phone, status_v2,
      contract_customers!contract_customers_customer_id_fkey(
        contracts!contract_customers_contract_id_fkey!inner(start_date,
          rooms!contracts_room_id_fkey(name, buildings!rooms_building_id_fkey(name, code))))`)
    .eq('organization_id', orgId).is('deleted_at', null)
    .in('contract_customers.contracts.status', LIVE_CONTRACT).is('contract_customers.contracts.deleted_at', null)
    .or(`full_name.ilike.%${term}%,phone.ilike.%${phoneDigits(term) || term}%`)
    .order('updated_at', { ascending: false }).order('id').limit(CUSTOMER_HITS + 1);
  if (error) throw error;
  if (!data) throw new Error('Chưa tải đủ danh sách khách hàng.');
  return data.map(({ id, full_name, phone, status_v2, contract_customers }) => {
    const contract = currentContract(contract_customers.map(link => link.contracts));
    return {
      id, full_name, phone, room: contract?.rooms?.name, building: shortBuilding(contract?.rooms?.buildings),
      stay: contract ? stayFrom(contract.start_date) : status_v2 ? STAY[status_v2] : null,
    };
  });
}

async function searchByRoom({ room, building }: { room?: string; building?: string }, orgId: string): Promise<CustomerHit[]> {
  let read = supabase.from('contracts')
    .select(`start_date, rooms!contracts_room_id_fkey!inner(name, buildings!rooms_building_id_fkey!inner(name, code)),
      contract_customers!contract_customers_contract_id_fkey(customers!contract_customers_customer_id_fkey(id, full_name, phone, deleted_at))`)
    .eq('organization_id', orgId).is('deleted_at', null).in('status', LIVE_CONTRACT);
  if (room) read = read.ilike('rooms.name', `%${room}%`);
  // Toà «45/3 Trần Thái Tông» hiện trên thẻ là «45TTT», nên gõ tên hay gõ mã đều phải ra.
  if (building) read = read.or(`name.ilike.%${building}%,code.ilike.%${building}%`, { referencedTable: 'rooms.buildings' });
  const { data, error } = await read.order('start_date', { ascending: false }).order('id').limit(ROOM_READS);
  if (error) throw error;
  if (!data) throw new Error('Chưa tải đủ danh sách khách hàng.');
  // Đúng phòng đang gõ đứng đầu («302» trước «1302»), còn lại theo số phòng cho dễ dò.
  const other = (name: string) => Number(!room || roomNumber(name) !== roomNumber(room));
  data.sort((a, b) => other(a.rooms.name) - other(b.rooms.name) || a.rooms.name.localeCompare(b.rooms.name, 'vi', { numeric: true }));
  return data.flatMap(({ start_date, rooms, contract_customers }) => contract_customers.flatMap(({ customers: person }) =>
    person && !person.deleted_at
      ? [{ id: person.id, full_name: person.full_name, phone: person.phone, room: rooms.name, building: shortBuilding(rooms.buildings), stay: stayFrom(start_date) }]
      : []));
}

/** Tìm khách theo tên, số điện thoại; chữ tìm giống mã phòng thì hỏi thêm một lượt song song theo phòng và toà. */
export function useSearchCustomers(term: string, orgId: string | null) {
  const q = term.trim().replace(/[%_*,()"\\]/g, '').trim();
  return useQuery({
    queryKey: ['zalo', 'customer-search', orgId, q],
    meta: {label:'khách hàng theo tên hoặc số điện thoại',errorDisplay:'inline'},
    enabled: !!orgId && term.trim().length >= 2,
    staleTime: 30_000,
    retry: 1,
    queryFn: async (): Promise<CustomerHit[]> => {
      if (q.length < 2 || !orgId) return [];
      const place = roomCodes(q);
      const [inRoom, named] = await Promise.all([place ? searchByRoom(place, orgId) : [], searchByNameOrPhone(q, orgId)]);
      const seen = new Set<string>();
      return [...inRoom, ...named].filter(hit => !seen.has(hit.id) && seen.add(hit.id)).slice(0, CUSTOMER_HITS + 1);
    },
  });
}
