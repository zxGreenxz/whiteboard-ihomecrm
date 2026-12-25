import { useMutation, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { recordWriteMessage, repeatableWrite } from '@/lib/recordWriteOutcome';
import { goiNgungSo } from '@/lib/thuChi/ngungSo';
import { useInvalidateMoney } from './lamMoi';

const viec = (ngung: boolean) => (ngung ? 'ngưng dùng sổ quỹ' : 'mở lại sổ quỹ');

/** Sổ này còn vướng gì trước khi ngưng. Chỉ hỏi khi hộp xác nhận đang mở. */
export const useXetNgungSo = (soId: string, enabled: boolean) => useQuery({
  meta: { feedback: 'inline' },
  queryKey: ['xet-ngung-so', soId],
  enabled,
  staleTime: 0,
  gcTime: 0,
  queryFn: () => goiNgungSo(soId, true, true),
});

/** Ngưng dùng hoặc mở lại. Đặt trạng thái theo mã sổ nên bấm lại cho cùng kết quả, không cần giữ dấu chờ đối chiếu. */
export function useNgungSo() {
  const lamMoi = useInvalidateMoney();
  return useMutation({
    meta: { handlesFeedback: true },
    mutationFn: ({ soId, ngung }: { soId: string; ngung: boolean }) => repeatableWrite(viec(ngung), () => goiNgungSo(soId, ngung)),
    onSuccess: (_ketQua, { ngung }) => toast.success(ngung ? 'Đã ngưng dùng sổ.' : 'Đã mở lại sổ.'),
    onError: (error: unknown, { ngung }) => toast.error(recordWriteMessage(error, viec(ngung))),
    onSettled: lamMoi,
  });
}
