import { useState } from 'react';
import type { DepositOccupancy, DepositPassNotice } from '@/lib/depositPassNotice';
import { isCivilDate } from '@/lib/contractMoveOutNotice';

// Không gửi lệnh báo trả riêng. Chỉ yêu cầu tạo phiếu mới mang xác nhận này.
export function useDepositPassNotice(occupancy: DepositOccupancy | null | undefined, moveIn: string) {
  const key = JSON.stringify(occupancy ?? null);
  const initial = { key, departure: occupancy?.avail_date ?? '', confirmed: false };
  const [draft, setDraft] = useState(initial);
  // Đổi phòng, đổi đích thu hoặc máy chủ trả phiên bản khác đều phải xác nhận lại.
  if (draft.key !== key) setDraft(initial);
  const current = draft.key === key ? draft : initial;
  const existing = occupancy?.expected_move_out_date;
  const departure = existing || current.departure;
  let error: string | undefined;
  let notice: DepositPassNotice | undefined;
  if (occupancy) {
    if (!existing && !occupancy.listing_id) {
      error = 'Phòng đang thuê và chưa báo trả. Hãy đăng ký chuyển đi trên hợp đồng hiện tại trước khi nhận cọc khách mới.';
    } else if (!existing && (!occupancy.can_confirm || !occupancy.listing_updated_at)) {
      error = 'Chưa thể xác nhận chuyển đi tại đây. Nhờ người có quyền cập nhật ngày trả trên hợp đồng hiện tại.';
    } else if (!isCivilDate(departure)) {
      error = 'Nhập ngày dự kiến chuyển đi của khách đang thuê.';
    } else if (!existing && !current.confirmed) {
      error = 'Xác nhận ngày chuyển đi của khách đang thuê trước khi lưu phiếu cọc.';
    } else if (!moveIn || moveIn < departure) {
      error = 'Ngày dự kiến vào phải từ ' + departure.split('-').reverse().join('/') + ' trở đi.';
    } else if (!existing && occupancy.listing_id && occupancy.listing_updated_at) {
      notice = {
        confirmed: true, move_out_on: departure, contract_id: occupancy.contract_id,
        contract_updated_at: occupancy.contract_updated_at, listing_id: occupancy.listing_id,
        listing_updated_at: occupancy.listing_updated_at,
      };
    }
  }
  return {
    occupancy, departure, confirmed: current.confirmed, error, notice,
    changeDate: (date: string) => setDraft({key, departure: date, confirmed: false}),
    confirm: (confirmed: boolean) => setDraft({key, departure, confirmed}),
  };
}
