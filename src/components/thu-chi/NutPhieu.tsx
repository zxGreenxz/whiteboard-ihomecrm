// Nút Chi và Huỷ của một phiếu chi trên các màn ngoài trang Thu chi. Bấm được hay không, vì sao, đều theo câu trả lời của
// máy chủ (useThuChiNut), nên nút ở đây và ở trang Thu chi luôn như nhau.
import { useId } from 'react';
import type { useThuChiNut } from '@/hooks/thu-chi/useThuChiNut';
import type { HopPhieuNhanh } from './useHopPhieu';

export interface NutPhieuProps {
  voucherId: string;
  organizationId?: string | null;
  /** Kết quả hỏi nút của cả danh sách trên màn (hỏi một lượt, không hỏi từng dòng). */
  hoi: Pick<ReturnType<typeof useThuChiNut>, 'data' | 'isError' | 'isFetching' | 'refetch'>;
  hop: Pick<HopPhieuNhanh, 'chi' | 'huy'>;
  /** Màn chỉ cho Chi, không bày nút Huỷ. */
  khongHuy?: boolean;
  className?: string;
  chiClassName?: string;
  huyClassName?: string;
  lyDoClassName?: string;
}

export function NutPhieu({ voucherId, organizationId, hoi, hop, khongHuy = false, className, chiClassName, huyClassName, lyDoClassName }: NutPhieuProps) {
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
  const chuaChi = !nut || nut.state === 'CHUA_CHI';
  const huyDuoc = !khongHuy && !!nut?.cancel.allowed;
  const lyDo = chuaChi && nut && !nut.pay.allowed ? nut.pay.reason : null;
  if (!chuaChi && !huyDuoc) return null;
  const phieu = { id: voucherId, organizationId };
  return (
    <div className={className}>
      {chuaChi && (
        <button type="button" className={chiClassName} disabled={!nut?.pay.allowed} aria-describedby={lyDo ? lyDoId : undefined} onClick={() => hop.chi(phieu)}>Chi</button>
      )}
      {huyDuoc && <button type="button" className={huyClassName} onClick={() => hop.huy(phieu)}>Huỷ</button>}
      {lyDo && <span id={lyDoId} className={lyDoClassName}>{lyDo}</span>}
    </div>
  );
}
