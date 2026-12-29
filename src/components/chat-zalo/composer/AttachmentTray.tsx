import { Plus, X } from 'lucide-react';
import { MAX_ALBUM } from '@/hooks/chat-zalo/useZaloMedia';
import type { PendingFile } from '../chatDrafts';
import { fileBadge, fileSize } from '../messageText';
import Ic from '../ui/Ic';

interface Props {
  items: PendingFile[];
  /** Đang gửi, hoặc chưa rõ đã gửi chưa: giữ nguyên khay, không thêm bớt. */
  frozen: boolean;
  onAdd: () => void;
  onRemove: (index: number) => void;
}

/** Ảnh hoặc tệp đã chọn, chờ bấm Gửi. */
export default function AttachmentTray({ items, frozen, onAdd, onRemove }: Props) {
  const [first] = items;
  if (!first) return null;
  if (!first.previewUrl) {
    const { name, size } = first.file;
    const badge = fileBadge(name);
    return (
      <div className="khay-tep">
        <span className="loai" style={{ background: badge.color }}>{badge.text}</span>
        <span className="gi"><b className="cat">{name}</b><small>{fileSize(size)}, mỗi tệp tối đa 25 MB</small></span>
        {!frozen && <button type="button" className="nb" aria-label="Bỏ tệp này" onClick={() => onRemove(0)}><Ic icon={X} size="sm" /></button>}
      </div>
    );
  }
  return (
    <div className="khay-anh cuon">
      {items.map(({ file, previewUrl }, index) => (
        <span key={previewUrl}>
          <img className="h" src={previewUrl} alt={file.name} />
          {!frozen && <button type="button" className="bo-anh" aria-label="Bỏ ảnh này" onClick={() => onRemove(index)}><span><Ic icon={X} size="xs" /></span></button>}
        </span>
      ))}
      {!frozen && items.length < MAX_ALBUM && <button type="button" onClick={onAdd}><Ic icon={Plus} />Thêm<small>{items.length}/{MAX_ALBUM} ảnh</small></button>}
    </div>
  );
}
