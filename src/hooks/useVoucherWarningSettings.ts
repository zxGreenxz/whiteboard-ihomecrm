// Cài đặt cảnh báo thu chi của công ty: loại nào bật, ai nhận tin. Chỉ chủ công ty đọc và đổi được (máy chủ tự kiểm); mức
// tiền ở hook riêng useIeAutoApproveThreshold.
//
// Hai hàm chưa có trong types.ts lúc viết (migration 20261225071527 chưa lên production) nên ép kiểu tại chỗ gọi và đọc kết
// quả qua zod. Sau gen:types thì bỏ `as never`.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { supabase } from '@/integrations/supabase/client';

const settingsSchema = z.object({
  /** Khoản chi vượt mức tiền hoặc vượt cam kết chi. */
  overLimit: z.boolean(),
  /** Hoa hồng do người không phải chủ công ty chi. */
  commission: z.boolean(),
  /** Mọi thành viên trừ chủ công ty (chủ luôn nhận). Người có quyền duyệt mặc định nhận, người khác mặc định không. */
  people: z.array(z.object({ userId: z.string(), name: z.string(), canApprove: z.boolean(), receives: z.boolean() })),
});
export type VoucherWarningSettings = z.infer<typeof settingsSchema>;
const receiptSchema = z.object({ overLimit: z.boolean(), commission: z.boolean(), muted: z.array(z.string()), extra: z.array(z.string()) });

const KEY = 'voucher-warning-settings';

export function useVoucherWarningSettings(organizationId: string | null) {
  return useQuery({
    meta: { feedback: 'inline' },
    queryKey: [KEY, organizationId],
    enabled: !!organizationId,
    queryFn: async (): Promise<VoucherWarningSettings> => {
      const { data, error } = await supabase.rpc('thu_chi_canh_bao_cai_dat_v1' as never, { p_organization_id: organizationId } as never);
      if (error) throw error;
      return settingsSchema.parse(data);
    },
  });
}

/** Gửi cả bộ cài đặt một lượt (giá trị tuyệt đối), nên mất mạng cứ bấm lại. */
export function useSaveVoucherWarningSettings(organizationId: string | null) {
  const client = useQueryClient();
  return useMutation({
    meta: { handlesFeedback: true },
    mutationFn: async (next: VoucherWarningSettings) => {
      const { repeatableWrite } = await import('@/lib/recordWriteOutcome');
      await repeatableWrite('lưu cài đặt cảnh báo', async () => {
        const ids = (canApprove: boolean) => next.people.filter(p => p.canApprove === canApprove && p.receives !== canApprove).map(p => p.userId);
        const { data, error } = await supabase.rpc('thu_chi_canh_bao_dat_v1' as never, {
          p_organization_id: organizationId, p_over_limit: next.overLimit, p_commission: next.commission,
          p_muted: ids(true), p_extra: ids(false),
        } as never);
        if (error) throw error;
        const receipt = receiptSchema.parse(data);
        if (receipt.overLimit !== next.overLimit || receipt.commission !== next.commission) throw new TypeError('Chưa xác nhận được cài đặt cảnh báo đã lưu.');
      });
    },
    onSettled: () => client.invalidateQueries({ queryKey: [KEY] }),
  });
}
