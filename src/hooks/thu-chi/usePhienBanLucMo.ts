import { useState } from 'react';
import { phienBanGuiKem, type PhieuCoPhienBan, type ThuChiNut } from '@/lib/thuChi/hopDong';

/**
 * Phiên bản phiếu gửi kèm một lần bấm trong hộp Chi, Hoàn tác, Huỷ và biểu mẫu Sửa. Chốt ở câu trả lời đầu tiên đã tải xong sau khi mở hộp:
 * bộ nút còn tự làm mới khi người khác sửa phiếu, lấy bản mới nhất lúc bấm là ghi theo nội dung người bấm chưa nhìn thấy.
 */
export function usePhienBanLucMo(
  phieu: (PhieuCoPhienBan & { id: string }) | null,
  hoi: { data?: Record<string, ThuChiNut>; isFetching?: boolean },
) {
  const [lucMo, setLucMo] = useState<ThuChiNut | null>(null);
  const nut = phieu ? hoi.data?.[phieu.id] : undefined;
  if (!lucMo && nut && !hoi.isFetching) setLucMo(nut);
  return {
    /** Câu trả lời đã chốt: phiên bản, và ô nào khoá trong biểu mẫu Sửa. */
    nutLucMo: phieu ? lucMo : null,
    phienBan: phieu ? phienBanGuiKem(phieu, lucMo ?? undefined) : {},
    /** Máy chủ vừa từ chối: hộp hiện câu báo và tải lại, lần bấm sau tính theo câu trả lời mới. */
    chotLai: () => setLucMo(null),
  };
}
