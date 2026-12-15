import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';

type Part = { id: string; number: string; month: string; applied: number; credit: number; rounding: number };
type Impact = { retained: number; invoices: Part[] };
type ReadPreview = (name: 'receipt_undo_preview_v1', args: { p_collection: string | null; p_voucher: string | null }) =>
  PromiseLike<{ data: Impact | null; error: Error | null }>;

const money = (value: number) => value.toLocaleString('vi-VN') + ' đ';
const validAmount = (n: number) => Number.isFinite(n) && n >= 0;

export function validateReceiptImpact(data: Impact | null) {
  if (!data || !validAmount(data.retained) || !Array.isArray(data.invoices) || !data.invoices.length ||
    data.invoices.some(v => !v?.id || !v.month || ![v.applied, v.credit, v.rounding].every(validAmount)) ||
    new Set(data.invoices.map(v => v.id)).size !== data.invoices.length ||
    Math.abs(data.invoices.reduce((s, v) => s + v.applied + v.credit, 0) - data.retained) >= 0.005) {
    throw new Error('Chưa xác định đủ hoá đơn và số tiền bị huỷ.');
  }
  return data;
}

export function useReceiptUndoPreview(key: 'collection' | 'voucher', id?: string | null) {
  const { data: user } = useAuth();
  const query = useQuery({
    queryKey: ['receipt-undo-preview', user?.id, key, id],
    enabled: !!id && !!user?.id,
    gcTime: 0,
    retry: false,
    meta: { label: 'phạm vi huỷ lần thu', errorDisplay: 'inline' },
    queryFn: async () => {
      const { data, error } = await (supabase.rpc as unknown as ReadPreview)('receipt_undo_preview_v1', {
        p_collection: key === 'collection' ? id! : null, p_voucher: key === 'voucher' ? id! : null,
      });
      if (error) throw error;
      return validateReceiptImpact(data);
    },
  });
  return { data: query.isSuccess && !query.isFetching && !query.isPlaceholderData ? query.data : null,
    failed: query.isError || !user?.id, retry: () => void query.refetch() };
}

export function ReceiptUndoPreview({ preview }: { preview: ReturnType<typeof useReceiptUndoPreview> }) {
  const { data, failed, retry } = preview;
  if (!data) return failed
    ? <span role="alert" className="text-destructive">Chưa xác minh đủ số tiền và hoá đơn. <button type="button" className="underline" onClick={retry}>Thử lại</button></span>
    : <span role="status">Đang kiểm tra toàn bộ lần thu…</span>;
  return <span className="block rounded-md bg-amber-50 p-3 text-sm text-amber-900">
    Huỷ cả lần thu sẽ trừ <b>{money(data.retained)}</b> khỏi sổ quỹ và mở lại nợ trên <b>{data.invoices.length} hoá đơn</b>.
    <span className="mt-1 block max-h-40 overflow-auto">
      {data.invoices.map(x => <span className="block" key={x.id}>
        {x.number} · {x.month} — {money(x.applied)} đã trả
        {x.credit > 0 && ` · ${money(x.credit)} tiền dư`}
        {x.rounding > 0 && ` · ${money(x.rounding)} làm tròn`}
      </span>)}
    </span>
  </span>;
}

export function VoucherReceiptUndo({ id, children }: { id: string; children: (ready: boolean) => ReactNode }) {
  const preview = useReceiptUndoPreview('voucher', id);
  return <><ReceiptUndoPreview preview={preview} />{children(!!preview.data)}</>;
}
