import { InfoLine } from './infoCards';
import type { ZaloConversation } from './types';

/** Các dòng đọc được từ Zalo: tên công khai, toà theo nhãn, thẻ, mô tả nhóm. */
export default function ZaloContactInfo({ conv, shownName }: { conv: ZaloConversation; shownName: string }) {
  const { tags, desc } = conv.profile;
  return (
    <>
      {conv.peerName && conv.peerName !== shownName && <InfoLine label="Tên Zalo">{conv.peerName}</InfoLine>}
      {conv.workBuilding && <InfoLine label="Toà theo nhãn">{conv.workBuilding}</InfoLine>}
      {!!tags?.length && <InfoLine label="Thẻ">{tags.map(tag => tag.l).join(', ')}</InfoLine>}
      {desc && (
        <div className="dong"><span className="gi" style={{ fontWeight: 400, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}><small>{conv.isGroup ? 'Mô tả nhóm' : 'Mô tả'}</small>{desc}</span></div>
      )}
    </>
  );
}
