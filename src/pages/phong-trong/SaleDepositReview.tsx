import { useEffect, useState } from 'react';
import { Copy, Download, FileText, Pencil, Share2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { summaryText, type CommissionSummary } from './saleDepositRequest';

function DownloadItem({ file, index, proofCount }: { file: File; index: number; proofCount: number }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  const label = !index ? 'Ảnh tóm tắt' : index <= proofCount ? 'Giấy cọc ' + index : 'Biên nhận chuyển khoản ' + (index - proofCount);
  return <a className="sd-download" href={url || undefined} download={file.name}>
    {file.type === 'application/pdf' ? <FileText size={30} /> : url && <img src={url} alt="" />}
    <span>{label}<small>{file.type === 'application/pdf' ? 'PDF' : 'Ảnh'} · {Math.ceil(file.size / 1024)} KB</small></span>
    <Download size={17} aria-label="Tải xuống" />
  </a>;
}

interface Props {
  summary: CommissionSummary;
  files: File[];
  proofCount: number;
  onEdit: () => void;
}

export default function SaleDepositReview({ summary, files, proofCount, onEdit }: Props) {
  const [notice, setNotice] = useState('');
  const [sharing, setSharing] = useState(false);
  const supported = !!navigator.share && !!navigator.canShare?.({ files });
  const share = async () => {
    setNotice('');
    setSharing(true);
    try {
      // Một số ứng dụng bỏ phần chữ khi nhận ảnh. Gửi cả tóm tắt dưới dạng tệp.
      await navigator.share({ files });
      setNotice('Kiểm tra trong cuộc trò chuyện để chắc rằng quản lý đã nhận đủ hồ sơ.');
    } catch (error) {
      setNotice((error instanceof DOMException || error instanceof Error) && error.name === 'AbortError' ? 'Đã hủy chia sẻ.' :
        'Chưa chia sẻ được. Tải các tệp bên trên và gửi riêng cho quản lý.');
    } finally {
      setSharing(false);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(summaryText(summary));
      setNotice(files.length > proofCount + 1
        ? 'Đã sao chép nội dung. Nhớ gửi kèm giấy cọc và biên nhận trong tin nhắn riêng.'
        : 'Đã sao chép nội dung. Nhớ gửi kèm giấy cọc trong tin nhắn riêng.');
    } catch {
      setNotice('Trình duyệt chưa cho sao chép. Bạn có thể tải ảnh tóm tắt.');
    }
  };
  return <div className="sd-review">
    <section className="sd-card">
      <div className="sd-location">
        <span>{summary.building}</span> · <strong>Phòng {summary.room}</strong>
      </div>
      {summary.sections.map(({ title, rows }) => <div key={title} className="sd-section">
        <h2>{title}</h2>
        <dl>{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      </div>)}
      <button type="button" className="sd-link" onClick={onEdit}><Pencil size={14} />Chỉnh sửa thông tin</button>
    </section>
    <aside className="sd-card">
      <h2>Gửi cho quản lý</h2>
      <p className="sd-hint">{supported
        ? 'Có CCCD và số tài khoản. Chỉ gửi riêng cho quản lý.'
        : 'Tải từng tệp có CCCD và số tài khoản, rồi gửi riêng cho quản lý.'}</p>
      {files.map((file, index) => <DownloadItem key={index} file={file} index={index} proofCount={proofCount} />)}
      {supported && <Button type="button" disabled={sharing} onClick={share} className="sd-submit"><Share2 size={17} />Chia sẻ {files.length} tệp</Button>}
      <Button type="button" className="sd-copy" variant="outline" onClick={copy}><Copy size={16} />Sao chép nội dung</Button>
      <p role="status" className="sd-hint">{notice || 'Trang này không tự gửi hồ sơ hoặc tạo phiếu chi.'}</p>
    </aside>
  </div>;
}
