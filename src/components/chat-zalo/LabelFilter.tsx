import { useState } from 'react';
import { Check, Tag, UserRound, X } from 'lucide-react';
import { zaloLabelKey } from './conversationState';
import type { ZaloLabel } from './types';
import { ChatMenu, MenuRow } from './ui/Layer';
import { menuUnder, type MenuAt } from './ui/menuAt';
import { Chip } from './ui/bits';

export function labelColor(color?: string | null): string {
  return color && /^(#|rgb|hsl)/i.test(color) ? color : 'hsl(210 10% 60%)';
}

interface Props {
  labels: ZaloLabel[];
  selectedLabel: string | null;
  onSelect: (labelKey: string | null) => void;
  /** Dòng đầu chỉ có ở danh sách trò chuyện: khách đang hỏi phòng, chưa có hợp đồng. */
  lead?: { on: boolean; count?: number; onSelect: () => void };
}

/** Nút «Phân loại»: lọc theo nhãn đặt trong Zalo. Nhiều nick có nhãn trùng tên nên ghi thêm tên nick dưới nhãn. */
export default function LabelFilter({ labels, selectedLabel, onSelect, lead }: Props) {
  const [at, setAt] = useState<MenuAt | null>(null);
  const active = labels.find(label => zaloLabelKey(label) === selectedLabel);
  const manyNicks = new Set(labels.map(label => label.accountId)).size > 1;
  const title = (label: ZaloLabel) => `${label.emoji ?? ''} ${label.name}`.trim();
  return (
    <>
      <Chip on={!!active || !!lead?.on} menu onClick={event => setAt(menuUnder(event.currentTarget))}>
        {active ? title(active) : lead?.on ? 'Khách hỏi phòng' : 'Phân loại'}
      </Chip>
      <ChatMenu open={!!at} at={at} label="Phân loại" onClose={() => setAt(null)}>
        {lead && <MenuRow icon={lead.on ? Check : UserRound} label="Khách hỏi phòng" hint={lead.count?.toString()} onSelect={lead.onSelect} />}
        {labels.map(label => {
          const key = zaloLabelKey(label), on = key === selectedLabel;
          return (
            <MenuRow
              key={key} icon={on ? Check : Tag} tint={on ? undefined : labelColor(label.color)} label={title(label)}
              sub={manyNicks ? label.accountName : undefined} hint={label.conversationCount?.toString()} onSelect={() => onSelect(key)}
            />
          );
        })}
        {!labels.length && <p className="phu loi-menu">Chưa có nhãn nào. Nhãn đặt trong Zalo sẽ hiện ở đây sau khi đồng bộ.</p>}
        {(active || lead?.on) && <MenuRow icon={X} label="Bỏ lọc" onSelect={() => onSelect(null)} />}
      </ChatMenu>
    </>
  );
}
