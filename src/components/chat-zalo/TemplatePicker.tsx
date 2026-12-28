import { useEffect, useRef, type CSSProperties } from 'react';
import clsx from 'clsx';
import type { ZaloTemplateItem } from '@/hooks/useZaloChat';

interface Props {
  /** Bỏ trống khi chưa tải xong. */
  templates?: ZaloTemplateItem[];
  /** Đang lọc bằng chữ gõ sau dấu «/». */
  filtered: boolean;
  /** Mẫu đang được chọn bằng phím mũi tên. */
  current?: number;
  onPick: (body: string) => void;
  /** Mở phần sửa mẫu, chỉ có khi được phép. */
  onManage?: () => void;
}

/** Bảng mẫu tin, mở bằng nút «Mẫu tin» hoặc gõ «/» ở đầu ô soạn. */
export default function TemplatePicker({ templates, filtered, current, onPick, onManage }: Props) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { if (current !== undefined) list.current?.children[current]?.scrollIntoView?.({ block: 'nearest' }); }, [current]);
  return (
    <div className="bang cuon" role="group" aria-label="Mẫu tin">
      <div className="dau-bang"><b>Mẫu tin</b>{onManage && <button type="button" className="link" onClick={onManage}>Thêm, sửa mẫu</button>}</div>
      {!templates ? <div className="cho-mau" role="status" aria-label="Đang tải mẫu tin"><span className="xam" /><span className="xam" /><span className="xam" /></div>
        : !templates.length ? <p className="phu">{filtered ? 'Không có mẫu nào khớp.' : 'Chưa có mẫu tin nào.'}</p>
        : (
          <div ref={list} className="mau-list">
            {templates.map((template, index) => (
              <button
                key={template.id} type="button" className={clsx('mau-chon', index === current && 'chon')} style={{ '--c': template.color } as CSSProperties}
                onMouseDown={event => event.preventDefault()} onClick={() => onPick(template.body)}
              ><b>{template.title}</b><span>{template.body}</span></button>
            ))}
          </div>
        )}
    </div>
  );
}
