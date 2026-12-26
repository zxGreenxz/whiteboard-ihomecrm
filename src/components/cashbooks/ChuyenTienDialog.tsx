import { useRef, useState, type ReactNode } from 'react';
import { ArrowUpDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CurrencyInput } from '@/components/ui/currency-input';
import { DateSegmentInput } from '@/components/ui/date-segment-input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DIALOG_SCROLL_BODY, DIALOG_STICKY_FOOTER } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { useOrganization } from '@/contexts/OrganizationContext';
import { useSoMinhGiu } from '@/hooks/thu-chi/useSoMinhGiu';
import { useThuChiChuyenSo } from '@/hooks/thu-chi/useThuChiChuyenSo';
import { useAccounts } from '@/hooks/useAccounts';
import { todayISO } from '@/lib/collect';
import { FinancialAlreadyRecordedError } from '@/lib/financialWorkflow';
import { focusFirstError } from '@/lib/formErrors';
import { ledgerAwareVoucherFailure } from '@/lib/profitLedger/voucherFailure';
import { CHUYEN_SO_TOI_DA } from '@/lib/thuChi/chuyenSo';
import { cn } from '@/lib/utils';

type Loi = Partial<Record<'fromCashbookId' | 'toCashbookId' | 'amount' | 'movedOn', string>>;

function ONhap({ nhan, batBuoc = true, loi, action, children }: { nhan: string; batBuoc?: boolean; loi?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium">{nhan} {batBuoc && <span className="text-destructive">*</span>}</p>
        {action}
      </div>
      {children}
      {loi && <p role="alert" className="text-sm text-destructive">{loi}</p>}
    </div>
  );
}

function HopChuyen({ onClose }: { onClose: () => void }) {
  const { selectedOrganizationId } = useOrganization();
  const { so: soGiu, truyVan } = useSoMinhGiu(selectedOrganizationId);
  // Sổ nhận: mọi sổ thật người bấm nhìn thấy trong công ty; sổ đã ngưng thì hook đã bỏ. Máy chủ xét lại quyền từng sổ.
  const { data: tatCa } = useAccounts();
  const chuyen = useThuChiChuyenSo();

  const [soDi, setSoDi] = useState('');
  const [toCashbookId, setSoDen] = useState('');
  const [amount, setSoTien] = useState<number | null>(null);
  const [movedOn, setNgay] = useState(todayISO);
  const [note, setGhiChu] = useState('');
  const [loi, setLoi] = useState<Loi>({});
  const [loiGui, setLoiGui] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const fromCashbookId = soDi || (soGiu.length === 1 ? soGiu[0].id : '');
  const soNhan = (tatCa ?? []).filter(so => so.organization_id === selectedOrganizationId && !so.is_virtual && so.id !== fromCashbookId);
  const dangTai = truyVan.some(item => item.isLoading);
  const soHong = truyVan.filter(item => item.isError);
  const fromName = soGiu.find(so => so.id === fromCashbookId)?.name;
  const toName = soNhan.find(so => so.id === toCashbookId)?.name;
  const coTheDoiChieu = fromName && toName && soGiu.some(so => so.id === toCashbookId);
  const thieuSo = !selectedOrganizationId ? 'Chọn công ty trước khi chuyển tiền.'
    : !soGiu.length ? 'Bạn chưa giữ sổ quỹ nào đang hoạt động. Chỉ người giữ sổ mới chuyển tiền ra được.'
    : !soNhan.length ? 'Không có sổ quỹ khác để nhận tiền trong công ty này.'
    : null;
  const khoaChuyen = chuyen.isPending || dangTai || soHong.length > 0 || !!thieuSo;

  const doiChieu = () => {
    if (!coTheDoiChieu || khoaChuyen) return;
    setSoDi(toCashbookId);
    setSoDen(fromCashbookId);
    setLoiGui(null);
    setLoi(cu => ({ ...cu, fromCashbookId: undefined, toCashbookId: undefined }));
  };

  const bam = async () => {
    if (khoaChuyen) return;
    const moi: Loi = {};
    if (!fromName) moi.fromCashbookId = 'Chọn sổ chuyển đi.';
    if (!toName) moi.toCashbookId = 'Chọn sổ nhận tiền.';
    if (!amount || !(amount > 0)) moi.amount = 'Nhập số tiền.';
    else if (amount > CHUYEN_SO_TOI_DA) moi.amount = 'Số tiền quá lớn. Kiểm tra lại số tiền.';
    if (!movedOn) moi.movedOn = 'Chọn ngày chuyển.';
    else if (movedOn > todayISO()) moi.movedOn = 'Ngày chuyển không được sau hôm nay.';
    setLoi(moi);
    setLoiGui(null);
    if (!fromName || !toName || !amount || Object.keys(moi).length > 0) { void focusFirstError(moi, { root: formRef.current }); return; }
    try {
      await chuyen.mutateAsync({ fromCashbookId, toCashbookId, amount, movedOn, note, fromName, toName });
      onClose();
    } catch (error) {
      // Lần bấm trước đã ghi xong: hook đã báo, chỉ còn đóng hộp.
      if (error instanceof FinancialAlreadyRecordedError) { onClose(); return; }
      setLoiGui(ledgerAwareVoucherFailure(error, 'chuyển tiền'));
    }
  };

  return (
    // Đang gửi thì không cho đóng: chưa biết tiền đã chuyển hay chưa.
    <Dialog open onOpenChange={next => { if (!next && !chuyen.isPending) onClose(); }}>
      <DialogContent className={cn('grid-cols-1 sm:max-w-[440px]', DIALOG_SCROLL_BODY)}>
        <DialogHeader className="pr-8 text-left">
          <DialogTitle>Chuyển tiền nội bộ</DialogTitle>
          <DialogDescription>Ghi ngay một phiếu chi ở sổ đi và một phiếu thu ở sổ nhận. Khoản này không làm thay đổi lợi nhuận.</DialogDescription>
        </DialogHeader>
        <form ref={formRef} className="space-y-4" onSubmit={event => { event.preventDefault(); void bam(); }}>
          <ONhap nhan="Từ sổ" loi={loi.fromCashbookId}>
            <SearchableSelect
              modal
              name="fromCashbookId"
              aria-label="Từ sổ"
              aria-invalid={!!loi.fromCashbookId}
              className="min-h-11 sm:min-h-10"
              value={fromCashbookId}
              onValueChange={value => { setSoDi(value); if (value === toCashbookId) setSoDen(''); setLoi(cu => ({ ...cu, fromCashbookId: undefined })); }}
              disabled={chuyen.isPending}
              options={soGiu.map(so => ({ value: so.id, label: so.name }))}
              placeholder={dangTai ? 'Đang tải sổ quỹ…' : 'Chọn sổ bạn giữ'}
              searchPlaceholder="Tìm sổ quỹ..."
              emptyText={soGiu.length ? 'Không có sổ nào khớp' : 'Bạn chưa giữ sổ quỹ nào'}
            />
            {soHong.length > 0 && (
              <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
                <span>Chưa tải được danh sách sổ quỹ.</span>
                <Button type="button" variant="outline" size="sm" className="text-foreground" onClick={() => { for (const item of soHong) void item.refetch(); }}>Tải lại</Button>
              </div>
            )}
            {!dangTai && !soHong.length && thieuSo && <p role="status" className="text-sm text-muted-foreground">{thieuSo}</p>}
          </ONhap>
          <ONhap nhan="Tới sổ" loi={loi.toCashbookId} action={coTheDoiChieu && (
            <Button type="button" variant="link" className="-my-1.5 h-8 gap-1 px-1" disabled={khoaChuyen} onClick={doiChieu}>
              <ArrowUpDown className="h-4 w-4" /> Đổi chiều
            </Button>
          )}>
            <SearchableSelect
              modal
              name="toCashbookId"
              aria-label="Tới sổ"
              aria-invalid={!!loi.toCashbookId}
              className="min-h-11 sm:min-h-10"
              value={toCashbookId}
              onValueChange={value => { setSoDen(value); setLoi(cu => ({ ...cu, toCashbookId: undefined })); }}
              disabled={chuyen.isPending}
              options={soNhan.map(so => ({ value: so.id, label: so.name }))}
              placeholder={dangTai ? 'Đang tải sổ quỹ…' : 'Chọn sổ nhận tiền'}
              searchPlaceholder="Tìm sổ quỹ..."
              emptyText="Không có sổ nào khớp"
            />
          </ONhap>
          <ONhap nhan="Số tiền" loi={loi.amount}>
            <CurrencyInput
              name="amount"
              aria-label="Số tiền"
              aria-invalid={!!loi.amount}
              className="min-h-11 sm:min-h-10"
              value={amount}
              onChange={value => { setSoTien(value); setLoi(cu => ({ ...cu, amount: undefined })); }}
              onClear={() => setSoTien(null)}
              disabled={chuyen.isPending}
            />
          </ONhap>
          <ONhap nhan="Ngày chuyển" loi={loi.movedOn}>
            <DateSegmentInput
              name="movedOn"
              className={cn('min-h-11 sm:min-h-10', loi.movedOn && 'border-destructive')}
              value={movedOn}
              onChange={value => { setNgay(value); setLoi(cu => ({ ...cu, movedOn: undefined })); }}
              disabled={chuyen.isPending}
            />
          </ONhap>
          <ONhap nhan="Ghi chú" batBuoc={false}>
            <Input aria-label="Ghi chú" className="min-h-11 sm:min-h-10" maxLength={1000} value={note} onChange={event => setGhiChu(event.target.value)} disabled={chuyen.isPending} />
          </ONhap>
          {loiGui && <p role="alert" className="text-sm text-destructive">{loiGui}</p>}
          <DialogFooter className={DIALOG_STICKY_FOOTER}>
            <Button type="button" variant="outline" className="min-h-11 flex-1 sm:min-h-10 sm:flex-none" disabled={chuyen.isPending} onClick={onClose}>Đóng</Button>
            <Button type="submit" className="min-h-11 flex-1 sm:min-h-10 sm:flex-none" disabled={khoaChuyen}>{chuyen.isPending ? 'Đang ghi…' : 'Chuyển'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Hộp «Chuyển tiền» dùng chung cho trang Sổ quỹ và Thu chi. Mỗi lần mở là một phiên nhập mới. */
export default function ChuyenTienDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return open ? <HopChuyen onClose={() => onOpenChange(false)} /> : null;
}
