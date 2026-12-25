// MỘT bộ thao tác trên phiếu thu chi, dùng chung cho Thu chi (máy tính, điện thoại), phiếu tổng, Báo cáo lợi nhuận và mọi
// màn mở phiếu. Hook này chỉ giữ «đang mở hộp nào, cho phiếu nào»; hộp nằm ở VoucherActionDialogs và tự ghi.
//
//   pay     hộp Chi: một phiếu, hoặc nhiều phiếu cùng một sổ, một ngày, một ảnh
//   undo    hộp Hoàn tác: tiền trở lại sổ, phiếu về Chưa chi
//   cancel  hộp Huỷ: máy chủ kể những gì đổi theo trước khi bấm
//
// Phiếu nào bấm được nút tiền nào do máy chủ trả lời (`nut`), không loại phiếu nào có luật riêng ở đây.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStopRecurring, type IncomeExpenseWithRelations } from "@/hooks/useIncomeExpenses";
import { useThuChiNut } from "@/hooks/thu-chi/useThuChiNut";

type Phieu = IncomeExpenseWithRelations;

/** Hộp đang mở. Mỗi lúc chỉ một hộp. */
export type VoucherDialog =
  | { kind: "pay"; vouchers: readonly Phieu[] }
  | { kind: "undo" | "cancel" | "restore" | "edit" | "copy" | "quickEdit" | "verify" | "history"; voucher: Phieu }
  | { kind: "cancelBatch"; batchId: string };

export interface VoucherActionsOptions {
  /** Phiếu đang hiện ở màn gọi: hỏi máy chủ trước các nút tiền của chúng. */
  vouchers: readonly Phieu[];
  /**
   * Gọi sau mỗi thao tác đã ghi, hoặc có thể đã ghi (đóng form sửa, bản sao, bổ sung, đánh dấu đã kiểm). Hook ghi của Thu
   * chi đã tự làm mới dữ liệu phiếu; màn khác dùng chỗ này để làm mới số riêng của nó.
   */
  onChanged?: () => void;
}

export function useVoucherActions({ vouchers, onChanged }: VoucherActionsOptions) {
  const onChangedRef = useRef(onChanged);
  useEffect(() => { onChangedRef.current = onChanged; }, [onChanged]);
  const changed = useCallback(() => { onChangedRef.current?.(); }, []);

  const [dialog, setDialog] = useState<VoucherDialog | null>(null);
  const { data: nut } = useThuChiNut(useMemo(() => vouchers.map((v) => v.id), [vouchers]));

  // Tham chiếu ổn định: danh sách và hộp chi tiết nhận cả bộ này.
  const open = useMemo(() => ({
    pay: (rows: readonly Phieu[]) => { if (rows.length) setDialog({ kind: "pay", vouchers: rows }); },
    undo: (voucher: Phieu) => setDialog({ kind: "undo", voucher }),
    cancel: (voucher: Phieu) => setDialog({ kind: "cancel", voucher }),
    restore: (voucher: Phieu) => setDialog({ kind: "restore", voucher }),
    edit: (voucher: Phieu) => setDialog({ kind: "edit", voucher }),
    copy: (voucher: Phieu) => setDialog({ kind: "copy", voucher }),
    quickEdit: (voucher: Phieu) => setDialog({ kind: "quickEdit", voucher }),
    verify: (voucher: Phieu) => setDialog({ kind: "verify", voucher }),
    history: (voucher: Phieu) => setDialog({ kind: "history", voucher }),
    cancelBatch: (batchId: string) => setDialog({ kind: "cancelBatch", batchId }),
  }), []);

  // Ghi ngay, không hộp xác nhận. Chờ promise chứ không dùng onSuccess của lượt gọi: hộp chi tiết đóng ngay sau khi bấm nên
  // màn gọi có thể đã gỡ, TanStack bỏ callback đó. Lỗi đã được hook báo.
  const { mutateAsync: stopRecurringAsync } = useStopRecurring();
  const stopRecurring = useCallback((id: string) => {
    void stopRecurringAsync(id).then(changed, () => undefined);
  }, [stopRecurringAsync, changed]);

  const close = useCallback(() => setDialog(null), []);
  /** Đóng hộp vì đã ghi xong (hoặc có thể đã ghi). */
  const done = useCallback(() => { setDialog(null); changed(); }, [changed]);

  return {
    ...open,
    stopRecurring,
    /** Câu trả lời của máy chủ theo mã phiếu; chưa có thì chưa bày nút tiền nào. */
    nut,
    /** Có hộp nào của bộ này đang mở (màn ngoài Thu chi dùng để biết lúc đóng hẳn). */
    anyOpen: dialog !== null,
    /** Chỉ VoucherActionDialogs dùng. */
    dialogs: { current: dialog, close, done, changed },
  };
}

export type VoucherActions = ReturnType<typeof useVoucherActions>;
