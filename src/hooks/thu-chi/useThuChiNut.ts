// Hỏi máy chủ từng phiếu đang ở trạng thái nào, bấm được nút nào, có cảnh báo gì (`thu_chi_thao_tac_v1`). Đang chờ trả lời
// thì nhãn suy từ dòng phiếu; có trả lời rồi thì nhãn theo đúng trạng thái đi kèm bộ nút (`trangThaiPhieu`).

import { useMemo } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { readsBetweenBatches } from '@/lib/moneyBatch';
import { goiThaoTac } from '@/lib/thuChi/cuaMayChu';
import { HOI_NUT_TOI_DA, type ThuChiNut } from '@/lib/thuChi/hopDong';

/**
 * `data[id]` là nút của phiếu đó; chưa có là đang hỏi hoặc phiếu không thuộc quyền xem. Khoá gốc `thu-chi-nut` nằm trong
 * bản đồ realtime nên được làm mới cùng lúc với tiền.
 */
export function useThuChiNut(ids: readonly string[]) {
  const danhSach = useMemo(() => [...new Set(ids.filter(Boolean))].sort(), [ids]);
  return useQuery({
    queryKey: ['thu-chi-nut', danhSach.join(',')],
    enabled: danhSach.length > 0 && readsBetweenBatches,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
    queryFn: async (): Promise<Record<string, ThuChiNut>> => {
      const luot: Promise<Record<string, ThuChiNut>>[] = [];
      for (let start = 0; start < danhSach.length; start += HOI_NUT_TOI_DA) luot.push(goiThaoTac(danhSach.slice(start, start + HOI_NUT_TOI_DA)));
      return Object.assign({}, ...await Promise.all(luot)) as Record<string, ThuChiNut>;
    },
  });
}
