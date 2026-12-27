// Tải và cài extension "iHome Tạm trú" khi CRM không thấy dấu hiệu extension trên
// trang, hoặc thấy bản cũ. Chrome không cho web tự cài nên người dùng nạp tay.
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { TAM_TRU_EXT_BAN, TAM_TRU_EXT_GOI_CAI } from '@/lib/tamTruBridge';

export interface TamTruInstallDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRetry: () => void;
  /** Có giá trị khi extension đã cài nhưng là bản cũ chưa biết việc cần làm (vd huỷ đăng ký). */
  banCu?: string | null;
  /** Tên nút gọi lại ở bước cuối, vd "Huỷ đăng ký tạm trú trên DVC". */
  tenNut?: string;
}

export default function TamTruInstallDialog({ open, onOpenChange, onRetry, banCu, tenNut = 'Đăng ký tạm trú' }: TamTruInstallDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{banCu ? 'Cập nhật extension iHome Tạm trú' : 'Cài extension iHome Tạm trú'}</DialogTitle>
          <DialogDescription>
            {banCu
              ? `Extension đang cài là bản ${banCu}, chưa biết điền thủ tục này. Tải bản mới rồi cài lại.`
              : 'Chưa thấy extension trên trình duyệt này. Nếu đã cài mà vẫn thấy hộp này thì đó là bản cũ, hãy tải bản mới rồi cài lại.'}
          </DialogDescription>
        </DialogHeader>
        <Button asChild className="w-full sm:w-fit">
          <a href={TAM_TRU_EXT_GOI_CAI} download={`ihome-tam-tru-${TAM_TRU_EXT_BAN}.zip`}>
            <Download className="h-4 w-4" />
            Tải extension (bản {TAM_TRU_EXT_BAN})
          </a>
        </Button>
        <ol className="list-decimal space-y-2 pl-5 text-sm">
          <li>Giải nén tệp vừa tải vào một thư mục cố định. Đừng xoá thư mục này sau khi cài.</li>
          <li>Mở Chrome, vào địa chỉ <code className="rounded bg-muted px-1">chrome://extensions</code>, bật <strong>Developer mode</strong> (góc phải trên).</li>
          {/* Gỡ thẻ cũ là Chrome xoá luôn mã hồ sơ đã nộp mà CRM chưa kịp ghi sổ. */}
          <li>Bấm <strong>Load unpacked</strong> và chọn thư mục vừa giải nén. Nếu đang có bản cũ, Chrome tự thay bằng bản mới, đừng gỡ thẻ cũ.</li>
          <li>Tải lại trang CRM này rồi bấm lại nút {tenNut}.</li>
        </ol>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Đóng</Button>
          <Button type="button" variant="outline" onClick={onRetry}>{banCu ? 'Tôi đã cập nhật, thử lại' : 'Tôi đã cài, thử lại'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
