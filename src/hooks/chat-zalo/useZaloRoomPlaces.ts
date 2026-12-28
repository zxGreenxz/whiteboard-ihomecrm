import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { fetchAllRows } from '@/lib/supabaseFetchAll';
import { shortBuilding, type RoomPlace } from '@/components/chat-zalo/roomTag';
import type { ZaloConversation } from '@/components/chat-zalo/types';

/** Mã phòng nằm trong đường dẫn khi hỏi, nên chia nhỏ để đường dẫn không quá dài. */
const IDS_PER_READ = 150;
interface RoomRow { id: string; name: string | null; buildings: { name: string | null; code: string | null } | null }

/**
 * Phòng và toà của những cuộc chat đã gắn hồ sơ, tra theo mã phòng. Chỉ để hiện thẻ «302 - 32PVC», nên phòng nào người
 * dùng không được xem thì không có trong kết quả, và lỗi tải không chặn danh sách.
 */
export function useZaloRoomPlaces(conversations: ZaloConversation[], orgId: string | null): ReadonlyMap<string, RoomPlace> {
  const ids = useMemo(() => [...new Set(conversations.flatMap(c => c.roomId ? [c.roomId] : []))].sort(), [conversations]);
  const { data } = useQuery({
    queryKey: ['zalo', 'room-places', orgId, ids],
    meta: { label: 'phòng của khách trong danh sách chat', errorDisplay: 'inline' },
    enabled: !!orgId && ids.length > 0,
    staleTime: 10 * 60_000,
    retry: 1,
    placeholderData: previous => previous,
    queryFn: async (): Promise<Map<string, RoomPlace>> => {
      const places = new Map<string, RoomPlace>();
      for (let from = 0; from < ids.length; from += IDS_PER_READ) {
        const part = ids.slice(from, from + IDS_PER_READ);
        const rows = await fetchAllRows<RoomRow>(
          (f, t) => supabase.from('rooms').select('id, name, buildings ( name, code )').in('id', part).order('id', { ascending: true }).range(f, t),
          { label: 'zalo.room-places' },
        );
        for (const row of rows ?? []) places.set(row.id, { room: row.name, building: shortBuilding(row.buildings) });
      }
      return places;
    },
  });
  return data ?? EMPTY;
}
const EMPTY: ReadonlyMap<string, RoomPlace> = new Map();
