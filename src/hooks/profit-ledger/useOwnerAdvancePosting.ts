import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { baoDaChi } from '@/hooks/thu-chi/useThuChiChi';
import type { AdvanceResult } from '@/lib/profitLedger/positionReaders';
import {
  describeOwnerPayoutFailure, ownerPayoutCanResume, useOwnerPayoutPosting,
  type OwnerPayoutTarget, type OwnerPayoutStepFailure,
} from './useOwnerPayoutPosting';

type Receipt = AdvanceResult & { code: string | null };

export function useOwnerAdvancePosting(open: boolean, owner: boolean, accountId: string) {
  const [created, setCreated] = useState<{ target: OwnerPayoutTarget; code: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<OwnerPayoutStepFailure | null>(null);
  const [evidenceError, setEvidenceError] = useState<string | null>(null);
  const saving = useRef(false);
  const active = open && (owner || !!created);
  const posting = useOwnerPayoutPosting(active, 'distribute');
  useEffect(() => {
    if (!open) { setCreated(null); setFailure(null); setEvidenceError(null); }
  }, [open]);
  const xet = posting.xet(accountId);
  // Phiếu đã lập thì chỉ còn việc chi; chưa lập thì theo sổ đang chọn.
  const chiNgay = !!created || xet?.vuong === null;
  const label = created ? 'Chi phiếu này' : chiNgay ? 'Chi' : 'Lập phiếu';
  const disabled = (!created && !xet) || (!!failure && !ownerPayoutCanResume(failure));

  async function save(create: () => Promise<Receipt>, organizationId: string, postedOn: string) {
    if (saving.current || disabled) return false;
    saving.current = true;
    setBusy(true);
    setEvidenceError(null);
    try {
      if (chiNgay) {
        const error = await posting.evidence.ensureReady(label);
        if (error !== null) { setEvidenceError(error); return false; }
      }
      let current = created;
      if (!current) {
        const result = await create();
        if (result.maker_kind !== 'OWNER' || !chiNgay) {
          toast.success(`Đã lập phiếu tạm ứng${result.code ? ` ${result.code}` : ''}. ${result.state === 'POSTED' ? 'Đã chi.' : 'Phiếu đang ở Chưa chi.'}`);
          return true;
        }
        current = { code: result.code, target: { voucherId: result.voucher_id, organizationId, accountId, postedOn } };
        setCreated(current);
      }
      try {
        const canhBao = await posting.complete(current.target);
        baoDaChi(`Đã chi phiếu tạm ứng${current.code ? ` ${current.code}` : ''}. Sổ quỹ đã trừ tiền.`, canhBao);
        return true;
      } catch (error) {
        setFailure(describeOwnerPayoutFailure(error));
        return false;
      }
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  return {
    active, busy, disabled, label, save, created,
    section: { posting, accountId, evidenceError, disabled: busy,
      created: created ? { code: created.code, voucherId: created.target.voucherId } : null, stepFailure: failure },
  };
}
