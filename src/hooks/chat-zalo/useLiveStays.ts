import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { fetchAllRows } from '@/lib/supabaseFetchAll';
import type { LiveStay, ZaloConversation } from '@/components/chat-zalo/types';
import { currentContract, LIVE_CONTRACT, stayOf, type StayContract } from './useZaloCrmProfile';

/** Mã khách nằm trong đường dẫn khi hỏi, nên chia nhỏ để đường dẫn không quá dài. */
const IDS_PER_READ = 150;
const REREAD_MS = 10 * 60_000;
type Stays = ReadonlyMap<string, LiveStay | null>;
const NONE: Stays = new Map();

/**
 * Phòng đang thuê của những khách đã gắn với cuộc chat, theo mã khách. Đọc từ hợp đồng còn hiệu lực chứ không theo mã phòng lưu
 * ở cuộc chat, vì mã đó không đổi theo khi khách dời phòng hay trả phòng. null là không thấy hợp đồng nào: đã trả phòng, hoặc
 * toà ngoài quyền xem. Lỗi tải không chặn danh sách nhưng phải báo, vì lọc theo toà và khách trọ lúc đó thiếu người.
 */
export function useLiveStays(conversations: ZaloConversation[], orgId: string | null) {
  const ids = useMemo(() => [...new Set(conversations.flatMap(({ customerId }) => customerId ? [customerId] : []))].sort(), [conversations]);
  const query = useQuery({
    queryKey: ['zalo', 'live-stays', orgId, ids],
    meta: { label: 'phòng của khách trong danh sách chat', errorDisplay: 'inline' },
    enabled: !!orgId && ids.length > 0,
    // Trang mở cả ngày thì thẻ vẫn đổi theo khi khách dời hay trả phòng. Tab đang ẩn thì không đọc, nên quay lại mà quá hạn là đọc ngay.
    refetchInterval: REREAD_MS,
    refetchOnWindowFocus: ({ state }) => Date.now() - state.dataUpdatedAt >= REREAD_MS,
    placeholderData: previous => previous,
    queryFn: async (): Promise<Stays> => {
      const rentals = new Map<string, StayContract[]>(ids.map(id => [id, []]));
      for (let from = 0; from < ids.length; from += IDS_PER_READ) {
        const part = ids.slice(from, from + IDS_PER_READ);
        const rows = await fetchAllRows<{ customer_id: string; contracts: StayContract }>(
          (f, t) => supabase.from('contract_customers')
            .select(`customer_id, contracts!contract_customers_contract_id_fkey!inner(id, start_date,
              rooms!contracts_room_id_fkey(id, name, buildings!rooms_building_id_fkey(name, code)))`)
            .in('customer_id', part).eq('contracts.organization_id', orgId ?? '').in('contracts.status', LIVE_CONTRACT).is('contracts.deleted_at', null)
            .order('id', { ascending: true }).range(f, t),
          { label: 'zalo.live-stays' },
        );
        for (const { customer_id, contracts } of rows ?? []) rentals.get(customer_id)?.push(contracts);
      }
      return new Map([...rentals].map(([id, contracts]) => {
        const contract = currentContract(contracts);
        return [id, contract ? stayOf(contract) : null];
      }));
    },
  });
  // Gắn thêm một khách là đọc lại cả lượt. Lượt đó hỏng thì giữ những thẻ đã đọc được.
  const [known, setKnown] = useState(NONE);
  if (query.data && query.data !== known) setKnown(query.data);
  return { stays: query.data ?? known, query };
}
