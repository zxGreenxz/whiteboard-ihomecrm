// Nút Chi / Hoàn tác / Huỷ của một phiếu trên các bảng đóng phí và điện nước: NutPhieu với kiểu nút của trang Thanh toán.
import { NutPhieu, type NutPhieuProps } from '@/components/thu-chi/NutPhieu';

export type NutPhieuPhiProps = Omit<NutPhieuProps, 'className' | 'chiClassName' | 'huyClassName' | 'lyDoClassName'>;

export const NutPhieuPhi = (props: NutPhieuPhiProps) => (
  <NutPhieu {...props} className="ptt-nut" chiClassName="ptt-paydraft" huyClassName="ptt-huy" lyDoClassName="ptt-lydo" />
);
