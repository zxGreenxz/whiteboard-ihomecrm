// Khối «Chi» ở cuối hộp chốt chi lợi nhuận cổ đông, chi lương điều hành và tạm ứng lợi nhuận. Giữ sổ quỹ đã chọn thì thêm ảnh rồi
// bấm một lần là lập phiếu và chi luôn. Không giữ sổ hoặc thiếu quyền thì chỉ lập phiếu, phiếu nằm ở Chưa chi. Lượt trước đã lập
// phiếu mà chưa chi được thì nói đúng phiếu nào, nút «Chi phiếu này» không lập phiếu mới.

import { AlertTriangle, Info } from 'lucide-react';
import { AnhChungTu } from '@/components/thu-chi/AnhChungTu';
import { MoPhieu } from '@/components/thu-chi/MoPhieu';
import { Button } from '@/components/ui/button';
import type { OwnerPayoutPosting, OwnerPayoutStepFailure } from '@/hooks/profit-ledger/useOwnerPayoutPosting';

/** Chữ nút gửi (ô ảnh nhắc đúng chữ này). */
export const OWNER_PAYOUT_POST_LABEL = 'Chi';
export const OWNER_PAYOUT_CREATE_LABEL = 'Lập phiếu';
export const OWNER_PAYOUT_RESUME_LABEL = 'Chi phiếu này';

export interface OwnerPayoutCreated {
  code: string | null;
  voucherId: string;
}

export interface OwnerPayoutPostingSectionProps {
  posting: OwnerPayoutPosting;
  /** Sổ quỹ đã chọn ('' = chưa chọn). */
  accountId: string;
  evidenceError: string | null;
  /** Đang gửi / đang bị khoá đối chiếu: khoá ô ảnh. */
  disabled: boolean;
  created: OwnerPayoutCreated | null;
  stepFailure: OwnerPayoutStepFailure | null;
}

export function OwnerPayoutPostingSection({
  posting, accountId, evidenceError, disabled, created, stepFailure,
}: OwnerPayoutPostingSectionProps) {
  const xet = posting.xet(accountId);
  const chiNgay = !!created || xet?.vuong === null;

  return (
    <section className="space-y-2 rounded-md border p-3" data-testid="owner-payout-posting" aria-label="Chi">
      {chiNgay ? (
        <div data-testid="owner-payout-evidence">
          <AnhChungTu
            evidence={posting.evidence}
            disabled={disabled}
            confirmLabel={created ? OWNER_PAYOUT_RESUME_LABEL : OWNER_PAYOUT_POST_LABEL}
            error={evidenceError && <p role="alert" className="text-sm text-destructive" data-testid="owner-payout-evidence-error">{evidenceError}</p>}
          />
        </div>
      ) : posting.cashbooksError && !xet ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          <span>Chưa tải được danh sách sổ quỹ bạn đang giữ.</span>
          <Button type="button" variant="outline" size="sm" onClick={posting.retryCashbooks}>Tải lại sổ quỹ</Button>
        </div>
      ) : xet ? (
        <p role="status" className="flex gap-2 text-sm" data-testid="owner-payout-create-only">
          <Info className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{xet.vuong} Lập xong, phiếu nằm ở Chưa chi.</span>
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          {accountId ? 'Đang kiểm sổ quỹ và quyền của bạn…' : 'Chọn sổ quỹ bạn đang giữ thì chi luôn được, kèm ảnh chứng từ.'}
        </p>
      )}

      {created && stepFailure && (
        <div role="alert" className="flex gap-2 rounded-md border border-destructive p-3 text-sm text-destructive" data-testid="owner-payout-step-failure">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="space-y-1">
            <p>
              Đã lập {created.code ? `phiếu ${created.code}` : 'phiếu chi'}, {stepFailure.kind === 'RECONCILE' ? 'chưa rõ đã chi chưa' : 'chưa chi được'}: {stepFailure.message}
            </p>
            {stepFailure.kind === 'RETRY' && <p>Bấm «{OWNER_PAYOUT_RESUME_LABEL}» để thử lại, không lập phiếu mới.</p>}
            <MoPhieu voucherId={created.voucherId} className="inline-flex min-h-11 items-center font-medium underline">Mở phiếu ở trang Thu chi</MoPhieu>
          </div>
        </div>
      )}
    </section>
  );
}
