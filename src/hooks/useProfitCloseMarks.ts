// Ai đã xác nhận giữ nguyên từng cảnh báo khi chốt lợi nhuận, và lúc nào (migration 20261230115543). Máy chủ kiểm quyền chốt
// của đúng nhà, giữ mọi lần bấm và chỉ trả lần sau cùng của mỗi mục.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { z } from 'zod';
import { supabase } from '@/integrations/supabase/client';
import { actionErrorMessage } from '@/lib/actionFeedback';
import type { CloseMark, CloseTask } from '@/lib/profitCloseTasks';

// Viết thẳng `db.rpc("tên", …)` tại từng nơi gọi để gate bề mặt RPC đọc được tên hàm.
const db = supabase as unknown as {
  rpc(fn: string, args?: Record<string, unknown>): Promise<{ data: unknown; error: unknown }>;
};

const resultSchema = z.object({
  organization_id: z.string(),
  period_month: z.string(),
  marks: z.array(z.object({
    building_id: z.string(), key: z.string(), stamp: z.string(), answer: z.string().nullable(), by: z.string().nullable(), at: z.iso.datetime({ offset: true }),
  })),
});

export function readCloseMarks(value: unknown, organizationId: string, period: string): CloseMark[] {
  const parsed = resultSchema.parse(value);
  if (parsed.organization_id !== organizationId || parsed.period_month !== period) throw new Error('Sai công ty hoặc kỳ');
  // tsconfig.app không strict nên zod suy trường nullable thành tuỳ chọn.
  return parsed.marks as CloseMark[];
}

export function useProfitCloseMarks(organizationId: string, period: string, enabled: boolean) {
  const client = useQueryClient();
  const queryKey = ['profit-close-marks', organizationId, period];
  const query = useQuery({
    queryKey,
    enabled: enabled && !!organizationId,
    staleTime: 0,
    queryFn: async () => {
      const { data, error } = await db.rpc('profit_close_marks_v1', { p_organization_id: organizationId, p_period_month: period });
      if (error) throw error;
      return readCloseMarks(data, organizationId, period);
    },
  });
  const mutation = useMutation({
    meta: { handlesFeedback: true },
    // Mất mạng thì báo lỗi ngay. Để chờ thì có mạng lại mới gửi, lúc đó người dùng có thể đã sang kỳ khác.
    networkMode: 'always',
    mutationFn: async ({ buildingId, tasks, kept }: { buildingId: string; tasks: readonly CloseTask[]; kept: boolean }) => {
      const { data, error } = await db.rpc('profit_close_mark_v1', {
        p_organization_id: organizationId,
        p_period_month: period,
        p_building_id: buildingId,
        p_kept: kept,
        p_marks: tasks.map(t => ({ key: t.key, stamp: t.stamp, title: t.title.slice(0, 300), answer: kept ? t.keep ?? null : null })),
      });
      if (error) throw error;
      // Trả kèm khoá của kỳ lúc bấm: đổi kỳ khi đang lưu thì react-query gọi onSuccess của lần vẽ mới.
      return { marks: readCloseMarks(data, organizationId, period), key: queryKey };
    },
    // Trả lời là toàn bộ mục đang giữ của nhà vừa bấm, nên thay cả phần của nhà đó.
    onSuccess: ({ marks, key }, { buildingId }) => client.setQueryData<CloseMark[]>(key, old =>
      [...(old ?? []).filter(m => m.building_id !== buildingId), ...marks]),
    onError: error => {
      toast.error((error as { code?: string } | null)?.code === '42501'
        ? 'Bạn không chốt được lợi nhuận của nhà này.'
        : actionErrorMessage(error, 'Chưa lưu được xác nhận.'));
      void client.invalidateQueries({ queryKey });
    },
  });
  return { query, mutation };
}
