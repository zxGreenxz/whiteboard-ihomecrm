// =============================================================================
// PeriodFeeSharedModals — cụm 3 modal mà PeriodFeePanel (desktop) và
// PeriodFeeSheet (mobile) trước đây mỗi bên chép một bản (audit 31/08 P3-02:
// ~55 dòng wiring × 2, đã lệch nhau một lần suýt gây bug seed defaultBookId).
//
// GIỮ NGUYÊN kiến trúc "modal local từng bề mặt" (usePeriodFeeState.ts:43-44):
// mỗi bề mặt mount MỘT instance của component này với state S CỦA RIÊNG NÓ —
// dùng chung là mở hai hộp thoại xếp lớp, đúng chủ ý cũ. Đây là dedupe WIRING,
// không phải hợp nhất modal-instance.
//
// KHÔNG gom vào đây (khác nhau THẬT giữa hai bề mặt — đừng "thống nhất"):
//   • AttachmentLightbox: Sheet trộn 2 nguồn ảnh (GRID + EN receipt).
// Hộp Chi / Huỷ là hộp chung của trang Thu chi: mỗi bề mặt tự vẽ `hop.hop`.
// =============================================================================

import type { usePeriodFeeState } from '@/hooks/usePeriodFeeState';
import type { FeeCategory } from '@/lib/feeCategories';
import { PeriodFeeEditModal } from './PeriodFeeEditModal';
import type { HopPhieuNhanh } from '@/components/thu-chi/useHopPhieu';
import { PeriodFeeVoucherList, PeriodFeeDupConfirmModal } from './PeriodFeeVoucherList';

interface Props {
  S: ReturnType<typeof usePeriodFeeState>;
  hop: HopPhieuNhanh;
  isAdmin: boolean;
  cat: FeeCategory | undefined;
  buildings: { id: string; name: string }[];
  /** Toà đang mở danh sách phiếu (tab Lịch sử) — state của TỪNG bề mặt. */
  vlistFor: string | null;
  setVlistFor: (id: string | null) => void;
  onView: (attachments: string[], index?: number) => void;
}

export function PeriodFeeSharedModals({
  S, hop, isAdmin, cat, buildings,
  vlistFor, setVlistFor, onView,
}: Props) {
  return (
    <>
      <PeriodFeeEditModal
        target={S.editTarget}
        isAdmin={isAdmin}
        saving={S.saving}
        error={S.editError}
        blocked={S.editBlocked}
        uploading={!!S.editUpload}
        progress={S.editUpload}
        onAttach={S.onEditAttachClick}
        onView={onView}
        onClose={S.closeEdit}
        onSave={(args) => S.submitEdit({ isAdmin, ...args })}
      />
      <PeriodFeeVoucherList
        open={!!vlistFor}
        title={vlistFor ? `${cat?.label ?? ''} · ${buildings.find((b) => b.id === vlistFor)?.name ?? ''}` : ''}
        vouchers={vlistFor ? S.vouchersOf(vlistFor) : []}
        hoi={S.nut}
        hop={hop}
        onView={onView}
        onEdit={(v) => { S.openEdit(vlistFor!, v); setVlistFor(null); }}
        onClose={() => setVlistFor(null)}
      />
      <PeriodFeeDupConfirmModal
        target={S.dupConfirm}
        busy={S.payingKey != null}
        onClose={S.closeDupConfirm}
        onConfirm={S.confirmPayDup}
      />
    </>
  );
}
