// Ba nút tiền của một phiếu: Chi, Hoàn tác, Huỷ. Danh sách, hộp chi tiết máy tính và tấm chi tiết điện thoại dùng chung tệp
// này. Bấm được hay không và vì sao đều là câu của máy chủ: không bấm được thì nút mờ kèm nguyên câu đó.
import { Ban, Banknote, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { VoucherWarnings } from '@/components/income-expenses/VoucherWarnings';
import type { IncomeExpenseBatchSummary, IncomeExpenseWithRelations } from '@/hooks/income-expenses/types';
import type { VoucherActions } from '@/hooks/income-expenses/useVoucherActions';
import { CHI_NHIEU_TOI_DA, trangThaiPhieu, type ThuChiNut } from '@/lib/thuChi/hopDong';
import { cacNutTien, cauChuaBamDuoc } from '@/lib/thuChi/nutPhieu';
import { lyDoChuaSua } from '@/lib/thuChi/suaPhieu';
import { cn } from '@/lib/utils';

const VIEC = [
  { viec: 'chi', Icon: Banknote, dong: 'text-blue-600 hover:bg-blue-50 hover:text-blue-700', nen: 'bg-blue-600 hover:bg-blue-700', mau: '#2563eb' },
  { viec: 'hoanTac', Icon: RotateCcw, dong: 'text-violet-600 hover:bg-violet-50 hover:text-violet-700', nen: 'bg-violet-600 hover:bg-violet-700', mau: '#7c3aed' },
  { viec: 'huy', Icon: Ban, dong: 'text-red-500 hover:bg-red-50 hover:text-red-600', nen: 'bg-orange-500 hover:bg-orange-600', mau: '#f97316' },
] as const;

interface VoucherMoneyButtonsProps {
  voucher: IncomeExpenseWithRelations;
  nut: ThuChiNut | undefined;
  actions: Pick<VoucherActions, 'pay' | 'undo' | 'cancel'>;
  /** `row`: biểu tượng trên một dòng bảng. `dialog`: nút có chữ ở hộp chi tiết. `sheet`: hàng nút lớn trên điện thoại. */
  look: 'row' | 'dialog' | 'sheet';
  /** Đóng hộp chi tiết sau khi mở hộp thao tác. */
  onPressed?: () => void;
}

export function VoucherMoneyButtons({ voucher, nut, actions, look, onPressed }: VoucherMoneyButtonsProps) {
  const nutTien = cacNutTien(nut);
  const chu = { chi: voucher.type === 'INCOME' ? 'Thu' : 'Chi', hoanTac: 'Hoàn tác', huy: 'Huỷ' };
  const mo = { chi: () => actions.pay([voucher]), hoanTac: () => actions.undo(voucher), huy: () => actions.cancel(voucher) };
  const cacNut = VIEC.filter(({ viec }) => nutTien[viec].hien).map(({ viec, Icon, dong, nen, mau }) => {
    const { duoc, lyDo } = nutTien[viec];
    const cau = duoc || !lyDo ? chu[viec] : `${chu[viec]}: ${lyDo}`;
    const bam = () => { mo[viec](); onPressed?.(); };
    if (look === 'sheet') {
      return (
        <button key={viec} type="button" style={{ background: mau }} disabled={!duoc} title={cau} onClick={bam}>
          <Icon size={16} aria-hidden="true" />{chu[viec]}
        </button>
      );
    }
    return (
      // Nút mờ không nhận chuột, nên câu giải thích nằm ở khung bọc ngoài.
      <span key={viec} title={cau} className="inline-flex shrink-0">
        {look === 'row' ? (
          <Button type="button" variant="ghost" size="icon" className={cn('h-8 w-8', dong)} disabled={!duoc} aria-label={cau} onClick={bam}>
            <Icon className="h-4 w-4" />
          </Button>
        ) : (
          <Button type="button" size="sm" className={cn('h-8 gap-1 px-2.5 text-white', nen)} disabled={!duoc} onClick={bam}>
            <Icon className="h-4 w-4" />{chu[viec]}
          </Button>
        )}
      </span>
    );
  });
  if (!cacNut.length) return null;
  return look === 'sheet' ? <div className="vd-money">{cacNut}</div> : <>{cacNut}</>;
}

/**
 * Chi cả phiếu tổng: đưa mọi phiếu con còn Chưa chi vào một hộp Chi. Danh sách không hỏi trước từng phiếu con, nên phiếu nào
 * chưa chi được thì hộp nói; hộp chi tiết phiếu tổng đã hỏi thì đưa `nut` để nút mờ kèm lý do ngay tại chỗ.
 */
export function VoucherBatchPayButton({ batch, actions, look, nut, onPressed }: {
  batch: IncomeExpenseBatchSummary;
  actions: Pick<VoucherActions, 'pay'>;
  look: 'row' | 'dialog' | 'card' | 'sheet';
  nut?: Record<string, ThuChiNut>;
  onPressed?: () => void;
}) {
  const chuaChi = batch.vouchers.filter(phieu => trangThaiPhieu(phieu, nut?.[phieu.id]) === 'CHUA_CHI');
  if (!chuaChi.length) return null;
  // Phiếu tổng lớn thì chi từng lượt: bấm xong lượt này, nút còn lại phần sau. Phiếu đang bị chặn xếp cuối, không chiếm chỗ.
  const chiDuoc = (phieu: { id: string }) => !nut || !!nut[phieu.id]?.pay.allowed;
  const con = [...chuaChi.filter(chiDuoc), ...chuaChi.filter(phieu => !chiDuoc(phieu))].slice(0, CHI_NHIEU_TOI_DA);
  const mo = !!nut && !con.some(phieu => nut[phieu.id]?.pay.allowed);
  const lyDo = mo ? con.map(phieu => nut[phieu.id]?.pay.reason).find(Boolean) : null;
  const nhan = chuaChi.length > con.length ? `Chi ${con.length} trong ${chuaChi.length} phiếu` : `Chi ${con.length} phiếu`;
  const cau = lyDo ? `${nhan}: ${lyDo}` : nhan;
  const bam = () => { actions.pay(con); onPressed?.(); };
  if (look === 'sheet') {
    return <button type="button" style={{ background: '#2563eb' }} disabled={mo} title={cau} onClick={bam}><Banknote size={16} aria-hidden="true" />{nhan}</button>;
  }
  if (look === 'card') {
    return <button type="button" className="vch-qr vch-pay" aria-label={cau} onClick={event => { event.stopPropagation(); bam(); }}><Banknote size={18} /></button>;
  }
  return (
    <span title={cau} className="inline-flex shrink-0">
      {look === 'row' ? (
        <Button type="button" variant="ghost" size="icon" className={cn('h-8 w-8', VIEC[0].dong)} disabled={mo} aria-label={cau} onClick={bam}>
          <Banknote className="h-4 w-4" />
        </Button>
      ) : (
        <Button type="button" size="sm" className={cn('h-8 gap-1 px-2.5 text-white', VIEC[0].nen)} disabled={mo} onClick={bam}>
          <Banknote className="h-4 w-4" />{nhan}
        </Button>
      )}
    </span>
  );
}

/** Dưới hàng nút của hộp chi tiết: cảnh báo của phiếu, và vì sao nút nào đó chưa bấm được (`coNut`: màn này có hàng nút). */
export function VoucherMoneyNotes({ voucher, nut, coNut, docHong, onRetry }: {
  voucher: IncomeExpenseWithRelations;
  nut: ThuChiNut | undefined;
  coNut: boolean;
  /** Chưa hỏi được máy chủ. */
  docHong: boolean;
  onRetry: () => void;
}) {
  const cacCau = coNut ? cauChuaBamDuoc(cacNutTien(nut), voucher.type === 'INCOME', lyDoChuaSua(nut)) : [];
  const hong = coNut && docHong && !nut;
  if (!nut?.warnings.length && !cacCau.length && !hong) return null;
  return (
    <div className="mb-2 space-y-2">
      <VoucherWarnings canhBao={nut?.warnings} />
      {cacCau.map(cau => <p key={cau} className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{cau}</p>)}
      {hong && (
        <p role="alert" className="text-sm text-destructive">
          Chưa kiểm được phiếu này chi, sửa, huỷ được không.{' '}
          <button type="button" className="min-h-8 underline" onClick={onRetry}>Thử lại</button>
        </p>
      )}
    </div>
  );
}
