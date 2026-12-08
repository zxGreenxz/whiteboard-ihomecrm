import { TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SALE_BONUS_IN_PROMO_WARNING, promoMentionsSaleBonus } from './quickRoomDraft';

/**
 * Cảnh báo tại chỗ khi ô Khuyến mãi (gửi khách) nhắc thưởng sale / hoa hồng. Có `onMove` (form
 * có ô Thưởng sale) thì kèm nút tách đúng mệnh đề đó sang ô Thưởng sale; không có thì chỉ cảnh báo.
 */
export function SaleBonusInPromoHint({ text, onMove, className }: { text: string | null | undefined; onMove?: () => void; className?: string }) {
  if (!promoMentionsSaleBonus(text)) return null;
  return (
    <div role="alert" className={'flex flex-wrap items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-2 text-xs text-amber-900 ' + (className ?? '')}>
      <TriangleAlert className="h-4 w-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">{SALE_BONUS_IN_PROMO_WARNING}</span>
      {onMove && (
        <Button type="button" size="sm" variant="outline" className="h-9 bg-white" onClick={onMove}>
          Chuyển sang ô Thưởng sale
        </Button>
      )}
    </div>
  );
}
