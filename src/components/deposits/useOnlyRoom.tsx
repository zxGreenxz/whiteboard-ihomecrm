import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { forgetOpened, openedWith } from '@/lib/openedWith';

const ROOM = 'flt:deposits:room';

/**
 * Trang Cọc mở từ một phòng trên Bảng chính thì chỉ hiện đúng phòng đó. `bar` đứng thay cho các con số tổng, vốn không
 * phải của phòng này. Mở trang cách khác thì `id` và `bar` là null, trang như thường.
 */
export function useOnlyRoom() {
  const [id, setId] = useState(() => openedWith(ROOM));
  const [name] = useState(() => openedWith('flt:deposits:room-name'));
  const clear = () => { forgetOpened(ROOM); setId(null); };
  const bar = id && (
    <div role="status" className="flex items-center justify-between gap-3 rounded-xl border bg-card px-4 py-2.5 text-sm">
      <span className="min-w-0">Đang chỉ xem <strong>{name ?? 'một phòng'}</strong></span>
      <Button type="button" variant="outline" className="h-11 shrink-0" onClick={clear}>Xem tất cả</Button>
    </div>
  );
  return { id, bar: bar || null, clear };
}
