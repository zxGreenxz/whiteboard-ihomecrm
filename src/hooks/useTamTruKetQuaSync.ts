// Nghe extension báo "cổng vừa nhận hồ sơ" rồi ghi mã vào sổ NGAY, không cần
// người dùng chuyển về tab CRM hay mở đúng chi tiết khách.
//
// VÌ SAO PHẢI QUA CRM CHỨ EXTENSION KHÔNG TỰ GHI: phiên đăng nhập nằm ở trang
// CRM, extension không có và không nên có. Nhưng tab CRM vẫn chạy khi ở nền, nên
// chỉ cần extension đánh thức nó là ghi được ngay — người dùng không phải làm gì.
//
// TÍN HIỆU ĐI QUA window, DỮ LIỆU THÌ KHÔNG: bridge.js chỉ phát một tiếng "có cái
// mới", còn mã hồ sơ thì trang tự hỏi extension qua chrome.runtime.sendMessage.
// Ai giả được tiếng gõ cửa cũng chỉ làm ta hỏi thừa một lượt, không chèn được mã rác.
import { useCallback, useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { importInBackground } from '@/lib/chunkReload';
import { maHoSoHopLe, RegistrationError } from '@/lib/residenceRegistrationValidation';
import { residenceRegistrationKeys } from '@/lib/residenceRegistrationKeys';
import { layKetQuaNop, xacNhanDaGhiSo, type KetQuaNopTamTru } from '@/lib/tamTruBridge';

export const TAM_TRU_TIN_HIEU = 'IHOME_TAMTRU_CO_KET_QUA';

/** Đủ dữ liệu để ghi thẳng vào sổ mà không cần màn hình nào đang mở. */
function duDeGhi(k: KetQuaNopTamTru): k is KetQuaNopTamTru & { buildingId: string; organizationId: string } {
  return maHoSoHopLe(k.submCode) && !!k.customerId && !!k.buildingId && !!k.organizationId;
}

export function useTamTruKetQuaSync(): void {
  const queryClient = useQueryClient();
  const dangChay = useRef(false);
  const daBaoLoi=useRef(new Set<string>());

  const dongBo = useCallback(async () => {
    if (dangChay.current) return;
    dangChay.current = true;
    try {
      let ds: KetQuaNopTamTru[] = [];
      try {
        ds = await layKetQuaNop();
      } catch {
        return; // Extension chưa cài hoặc không trả lời: bình thường, không phải lỗi.
      }
      const daGhi: string[] = [];
      for (const k of ds.filter(duDeGhi)) {
        try {
          const { ghiHoSoTamTru } = await importInBackground(() => import('@/lib/residenceRegistrations'));
          const xoa = k.procedureCode === 'TAMTRU_06';
          await ghiHoSoTamTru({
            customerId: k.customerId, buildingId: k.buildingId, organizationId: k.organizationId,
            contractId: k.contractId ?? null, submCode: k.submCode, receiveOrg: k.receiveOrg,
            // Chỉ nhận đúng hai mã đã biết; thứ khác coi như đăng ký như extension đời cũ.
            procedureCode: xoa ? 'TAMTRU_06' : 'TAMTRU_01',
            // Hồ sơ xoá không có thời hạn: form dùng chung có thể vẫn gửi ngày mặc định.
            tempResidentFrom: xoa ? null : k.tempResidentFrom, tempResidentTo: xoa ? null : k.tempResidentTo, submittedAt: k.submittedAt,
          });
          daBaoLoi.current.delete(k.submCode);
          daGhi.push(k.submCode);
          await queryClient.invalidateQueries({ queryKey: residenceRegistrationKeys.customer(k.customerId) });
        } catch (error) {
          if (!daBaoLoi.current.has(k.submCode)) {
            daBaoLoi.current.add(k.submCode);
            const message = error instanceof RegistrationError ? error.message : await importInBackground(() => import('@/lib/recordWriteOutcome'))
              .then(({ recordWriteMessage }) => recordWriteMessage(error, 'ghi mã hồ sơ tạm trú'))
              .catch(cause => {
                console.warn('[residence] feedback unavailable', cause);
                return 'Chưa xác nhận kết quả lưu mã hồ sơ. Giữ mã đang nhập và đối chiếu lịch sử trước khi gửi lại.';
              });
            toast.error(`Hồ sơ ${k.submCode}: ${message}`);
          }
          // Giữ dữ liệu trong extension; không xác nhận đã ghi khi server chưa xác nhận.
        }
      }
      if (daGhi.length > 0) {
        toast.success(daGhi.length === 1
          ? `Đã ghi mã hồ sơ ${daGhi[0]} vào hồ sơ khách.`
          : `Đã ghi ${daGhi.length} mã hồ sơ tạm trú vào hồ sơ khách.`);
        try { await xacNhanDaGhiSo(daGhi); } catch { /* lần sau hỏi lại; sổ chốt trùng theo mã nên không đẻ dòng mới */ }
      }
    } finally {
      dangChay.current = false;
    }
  }, [queryClient]);

  useEffect(() => {
    const khiCoTin = (ev: MessageEvent) => {
      if (ev.source !== window || !ev.data || ev.data.type !== TAM_TRU_TIN_HIEU) return;
      void dongBo();
    };
    // Quay lại tab cũng là một dịp: tab CRM có thể đã bị đóng lúc nộp, hoặc
    // trình duyệt ngủ đông làm tin nhắn không tới.
    const khiHien = () => { if (document.visibilityState === 'visible') void dongBo(); };
    window.addEventListener('message', khiCoTin);
    window.addEventListener('focus', khiHien);
    document.addEventListener('visibilitychange', khiHien);
    void dongBo();
    return () => {
      window.removeEventListener('message', khiCoTin);
      window.removeEventListener('focus', khiHien);
      document.removeEventListener('visibilitychange', khiHien);
    };
  }, [dongBo]);
}

/** Bọc thành component để cắm vào cây provider như các listener realtime khác. */
export function TamTruKetQuaSync(): null {
  useTamTruKetQuaSync();
  return null;
}
