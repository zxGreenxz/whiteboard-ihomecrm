// ChungTuThanhToan — ảnh/chứng từ đang đính trên phiếu chi.
//
// Cùng nguồn dữ liệu với dòng phiếu bên Thu chi (`income_expenses.attachments`),
// nên ảnh thêm ở đâu cũng hiện ở cả hai chỗ. Bấm ảnh thì phóng to bằng
// `AttachmentLightbox` sẵn có. Thêm ảnh nằm trong hộp Chi của trang Thu chi.
//
// Giá trị trong `attachments` có hai đời: URL public cũ và path Storage mới.
// `useSignedUrl` tự nhận ra và ký path; URL cũ thì trả nguyên.

import { useMemo, useState } from 'react';
import { AttachmentLightbox } from '@/components/ui/attachment-lightbox';
import { useSignedUrl } from '@/hooks/useSignedUrl';

function AnhNho({ url, onClick }: { url: string; onClick: () => void }) {
  const src = useSignedUrl(url);
  return (
    <button type="button" className="cs-anh" onClick={onClick} title="Bấm để phóng to">
      {src
        ? <img src={src} alt="Chứng từ đã đính" loading="lazy" />
        : <span className="cs-anh-cho" />}
    </button>
  );
}

export function ChungTuThanhToan({ attachments }: { attachments: string[] }) {
  const [mo, setMo] = useState<number | null>(null);
  const anh = useMemo(() => [...new Set(attachments.filter(Boolean))], [attachments]);
  if (anh.length === 0) return <div className="cs-note-s">Chưa có ảnh chứng từ. Thêm ảnh ngay trong hộp Chi.</div>;
  return (
    <>
      <div className="cs-anh-hang">
        {anh.map((url, i) => <AnhNho key={url} url={url} onClick={() => setMo(i)} />)}
      </div>
      <div className="cs-note-s" style={{ marginTop: 6 }}>
        {anh.length} ảnh đã đính trên phiếu · bấm để phóng to.
      </div>
      <AttachmentLightbox attachments={anh} index={mo} onIndexChange={setMo} />
    </>
  );
}
