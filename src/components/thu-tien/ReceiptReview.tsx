import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { refreshCollection } from '@/lib/collectionInvalidation';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';

type Review = {
  review_id: string; received_on: string; gross: number; bank_ref: string | null;
  invoice_number: string; can_decide: boolean; room_name: string | null;
  is_collector: boolean; reviewed: boolean;
  evidence: string | null; notes: string | null;
};
type ReviewRpc = {
  (name: 'contract_receipt_queue_v1', args: {p_building: string}): PromiseLike<{ data: Review[] | null; error: Error | null }>;
  (name: 'contract_receipt_decide_v1', args: {p_review: string; p_post: boolean; p_reason: string}): PromiseLike<{ data: { awaiting_collector?: boolean } | null; error: Error | null }>;
};

export default function ReceiptReview({ buildingId }: { buildingId: string }) {
  const client = useQueryClient();
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const rows = useQuery({
    queryKey: ['contract-receipt-review', buildingId],
    meta: { label: 'hồ sơ chờ đối chiếu', errorDisplay: 'inline' },
    queryFn: async () => {
      const { data, error } = await (supabase.rpc as unknown as ReviewRpc)('contract_receipt_queue_v1', { p_building: buildingId });
      if (error) throw error;
      return data ?? [];
    },
  });
  const decide = useMutation({
    mutationFn: async ({ id, post }: { id: string; post: boolean }) => {
      const { data, error } = await (supabase.rpc as unknown as ReviewRpc)('contract_receipt_decide_v1', {
        p_review: id, p_reason: reasons[id].trim(), p_post: post,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (data, {post}) => toast.success(!post ? 'Đã bác hồ sơ, giữ nguyên nợ'
      : data?.awaiting_collector ? 'Đã duyệt. Người thu cần xác nhận ghi sổ.' : 'Đã ghi sổ theo ngày thực nhận'),
    onError: (error: Error) => toast.error(error.message || 'Không xử lý được hồ sơ. Hãy kiểm tra lại.'),
    onSettled: () => refreshCollection(client),
  });
  if (rows.isError) return <button type="button" className="mb-2 text-destructive" onClick={() => void rows.refetch()}>
    Chưa tải được hồ sơ chờ đối chiếu. Thử lại
  </button>;
  if (!rows.data?.length) return null;
  return <details className="mb-3 rounded-lg border border-amber-400 p-3 text-sm">
    <summary className="cursor-pointer font-semibold">{rows.data.length} khoản chờ đối chiếu · Chưa ghi sổ</summary>
    <p>Chủ kỳ mở kỳ thực nhận và duyệt chứng từ. Người thu xác nhận ghi sổ. Khoản đã ghi ở nơi khác cần được bác trước khi chốt.</p>
    {rows.data.map(row => <section key={row.review_id} className="mt-2 space-y-2 border-t pt-2">
      <strong>{row.room_name} · {row.invoice_number} · {row.gross.toLocaleString('vi-VN')} đ</strong>
      <p className="break-words">{row.received_on} {row.bank_ref} {row.notes}</p>
      {row.evidence && /^https:\/\//i.test(row.evidence) &&
        <a href={row.evidence} rel="noreferrer" target="_blank" className="underline">Xem chứng từ</a>}
      <p>{row.reviewed ? 'Đã duyệt, chờ người thu ghi sổ' : 'Chờ chủ kỳ duyệt'}</p>
      {(row.can_decide || (row.is_collector && row.reviewed)) && <>
        <textarea className="w-full rounded border p-2" placeholder="Căn cứ đối chiếu (từ 8 ký tự)"
          aria-label="Căn cứ đối chiếu" maxLength={1000} value={reasons[row.review_id] ?? ''}
          onChange={e => setReasons({ ...reasons, [row.review_id]: e.target.value })} />
        <div className="flex flex-wrap gap-2">
          {[true, false].filter(post => post ? (row.reviewed ? row.is_collector : row.can_decide) : row.can_decide).map(post => <Button type="button" size="sm" key={String(post)} variant={post ? 'default' : 'outline'}
            disabled={decide.isPending || (reasons[row.review_id]?.trim().length ?? 0) < 8}
            onClick={() => decide.mutate({ id: row.review_id, post })}>
            {!post ? 'Bác hồ sơ' : row.reviewed ? 'Xác nhận ghi sổ' : row.is_collector ? 'Duyệt và ghi sổ' : 'Duyệt, chờ người thu'}
          </Button>)}
        </div>
      </>}
    </section>)}
  </details>;
}
