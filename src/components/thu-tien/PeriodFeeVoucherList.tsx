// =============================================================================
// PeriodFeeVoucherList + PeriodFeeDupConfirmModal — hai hộp theo từng phiếu của
// trang Đóng tiền Tập trung (dùng chung 2 surface).
//
//   • VoucherList: 1 ô có NHIỀU phiếu → liệt kê từng phiếu (ngày, tiền, sổ, ảnh)
//     với Chi / Hoàn tác / Huỷ (hộp chung của trang Thu chi) và Sửa đúng TỪNG phiếu.
//   • DupConfirmModal: xác nhận đóng THÊM khi kỳ đã có phiếu (chống trùng).
// =============================================================================

import { X, Edit3, Check, AlertTriangle, FileText } from 'lucide-react';
import { fmtFull } from '@/lib/collect';
import { MoPhieu } from '@/components/thu-chi/MoPhieu';
import { NutPhieuPhi, type NutPhieuPhiProps } from './NutPhieuPhi';
import { UtilityReceiptThumb } from './UtilityReceiptThumb';
import { BookIcon } from './utilityIcons';
import type { PeriodFeeVoucher } from '@/hooks/usePeriodFees';
import type { DupConfirm } from '@/hooks/usePeriodFeeState';

const fmtDate = (d?: string | null) => (d ? d.slice(0, 10).split('-').reverse().join('/') : '');

// ── Danh sách phiếu của 1 ô ──────────────────────────────────────────────────
interface VoucherListProps {
  open: boolean;
  title: string;                       // "Quản Lý · 102LVT"
  vouchers: PeriodFeeVoucher[];
  /** Nút Chi / Hoàn tác / Huỷ của các phiếu và hộp chung: xem NutPhieu. */
  hoi: NutPhieuPhiProps['hoi'];
  hop: NutPhieuPhiProps['hop'];
  onView: (attachments: string[]) => void;
  onEdit: (v: PeriodFeeVoucher) => void;
  onClose: () => void;
}

export function PeriodFeeVoucherList({ open, title, vouchers, hoi, hop, onView, onEdit, onClose }: VoucherListProps) {
  if (!open) return null;
  const total = vouchers.reduce((s, v) => s + (v.trangThai === 'CHUA_CHI' ? 0 : v.amount), 0);
  return (
    <div className="ptt-modal">
      <div className="ptt-modal-scrim" onClick={onClose} />
      <div className="ptt-modal-card ptt-vlist">
        <div className="ptt-modal-head">
          <span className="ptt-modal-ic"><FileText /></span>
          <div className="ptt-modal-h">
            <div className="ptt-modal-title">Phiếu trong kỳ</div>
            <div className="ptt-modal-sub">{title} · {vouchers.length} phiếu · đã chi {fmtFull(total)}</div>
          </div>
          <button type="button" className="ptt-modal-x" onClick={onClose}><X /></button>
        </div>
        <div className="ptt-vlist-body">
          {vouchers.map((v) => (
            <div className="ptt-vrow" key={v.id}>
              <div className="ptt-vrow-main">
                <div className="ptt-vrow-l1">
                  <MoPhieu voucherId={v.id} className="ptt-vrow-amt ptt-mophieu">{fmtFull(v.amount)}</MoPhieu>
                  {/* Phiếu đa hạng mục: `amount` chỉ là phần của hạng mục đang xem
                      (A2), phải nói rõ tổng phiếu kẻo tưởng phiếu chỉ có bấy nhiêu. */}
                  {v.voucherTotal !== v.amount && (
                    <span className="ptt-vrow-book" title="Tổng CẢ phiếu — phiếu này có nhiều hạng mục">
                      · phiếu {fmtFull(v.voucherTotal)}
                    </span>
                  )}
                  {v.trangThai === 'CHUA_CHI' && <span className="ptt-badge-draft">Chưa chi</span>}
                  {v.isAuto && <span className="ptt-auto">TỰ ĐỘNG</span>}
                  {v.inBatch && <span className="ptt-badge-batch">PHIẾU TỔNG</span>}
                </div>
                <div className="ptt-vrow-l2">
                  <span>{fmtDate(v.date)}</span>
                  {v.creatorName && <span>· {v.creatorName}</span>}
                  {v.accountName && <span className="ptt-vrow-book"><BookIcon size={12} />{v.accountName}</span>}
                </div>
              </div>
              <UtilityReceiptThumb attachments={v.attachments} onView={onView} size="sm" />
              <span className="ptt-vrow-acts">
                <button type="button" className="ptt-edit-btn" title="Sửa phiếu" onClick={() => onEdit(v)}><Edit3 /></button>
                <NutPhieuPhi voucherId={v.id} trangThai={v.trangThai} hoi={hoi} hop={hop} />
              </span>
            </div>
          ))}
        </div>
        <div className="ptt-modal-foot">
          <button type="button" className="ptt-btn ghost" onClick={onClose}>Đóng</button>
        </div>
      </div>
    </div>
  );
}

// ── Xác nhận đóng TRÙNG ──────────────────────────────────────────────────────
interface DupProps {
  target: DupConfirm | null;
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
}

export function PeriodFeeDupConfirmModal({ target, busy, onClose, onConfirm }: DupProps) {
  if (!target) return null;
  return (
    <div className="ptt-modal">
      <div className="ptt-modal-scrim" onClick={onClose} />
      <div className="ptt-modal-card ptt-dup">
        <div className="ptt-dup-ic"><AlertTriangle /></div>
        <div className="ptt-dup-title">Kỳ này đã có phiếu</div>
        <div className="ptt-dup-sub">
          Tòa <b>{target.buildingName}</b> đã có <b>{target.existingCount} phiếu</b> hạng mục này trong kỳ
          (tổng <b>{fmtFull(target.existingAmount)}</b>).
        </div>
        <div className="ptt-note warn"><AlertTriangle /><span>Vẫn đóng <b>THÊM {fmtFull(target.amount)}</b>? Phiếu mới sẽ cộng dồn vào tổng chi của kỳ.</span></div>
        <div className="ptt-modal-foot">
          <button type="button" className="ptt-btn ghost" onClick={onClose}>Không — giữ nguyên</button>
          <button type="button" className="ptt-btn go" disabled={busy} onClick={onConfirm}>
            {busy ? <span className="ub-spin" /> : <Check />}Đóng thêm
          </button>
        </div>
      </div>
    </div>
  );
}

export default PeriodFeeVoucherList;
