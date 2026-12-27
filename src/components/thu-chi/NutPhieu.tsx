// Nút Chi, Hoàn tác, Huỷ của một phiếu chi trên các màn ngoài trang Thu chi. Bấm được hay không, vì sao, đều theo câu trả lời của
// máy chủ (useThuChiNut), nên nút ở đây và ở trang Thu chi luôn như nhau.
import { useId } from 'react';
import type { useThuChiNut } from '@/hooks/thu-chi/useThuChiNut';
import type { TrangThaiPhieu } from '@/lib/thuChi/hopDong';
import type { HopPhieuNhanh } from './useHopPhieu';

export interface NutPhieuProps {
  voucherId: string;
  organizationId?: string | null;
  /** Trạng thái đọc từ dòng dữ liệu, để phiếu Đã chi không nháy nút Chi trong lúc chờ hỏi. */
  trangThai?: TrangThaiPhieu;
  /** Kết quả hỏi nút của cả danh sách trên màn (hỏi một lượt, không hỏi từng dòng). */
  hoi: Pick<ReturnType<typeof useThuChiNut>, 'data' | 'isError' | 'isFetching' | 'refetch'>;
  hop: Pick<HopPhieuNhanh, 'chi' | 'hoanTac' | 'huy'>;
  /** Màn chỉ cho Chi, không bày nút Hoàn tác và Huỷ. */
  chiThoi?: boolean;
  className?: string;
  chiClassName?: string;
  /** Kiểu của hai nút lùi việc: Hoàn tác và Huỷ. */
  huyClassName?: string;
  lyDoClassName?: string;
}

export function NutPhieu({ voucherId, organizationId, trangThai, hoi, hop, chiThoi = false, className, chiClassName, huyClassName, lyDoClassName }: NutPhieuProps) {
  const lyDoId = useId();
  const nut = hoi.data?.[voucherId];
  if (!nut && hoi.isError) {
    return (
      <div className={className} role="alert">
        <span className={lyDoClassName}>Chưa kiểm được phiếu này.</span>
        <button type="button" className={huyClassName} onClick={() => void hoi.refetch()}>Thử lại</button>
      </div>
    );
  }
  // Hỏi xong mà không có tên trong kết quả: người xem không có quyền với phiếu.
  if (!nut && hoi.data && !hoi.isFetching) return null;
  const chuaChi = (nut?.state ?? trangThai ?? 'CHUA_CHI') === 'CHUA_CHI';
  const hoanTacDuoc = !chiThoi && !!nut?.undo.allowed;
  const huyDuoc = !chiThoi && !!nut?.cancel.allowed;
  const khoaBoCoc = !chiThoi && nut?.cancel.mode === 'BO_COC' && !huyDuoc;
  const lyDo = khoaBoCoc ? nut.cancel.reason : chuaChi && nut && !nut.pay.allowed ? nut.pay.reason : null;
  if (!chuaChi && !hoanTacDuoc && !huyDuoc && !khoaBoCoc) return null;
  const phieu = { id: voucherId, organizationId };
  return (
    <div className={className}>
      {chuaChi && (
        <button type="button" className={chiClassName} disabled={!nut?.pay.allowed} aria-describedby={lyDo ? lyDoId : undefined} onClick={() => hop.chi(phieu)}>Chi</button>
      )}
      {hoanTacDuoc && <button type="button" className={huyClassName} onClick={() => hop.hoanTac(phieu)}>Hoàn tác</button>}
      {khoaBoCoc && <button type="button" className={huyClassName} disabled aria-describedby={lyDo ? lyDoId : undefined}>Huỷ</button>}
      {huyDuoc && <button type="button" className={huyClassName} onClick={() => hop.huy(phieu)}>Huỷ</button>}
      {lyDo && <span id={lyDoId} className={lyDoClassName}>{lyDo}</span>}
    </div>
  );
}
