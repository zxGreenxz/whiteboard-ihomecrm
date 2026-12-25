// Việc riêng của khu "Hợp đồng & quyết toán": sửa thông tin nhận tiền và ghi chú bổ sung.
//
// Chi, Hoàn tác, Huỷ KHÔNG nằm ở đây: hồ sơ phiếu mở đúng các hộp của trang Thu chi (useHopPhieu).

import { useCallback, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useAppendIncomeExpenseSupplement } from '@/hooks/income-expenses/supplements';
import { reviseIncomeExpense, VOUCHER_QUERY_KEYS } from '@/hooks/income-expenses/revisions';
import { isStaleVersionError, revisionErrorMessage } from '@/lib/incomeExpenseRevision';
import { useMyPermissions } from '@/hooks/useMyPermissions';
import { canUse } from '@/lib/permissionPages';
import { DAU_CAN_BO_SUNG, DAU_DA_BO_SUNG, type SettlementRow } from '@/lib/contractSettlement';

/** Việc nào làm được trên MỘT dòng. Boolean thuần, tách hẳn khỏi lệnh. */
export interface SettlementAvailability {
  editRecipient: boolean;
  requestSupplement: boolean;
  markSupplementDone: boolean;
}

const KHONG_CO_GI: SettlementAvailability = { editRecipient: false, requestSupplement: false, markSupplementDone: false };

const KEYS_LAM_MOI = [
  ['commission-interventions'],
  ['income-expenses'],
  ['contract-settlement'],
  ['income-expense-supplements'],
] as const;

export function useSettlementActions(rows: SettlementRow[]) {
  const qc = useQueryClient();
  const { data: perms } = useMyPermissions();
  const supplement = useAppendIncomeExpenseSupplement();
  const [dangSua, setDangSua] = useState(false);

  const canEdit = canUse(perms, 'income_expenses', 'edit');
  const canEditDraft = canEdit || canUse(perms, 'income_expenses', 'edit_draft');

  const lamMoi = useCallback(async () => {
    await Promise.all(
      KEYS_LAM_MOI.map((key) => qc.invalidateQueries({ queryKey: [...key] })),
    );
  }, [qc]);

  const availabilityOf = useCallback((row: SettlementRow): SettlementAvailability => {
    // Chưa biết quyền thì KHÔNG đoán là có.
    if (!perms || row.status !== 'unpaid') return KHONG_CO_GI;
    return {
      // Phiếu đã duyệt kiểu cũ vẫn là Chưa chi nhưng cửa sửa phiếu không nhận nữa.
      editRecipient: row.approvalStatus === 'UNAPPROVED' && canEditDraft,
      requestSupplement: canEdit && !row.supplementPending,
      markSupplementDone: canEdit && row.supplementPending,
    };
  }, [perms, canEdit, canEditDraft]);

  /**
   * Sửa tên / ngân hàng / số tài khoản người nhận.
   *
   * Đi cửa sửa phiếu có lưu vết (revise_pending_income_expense_v1, 25/09/2026).
   * Patch THƯA: chỉ gửi khoá đã đổi, KHÔNG gửi hạng mục để máy chủ giữ nguyên các
   * dòng. Kèm phiên bản phiếu đang xem: người khác vừa sửa hay chi thì máy chủ trả
   * PT409 thay vì ghi đè im lặng.
   */
  const editRecipient = useCallback(async (a: {
    voucherId: string;
    payerName?: string | null;
    bankName?: string | null;
    bankAccount?: string | null;
    reason?: string;
  }) => {
    // Chỉ ba khoá người nhận; khoá nào không truyền thì không gửi (máy chủ giữ nguyên).
    const patch: Record<string, string | null> = {};
    if (a.payerName !== undefined) patch.payer_name = a.payerName;
    if (a.bankName !== undefined) patch.receive_bank_name = a.bankName;
    if (a.bankAccount !== undefined) patch.receive_bank_account = a.bankAccount;
    if (Object.keys(patch).length === 0) return;
    const row = rows.find((r) => r.voucherId === a.voucherId);
    if (!row) throw new Error('Không tìm thấy phiếu. Hãy tải lại dữ liệu đối chiếu.');

    setDangSua(true);
    try {
      await reviseIncomeExpense({
        voucherId: a.voucherId,
        expectedApprovalVersion: row.approvalVersion,
        patch,
        reason: a.reason,
      });
      toast.success('Đã cập nhật thông tin người nhận');
      await lamMoi();
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      toast.error(
        code === '42501'
          ? 'Bạn không có quyền sửa thông tin người nhận của phiếu này.'
          : revisionErrorMessage(error),
      );
      if (isStaleVersionError(error)) {
        await Promise.all(VOUCHER_QUERY_KEYS.map((key) => qc.invalidateQueries({ queryKey: [...key] })));
        await lamMoi();
      }
      throw error;
    } finally {
      setDangSua(false);
    }
  }, [rows, lamMoi, qc]);

  /**
   * Ghi chú bổ sung: phiếu có yêu cầu chưa xong thì nằm ở "Cần rà soát".
   *
   * ⚠ GIỚI HẠN PHẢI NÓI THẬT: RPC gác bằng quyền ĐỌC phiếu, không phải
   * `income_expenses.edit`. Người tạo phiếu, thủ quỹ giữ sổ, chủ tổ chức đều ghi
   * được dấu. Giao diện gác thêm ở client cho gọn luồng. Giá trị thật của nó là
   * DẤU VẾT CÓ ĐỊNH DANH: mỗi dòng lưu actor_name + created_at bất biến.
   */
  const ghiChu = useCallback(async (a: {
    voucherId: string; noiDung: string; dau: string; idempotencyKey: string;
  }) => {
    const noiDung = a.noiDung.trim();
    if (!noiDung) {
      throw new Error('Nhập lý do bổ sung thông tin cho phiếu.');
    }
    const full = `${a.dau} ${noiDung}`;
    // Giới hạn 5.000 ký tự của RPC tính CẢ tiền tố.
    if (full.length > 5000) {
      throw new Error(`Lý do được nhập tối đa ${5000 - a.dau.length - 1} ký tự. Hãy rút ngắn nội dung.`);
    }
    await supplement.mutateAsync({
      voucherId: a.voucherId,
      note: full,
      attachments: [],
      idempotencyKey: a.idempotencyKey,
    });
    await lamMoi();
  }, [supplement, lamMoi]);

  const requestSupplement = useCallback(
    (a: { voucherId: string; noiDung: string; idempotencyKey: string }) =>
      ghiChu({ ...a, dau: DAU_CAN_BO_SUNG }),
    [ghiChu],
  );

  const markSupplementDone = useCallback(
    (a: { voucherId: string; noiDung: string; idempotencyKey: string }) =>
      ghiChu({ ...a, dau: DAU_DA_BO_SUNG }),
    [ghiChu],
  );

  const isBusy = supplement.isPending || dangSua;

  return useMemo(() => ({
    availabilityOf, editRecipient, requestSupplement, markSupplementDone, isBusy,
  }), [availabilityOf, editRecipient, requestSupplement, markSupplementDone, isBusy]);
}
