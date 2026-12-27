/**
 * Tra xem AI vừa làm thay đổi một ô: đọc nhật ký phiếu, nhật ký hoá đơn, nhật ký thao tác nhân viên và danh sách
 * khoá phòng trong khoảng giữa hai lần đọc. Người xem không có quyền đọc nhật ký thì RLS trả rỗng và tin không có tên.
 */
import type { QueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { fetchOrganizationMembers } from '@/hooks/useOrganizationAuthorization';
import type { RoomSaleLockList } from '@/lib/roomSaleLockRpc';
import type { TileChange } from './changeTracker';
import type { RowRef } from './types';

/** Nới về trước: đồng hồ máy và máy chủ lệch nhau, tín hiệu tức thời tới sau khi ghi vài giây. */
const SLACK_MS = 90_000;
/** Vắng mặt lâu quá thì trong khoảng đó có thể nhiều người cùng làm; chỉ ghi tên khi còn chắc. */
const LONGEST_MS = 6 * 60 * 60 * 1000;

const idsOf = (refs: readonly RowRef[], kinds: readonly RowRef['kind'][]): string[] =>
  [...new Set(refs.filter((ref) => kinds.includes(ref.kind)).map((ref) => ref.id))];

interface Person {
  id: string | null;
  name: string | null;
}
export interface Actor {
  name: string;
  /** Chỉ có người đang xem làm, không có ai khác. */
  mine: boolean;
}

/** Một người thì ghi tên người đó; nhiều người cùng làm thì ghi người đầu và số người còn lại. */
export function describeActors(people: readonly Person[], me: string): Actor | null {
  const names = new Map<string, string>();
  for (const { id, name } of people) {
    const shown = id === me ? 'Bạn' : name?.trim();
    if (shown) names.set(id ?? shown, shown);
  }
  const [first] = names.values();
  if (!first) return null;
  return { name: names.size === 1 ? first : `${first} và ${names.size - 1} người khác`, mine: names.size === 1 && names.has(me) };
}

const organizationMembers = async (): Promise<Person[]> =>
  (await fetchOrganizationMembers()).members.map((member) => ({ id: member.userId, name: member.fullName }));

/**
 * Mã người thành tên. Quản lý đọc được hồ sơ người cùng nhóm; chủ công ty thì đọc được danh sách thành viên.
 * Mỗi bên chỉ có một trong hai, nên thử hồ sơ trước, còn thiếu mới hỏi danh sách thành viên.
 */
async function named(client: QueryClient, found: readonly (string | null)[], me: string): Promise<Person[]> {
  const ids = [...new Set(found.filter((id): id is string => !!id))];
  const others = ids.filter((id) => id !== me);
  const names = new Map<string, string | null>();
  if (others.length) {
    const { data, error } = await supabase.from('profiles').select('id, full_name').in('id', others);
    if (error) throw error;
    for (const row of data) names.set(row.id, row.full_name);
  }
  if (others.some((id) => !names.get(id)?.trim())) {
    let members: Person[] = [];
    try {
      members = await client.fetchQuery({
        queryKey: ['bang-chinh', 'thanh-vien', me],
        queryFn: organizationMembers,
        retry: false,
        staleTime: 5 * 60_000,
        meta: { errorDisplay: 'inline', label: 'tên thành viên' },
      });
    } catch { /* Không có quyền xem thành viên: tin vẫn đứng, chỉ thiếu tên. */ }
    for (const member of members) if (member.id && !names.get(member.id)?.trim()) names.set(member.id, member.name);
  }
  return ids.map((id) => ({ id, name: names.get(id) ?? null }));
}

/** Khoá tạm không vào nhật ký phòng, nhưng danh sách khoá mà bảng đang giữ đã ghi sẵn người khoá. */
export function lockActors(lists: readonly (RoomSaleLockList | undefined)[], rooms: readonly string[], from: string): Person[] {
  return lists.flatMap((list) => list?.locks ?? [])
    .filter((lock) => rooms.includes(lock.room_id) && Date.parse(lock.locked_at) >= Date.parse(from))
    .map((lock) => ({ id: lock.locked_by, name: lock.locked_by_name }));
}

/** Nhận cọc giữ phòng cũng không vào nhật ký phòng: người lập phiếu của phòng đó là người vừa làm. */
async function roomVoucherActors(client: QueryClient, rooms: string[], from: string, me: string): Promise<Person[]> {
  if (!rooms.length) return [];
  const { data, error } = await supabase
    .from('income_expenses')
    .select('user_id, created_at')
    .in('room_id', rooms)
    .is('repeat_parent_id', null) // phiếu định kỳ do máy lập, không phải người ở phòng này vừa làm
    .gte('created_at', from)
    .order('created_at', { ascending: false })
    .limit(20);
  if (error) throw error;
  return named(client, data.map((row) => row.user_id), me);
}

export interface VoucherHand {
  user_id: string | null;
  created_at: string | null;
  approved_by: string | null;
  approved_at: string | null;
  repeat_parent_id: string | null;
}

/**
 * Ai lập, ai duyệt phiếu trong khoảng này. Nhật ký phiếu bỏ sót phần lớn lần duyệt, còn hai cột này thì luôn có.
 * Phiếu định kỳ do máy lập lúc 01:00 nhưng chép tên người lập phiếu gốc, tự duyệt thì cùng một mốc giờ: bỏ cả hai.
 */
export function voucherHands(vouchers: readonly VoucherHand[], from: string): string[] {
  const recent = (stamp: string | null) => !!stamp && Date.parse(stamp) >= Date.parse(from);
  return vouchers.flatMap((voucher) => {
    const byMachine = !!voucher.repeat_parent_id;
    return [
      recent(voucher.approved_at) && !(byMachine && voucher.approved_at === voucher.created_at) ? voucher.approved_by : null,
      recent(voucher.created_at) && !byMachine ? voucher.user_id : null,
    ];
  }).filter((id): id is string => !!id);
}

async function voucherActors(client: QueryClient, ids: string[], from: string, me: string): Promise<Person[]> {
  if (!ids.length) return [];
  const [log, vouchers] = await Promise.all([
    supabase.from('income_expense_audit_log').select('actor_id, actor_name, created_at')
      .in('income_expense_id', ids).gte('created_at', from).order('created_at', { ascending: false }).limit(20),
    supabase.from('income_expenses').select('user_id, created_at, approved_by, approved_at, repeat_parent_id').in('id', ids),
  ]);
  if (log.error) throw log.error;
  if (vouchers.error) throw vouchers.error;
  const logged = log.data.map((row): Person => ({ id: row.actor_id, name: row.actor_name }));
  const known = new Set(logged.map((person) => person.id));
  return [...logged, ...await named(client, voucherHands(vouchers.data, from).filter((id) => !known.has(id)), me)];
}

async function invoiceActors(ids: string[], from: string): Promise<Person[]> {
  if (!ids.length) return [];
  const { data, error } = await supabase
    .from('invoice_audit_log')
    .select('actor_id, actor_name, created_at')
    .in('invoice_id', ids)
    .gte('created_at', from)
    .order('created_at', { ascending: false })
    .limit(20);
  if (error) throw error;
  return data.map((row) => ({ id: row.actor_id, name: row.actor_name }));
}

async function staffActors(client: QueryClient, ids: string[], from: string, me: string): Promise<Person[]> {
  if (!ids.length) return [];
  const { data, error } = await supabase
    .from('staff_activity_events')
    .select('actor_id, occurred_at')
    .in('row_id', ids)
    .gte('occurred_at', from)
    .order('occurred_at', { ascending: false })
    .limit(20);
  if (error) throw error;
  return named(client, data.map((row) => row.actor_id), me);
}

export async function lookupActors(client: QueryClient, change: TileChange, me: string): Promise<Actor | null> {
  if (!change.refs.length || change.at - change.since > LONGEST_MS) return null;
  const from = new Date(change.since - SLACK_MS).toISOString();
  let actor: Actor | null = null;
  try {
    actor = await client.fetchQuery({
      queryKey: ['bang-chinh', 'ai-vua-lam', change.key],
      retry: false,
      staleTime: Infinity,
      queryFn: async () => {
        const rooms = idsOf(change.refs, ['room']);
        const locks = lockActors(
          client.getQueriesData<RoomSaleLockList>({ queryKey: ['room-sale-locks'] }).map(([, list]) => list), rooms, from,
        );
        const [vouchers, invoices, staff] = await Promise.all([
          voucherActors(client, idsOf(change.refs, ['voucher']), from, me),
          invoiceActors(idsOf(change.refs, ['invoice']), from),
          staffActors(client, idsOf(change.refs, ['room', 'contract']), from, me),
        ]);
        const people = [...locks, ...vouchers, ...invoices, ...staff];
        return describeActors(people.length ? people : await roomVoucherActors(client, rooms, from, me), me);
      },
      meta: { errorDisplay: 'inline', label: 'người vừa thao tác' },
    });
  } catch { /* Không có tên là chuyện bình thường (thiếu quyền, mất mạng): tin thay đổi vẫn đúng. */ }
  return actor;
}
