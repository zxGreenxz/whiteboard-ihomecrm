import { z } from 'zod';
import { supabase } from '@/integrations/supabase/client';

const answer = z.object({
  contract_id: z.string().guid(), cancelled: z.boolean(), reserved: z.boolean().optional(),
  signed_draft: z.boolean(), will_relink: z.boolean().optional(), invoices: z.array(z.string()), issues: z.array(z.string()),
  actions: z.array(z.object({
    code: z.string().nullable(), amount: z.number().nonnegative(), book: z.string().nullable(),
    kind: z.enum(['KEEP', 'KEEP_EXPENSE', 'REVERSE', 'CANCEL']),
  })),
});
export type CancellationAnswer = z.infer<typeof answer>;

export type CancellationRequest = {
  p_contract_id: string; p_expected_updated_at: string; p_reason: string; p_key: string; p_check_only: boolean;
};

// null nghĩa là chưa xác minh được kết quả, cần đối chiếu lại với cùng mã yêu cầu.
type CancellationResult =
  | { value: CancellationAnswer; issue?: never }
  | { issue: string; value?: never }
  | null;

function cancellationIssue(error: { code: string; message: string }) {
  if (error.code === 'PT409') return { issue: 'Hợp đồng hoặc phiếu đã thay đổi. Đóng hộp và tải lại trước khi huỷ.' };
  if (error.code === '42501') return { issue: error.message.startsWith('Quá 24 giờ')
    ? 'Quá 24 giờ, nhờ chủ huỷ.' : 'Chỉ người lập còn quyền tại toà hoặc chủ công ty được huỷ hợp đồng này.' };
  if (error.code === '55000' && /^(Hoá đơn|Hợp đồng|Lần thu|Huỷ phiếu|Phiếu |Phòng |Khách cũ|Sổ |Đã |Kiểm tra|Còn |Chưa |Tháng |Không xác định)/.test(error.message)) {
    return { issue: error.message };
  }
  if (error.code === 'PGRST202') return { issue: 'Máy chủ chưa có chức năng huỷ hợp đồng lập nhầm.' };
  if (/^[A-Z0-9]{5}$/.test(error.code)) return { issue: 'Chưa huỷ được. Kiểm tra lại phiếu cọc, hoá đơn và kỳ ghi sổ.' };
  return null;
}

export async function cancelMistakenContract(request: CancellationRequest): Promise<CancellationResult> {
  // S0 bỏ ép kiểu khi đã sinh kiểu cho cả đoàn.
  const client = supabase as unknown as {
    rpc(name: 'cancel_mistaken_contract_v1', args: CancellationRequest): PromiseLike<{
      data: unknown; error: { code: string; message: string } | null;
    }>;
  };
  const { data, error } = await client.rpc('cancel_mistaken_contract_v1', request);
  if (error) return cancellationIssue(error);
  const parsed = answer.safeParse(data);
  if (!parsed.success || parsed.data.contract_id !== request.p_contract_id || parsed.data.cancelled === request.p_check_only ||
    (!request.p_check_only && (parsed.data.issues.length > 0 || parsed.data.reserved === undefined))) return null;
  return { value: parsed.data };
}
