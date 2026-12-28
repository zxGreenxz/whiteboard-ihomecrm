// Danh sách nơi nhận, dùng chung cho «Gửi hàng loạt» và «Gửi cho người khác».
import { memo, useMemo } from 'react';
import { zaloLabelKey } from './conversationState';
import { labelColor } from './LabelFilter';
import { placeOf, type Places } from './recipients';
import type { ZaloConversation, ZaloLabel } from './types';
import { PickRow } from './ui/bits';
import { useChatPlates } from './ui/plates';
import ZaloAvatar from './ZaloAvatar';
import './guiTin.css';

interface Props {
  rows: ZaloConversation[];
  chosen: Places;
  labels: ZaloLabel[];
  onToggle: (conversation: ZaloConversation) => void;
  avatar: number;
  /** Đã đủ số nơi cho phép: ghi lý do ở đây, các dòng chưa chọn sẽ khoá. */
  full?: string;
  disabled?: boolean;
}

/** Tới 400 dòng nên ghi nhớ lại: gõ chữ ở ô nội dung không vẽ lại cả danh sách. */
const RecipientList = memo(function RecipientList({ rows, chosen, labels, onToggle, avatar, full, disabled }: Props) {
  const { plate, describe } = useChatPlates();
  const labelByKey = useMemo(() => new Map(labels.map(label => [zaloLabelKey(label), label])), [labels]);
  return (
    <>
      {rows.map(conversation => {
        const { name, tag } = plate(conversation), picked = chosen.get(placeOf(conversation)), on = picked?.id === conversation.id;
        const about = picked && !on ? 'Đã chọn qua nick khác' : describe(conversation);
        const marks = (conversation.labelIds ?? []).slice(0, 3).flatMap(labelId =>
          labelByKey.get(zaloLabelKey({ accountId: conversation.accountId ?? '', labelId })) ?? []);
        return (
          <PickRow
            key={conversation.id} on={on} onToggle={() => onToggle(conversation)} name={name} tag={tag}
            avatar={<ZaloAvatar url={conversation.avatarUrl} initials={conversation.initials} tone={conversation.tone} size={avatar} fontSize={13} />}
            sub={about || marks.length ? <>{about}{marks.map(label => (
              <span key={zaloLabelKey(label)} className="gui-nhan" title={label.name} style={{ background: labelColor(label.color) }} />
            ))}</> : undefined}
            disabled={disabled || (!picked && !!full)} title={picked ? undefined : full}
          />
        );
      })}
    </>
  );
});
export default RecipientList;

/** Danh bạ dài hơn một trang thì có hai nút lật trang ở cuối. */
export function Pager({ page, last, onPage }: { page: number; last: number; onPage: (page: number) => void }) {
  if (!last) return null;
  return (
    <div className="gui-trang">
      <button type="button" className="link" disabled={!page} onClick={() => onPage(page - 1)}>Trang trước</button>
      <span className="phu so">{page + 1} / {last + 1}</span>
      <button type="button" className="link" disabled={page === last} onClick={() => onPage(page + 1)}>Trang sau</button>
    </div>
  );
}
