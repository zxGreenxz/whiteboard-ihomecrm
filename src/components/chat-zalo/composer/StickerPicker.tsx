import { useState } from 'react';
import type { StickerItem, useStickerSearch } from '@/hooks/chat-zalo/useZaloMedia';
import { Chip, SearchBox } from '../ui/bits';

const QUICK = ['cảm ơn', 'xin chào', 'ok', 'vui', 'xin lỗi'];

interface Props {
  accountId: string;
  /** Lượt tìm nằm ở ô soạn, để đóng bảng rồi mở lại vẫn còn kết quả. */
  search: ReturnType<typeof useStickerSearch>;
  onPick: (sticker: StickerItem) => void;
}

/** Tìm sticker trong kho của Zalo, bấm vào là gửi ngay. */
export default function StickerPicker({ accountId, search, onPick }: Props) {
  const [keyword, setKeyword] = useState(search.variables?.keyword ?? '');
  const find = (words: string) => {
    setKeyword(words);
    if (words.trim() && !search.isPending) search.mutate({ accountId, keyword: words.trim() });
  };
  return (
    <div className="bang cuon" role="group" aria-label="Sticker">
      <div className="dau-bang">
        <SearchBox
          value={keyword} onChange={setKeyword} label="Tìm sticker" placeholder="Tìm sticker, ví dụ cảm ơn"
          onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); find(keyword); } }}
        />
        <button type="button" className="link" disabled={!keyword.trim() || search.isPending} onClick={() => find(keyword)}>Tìm</button>
      </div>
      {search.isPending ? (
        <div className="dans" role="status" aria-label="Đang tìm sticker">{Array.from({ length: 8 }, (_, index) => <span key={index} className="xam" />)}</div>
      ) : !search.data ? (
        <div className="dan-goi-y">{QUICK.map(words => <Chip key={words} on={false} onClick={() => find(words)}>{words}</Chip>)}</div>
      ) : !search.data.length ? <p className="phu">Không có sticker nào khớp.</p> : (
        <div className="dans">
          {search.data.map(sticker => (
            <button key={sticker.id} type="button" aria-label={sticker.text || 'Sticker'} title={sticker.text || undefined} onClick={() => onPick(sticker)}>
              {sticker.url ? <img referrerPolicy="no-referrer" loading="lazy" src={sticker.url} alt="" /> : sticker.text || 'Sticker'}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
