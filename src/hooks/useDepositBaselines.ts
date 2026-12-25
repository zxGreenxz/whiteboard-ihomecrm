// Mốc cọc và nợ Tâm theo toà (luật L7): nợ = mốc − cọc đang giữ. Mọi phép cộng nằm ở máy chủ
// (app_private.coc_dang_giu_v1), web chỉ hiện. Ba RPC đều tự kiểm «chủ công ty».
//
// Ba hàm chưa có trong types.ts lúc viết (migration 20261225064138 chưa lên production) nên ép kiểu tại chỗ gọi và đọc
// kết quả qua zod. Sau gen:types thì bỏ `as never`.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { supabase } from '@/integrations/supabase/client';

const rowSchema = z.object({
  buildingId: z.string(),
  buildingName: z.string(),
  /** null: chưa đặt mốc; false: toà không tính nợ Tâm. */
  tracked: z.boolean().nullable(),
  baseline: z.number().nullable(),
  baselineDate: z.string().nullable(),
  note: z.string().nullable(),
  held: z.number(),
  debt: z.number().nullable(),
});
export type DepositBaselineRow = z.infer<typeof rowSchema>;
const boardSchema = z.object({
  rows: z.array(rowSchema),
  total: z.object({ baseline: z.number(), held: z.number(), debt: z.number() }),
});
export type DepositBaselineBoard = z.infer<typeof boardSchema>;

const detailSchema = z.object({
  items: z.array(z.object({
    kind: z.enum(['HOP_DONG', 'HO_SO_TREO', 'GIU_CHO', 'GIU_CHO_CHO_HOAN', 'HOAN_CHUA_CHI']),
    contractId: z.string().nullable(),
    voucherId: z.string().nullable(),
    amount: z.number(),
    code: z.string().nullable(),
    room: z.string().nullable(),
    person: z.string().nullable(),
  })),
  history: z.array(z.object({
    id: z.number(),
    tracked: z.boolean(),
    baseline: z.number().nullable(),
    baselineDate: z.string().nullable(),
    note: z.string().nullable(),
    by: z.string().nullable(),
    at: z.string(),
  })),
});
export type DepositBaselineDetail = z.infer<typeof detailSchema>;

const receiptSchema = z.object({ buildingId: z.string(), tracked: z.boolean(), baseline: z.number().nullable(), baselineDate: z.string().nullable() });

const KEY = 'deposit-baselines';

export function useDepositBaselines(organizationId: string | null, enabled: boolean) {
  return useQuery({
    meta: { feedback: 'inline' },
    queryKey: [KEY, organizationId],
    enabled: enabled && !!organizationId,
    queryFn: async (): Promise<DepositBaselineBoard> => {
      const { data, error } = await supabase.rpc('moc_coc_bang_v1' as never, { p_organization_id: organizationId } as never);
      if (error) throw error;
      return boardSchema.parse(data);
    },
  });
}

export function useDepositBaselineDetail(organizationId: string | null, buildingId: string) {
  return useQuery({
    meta: { feedback: 'inline' },
    queryKey: [KEY, organizationId, buildingId],
    enabled: !!organizationId,
    queryFn: async (): Promise<DepositBaselineDetail> => {
      const { data, error } = await supabase.rpc('moc_coc_chi_tiet_v1' as never, {
        p_organization_id: organizationId, p_building_id: buildingId,
      } as never);
      if (error) throw error;
      return detailSchema.parse(data);
    },
  });
}

export interface SetDepositBaselineInput {
  buildingId: string;
  tracked: boolean;
  /** Bỏ trống: máy chủ lấy số đang giữ lúc bấm, ngày hôm nay. */
  amount?: number;
  /** 'YYYY-MM-DD' */
  asOf?: string;
  note?: string;
}

/** Đặt giá trị tuyệt đối: gửi lại đúng nội dung thì máy chủ không thêm dòng, nên mất mạng cứ bấm lại. */
export function useSetDepositBaseline(organizationId: string | null) {
  const client = useQueryClient();
  return useMutation({
    meta: { handlesFeedback: true },
    mutationFn: async (input: SetDepositBaselineInput) => {
      const { repeatableWrite } = await import('@/lib/recordWriteOutcome');
      return repeatableWrite('lưu mốc cọc', async () => {
        const { data, error } = await supabase.rpc('moc_coc_dat_v1' as never, {
          p_organization_id: organizationId, p_building_id: input.buildingId, p_tracked: input.tracked,
          p_amount: input.amount, p_as_of: input.asOf, p_note: input.note,
        } as never);
        if (error) throw error;
        const receipt = receiptSchema.parse(data);
        if (receipt.buildingId !== input.buildingId || receipt.tracked !== input.tracked
          || (input.amount !== undefined && receipt.baseline !== input.amount)) throw new TypeError('Chưa xác nhận được mốc cọc đã lưu.');
        return receipt;
      });
    },
    onSettled: () => client.invalidateQueries({ queryKey: [KEY] }),
  });
}
